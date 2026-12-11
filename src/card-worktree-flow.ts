// 卡片的 worktree 準備與清理流程（階段 3b）。所有外部動作（Herdr、git、路由、授權）都由呼叫端注入，
// 這一層只管順序與失敗時的處理：
//
// 準備：驗證 → 建立 worktree → **先記進索引** → 授權 → 啟動同種 Agent → 切換路由。
// 索引先於 Agent 啟動，所以 Agent 啟動失敗時 worktree 仍找得到、`card cleanup` 清得掉；
// 路由最後才切，Agent 沒起來就不會把對話導到一個沒有 Agent 的 workspace。
// 清理：永不強制；髒檢出保留；成功才改索引與授權。workspace 或目錄已不存在時改走 git（ISSUE-237）。

import { createHash } from "node:crypto";
import {
  branchForCard,
  checkWorktreeSupport,
  closeBridgeRepoWorkspace,
  closeIdleWorkspace,
  createWorktree,
  removeWorktree,
  workspaceOwnership,
  type GitWorktreePort,
  type WorktreePort,
} from "./worktree.js";
import type { CardWorktreeStore } from "./card-worktrees.js";
import type { AgentRecord } from "./types.js";

/** worktree 已建立但後續步驟失敗：訊息要讓使用者知道它在哪裡、怎麼清掉。 */
export class WorktreePartialError extends Error {
  constructor(
    message: string,
    public readonly workspaceId: string,
    public readonly path: string,
  ) {
    super(message);
    this.name = "WorktreePartialError";
  }
}

export interface PrepareDeps {
  port: WorktreePort;
  /** 目前 thread 的 active Agent（呼叫端已解析並驗證過授權）。 */
  lead: AgentRecord;
  /** thread 目前路由的 workspace；新 worktree workspace 的授權以它為前提。 */
  /** 沒有來源 workspace（自動撿卡的 worktree 卡）時不給，索引記成 worktree 自己的 workspace。 */
  sourceWorkspaceId?: string;
  /** 取得某目錄所在 git repo 的根目錄；不是 git repo 回傳 undefined。 */
  repoRoot(directory: string): Promise<string | undefined>;
  /** 取得某目錄目前的 HEAD sha；失敗回傳 undefined。 */
  headSha(directory: string): Promise<string | undefined>;
  startAgent(input: {
    paneId: string;
    kind: string;
    name: string;
    args?: string[];
    cwd?: string;
  }): Promise<AgentRecord>;
  /** 傳給新 worktree Lead 的啟動參數（例如 model／level，ISSUE-231）。 */
  leadArgs?: string[];
  /**
   * 啟動回來時 Agent 還在初始化（例如 codex 先是 working）或卡在已知更新提示（blocked，可跳過）時，等它就緒；
   * agy 即使已是 idle／done 也須透過此函式確認畫面。逾時或仍 blocked 時回傳 undefined，不啟動任務。
   */
  awaitReady?(agent: AgentRecord): Promise<AgentRecord | undefined>;
  worktrees: Pick<CardWorktreeStore, "active" | "record"> & Partial<Pick<CardWorktreeStore, "markRepoWorkspace">>;
  authorize(workspaceId: string): void;
  switchRoute(workspaceId: string, agent: AgentRecord): void;
  now(): string;
}

export interface PreparedWorktree {
  workspaceId: string;
  path: string;
  branch: string;
  repoPath: string;
  baseSha?: string;
  agent: AgentRecord;
  /** Agent 已經 idle、可以接任務。blocked（例如 Claude Code 的「信任這個資料夾」提示）時為 false。 */
  agentReady: boolean;
}

export async function prepareCardWorktree(
  deps: PrepareDeps,
  cardId: string,
): Promise<PreparedWorktree> {
  if (deps.worktrees.active(cardId))
    throw new Error(
      `卡片 ${cardId} 已有作用中的 worktree；先用 \`card cleanup ${cardId}\` 清掉，或直接在目前路由的 workspace 用 \`card assign ${cardId}\``,
    );
  const directory = deps.lead.foreground_cwd || deps.lead.cwd;
  if (!directory)
    throw new Error(
      "目前 Agent 沒有可用的工作目錄，無法判斷要在哪個 repo 建立 worktree",
    );
  const kind = deps.lead.agent;
  if (typeof kind !== "string" || !kind)
    throw new Error(
      "無法判斷目前 Agent 的種類，無法在新 workspace 啟動同種 Agent",
    );
  const repoPath = await deps.repoRoot(directory);
  if (!repoPath)
    throw new Error(
      `目前 Agent 的工作目錄 ${directory} 不在 git repository 內`,
    );
  const support = await checkWorktreeSupport(deps.port);
  if (!support.ok) throw new Error(`無法使用 worktree：${support.reason}`);

  const created = await createWorktree(deps.port, {
    repoPath,
    branch: branchForCard(cardId),
  });
  const baseSha = await deps.headSha(created.path).catch(() => undefined);
  try {
    deps.worktrees.record(
      {
        cardId,
        workspaceId: created.workspaceId,
        sourceWorkspaceId: deps.sourceWorkspaceId ?? created.workspaceId,
        path: created.path,
        repoPath,
        branch: created.branch,
      },
      deps.now(),
    );
  } catch (error) {
    throw new WorktreePartialError(
      `worktree 已建立（workspace ${created.workspaceId}，${created.path}）但寫入索引失敗：${error instanceof Error ? error.message : "unknown error"}。bridge 不會追蹤它，需要手動清理`,
      created.workspaceId,
      created.path,
    );
  }
  // ISSUE-221：Herdr 連帶開出來的 repo 主 workspace 記起來，最後一張卡清理時由 bridge 關掉（使用者自己開的不記）。
  if (created.openedRepoWorkspaceId)
    try {
      deps.worktrees.markRepoWorkspace?.(repoPath, created.openedRepoWorkspaceId);
    } catch {
      /* 只是清理標記 */
    }
  deps.authorize(created.workspaceId);
  let agent: AgentRecord;
  try {
    agent = await deps.startAgent({
      paneId: created.rootPaneId,
      kind,
      name: agentNameForCard(cardId),
      ...(deps.leadArgs?.length ? { args: deps.leadArgs } : {}),
      cwd: created.path,
    });
  } catch (error) {
    throw new WorktreePartialError(
      `worktree 已建立（workspace ${created.workspaceId}，${created.path}）但 Agent 沒有啟動：${error instanceof Error ? error.message : "unknown error"}。任務沒有啟動；可 \`card cleanup ${cardId}\` 清掉`,
      created.workspaceId,
      created.path,
    );
  }
  // agy 回報 idle／done 時，輸入框可能還沒繪出（ISSUE-253）。
  let agentReady = kind !== "agy" && ["idle", "done"].includes(agent.agent_status);
  if (!agentReady && deps.awaitReady) {
    try {
      const ready = await deps.awaitReady(agent);
      if (ready) {
        agent = ready;
        agentReady = ["idle", "done"].includes(ready.agent_status);
      }
    } catch {
      /* 等不到就維持啟動回傳的紀錄，由呼叫端說明 */
    }
  }
  // 路由一律切過去：Agent 在等人確認時，人處理完仍可在這個 thread 直接 `card assign`。
  deps.switchRoute(created.workspaceId, agent);
  return {
    workspaceId: created.workspaceId,
    path: created.path,
    branch: created.branch,
    repoPath,
    baseSha,
    agent,
    agentReady,
  };
}

/** Herdr 的 agent.start 只接受 1–32 字元的名稱（ISSUE-072）。 */
const AGENT_NAME_MAX = 32;

/**
 * 由卡片 id 組出 worktree 裡 Agent 的名稱。夠短就維持可讀的 `card-<id>`；超過 32 字元時截成
 * 27 字元（去掉結尾的 `-`／`_`）加 `-` 加 4 碼雜湊（取自完整的卡片 id），所以前綴相同的長 id 也不會撞名，
 * 同一個 id 永遠得到同一個名稱。卡片 id 只含 `[a-z0-9-]`（與大寫的 REQ／TKT），轉小寫後符合 Herdr 的字元規則。
 */
export function agentNameForCard(cardId: string): string {
  const name = `card-${cardId.toLowerCase()}`;
  if (name.length <= AGENT_NAME_MAX) return name;
  const hash = createHash("sha256").update(cardId).digest("hex").slice(0, 4);
  const prefix = name
    .slice(0, AGENT_NAME_MAX - 5)
    .replace(/[-_]+$/, "");
  return `${prefix}-${hash}`;
}

export interface CleanupDeps {
  port: WorktreePort & { cleanupWorkspaceTrust?(cardId: string, cwd: string): void };
  worktrees: Pick<CardWorktreeStore, "active" | "markRemoved"> & Partial<Pick<CardWorktreeStore, "releaseRepoWorkspace">>;
  git: GitWorktreePort;
  readProcesses?(): Promise<string>;
  deauthorize(workspaceId: string): void;
  now(): string;
}

export type CleanupResult =
  | {
      removed: true;
      workspaceId: string;
      path: string;
      branch: string;
      repoPath: string;
      /** 沒有走 Herdr 的 `worktree.remove` 時才有：以 git 移除，或目錄本來就不存在。 */
      via?: "git" | "missing";
      /** `missing` 且 workspace 仍開著時的處理；`panes` 是保留下來的 pane。 */
      workspace?: "closed" | "kept" | "unverified";
      panes?: string[];
    }
  | {
      removed: false;
      reason: "dirty_worktree";
      workspaceId: string;
      path: string;
      branch: string;
      repoPath: string;
    };

/**
 * 移除卡片的 worktree：永不強制；有未提交修改就保留，分支一律保留。
 * 目錄還在時先用 git 確認沒有未提交或未追蹤檔案，不依賴 Herdr 的判斷。
 * 只有確認 workspace id 仍對應索引的路徑才用 Herdr 移除；目錄還在但無法確認就用 git；
 * 目錄已不存在只清 git 登記與紀錄（ISSUE-237）。
 */
export async function cleanupCardWorktree(
  deps: CleanupDeps,
  cardId: string,
): Promise<CleanupResult> {
  const entry = deps.worktrees.active(cardId);
  if (!entry) throw new Error(`卡片 ${cardId} 沒有作用中的 worktree`);
  const info = {
    workspaceId: entry.workspaceId,
    path: entry.path,
    branch: entry.branch,
    repoPath: entry.repoPath,
  };
  const missing = deps.git.directoryMissing(entry.path);
  const dirty = { removed: false, reason: "dirty_worktree", ...info } as const;
  // 兩條移除路徑共用；放在身分核對之前，核對與移除之間不再夾著耗時的 git。
  if (!missing && (await deps.git.isDirty(entry.path))) return dirty;
  let ownership = await workspaceOwnership(
    deps.port,
    entry.workspaceId,
    entry.repoPath,
    entry.path,
  );
  let outcome: Pick<
    Extract<CleanupResult, { removed: true }>,
    "via" | "workspace" | "panes"
  > = {};
  if (missing) {
    if (await deps.git.isRegistered(entry.repoPath, entry.path)) {
      await deps.git.prune(entry.repoPath);
      if (await deps.git.isRegistered(entry.repoPath, entry.path))
        throw new Error(
          `git 仍登記 ${entry.path}（可能已 lock），保留紀錄；請處理後再下 \`card cleanup ${cardId}\``,
        );
    }
    outcome = { via: "missing" };
    if (ownership === "owned") {
      const closing = await closeIdleWorkspace(
        deps.port,
        entry.workspaceId,
        entry.repoPath,
        entry.path,
        deps.readProcesses,
      );
      if (closing.changed) ownership = closing.changed;
      else {
        outcome.workspace = closing.closed ? "closed" : "kept";
        if (!closing.closed) outcome.panes = closing.panes;
      }
    }
    if (ownership === "unknown") outcome.workspace = "unverified";
  } else if (ownership === "owned") {
    if (!(await removeWorktree(deps.port, entry.workspaceId)).ok) return dirty;
  } else {
    try {
      await deps.git.remove(entry.repoPath, entry.path);
    } catch (error) {
      // 檢查之後才出現的修改：git 會拒絕；重新判斷，不解析錯誤文字。
      if (await deps.git.isDirty(entry.path).catch(() => false)) return dirty;
      throw error;
    }
    outcome = { via: "git" };
  }
  deps.worktrees.markRemoved(entry, deps.now());
  deps.port.cleanupWorkspaceTrust?.(cardId, entry.path);
  // id 已被別的檢出重用或無法確認時，不撤銷可能正在使用中的授權。
  if (ownership === "owned" || ownership === "absent")
    deps.deauthorize(entry.workspaceId);
  // ISSUE-221：這個 repo 最後一個 worktree 清掉後，關掉 bridge 當初讓 Herdr 開出來的主 workspace（使用者自己開的不碰）。
  try {
    const repoWorkspace = deps.worktrees.releaseRepoWorkspace?.(entry.repoPath);
    if (repoWorkspace) await closeBridgeRepoWorkspace(deps.port, repoWorkspace, entry.repoPath);
  } catch {
    /* 清理的附帶步驟，失敗不影響 worktree 的清理結果 */
  }
  return { removed: true, ...info, ...outcome };
}
