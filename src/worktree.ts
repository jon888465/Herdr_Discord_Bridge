// Herdr 原生 worktree 的轉接層（ADR-0002／需求卡 REQ-20261101-worktree-isolation，階段 3a）。
//
// 走 Herdr socket API（`worktree.list`／`create`／`remove`），不呼叫 CLI。這一層刻意很窄：
// - 只送安全的參數：永不送 `force`、`trust_repository`、`path`、`label`；`focus` 固定 false。
// - 清理遇到有未提交修改的檢出時回報「保留」，不丟錯誤、也不強制（強制移除會永久丟失未提交修改）。
// - 不刪分支（Herdr 本來就不刪）。
// - 所有輸入在送出前驗證；回應缺欄位就拒絕，不猜測。

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { directoryMissing } from "./card-worktrees.js";
import { HerdrError } from "./herdr.js";
import { isCardId } from "./card.js";

/** 只用到 `request`，`HerdrClient` 直接符合；測試用假 port。 */
export interface WorktreePort {
  request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number; retries?: number },
  ): Promise<T>;
}

export type WorktreeErrorCode =
  "invalid" | "create_failed" | "unexpected_response";

export class WorktreeError extends Error {
  constructor(
    public readonly code: WorktreeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorktreeError";
  }
}

/** 實測過 worktree 行為的版本（本機 0.9.1；官方文件 v0.9.5 與實測一致）。 */
export const MIN_HERDR_VERSION = "0.9.1";

const CONTROL = /[\u0000-\u001F\u007F]/;
const BRANCH_CHARS = /^[A-Za-z0-9._/-]{1,80}$/;
const BASE_CHARS = /^[A-Za-z0-9._/@-]{1,100}$/;
const WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,63}$/;
// worktree 建立可能要跑 git（clone 大型 repo 的 checkout），給比一般請求寬鬆的逾時。
const CREATE_TIMEOUT_MS = 60_000;

/** 卡片的分支名：`card/<卡片 id>`（使用者 2026-11-02 決定）。 */
export function branchForCard(cardId: string): string {
  if (!isCardId(cardId))
    throw new WorktreeError("invalid", `${cardId} is not a card id`);
  return `card/${cardId}`;
}

function assertBranch(branch: string): void {
  const reason = (what: string): never => {
    throw new WorktreeError("invalid", `invalid branch name: ${what}`);
  };
  if (!BRANCH_CHARS.test(branch))
    return reason("only letters, digits, . _ / - up to 80 characters");
  if (branch.startsWith("-") || branch.startsWith("/"))
    return reason("cannot start with - or /");
  if (branch.endsWith("/") || branch.endsWith("."))
    return reason("cannot end with / or .");
  if (branch.includes("..") || branch.includes("//"))
    return reason("cannot contain .. or //");
  for (const part of branch.split("/")) {
    if (part.startsWith(".") || part.endsWith(".lock"))
      return reason("a path component cannot start with . or end with .lock");
  }
}

function assertBase(base: string): void {
  if (!BASE_CHARS.test(base) || base.startsWith("-") || base.includes(".."))
    throw new WorktreeError("invalid", "invalid base ref");
}

function assertRepoPath(repoPath: string): void {
  if (
    typeof repoPath !== "string" ||
    !path.isAbsolute(repoPath) ||
    repoPath.length > 1024 ||
    CONTROL.test(repoPath)
  )
    throw new WorktreeError(
      "invalid",
      "repository path must be an absolute path without control characters",
    );
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export interface CreatedWorktree {
  workspaceId: string;
  path: string;
  branch: string;
  rootPaneId: string;
  tabId?: string;
  /**
   * ISSUE-221：這次 `worktree.create` 讓 Herdr 一併開出來的 repo 主 checkout workspace（建立前沒有、建立後多出，
   * 而且不是 linked worktree）。建立前就存在的（使用者自己開的）不會出現在這裡，bridge 不處理。
   */
  openedRepoWorkspaceId?: string;
}

interface ListedWorkspace {
  workspace_id?: unknown;
  pane_count?: unknown;
  agent_status?: unknown;
  cwd?: unknown;
  worktree?: { is_linked_worktree?: unknown; repo_root?: unknown; checkout_path?: unknown };
}

async function listWorkspaces(port: WorktreePort): Promise<ListedWorkspace[] | undefined> {
  try {
    const result = record(await port.request("workspace.list", {}, { retries: 0 }));
    return Array.isArray(result.workspaces) ? (result.workspaces as ListedWorkspace[]) : undefined;
  } catch {
    return undefined;
  }
}

function isRepoMainWorkspace(workspace: ListedWorkspace, repoPath: string): boolean {
  const info = workspace.worktree;
  return (
    !!info &&
    info.is_linked_worktree === false &&
    (info.repo_root === repoPath || info.checkout_path === repoPath)
  );
}

/**
 * 關掉 bridge 當初讓 Herdr 開出來的 repo 主 workspace。只在它仍然是「沒有 agent 的單一 pane」時才關
 * （使用者後來接手用了就不碰）；任何不確定或失敗都保留，只回傳原因。
 */
export async function closeBridgeRepoWorkspace(
  port: WorktreePort,
  workspaceId: string,
  repoPath: string,
): Promise<"closed" | "gone" | "kept"> {
  const listed = await listWorkspaces(port);
  if (!listed) return "kept";
  const found = listed.find((workspace) => workspace.workspace_id === workspaceId);
  if (!found) return "gone";
  const status = found.agent_status;
  if (
    !isRepoMainWorkspace(found, repoPath) ||
    found.pane_count !== 1 ||
    !(status === undefined || status === "unknown")
  )
    return "kept";
  try {
    await port.request("workspace.close", { workspace_id: workspaceId }, { retries: 0 });
    return "closed";
  } catch {
    return "kept";
  }
}

/**
 * 建立 worktree 與對應的 Herdr workspace。基準預設為 repo 目前的 HEAD（不給 `base`）；
 * 不會先 `git fetch`。分支已存在時 Herdr 會直接檢出它（可續作）。
 */
export async function createWorktree(
  port: WorktreePort,
  input: { repoPath: string; branch: string; base?: string },
): Promise<CreatedWorktree> {
  assertRepoPath(input.repoPath);
  assertBranch(input.branch);
  if (input.base !== undefined) assertBase(input.base);
  const before = await listWorkspaces(port);
  let response: unknown;
  try {
    response = await port.request(
      "worktree.create",
      {
        cwd: input.repoPath,
        branch: input.branch,
        focus: false,
        ...(input.base !== undefined ? { base: input.base } : {}),
      },
      { timeoutMs: CREATE_TIMEOUT_MS, retries: 0 },
    );
  } catch (error) {
    if (error instanceof HerdrError && error.code === "worktree_create_failed")
      throw new WorktreeError("create_failed", error.message);
    throw error;
  }
  const result = record(response);
  const workspaceId = text(record(result.workspace).workspace_id);
  const worktree = record(result.worktree);
  const worktreePath = text(worktree.path);
  const rootPaneId = text(record(result.root_pane).pane_id);
  if (!workspaceId || !worktreePath || !rootPaneId)
    throw new WorktreeError(
      "unexpected_response",
      "unexpected worktree.create response: missing workspace, path or root pane",
    );
  // ISSUE-221：Herdr 在沒有該 repo 主 workspace 時會一併開一個；只有「建立前沒有、建立後多出」的才算 bridge 開的。
  let openedRepoWorkspaceId: string | undefined;
  if (before) {
    const known = new Set(before.map((workspace) => workspace.workspace_id));
    const after = await listWorkspaces(port);
    const opened = (after ?? []).filter(
      (workspace) =>
        typeof workspace.workspace_id === "string" &&
        !known.has(workspace.workspace_id) &&
        workspace.workspace_id !== workspaceId &&
        isRepoMainWorkspace(workspace, input.repoPath),
    );
    if (opened.length === 1) openedRepoWorkspaceId = opened[0]!.workspace_id as string;
  }
  return {
    workspaceId,
    path: worktreePath,
    branch: text(worktree.branch) ?? input.branch,
    rootPaneId,
    tabId: text(record(result.tab).tab_id),
    ...(openedRepoWorkspaceId ? { openedRepoWorkspaceId } : {}),
  };
}

export interface WorktreeEntry {
  path: string;
  branch?: string;
  linked: boolean;
  openWorkspaceId?: string;
}

/** 列出某個 repo 的所有檢出；無副作用（不會開 workspace）。 */
export async function listWorktrees(
  port: WorktreePort,
  repoPath: string,
): Promise<WorktreeEntry[]> {
  assertRepoPath(repoPath);
  const response = record(
    await port.request("worktree.list", { cwd: repoPath }),
  );
  const items = Array.isArray(response.worktrees) ? response.worktrees : [];
  const entries: WorktreeEntry[] = [];
  for (const item of items) {
    const entry = record(item);
    const entryPath = text(entry.path);
    if (!entryPath) continue;
    entries.push({
      path: entryPath,
      branch: text(entry.branch),
      linked: entry.is_linked_worktree === true,
      openWorkspaceId: text(entry.open_workspace_id),
    });
  }
  return entries;
}

export type RemoveResult =
  { ok: true } | { ok: false; reason: "dirty_worktree" };

/**
 * 移除 worktree。**永不強制**：有未提交修改時 Herdr 會拒絕，這裡回報 `dirty_worktree`（保留檢出，
 * 由呼叫端通知使用者）。分支不會被刪除。
 */
export async function removeWorktree(
  port: WorktreePort,
  workspaceId: string,
): Promise<RemoveResult> {
  if (!WORKSPACE_ID.test(workspaceId))
    throw new WorktreeError("invalid", "invalid workspace id");
  let response: unknown;
  try {
    response = await port.request("worktree.remove", {
      workspace_id: workspaceId,
    });
  } catch (error) {
    if (
      error instanceof HerdrError &&
      error.code === "dirty_worktree_requires_force"
    )
      return { ok: false, reason: "dirty_worktree" };
    throw error;
  }
  if (record(response).forced === true)
    throw new WorktreeError(
      "unexpected_response",
      "worktree.remove reported a forced removal; the bridge never forces",
    );
  return { ok: true };
}

/** card cleanup 不經 Herdr 時用的 git 操作（ISSUE-237）。永不加 `--force`、不刪分支。 */
export interface GitWorktreePort {
  /** 只有確定不存在才回 true；權限等其他錯誤照拋。 */
  directoryMissing(target: string): boolean;
  isRegistered(repoPath: string, target: string): Promise<boolean>;
  /** 有未提交或未追蹤的檔案。 */
  isDirty(target: string): Promise<boolean>;
  remove(repoPath: string, target: string): Promise<void>;
  /** 只清掉路徑已不存在的 worktree 登記。 */
  prune(repoPath: string): Promise<void>;
}

const execFileAsync = promisify(execFile);

async function runGit(directory: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", directory, ...args], {
    timeout: CREATE_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/** 解開符號連結後的路徑；路徑已不存在時解開仍存在的上層。 */
function canonicalPath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    return parent === resolved
      ? resolved
      : path.join(canonicalPath(parent), path.basename(resolved));
  }
}

function samePath(a: string, b: string): boolean {
  return canonicalPath(a) === canonicalPath(b);
}

export const gitWorktreePort: GitWorktreePort = {
  directoryMissing,
  async isRegistered(repoPath, target) {
    const out = await runGit(repoPath, ["worktree", "list", "--porcelain"]);
    return out
      .split("\n")
      .some(
        (line) =>
          line.startsWith("worktree ") &&
          samePath(line.slice("worktree ".length), target),
      );
  },
  async isDirty(target) {
    const out = await runGit(target, [
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ]);
    return out.trim() !== "";
  },
  async remove(repoPath, target) {
    // repo 或使用者設了 `status.showUntrackedFiles=no` 時，git 自己的檢查看不到未追蹤檔案、
    // 不加 --force 也會刪掉；這裡固定覆寫（`-c` 會傳給 git 內部的 status）。
    await runGit(repoPath, [
      "-c",
      "status.showUntrackedFiles=all",
      "worktree",
      "remove",
      target,
    ]);
  },
  async prune(repoPath) {
    await runGit(repoPath, ["worktree", "prune"]);
  },
};

export type WorkspaceOwnership = "owned" | "absent" | "other" | "unknown";

/**
 * 這個 workspace id 現在是不是索引記的檢出（Herdr 會重用 id，ISSUE-237）。
 * 任何一個來源指到別的路徑就是 `other`；拿不到足夠資訊是 `unknown`。
 */
export async function workspaceOwnership(
  port: WorktreePort,
  workspaceId: string,
  repoPath: string,
  target: string,
): Promise<WorkspaceOwnership> {
  const found: string[] = [];
  try {
    for (const entry of await listWorktrees(port, repoPath))
      if (entry.openWorkspaceId === workspaceId) found.push(entry.path);
  } catch {
    /* repo 不在或 Herdr 拒絕：只看 workspace.list */
  }
  const listed = await listWorkspaces(port);
  const workspace = listed?.find((item) => item.workspace_id === workspaceId);
  const checkout =
    text(workspace?.worktree?.checkout_path) ?? text(workspace?.cwd);
  if (checkout) found.push(checkout);
  if (found.some((item) => !samePath(item, target))) return "other";
  if (listed && !workspace) return found.length ? "unknown" : "absent";
  return listed && found.length ? "owned" : "unknown";
}

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "nu"]);

async function readLocalProcesses(): Promise<string> {
  const { stdout } = await execFileAsync(
    "/bin/ps",
    ["-Aww", "-o", "pid=,ppid=,tty=,comm="],
    { timeout: 3000, maxBuffer: 4 * 1024 * 1024 },
  );
  return stdout;
}

function shellsHaveNoJobs(output: string, shells: number[]): boolean {
  const processes = new Map<number, { parent: number; tty: string; name: string }>();
  for (const line of output.trim().split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) return false;
    const [, pid, parent, tty, command] = match;
    processes.set(Number(pid), {
      parent: Number(parent),
      tty: tty!,
      name: path.basename(command!).replace(/^-/, ""),
    });
  }
  return shells.every((pid) => {
    const shell = processes.get(pid);
    if (!shell || /^\?+$/.test(shell.tty) || !SHELLS.has(shell.name))
      return false;
    // 背景／暫停的工作不在前景群組；也檢查同 tty 但父程序已變更的工作。
    for (const [otherPid, process] of processes) {
      if (otherPid !== pid && (process.parent === pid || process.tty === shell.tty))
        return false;
    }
    return true;
  });
}

/**
 * 只有每個 pane 都是「沒有 Agent、前景只有 shell 本身，且沒有子程序或同 tty 的其他程序」才關閉 workspace；
 * 讀不到或不確定就保留，回傳仍在的 pane id。
 * pane 檢查要時間，關閉前再核對一次 id 仍屬於 `target`；不是就不關，以 `changed` 回報。
 * Herdr 沒有條件式關閉，複核與 close 之間仍有極小的時間差。
 */
export async function closeIdleWorkspace(
  port: WorktreePort,
  workspaceId: string,
  repoPath: string,
  target: string,
  readProcesses = readLocalProcesses,
): Promise<{
  closed: boolean;
  panes: string[];
  changed?: Exclude<WorkspaceOwnership, "owned">;
}> {
  let panes: string[] = [];
  try {
    const response = record(
      await port.request("pane.list", { workspace_id: workspaceId }),
    );
    const items = (Array.isArray(response.panes) ? response.panes : [])
      .map(record)
      .filter((pane) => pane.workspace_id === workspaceId);
    panes = items.map((pane) => text(pane.pane_id) ?? "?");
    if (!items.length) return { closed: false, panes };
    const shells: number[] = [];
    for (const pane of items) {
      const status = pane.agent_status;
      if (pane.agent || !(status === undefined || status === "unknown"))
        return { closed: false, panes };
      const info = record(
        record(
          await port.request("pane.process_info", { pane_id: pane.pane_id }),
        ).process_info,
      );
      const processes = Array.isArray(info.foreground_processes)
        ? info.foreground_processes.map(record)
        : [];
      const shellPid = info.shell_pid;
      const onlyShell =
        typeof shellPid === "number" &&
        Number.isSafeInteger(shellPid) &&
        shellPid > 0 &&
        processes.length > 0 &&
        processes.every(
          (item) =>
            item.pid === shellPid &&
            SHELLS.has(String(item.name).replace(/^-/, "")),
        );
      if (!onlyShell) return { closed: false, panes };
      shells.push(shellPid);
    }
    if (!shellsHaveNoJobs(await readProcesses(), shells)) return { closed: false, panes };
    const ownership = await workspaceOwnership(
      port,
      workspaceId,
      repoPath,
      target,
    );
    if (ownership !== "owned")
      return { closed: false, panes, changed: ownership };
    await port.request(
      "workspace.close",
      { workspace_id: workspaceId },
      { retries: 0 },
    );
    return { closed: true, panes };
  } catch {
    return { closed: false, panes };
  }
}

function parseVersion(value: unknown): [number, number, number] | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : undefined;
}

export type SupportResult =
  { ok: true; version: string } | { ok: false; reason: string };

/** 啟動前檢查 Herdr 版本；不足、讀不到版本或連不上都回報原因，不丟錯誤。 */
export async function checkWorktreeSupport(
  port: WorktreePort,
): Promise<SupportResult> {
  let reply: unknown;
  try {
    reply = await port.request("ping", {}, { timeoutMs: 1500, retries: 0 });
  } catch (error) {
    return {
      ok: false,
      reason: `cannot reach Herdr: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
  const raw = record(reply).version;
  const have = parseVersion(raw);
  if (!have)
    return {
      ok: false,
      reason: `cannot determine the Herdr version (need ${MIN_HERDR_VERSION} or newer)`,
    };
  const need = parseVersion(MIN_HERDR_VERSION)!;
  for (let i = 0; i < 3; i++) {
    if (have[i] > need[i]) return { ok: true, version: String(raw) };
    if (have[i] < need[i])
      return {
        ok: false,
        reason: `Herdr ${String(raw)} is older than ${MIN_HERDR_VERSION}, which worktree support was tested on`,
      };
  }
  return { ok: true, version: String(raw) };
}
