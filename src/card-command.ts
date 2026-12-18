import { readCardRejection } from "./card-role-rejections.js";
import {
  MAX_REASON_CHARS,
  roleSummary,
  roleEvent,
  recordRoleSafely,
  type RoleIdentity,
} from "./card-events.js";
// `card` 指令（ADR-0002 階段 2）：list、show、import、assign。Discord 與本機 console 共用
// handleCommand 的同一個入口；授權沿用既有的 allowedUserIds（在 handleCommand 之前已檢查）。
// 只有 assign 會啟動 Team 任務，且只接受 ready 的卡片。

import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { disconnectedMachineFromReason } from "./autopick.js";
import { notificationReason } from "./card-notify.js";
import {
  CARD_STATUSES,
  PROJECT_NAME,
  type CardType,
  IMPORT_MAX_FILE_BYTES,
  LEDGER_MAX_FILE_BYTES,
  isCardId,
} from "./card.js";
import type { CardAssignment } from "./card-assignments.js";
import type { StaleWorktree } from "./card-worktrees.js";
import { describeRemoval, recordCleanupOnCard } from "./card-cleanup.js";
import { levelFor, type LoadedPolicy } from "./policy.js";
import { isResumeActive, tryBeginResume, endResume, type ResumeOutcome } from "./card-resume.js";
import type { Card } from "./card.js";
import { sameCardRoles } from "./card-defaults.js";
import { CARD_MODEL } from "./card-role-assignment.js";
import type { CommitOutcome } from "./card-commit.js";
import type { CleanupResult, PreparedWorktree } from "./card-worktree-flow.js";
import type { PrOutcome } from "./card-pr-flow.js";
import type { AttachOutcome } from "./card-attach-pr.js";
import { CONTROL, parseFindings, summarizeFindings } from "./card-findings.js";
import { BranchBehindError } from "./card-merge.js";
import type { MergeOptions, MergeRun } from "./card-merge-wiring.js";
import { checkFixable, type OpenFinding } from "./card-fix.js";
import type { CiWait } from "./card-ci-wait.js";
import { runLoop, type LoopVerdict } from "./card-loop.js";
import type { FixFlowResult } from "./card-fix-flow.js";
import { formatFixReply } from "./card-fix-command.js";
import {
  formatReviewReply,
  nextReviewRound,
  type ReviewRun,
} from "./card-review-command.js";
import {
  buildAssignmentPrompt,
  parseAssignmentPrompt,
  section,
} from "./card-handoff.js";
import { ensureCardsDirectory } from "./card-directory.js";
import { CardStore } from "./card-store.js";
import { redactSecrets } from "./redact.js";
import { redactOutbound } from "./redact-secrets.js";

import { QuotaBlockedError, quotaBlockedReason, type QuotaPlan } from "./quota-gate.js";
import type { QuotaReport } from "./agent-quota.js";
import type { AgentRecord } from "./types.js";

export interface CardQuotaSelection {
  plan: QuotaPlan;
  report: QuotaReport;
  replacementLead?: AgentRecord;
  originalLead?: AgentRecord;
  worktree?: boolean;
}

export function rejectQuotaBlock(store: CardStore, id: string, plan: QuotaPlan, time: string): void {
  if (!plan.blocked) return;
  const reason = quotaBlockedReason(plan.blocked);
  const block = plan.blocked;
  const key = JSON.stringify([block.role, block.original.machine, block.original.agent, block.window.name, block.window.resetsAt]);
  recordRoleSafely(() => store.recordEvent(id, {
    event: "failed", code: "quota_blocked", reason, time,
    eventId: `quota-blocked-${createHash("sha256").update(key).digest("hex").slice(0, 40)}`,
  }));
  throw new QuotaBlockedError(reason.replace("card assign <id>", `card assign ${id}`));
}

export interface CardCommandDeps {
  checkQuota?: (card: Card, options: { ignore: boolean; worktree: boolean }) => Promise<CardQuotaSelection | undefined>;
  validateRoleCard?: (card: Card) => void;
  /** `<stateDirectory>/cards`。 */
  rootDir: string;
  today: () => string;
  source: "console" | "discord";
  allowFindingStatus?: boolean;
  notifyThread?: string;
  attachments: Array<{ url: string; size: number; name?: string | null }>;
  /** 下載 Discord 附件並當成文字讀取，上限由呼叫端指定。 */
  download: (
    item: { url: string; size: number },
    limit: number,
  ) => Promise<string>;
  /** 只有 console 會用：讀本機檔案文字（Discord 使用者不能指定伺服器上的路徑）。 */
  readLocalFile: (path: string) => string;
  /** 事件時間，`YYYY-MM-DDTHH:MM:SSZ`（UTC）。 */
  now: () => string;
  /** 以卡片產生的 prompt 啟動 Team 任務；失敗要丟出錯誤（此時卡片不會被改動）。 */
  startTask: (
    prompt: string,
    options: {
      coding: boolean;
      cardId?: string;
      expectedRoles?: Card["roles"];
      quota?: CardQuotaSelection;
      expectedQuota?: { field: Card["quota"]; mode: Card["mode"] };
    },
  ) => Promise<{
    taskId: string;
    lead: {
      agent: string;
      machine: string;
      model?: string;
      profileId?: string;
    };
  }>;
  /** 哪個任務由哪張卡指派的索引；卡片被刪除後靠它辨認進行中的任務（階段 2c）。 */
  assignments: {
    record(
      input: { taskId: string; cardId: string; type: string },
      at: string,
    ): void;
    forCard(cardId: string): CardAssignment[];
  };
  /** 查任務 journal：當初的 prompt、Lead 與目前狀態；找不到回傳 undefined。 */
  taskInfo: (taskId: string) =>
    | {
        originalPrompt: string;
        lead: {
          agent: string;
          machine: string;
          model?: string;
          profileId?: string;
        };
        state: string;
      }
    | undefined;
  /**
   * `card review`（F5 階段 3d）：對卡片開著的 PR 做一次 review（取 PR 材料、開新 pane、啟動 reviewer、
   * 解析回覆、一定關閉 pane）。前提不符合要丟出說明原因的錯誤；流程本身的失敗以 `result.ok === false` 回傳。
   */
  reviewPullRequest: (
    card: Card,
    options: {
      agent?: string;
      round: number;
      /** `card loop` 推送或同步後的 head；review 的材料必須來自它。 */
      expectedHead?: string;
      onRoleAssigned?: (identity: RoleIdentity) => void;
      recordRoleStrict?: (identity: RoleIdentity) => void | Promise<void>;
    },
  ) => Promise<ReviewRun>;
  /**
   * `card fix`（F5 的 loop 手動版）：把 open 的 findings 交給新開 pane 的新作者修一圈（開新 pane、啟動 Agent、
   * 修正並 commit、一定關閉 pane）。前提不符合要丟出說明原因的錯誤；流程本身的失敗以回傳值表示。
   */
  fixCard: (
    card: Card,
    options: {
      agent?: string;
      round: number;
      findings: OpenFinding[];
      onRoleAssigned?: (identity: RoleIdentity) => void;
      recordRoleStrict?: (identity: RoleIdentity) => void | Promise<void>;
    },
  ) => Promise<FixFlowResult>;
  /**
   * `card merge`（L2，G7）：合併卡片開著的 PR。前提全部成立才會合併（政策 L2、review pass 且 head 一致、CI 全綠、
   * 沒有敏感路徑…）；不成立時丟出列出所有原因的錯誤，什麼都不做。
   */
  mergePullRequest: (
    card: Card,
    options: MergeOptions,
  ) => Promise<MergeRun>;
  /**
   * `card loop --merge`：等這張卡 PR 的 CI 跑完（有逾時；`stopRequested` 為真時回 `cancelled`）。
   * 只有 `success` 才會繼續往 merge。
   */
  waitForCi: (
    card: Card,
    control: { stopRequested: () => boolean },
  ) => Promise<CiWait>;
  readPrHead?: (card: Card) => Promise<string>;
  /** 長時間指令（`card loop`）的進度回報：每一步完成就送一則；失敗不影響指令。沒有提供就不回報。 */
  notify?: (text: string) => Promise<void>;
  /** `card pr`：push 卡片分支並開 PR（或更新已開著的 PR）；不符合前提要丟出說明原因的錯誤。 */
  openPullRequest: (card: Card) => Promise<PrOutcome>;
  /** `card attach-pr`：登記既有 PR（只讀 GitHub）。`busy` 是「卡片有工作在跑」的原因；前提不成立要丟出列出所有原因的錯誤。 */
  attachPullRequest?: (
    card: Card,
    ref: string,
    busy: string[],
  ) => Promise<AttachOutcome>;
  /** `card pr` 讀卡片前，嘗試同步指定卡片的 task 結果。 */
  syncCard?: (
    cardId: string,
  ) => { problems: string[] } | Promise<{ problems: string[] }>;
  /** `card commit`：把通過 review 與驗證的版本 commit 到卡片的分支（不 push）；不符合前提要丟出說明原因的錯誤。 */
  commitVerified?: (card: Card) => Promise<CommitOutcome>;
  /**
   * `card resume <id>`（REQ-20261216）：條件不符丟出說明原因的錯誤，什麼都不改；成功回傳新 task 的摘要，
   * 後續 commit／PR／loop 由接線層在背景接著走。沒提供就不支援這個指令。
   */
  onResumeMachineDisconnected?: (cardId: string, machine: string) => boolean;
  resumeCard?: (input: { cardId: string }) => Promise<ResumeOutcome>;
  /** 專案政策（唯讀）：`<config dir>/policy.yml` 的載入結果。 */
  policy: () => LoadedPolicy;
  /** `card assign --worktree`：建立 worktree、啟動同種 Agent、切換路由；失敗要丟出說明原因的錯誤。 */
  prepareWorktree: (card: Card, quota?: CardQuotaSelection) => Promise<PreparedWorktree>;
  /** `card cleanup`：移除卡片的 worktree（永不強制）；髒檢出回報保留。 */
  cleanupWorktree: (cardId: string) => Promise<CleanupResult>;
  /** `card cleanup --stale`：整理目錄已不存在的索引項目（只改索引）。 */
  staleWorktrees?: {
    list(viewer: string): { stale: StaleWorktree[]; unknown: StaleWorktree[] };
    confirm(viewer: string, at: string): StaleWorktree[];
  };
}

const USAGE =
  "usage: card list [status] | card show <id> | card import [--slug <名稱>] [<本機路徑，僅 console>]（Discord 請附上 .md 檔） | card assign <id> [--coding] [--worktree] | card resume <id>（接續 bridge 重啟中斷的卡片任務） | card commit <id> | card cleanup <id> | card cleanup --stale [--confirm] | card policy [專案] | card pr <id> | card attach-pr <id> <PR 編號或網址> | card review <id> [--agent <種類>] | card finding <id> <F 編號> fixed|dismissed [理由] | card fix <id> [--agent <種類>] | card loop <id> [--agent <種類>] [--fix-agent <種類>] [--merge] | card loop stop <id> | card merge <id> [--method squash|merge|rebase] | card recreate <id>（從任務紀錄重建被刪除的卡片）";
const MAX_LIST_LINES = 30;
const MAX_LIST_ERRORS = 5;
const TITLE_CHARS = 50;
const BODY_CHARS = 1200;
const DECISION_CHARS = 1000;
/** `card show` 最多列出幾筆 open 的 finding。 */
const FINDINGS_SHOWN = 10;
const RECENT_LOG = 5;

// 同一輪 card fix 失敗後可重試、新 pane 可能再次跳過更新；事件 ID 必須含 pane 與時間，否則會被帳本去重吞掉。
export function updateSkipEventId(
  kind: "review" | "fix",
  round: number,
  paneId: string,
  time: string,
): string {
  const pane = paneId.replace(/[^A-Za-z0-9_-]/g, "-");
  return `update-skip-${kind}-r${round}-${pane}-${time.replace(/\D/g, "").slice(-9)}`.slice(
    0,
    64,
  );
}

function shorten(value: string, limit: number): string {
  const chars = Array.from(value);
  return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : value;
}

function openDirectory(deps: CardCommandDeps): CardStore | undefined {
  const check = ensureCardsDirectory(deps.rootDir, { create: false });
  if (!check.ok) throw new Error(check.error);
  if (!check.exists) return undefined;
  return new CardStore(deps.rootDir, { maxFileBytes: LEDGER_MAX_FILE_BYTES });
}

function listCards(args: string[], deps: CardCommandDeps): string {
  const status = args[0];
  if (status !== undefined && !CARD_STATUSES.includes(status))
    throw new Error(
      `unknown status "${status}"; usage: card list [${CARD_STATUSES.join("|")}]`,
    );
  const store = openDirectory(deps);
  if (!store) return "目前沒有卡片。用 `card import` 匯入一張。";
  const { cards, errors } = store.list();
  const shown = status
    ? cards.filter((entry) => entry.card.status === status)
    : cards;

  const lines: string[] = [];
  if (shown.length === 0)
    lines.push(
      status
        ? `沒有狀態為 ${status} 的卡片。`
        : "目前沒有卡片。用 `card import` 匯入一張。",
    );
  else {
    lines.push(
      `卡片（${status ? `狀態 ${status}，` : ""}共 ${shown.length} 張）`,
    );
    for (const { card } of shown.slice(0, MAX_LIST_LINES))
      lines.push(
        `- ${card.id} · ${card.status} · ${card.type} · ${shorten(card.title, TITLE_CHARS)}`,
      );
    if (shown.length > MAX_LIST_LINES)
      lines.push(
        `…還有 ${shown.length - MAX_LIST_LINES} 張，可加上狀態篩選，例如 \`card list ready\`。`,
      );
  }
  if (errors.length) {
    lines.push("", `不合格的檔案（${errors.length}）：`);
    for (const { file, error } of errors.slice(0, MAX_LIST_ERRORS))
      lines.push(`- ${file}：${error}`);
    if (errors.length > MAX_LIST_ERRORS)
      lines.push(`（另有 ${errors.length - MAX_LIST_ERRORS} 個）`);
  }
  return lines.join("\n");
}

/** 移除「## <name>」到下一個「## 」之前的整段（含標題）。 */
function withoutSection(body: string, name: string): string {
  const heading = new RegExp(`^##[ \\t]+${name}[ \\t]*$`);
  const kept: string[] = [];
  let skipping = false;
  for (const line of body.split("\n")) {
    if (heading.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && /^##[ \t]/.test(line)) skipping = false;
    if (!skipping) kept.push(line);
  }
  return kept.join("\n");
}

function showCard(args: string[], deps: CardCommandDeps): string {
  const id = args[0];
  if (!id) throw new Error("usage: card show <id>");
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read) throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) {
    if (read.code === "not_found") throw new Error(`找不到卡片 ${id}`);
    const diagnostic = readCardRejection(deps.rootDir, id);
    throw new Error(
      `${read.error}${diagnostic ? `\n拒絕診斷：${diagnostic.reason}；通知=${diagnostic.delivery}；嘗試=${diagnostic.attempts}` : ""}`,
    );
  }
  const { card } = read;

  const lines = [
    `${card.id} · ${card.type} · ${card.status}（版本 ${card.version}）`,
    card.title,
    `建立 ${card.created} · 更新 ${card.updated}`,
  ];
  if (card.projects?.length) lines.push(`專案：${card.projects.join("、")}`);
  if (card.source) lines.push(`來源：${card.source}`);
  // worktree 的狀況（作用中／已清理／保留）由 bridge 寫在 `## 異動專案`，內容很長時不會被截掉。
  const projectSection = section(card.body, "異動專案") ?? "";
  for (const match of projectSection.matchAll(/^- worktree 狀態：(.+)$/gm))
    lines.push(`worktree 狀態：${match[1]}`);

  // 只顯示人寫的部分；流程紀錄另外列出最新的幾筆。`## 決議` 是人或 Agent 自己寫的自由文字，
  // bridge 不會改寫它，在下面單獨顯示。
  const logStart = card.body.search(/^## 流程紀錄[ \t]*$/m);
  // 先遮蔽再截斷：截斷會留下 token 的殘段，事後規則辨識不出來。
  const human = redactOutbound(
    redactSecrets(
      withoutSection(
        withoutSection(
          logStart < 0 ? card.body : card.body.slice(0, logStart),
          "決議",
        ),
        "Review 發現",
      ).trim(),
    ),
    "card-command",
  );
  const humanChars = Array.from(human);
  lines.push("", "── 內容 ──");
  lines.push(
    humanChars.length > BODY_CHARS
      ? `${humanChars.slice(0, BODY_CHARS).join("")}\n…（已截斷，共 ${humanChars.length} 字）`
      : human,
  );

  const rawDecisions = section(card.body, "決議");
  const decisions = rawDecisions
    ? redactOutbound(redactSecrets(rawDecisions), "card-command")
    : rawDecisions;
  if (decisions) {
    const chars = Array.from(decisions);
    lines.push("", "── 決議 ──");
    lines.push(
      chars.length > DECISION_CHARS
        ? `${chars.slice(0, DECISION_CHARS).join("")}\n…（已截斷，共 ${chars.length} 字；完整內容請開卡片檔）`
        : decisions,
    );
  }

  // F8：reviewer 的 findings 由 bridge 寫在 `## Review 發現`，這裡只列各狀態的數量與尚未處理的幾筆。
  const findings = summarizeFindings(card.body, FINDINGS_SHOWN);
  if (findings.total > 0) {
    const { counts } = findings;
    lines.push(
      "",
      `── Review 發現（共 ${findings.total} 筆：open ${counts.open}、fixed ${counts.fixed}、resolved ${counts.resolved}、dismissed ${counts.dismissed}）──`,
    );
    for (const item of findings.open) {
      const where =
        item.lineStart === undefined
          ? item.path
          : item.lineEnd === undefined
            ? `${item.path}:${item.lineStart}`
            : `${item.path}:${item.lineStart}-${item.lineEnd}`;
      lines.push(
        `- ${item.id} · ${item.severity} · ${where} · ${item.summary}（第 ${item.round} 輪）`,
      );
    }
    if (counts.open > findings.open.length)
      lines.push(
        `…還有 ${counts.open - findings.open.length} 筆 open，完整內容請開卡片檔`,
      );
  }

  const log = store.readLog(id);
  lines.push(
    "",
    `角色紀錄：${log.ok ? roleSummary(log.entries) : "沒有角色紀錄"}`,
  );
  lines.push("", `── 最近紀錄（最多 ${RECENT_LOG} 筆）──`);
  if (!log.ok) lines.push(`（紀錄讀取失敗：${log.error}）`);
  else if (log.entries.length === 0) lines.push("（尚無紀錄）");
  else
    for (const entry of log.entries.slice(-RECENT_LOG))
      lines.push(`- ${entry.time} · ${entry.event} · ${entry.text}`);
  return lines.join("\n");
}

/** console 用：讀本機 .md 卡片文字。拒絕符號連結、非一般檔案、超過匯入上限與非 UTF-8。 */
export function readLocalCardFile(file: string): string {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw new Error(`${file} is a symbolic link`);
  if (!stat.isFile()) throw new Error(`${file} is not a regular file`);
  if (stat.size > IMPORT_MAX_FILE_BYTES)
    throw new Error(`${file} is larger than 512 KiB`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      fs.readFileSync(file),
    );
  } catch {
    throw new Error(`${file} is not valid UTF-8`);
  }
}

// 同一個程序內正在指派的卡片：startTask 之後、卡片狀態更新之前有 await，
// 沒有這個保護時同時兩次 assign 都會看到 ready 而各啟動一個任務。
const assigning = new Set<string>();

async function resumeCardCommand(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  if (args.length !== 1 || args[0]!.startsWith("--"))
    throw new Error("usage: card resume <id>");
  const id = args[0]!;
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  if (!deps.resumeCard) throw new Error("這個環境不支援 card resume");
  if (isResumeActive(id) || assigning.has(id) || reviewing.has(id) || !tryBeginResume(id))
    throw new Error(`卡片 ${id} 正在指派、接續、review、修正、loop 或 merge 中`);
  assigning.add(id);
  reviewing.add(id);
  try {
    try {
      const outcome = await deps.resumeCard({ cardId: id });
      const lines = [
        `已接續 ${id}：新 task ${outcome.taskId}（${outcome.lead.agent}，${outcome.lead.machine}），沿用 worktree ${outcome.worktreePath}（未提交的修改保留）。`,
        `舊 task ${outcome.previousTaskId} ${outcome.cancelledPrevious ? "已取消" : "先前已取消"}；Lead：${outcome.leadMode === "reused" ? "沿用原本的 pane" : "在原 worktree 重新啟動"}。task 完成後依專案政策（${outcome.level}）自動走到：${outcome.level === "L0" ? "commit" : outcome.level === "L1" ? "commit → PR" : "commit → PR → loop --merge"}。`,
      ];
      if (outcome.warnings.length)
        lines.push(`⚠️ 任務已啟動，但卡片更新失敗：${outcome.warnings.join("；")}。請不要重複接續；用 \`team status ${outcome.taskId}\` 查看任務。`);
      return lines.join("\n");
    } finally {
      reviewing.delete(id);
      assigning.delete(id);
      endResume(id);
    }
  } catch (error) {
    const machine = disconnectedMachineFromReason(error);
    if (error instanceof Error && machine && deps.onResumeMachineDisconnected?.(id, machine))
      throw new Error(`${error.message}\nmachine 連回來後會自動接續`, { cause: error });
    throw error;
  }
}

/** 從 Discord thread 下的卡片記下通知對象；記錄失敗只寫 console，不影響流程。 */
function rememberThread(
  store: CardStore,
  id: string,
  deps: CardCommandDeps,
): void {
  if (deps.source !== "discord" || !deps.notifyThread) return;
  try {
    const read = store.read(id);
    if (!read.ok) return;
    const updated = store.update(id, read.hash, (c) => ({
      ...c,
      notify: `discord:${deps.notifyThread}`,
    }));
    if (updated.ok) return;
  } catch {
    /* diagnostic below */
  }
  console.error(`卡片 ${id} 通知來源記錄失敗`);
}

/** 把「merge 被擋下」「loop 停止」寫進卡片流程紀錄，之後由 card-notify 通知；寫入失敗不影響流程。 */
function flowNotice(
  id: string,
  event: "merge_blocked" | "loop_stopped",
  reason: string,
  deps: CardCommandDeps,
): void {
  try {
    const entry = {
      time: deps.now(),
      event,
      eventId: `${event}-${randomUUID()}`,
      text: reason,
    };
    const store = new CardStore(deps.rootDir, {
      maxFileBytes: LEDGER_MAX_FILE_BYTES,
    });
    if (store.appendLog(id, [{ ...entry, text: notificationReason(entry) }]).ok)
      return;
  } catch {
    /* diagnostic below */
  }
  console.error(`卡片 ${id} 流程通知紀錄失敗`);
}

async function assignCard(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  const coding = args.includes("--coding");
  const useWorktree = args.includes("--worktree");
  const ignoreQuota = args.includes("--ignore-quota");
  const rest = args.filter((arg) => arg !== "--coding" && arg !== "--worktree" && arg !== "--ignore-quota");
  if (rest.length !== 1 || rest[0].startsWith("--"))
    throw new Error("usage: card assign <id> [--coding] [--worktree] [--ignore-quota]");
  const id = rest[0];
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  if (assigning.has(id)) throw new Error(`卡片 ${id} 正在指派中`);
  assigning.add(id);
  try {
    const store = openDirectory(deps);
    const read = store?.read(id);
    if (!store || !read || (!read.ok && read.code === "not_found"))
      throw new Error(`找不到卡片 ${id}`);
    if (!read.ok) throw new Error(read.error);
    const { card } = read;
    if (card.status !== "ready")
      throw new Error(
        `卡片 ${id} 的狀態是 ${card.status}；只有 ready 的卡片可以指派${card.status === "in_progress" ? "（已在進行中）" : ""}`,
      );
    if (card.roles) {
      if (!coding) throw new Error("卡片角色指定需要 --coding");
      if (!deps.validateRoleCard) throw new Error("卡片角色驗證介面不存在");
      deps.validateRoleCard(card);
    } else if (coding && card.mode !== "readonly") {
      deps.validateRoleCard?.(card);
    }
    rememberThread(store, id, deps);
    const built = buildAssignmentPrompt(card);
    if (!built.ok) throw new Error(built.error);

    const quota = coding
      ? await deps.checkQuota?.(card, { ignore: ignoreQuota || card.quota === "ignore", worktree: useWorktree })
      : undefined;
    if (quota) {
      const fresh = store.read(id);
      if (!fresh.ok || fresh.card.status !== "ready" || fresh.card.mode !== card.mode ||
          fresh.card.quota !== card.quota ||
          !sameCardRoles(fresh.card.roles, card.roles))
        throw new Error("卡片狀態或角色宣告在額度檢查後改變，未開始");
      rejectQuotaBlock(store, id, quota.plan, deps.now());
    }

    // worktree 先於任務：失敗時卡片完全不動；成功後即使任務沒啟動，worktree 也已記在索引與卡片上。
    let prepared: PreparedWorktree | undefined;
    const worktreeWarnings: string[] = [];
    if (useWorktree) {
      prepared = await (quota ? deps.prepareWorktree(card, quota) : deps.prepareWorktree(card));
      recordWorktreeOnCard(store, id, prepared, deps, worktreeWarnings);
      // Agent 還沒準備好（例如 Claude Code 在等你確認「信任這個資料夾」）：不替你確認，也不啟動任務。
      if (!prepared.agentReady)
        return [
          `已建立 worktree ${prepared.path}（分支 ${prepared.branch}，workspace ${prepared.workspaceId}），並在新 workspace 啟動了 ${prepared.agent.agent ?? "Agent"}，但它目前的狀態是 ${prepared.agent.agent_status}（常見原因：Claude Code 在等你確認信任這個資料夾；pane ${prepared.agent.pane_id}）。`,
          `任務沒有啟動，卡片仍是 ready。這個 thread 的路由已切到新 workspace；請到該 pane 處理後，再下 \`card assign ${id}\`（不帶 --worktree），或用 \`card cleanup ${id}\` 清掉。`,
          ...worktreeWarnings.map((warning) => `⚠️ ${warning}`),
        ].join("\n");
    }

    let task: Awaited<ReturnType<CardCommandDeps["startTask"]>>;
    try {
      task = await deps.startTask(built.prompt, {
        coding,
        cardId: id,
        ...(card.roles ? { expectedRoles: structuredClone(card.roles) } : {}),
        ...(quota ? { quota, expectedQuota: { field: card.quota, mode: card.mode } } : {}),
      });
    } catch (error) {
      if (!prepared) throw error;
      throw new Error(
        `worktree 已建立（workspace ${prepared.workspaceId}，${prepared.path}）但任務沒有啟動：${error instanceof Error ? error.message : "unknown error"}。卡片仍是 ready；這個 thread 的路由已切到新 workspace，可直接再下 \`card assign ${id}\`（不帶 --worktree）重試，或用 \`card cleanup ${id}\` 清掉 worktree`,
      );
    }
    const assignedAt = deps.now();
    recordRoleSafely(() =>
      store.recordEvent(
        id,
        roleEvent(
          { role: "lead", ...task.lead, taskId: task.taskId },
          assignedAt,
        ),
      ),
    );

    // 任務已經啟動：之後的卡片更新失敗只警告，不丟錯誤，否則使用者會以為沒指派而重複指派。
    const today = deps.now().slice(0, 10);
    const warnings: string[] = [...worktreeWarnings];
    const quotaNotices: string[] = [];
    for (const action of quota?.plan.actions ?? []) {
      const { event, role, original, window } = action;
      const entry = {
        event, role, machine: original.machine, agent: original.agent,
        window: window.windowMinutes === 300 ? "5h" : "weekly",
        remainingPercent: window.remainingPercent,
        time: assignedAt,
        eventId: `quota-${createHash("sha256").update(`${task.taskId}:${event}:${role}:${original.machine}:${original.agent}`).digest("hex").slice(0, 40)}`,
        ...(original.model && CARD_MODEL.test(original.model) ? { model: original.model } : {}),
        ...(event === "quota_swap" ? {
          replacementMachine: action.replacement.machine,
          replacementAgent: action.replacement.agent,
          replacementModel: action.replacement.model,
          replacementRemainingPercent: action.remaining,
        } : {}),
      };
      let recorded = false;
      recordRoleSafely(() => {
        const result = store.recordEvent(id, entry);
        recorded = result.ok;
        return result;
      });
      if (!recorded) warnings.push(`額度紀錄 ${event}（${role}）寫入失敗`);
      if (event === "quota_swap")
        quotaNotices.push(
          `額度低於門檻，改派 ${role}：${original.machine}/${original.agent} ${entry.window} 剩 ${entry.remainingPercent}% → ${action.replacement.machine}/${action.replacement.agent}（最低剩 ${action.remaining}%）`,
        );
    }
    const note = (what: string, error: string): void => {
      warnings.push(`${what}：${error}`);
    };
    try {
      deps.assignments.record(
        { taskId: task.taskId, cardId: id, type: card.type },
        assignedAt,
      );
    } catch (error) {
      note(
        "刪除偵測",
        `${error instanceof Error ? error.message : "unknown error"}（卡片若被刪除，bridge 不會主動通知）`,
      );
    }
    const status = store.setStatus(id, "in_progress", today);
    if (!status.ok) note("狀態", status.error);
    const recorded = store.recordTask(id, task.taskId, today);
    if (!recorded.ok) note("tasks", recorded.error);
    const events = [
      {
        event: "assigned" as const,
        machine: task.lead.machine,
        agent: task.lead.agent,
        eventId: `${task.taskId}-assigned`,
      },
      {
        event: "started" as const,
        taskId: task.taskId,
        eventId: `${task.taskId}-started`,
      },
    ];
    for (const event of events) {
      const result = store.recordEvent(id, { ...event, time: deps.now() });
      if (!result.ok) note(`紀錄 ${event.event}`, result.error);
    }

    const lines = [
      `已指派 ${id} 給 ${task.lead.agent}（${task.lead.machine}），task ${task.taskId}${coding ? "（--coding）" : ""}`,
    ];
    lines.push(...quotaNotices);
    if (prepared)
      lines.push(
        `worktree：${prepared.path}（分支 ${prepared.branch}，workspace ${prepared.workspaceId}）；這個 thread 的路由已切到該 workspace，Agent 在那裡工作。`,
      );
    if (warnings.length)
      lines.push(
        `⚠️ 任務已啟動，但卡片更新失敗：${warnings.join("；")}。請不要重複指派；用 \`team status ${task.taskId}\` 查看任務。`,
      );
    else lines.push("卡片已設為 in_progress。");
    return lines.join("\n");
  } finally {
    assigning.delete(id);
  }
}

/** 把 worktree 記到卡片：`## 異動專案` 與 `worktree_created` 事件。失敗只警告（worktree 已經存在）。 */
function recordWorktreeOnCard(
  store: CardStore,
  id: string,
  prepared: PreparedWorktree,
  deps: CardCommandDeps,
  warnings: string[],
): void {
  const today = deps.now().slice(0, 10);
  const project = store.recordProject(
    id,
    {
      machine: "local",
      repoPath: prepared.repoPath,
      branch: prepared.branch,
      worktreePath: prepared.path,
      worktreeState: "active",
      ...(prepared.baseSha ? { baseSha: prepared.baseSha } : {}),
    },
    today,
  );
  if (!project.ok) warnings.push(`異動專案：${project.error}`);
  if (!prepared.baseSha) return;
  const logged = store.recordEvent(id, {
    event: "worktree_created",
    machine: "local",
    path: prepared.path,
    branch: prepared.branch,
    baseSha: prepared.baseSha,
    time: deps.now(),
    eventId: `${prepared.workspaceId}-worktree-created`,
  });
  if (!logged.ok) warnings.push(`紀錄 worktree_created：${logged.error}`);
}

/** `card pr <id>`：把卡片的分支 push 並開 PR，記錄到卡片（追蹤清單 F3，L1）。 */
/**
 * `card commit <id>`：`--coding` 任務通過 review 與驗證後，bridge 替卡片的分支做一次 commit（不 push），
 * 這樣 `card pr` 才有東西可以推。前提與檢查見 `src/card-commit.ts`。
 */
async function commitCard(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  if (args.length !== 1) throw new Error("usage: card commit <id>");
  const id = args[0];
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  if (!deps.commitVerified) throw new Error("card commit 目前無法使用");
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);
  const outcome = await deps.commitVerified(read.card);
  const lines = [
    `已 commit 到分支 ${outcome.branch}（${outcome.sha.slice(0, 12)}）：${outcome.files.join("、")}`,
    `這是 task ${outcome.taskId} 通過 review 與驗證的版本（指紋 ${outcome.fingerprint.slice(0, 12)}）；沒有 push。下一步：card pr ${id}`,
  ];
  if (outcome.preexistingFiles?.length)
    lines.splice(
      1,
      0,
      `其中 ${outcome.preexistingFiles.length} 個是這個 task 開始前就有的未提交修改（前一個 task 留下的，也在 review 與驗證的工作樹裡）：${outcome.preexistingFiles.join("、")}`,
    );
  const logged = store.recordEvent(id, {
    event: "committed",
    taskId: outcome.taskId,
    branch: outcome.branch,
    headSha: outcome.sha,
    time: deps.now(),
    eventId: `commit-${outcome.sha.slice(0, 12)}`,
  });
  if (!logged.ok)
    lines.push(`⚠️ 卡片更新失敗：紀錄 committed：${logged.error}`);
  return lines.join("\n");
}

async function pullRequestForCard(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  if (args.length !== 1) throw new Error("usage: card pr <id>");
  const id = args[0];
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  try {
    await deps.syncCard?.(id);
  } catch {
    // 同步是盡力而為；仍由既有卡片讀取與 done 守門回報拒絕原因。
  }
  return (await pushStep(id, deps)).text;
}

/** `card attach-pr <id> <PR 編號或完整網址>`（ISSUE-123）：把人工接手開的既有 PR 登記回卡片；只讀 GitHub，不改卡片狀態。 */
async function attachPullRequestToCard(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  if (args.length !== 2)
    throw new Error("usage: card attach-pr <id> <PR 編號或完整 PR 網址>");
  const [id, ref] = args;
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  if (!deps.attachPullRequest) throw new Error("card attach-pr 目前無法使用");
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);

  const busy: string[] = [];
  const known = deps.assignments.forCard(id);
  const latest = known[known.length - 1];
  const info = latest ? deps.taskInfo(latest.taskId) : undefined;
  if (latest && info && !CLEANUP_READY_STATES.has(info.state))
    busy.push(`任務 ${latest.taskId}（${info.state}）還在跑`);
  if (reviewing.has(id))
    busy.push(`卡片 ${id} 正在 review、修正、loop 或 merge 中`);
  if (busy.length === 0) reviewing.add(id);
  let outcome: AttachOutcome;
  try {
    outcome = await deps.attachPullRequest(read.card, ref, busy);
  } finally {
    if (busy.length === 0) reviewing.delete(id);
  }

  // 登記已完成：之後的卡片更新失敗只警告，不丟錯誤。
  const warnings: string[] = [];
  if (outcome.created) {
    const project = store.recordProject(
      id,
      {
        machine: "local",
        repoPath: outcome.repoPath,
        branch: outcome.branch,
        prUrl: outcome.url,
        headSha: outcome.headSha,
      },
      deps.now().slice(0, 10),
    );
    if (!project.ok) warnings.push(`異動專案：${project.error}`);
    const logged = store.recordEvent(id, {
      event: "pr_opened",
      url: outcome.url,
      number: outcome.number,
      headSha: outcome.headSha,
      time: deps.now(),
      eventId: `pr-${outcome.number}-opened`,
    });
    if (!logged.ok) warnings.push(`紀錄 pr_opened：${logged.error}`);
  }
  const lines = outcome.created
    ? [
        `已把 PR #${outcome.number} 登記到 ${id}：${outcome.url}`,
        `head ${outcome.headSha.slice(0, 12)}，目標分支 ${outcome.base}；卡片狀態沒有改變（仍是 ${read.card.status}）。`,
        "bridge 會每分鐘檢查 CI 與 merge；可用 card review、card merge、card loop，card merge 的條件完全不變。",
      ]
    : [
        `PR #${outcome.number} 已登記在 ${id}：${outcome.url}`,
        "沒有重複寫入。",
      ];
  for (const warning of warnings) lines.push(`⚠️ 卡片更新失敗：${warning}`);
  return lines.join("\n");
}

/** push 並開 PR（或把新 commit 推到既有的 PR）：`card pr` 與 `card loop` 共用。 */
async function pushStep(
  id: string,
  deps: CardCommandDeps,
): Promise<{ text: string; outcome: PrOutcome }> {
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);

  const outcome = await deps.openPullRequest(read.card);

  // PR 已經存在於 GitHub：之後的卡片更新失敗只警告，不丟錯誤，否則使用者會以為沒開成。
  const warnings: string[] = [];
  const project = store.recordProject(
    id,
    {
      machine: "local",
      repoPath: outcome.repoPath,
      branch: outcome.branch,
      prUrl: outcome.url,
      headSha: outcome.headSha,
    },
    deps.now().slice(0, 10),
  );
  if (!project.ok) warnings.push(`異動專案：${project.error}`);
  if (outcome.created) {
    const logged = store.recordEvent(id, {
      event: "pr_opened",
      url: outcome.url,
      number: outcome.number,
      headSha: outcome.headSha,
      time: deps.now(),
      eventId: `pr-${outcome.number}-opened`,
    });
    if (!logged.ok) warnings.push(`紀錄 pr_opened：${logged.error}`);
  }
  const lines = outcome.created
    ? [
        `已開 PR #${outcome.number}：${outcome.url}`,
        `分支 ${outcome.branch} 已 push（head ${outcome.headSha.slice(0, 12)}），目標分支 ${outcome.base}。`,
        "bridge 會每分鐘檢查 CI，完成時在原 thread 通知；review 與 merge 由你決定。",
      ]
    : [
        `這個分支已有 PR #${outcome.number}：${outcome.url}`,
        `已把新的 commit push 上去（head ${outcome.headSha.slice(0, 12)}），沒有另外開新的 PR。`,
      ];
  // F6：敏感路徑。現在還沒有自動 merge，這只是提醒；將來 L2 遇到這類 PR 一律退回人工。
  if (outcome.sensitivePaths === null)
    lines.push(
      "⚠️ 無法確認這個 PR 動到哪些檔案；將來 L2 自動 merge 時會把它當作動到敏感路徑，一律由人 merge。",
    );
  else if (outcome.sensitivePaths.length > 0)
    lines.push(
      `⚠️ 這個 PR 動到敏感路徑：${outcome.sensitivePaths.join("、")}。目前 merge 本來就由你決定；將來即使政策是 L2，這類 PR 也一律由人 merge，請特別審查。`,
    );
  for (const warning of warnings) lines.push(`⚠️ 卡片更新失敗：${warning}`);
  return { text: lines.join("\n"), outcome };
}

/** 同一張卡同時只能有一個 review 在跑（reviewer 會開新 pane，重複執行會開出多個）。 */
const reviewing = new Set<string>();

function parseReviewArgs(args: string[]): { id: string; agent?: string } {
  const usage = "usage: card review <id> [--agent <種類>]";
  const [id, ...flags] = args;
  if (!id) throw new Error(usage);
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  let agent: string | undefined;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] !== "--agent" || agent !== undefined) throw new Error(usage);
    agent = flags[++i];
    if (agent === undefined || agent.startsWith("-")) throw new Error(usage);
  }
  return { id, ...(agent !== undefined ? { agent } : {}) };
}

/**
 * `card review <id> [--agent <種類>]`（F5 階段 3d）：對卡片開著的 PR 做一次獨立 review。reviewer 是新開的
 * pane 與新 Agent，用完由流程關閉。結果寫進卡片的 `## Review 發現` 與一筆 `review_verdict` 流程紀錄；
 * 還沒開始就失敗的（前提不符、Agent 啟動失敗…）不動卡片。review 已經發生，之後的卡片寫入失敗只警告、不丟錯誤。
 */
async function reviewCard(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  const { id, agent } = parseReviewArgs(args);
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);
  if (reviewing.has(id)) throw new Error(`卡片 ${id} 正在 review 或修正中`);
  reviewing.add(id);
  try {
    return (await reviewStep(id, agent, deps)).text;
  } finally {
    reviewing.delete(id);
  }
}

/** 一次 review（不含「同一張卡一次只一個」的保護，由呼叫端負責）：`card review` 與 `card loop` 共用。 */
async function reviewStep(
  id: string,
  agent: string | undefined,
  deps: CardCommandDeps,
  expectedHead?: string,
): Promise<{ text: string; verdict: LoopVerdict }> {
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);
  {
    const round = nextReviewRound(read.card.body);
    const run = await deps.reviewPullRequest(read.card, {
      ...(agent !== undefined ? { agent } : {}),
      round,
      ...(expectedHead !== undefined ? { expectedHead } : {}),
      recordRoleStrict: (identity: RoleIdentity) => {
        const written = store.recordEvent(id, roleEvent(identity, deps.now()));
        if (!written.ok)
          throw new Error(`卡片角色紀錄失敗，未派工：${written.error}`);
      },
      onRoleAssigned: (identity) =>
        recordRoleSafely(() =>
          store.recordEvent(id, roleEvent(identity, deps.now())),
        ),
    });
    if (!run.result.ok)
      throw new Error(
        `${formatReviewReply(id, run, undefined)}${run.result.closeNote ? `（${run.result.closeNote}）` : ""}`,
      );

    const warnings: string[] = [];
    const today = deps.now().slice(0, 10);
    const recorded = store.recordFindings(id, run.result.batch, today);
    if (!recorded.ok) warnings.push(`Review 發現：${recorded.error}`);
    const skip = run.result.updateSkip;
    if (skip) {
      const skipLogged = store.recordEvent(id, {
        event: "update_prompt_skipped",
        cli: skip.kind,
        paneId: skip.paneId,
        key: skip.key,
        time: deps.now(),
        eventId: updateSkipEventId("review", round, skip.paneId, deps.now()),
      });
      if (!skipLogged.ok)
        warnings.push(`紀錄 update_prompt_skipped：${skipLogged.error}`);
    }
    const logged = store.recordEvent(id, {
      event: "review_verdict",
      role: "reviewer",
      verdict: run.result.batch.verdict,
      round: run.result.batch.round,
      time: deps.now(),
      eventId: `review-${run.pr.number}-r${run.result.batch.round}-${run.pr.headSha.slice(0, 12)}`,
    });
    if (!logged.ok) warnings.push(`紀錄 review_verdict：${logged.error}`);
    // 通過時，先前作者標為 fixed 的 finding 就算確認了：標為 resolved（`card fix` 的 loop 才有意義）。
    const resolved: string[] = [];
    if (recorded.ok && run.result.batch.verdict === "pass") {
      const latest = store.read(id);
      if (latest.ok)
        for (const batch of parseFindings(latest.card.body))
          for (const item of batch.findings)
            if (item.status === "fixed") {
              const moved = store.setFindingStatus(
                id,
                item.id,
                "resolved",
                today,
              );
              if (moved.ok) resolved.push(item.id);
              else warnings.push(`${item.id} 標為 resolved：${moved.error}`);
            }
    }
    const text = formatReviewReply(
      id,
      run,
      recorded.ok
        ? { ids: recorded.ids, omitted: recorded.omitted }
        : undefined,
    );
    return {
      text: [
        text,
        ...(resolved.length > 0
          ? [
              `先前標為 fixed 的 finding 已確認：已標為 resolved：${resolved.join("、")}`,
            ]
          : []),
        ...warnings.map((warning) => `⚠️ 卡片更新失敗：${warning}`),
      ].join("\n"),
      verdict: run.result.batch.verdict,
    };
  }
}

/**
 * `card fix <id> [--agent <種類>]`（F5 的 loop 手動版）：把 open 的 findings 交給新開 pane 的新作者修一圈。
 * 種類預設沿用最後一個作者的種類。修正成功時：被修好的 finding 標為 `fixed`、記一筆 `fix_applied`；
 * **不 push**——要由人下 `card pr` 把新 commit 推到既有的 PR，再 `card review` 審下一輪。
 * 失敗的一圈與沒開始的修正都不改卡片。總上限 3 次 review（`MAX_LOOP_ROUNDS`），到了就退回人工。
 */
async function fixCardCommand(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  const usage = "usage: card fix <id> [--agent <種類>]";
  const [id, ...flags] = args;
  if (!id) throw new Error(usage);
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  let agent: string | undefined;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] !== "--agent" || agent !== undefined) throw new Error(usage);
    agent = flags[++i];
    if (agent === undefined || agent.startsWith("-")) throw new Error(usage);
  }
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);
  const check = checkFixable(read.card.body);
  if (!check.ok) throw new Error(check.error);
  if (reviewing.has(id)) throw new Error(`卡片 ${id} 正在 review 或修正中`);
  reviewing.add(id);
  try {
    return (await fixStep(id, agent, deps)).text;
  } finally {
    reviewing.delete(id);
  }
}

/** 一圈修正（不含「同一張卡一次只一個」的保護，由呼叫端負責）：`card fix` 與 `card loop` 共用。 */
async function fixStep(
  id: string,
  agent: string | undefined,
  deps: CardCommandDeps,
): Promise<
  | { kind: "fixed"; text: string; sensitivePaths: string[] }
  | { kind: "failed"; text: string }
> {
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);
  const check = checkFixable(read.card.body);
  if (!check.ok) throw new Error(check.error);
  {
    const result = await deps.fixCard(read.card, {
      ...(agent !== undefined ? { agent } : {}),
      round: check.reviewRound,
      recordRoleStrict: (identity: RoleIdentity) => {
        const written = store.recordEvent(id, roleEvent(identity, deps.now()));
        if (!written.ok)
          throw new Error(`卡片角色紀錄失敗，未派工：${written.error}`);
      },
      onRoleAssigned: (identity) =>
        recordRoleSafely(() =>
          store.recordEvent(id, roleEvent(identity, deps.now())),
        ),
      findings: check.findings,
    });
    if (!result.ok)
      throw new Error(
        `修正沒有進行（${result.stage}）：${result.error}${result.closeNote ? `（${result.closeNote}）` : ""}`,
      );
    const warnings: string[] = [];
    const skip = result.updateSkip;
    if (skip) {
      const skipLogged = store.recordEvent(id, {
        event: "update_prompt_skipped",
        cli: skip.kind,
        paneId: skip.paneId,
        key: skip.key,
        time: deps.now(),
        eventId: updateSkipEventId(
          "fix",
          check.reviewRound,
          skip.paneId,
          deps.now(),
        ),
      });
      if (!skipLogged.ok)
        warnings.push(`紀錄 update_prompt_skipped：${skipLogged.error}`);
    }
    const outcome = result.outcome;
    const notices = result.warning ? [`⚠️ ${result.warning}`] : [];
    if (outcome.kind === "failed")
      return {
        kind: "failed",
        text: [
          formatFixReply(id, check.reviewRound, result, undefined),
          ...warnings.map((warning) => `⚠️ 卡片更新失敗：${warning}`),
        ].join("\n"),
      };

    const today = deps.now().slice(0, 10);
    const marked: string[] = [];
    for (const findingId of outcome.fixed) {
      const moved = store.setFindingStatus(id, findingId, "fixed", today);
      if (moved.ok) marked.push(findingId);
      else warnings.push(`${findingId} 標為 fixed：${moved.error}`);
    }
    const logged = store.recordEvent(id, {
      event: "fix_applied",
      round: check.reviewRound,
      fixed: marked.length,
      skipped: outcome.skipped.length,
      headSha: outcome.headAfter,
      time: deps.now(),
      eventId: `fix-r${check.reviewRound}-${outcome.headAfter.slice(0, 12)}`,
    });
    if (!logged.ok) warnings.push(`紀錄 fix_applied：${logged.error}`);
    const text = formatFixReply(
      id,
      check.reviewRound,
      result,
      marked.length > 0 ? marked : undefined,
    );
    return {
      kind: "fixed",
      text: [
        text,
        ...warnings.map((warning) => `⚠️ 卡片更新失敗：${warning}`),
        ...notices,
      ].join("\n"),
      sensitivePaths: outcome.sensitivePaths,
    };
  }
}

/** 正在跑的 `card loop` 的停止要求（`card loop stop <id>`）；只在步驟之間生效。 */
const loopStops = new Set<string>();

/**
 * `card loop <id> [--agent <種類>] [--fix-agent <種類>]`（F5-loop）：review → fix → push → review …，
 * 直到 `pass`，或遇到任何需要人的情況就停下來退回人工（細節見 `card-loop.ts`）。**第一次由 bridge 自己 push**：
 * 只 push 這張卡自己的 `card/<id>` 分支到既有的 PR（沿用 `card pr`），不碰 main、不 merge；修正動到敏感路徑時不 push。
 * `--agent` 是 reviewer 的種類、`--fix-agent` 是作者的種類（預設沿用最後一個作者）。每一步完成就回報一則。
 * `card loop stop <id>` 要求停止，在步驟之間生效。
 */
async function loopCardCommand(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  const usage =
    "usage: card loop <id> [--agent <種類>] [--fix-agent <種類>] [--merge] | card loop stop <id>";
  if (args[0] === "stop") {
    if (args.length !== 2) throw new Error(usage);
    const target = args[1];
    if (!isCardId(target)) throw new Error(`${target} 不是合法的卡片 id`);
    if (!reviewing.has(target))
      throw new Error(
        `卡片 ${target} 沒有在跑的 review、修正或 loop（沒有在跑）`,
      );
    loopStops.add(target);
    return `已要求停止 ${target} 的 loop：進行中的步驟會先做完，之後不再往下。`;
  }
  // `--merge` 是不帶值的旗標，可放在任何位置、只能出現一次。
  const mergeFlags = args.filter((arg) => arg === "--merge").length;
  if (mergeFlags > 1) throw new Error(usage);
  const merge = mergeFlags === 1;
  const [id, ...flags] = args.filter((arg) => arg !== "--merge");
  if (!id) throw new Error(usage);
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  let agent: string | undefined;
  let fixAgent: string | undefined;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    const value = flags[i + 1];
    if (flag === "--agent" && agent === undefined) agent = value;
    else if (flag === "--fix-agent" && fixAgent === undefined) fixAgent = value;
    else throw new Error(usage);
    if (value === undefined || value.startsWith("-")) throw new Error(usage);
    i++;
  }
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);
  if (reviewing.has(id)) throw new Error(`卡片 ${id} 正在 review 或修正中`);
  reviewing.add(id);
  loopStops.delete(id);
  let mergedText = "";
  try {
    const result = await runLoop(
      {
        view: () => {
          const current = store.read(id);
          if (!current.ok) throw new Error(current.error);
          const whole = parseFindings(current.card.body).filter(
            (batch) => batch.scope === "whole",
          );
          const latest = whole.length
            ? whole.reduce((a, b) => (b.round > a.round ? b : a))
            : undefined;
          return {
            latestRound: latest?.round ?? 0,
            ...(latest
              ? { latestVerdict: latest.verdict, latestHeadSha: latest.headSha }
              : {}),
            openFindings: summarizeFindings(current.card.body, 0).counts.open,
          };
        },
        review: (expectedHead) => reviewStep(id, agent, deps, expectedHead),
        fix: () => fixStep(id, fixAgent, deps),
        push: async () => {
          const pushed = await pushStep(id, deps);
          return { text: pushed.text, headSha: pushed.outcome.headSha };
        },
        stopRequested: () => loopStops.has(id),
        notify: async (text) => {
          await deps.notify?.(text);
        },
        ...(deps.readPrHead
          ? {
              prHead: () => {
                const current = store.read(id);
                if (!current.ok) throw new Error(current.error);
                return deps.readPrHead!(current.card);
              },
            }
          : {}),
        ...(merge
          ? {
              waitCi: () => {
                const current = store.read(id);
                if (!current.ok) throw new Error(current.error);
                return deps.waitForCi(current.card, {
                  stopRequested: () => loopStops.has(id),
                });
              },
              merge: async () => {
                const current = store.read(id);
                if (!current.ok) throw new Error(current.error);
                mergedText = await mergeStep(
                  current.card,
                  { syncIfBehind: true },
                  deps,
                );
                return { text: mergedText };
              },
              recordSync: (oldHead: string, newHead: string) => {
                const result = store.appendLog(id, [
                  {
                    time: deps.now(),
                    event: "branch_synced",
                    eventId: `branch_synced-${randomUUID()}`,
                    text: `${oldHead} → ${newHead}`,
                  },
                ]);
                if (!result.ok) throw new Error(result.error);
              },
            }
          : {}),
      },
      { merge },
    );
    if (result.status === "passed" && result.merged)
      return [
        `loop 結束：${id} 的 review 已通過、CI 全綠，已 merge（共 ${result.steps} 個步驟）。`,
        mergedText,
      ].join("\n");
    if (result.status === "passed")
      return [
        `loop 結束：${id} 的 review 已通過（共 ${result.steps} 個步驟）。`,
        "CI 的結果由 bridge 另行通知；merge 由你決定（bridge 不會自動 merge；要自動 merge 請加 `--merge`）。",
      ].join("\n");
    flowNotice(id, "loop_stopped", `${result.step}：${result.reason}`, deps);
    return [
      `loop 停下來了：${id}（共 ${result.steps} 個步驟，停在 ${result.step}）。`,
      `原因：${result.reason}`,
      `卡片的狀態維持在這一步之後：可用 \`card show ${id}\` 查看 Review 發現與流程紀錄。`,
    ].join("\n");
  } finally {
    reviewing.delete(id);
    loopStops.delete(id);
  }
}

/**
 * `card merge <id> [--method squash|merge|rebase]`（L2，追蹤清單 G7，使用者 2026-11-04 決定先做手動版）：
 * 合併卡片開著的 PR。**bridge 第一次自己合併**；前提不成立就什麼都不做並列出所有原因（細節見
 * `card-merge.ts`、`card-merge-wiring.ts`）。合併之後不需要在這裡寫卡片：既有的每分鐘輪詢（E11）會偵測到 merge、
 * 記 `merged` 並清理這張卡的 worktree。不部署、不重啟、不刪遠端分支。
 */
async function mergeCardCommand(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  const usage = "usage: card merge <id> [--method squash|merge|rebase]";
  const [id, ...flags] = args;
  if (!id) throw new Error(usage);
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  let method: string | undefined;
  if (flags.length > 0) {
    if (flags.length !== 2 || flags[0] !== "--method") throw new Error(usage);
    method = flags[1];
    if (method.startsWith("-")) throw new Error(usage);
  }
  const store = openDirectory(deps);
  const read = store?.read(id);
  if (!store || !read || (!read.ok && read.code === "not_found"))
    throw new Error(`找不到卡片 ${id}`);
  if (!read.ok) throw new Error(read.error);
  if (reviewing.has(id)) {
    const reason = `卡片 ${id} 正在 review、修正或 merge 中`;
    flowNotice(id, "merge_blocked", reason, deps);
    throw new Error(reason);
  }
  reviewing.add(id);
  try {
    return await mergeStep(
      read.card,
      method === undefined ? {} : { method },
      deps,
    );
  } finally {
    reviewing.delete(id);
  }
}

/** 一次 merge（不含「同一張卡一次只一個」的保護，由呼叫端負責）：`card merge` 與 `card loop --merge` 共用。 */
async function mergeStep(
  card: Card,
  options: MergeOptions,
  deps: CardCommandDeps,
): Promise<string> {
  let run: MergeRun;
  try {
    run = await deps.mergePullRequest(card, options);
  } catch (error) {
    if (options.syncIfBehind && error instanceof BranchBehindError) throw error;
    flowNotice(
      card.id,
      "merge_blocked",
      error instanceof Error ? error.message : "merge unavailable",
      deps,
    );
    throw error;
  }
  return [
    `已 merge：${card.id} · PR #${run.pr.number}（${run.method}，head ${run.pr.headSha.slice(0, 12)}）`,
    run.pr.url,
    "merge 前的條件都成立：專案政策 L2、最新一輪 review 通過且 head 與 PR 一致、CI 全綠、沒有動到敏感路徑。",
    "bridge 約一分鐘內會偵測到這次 merge，在卡片記 `merged` 並清理這張卡的 worktree（分支保留）。bridge 不部署、不重啟、不刪遠端分支；merge 不等於「已驗收」。",
  ].join("\n");
}

/** 唯讀：顯示專案政策（每個專案的自動化等級）。 */
function showPolicy(args: string[], deps: CardCommandDeps): string {
  if (args.length > 1)
    throw new Error("usage: card policy [<機器 id>:<專案目錄>]");
  const loaded = deps.policy();
  if (args.length === 1) {
    if (!PROJECT_NAME.test(args[0]))
      throw new Error(
        `${args[0]} 不是合法的專案名稱（格式：<機器 id>:<目錄名>，例如 local:Foo）`,
      );
    const level = levelFor(loaded.policy, args[0]);
    const listed = Object.hasOwn(loaded.policy.projects, args[0]);
    return `${args[0]} → ${level}${listed ? "" : "（沒列出，用預設等級）"}${loaded.status === "loaded" || loaded.status === "missing" ? "" : "；政策檔有問題，目前用安全預設（全部 L0）"}`;
  }
  const lines: string[] = [];
  if (loaded.status === "loaded")
    lines.push(`專案政策已載入（${loaded.file}）`);
  else if (loaded.status === "missing")
    lines.push(
      `專案政策檔不存在（${loaded.file}）：所有專案都是 L0（不 push）。`,
    );
  else
    lines.push(
      `專案政策檔${loaded.status === "invalid" ? "不合法" : "不安全"}（${loaded.file}）：${loaded.error ?? ""}`,
      "已改用安全預設（全部 L0），請修正檔案後重啟 bridge。",
    );
  lines.push(`預設等級：${loaded.policy.default}`);
  const names = Object.keys(loaded.policy.projects);
  if (names.length) {
    lines.push("專案：");
    for (const name of names)
      lines.push(`- ${name} → ${loaded.policy.projects[name]}`);
  }
  const picks = Object.entries(loaded.policy.autopick ?? {});
  if (picks.length) {
    lines.push(
      `自動撿卡（Lead：${loaded.policy.autopickLead?.join(", ") ?? "claude"}；一次一張；做到哪一步由專案等級決定）：`,
    );
    for (const [name, repoPath] of picks)
      lines.push(`- ${name} → ${repoPath}（${loaded.policy.projects[name]}）`);
    lines.push(
      `重啟後自動接續（auto_resume）：${loaded.policy.autoResume === false ? "關閉（policy.yml 設了 auto_resume: false）；只通知，用 `card resume <id>` 手動接續" : "開啟（預設；每張卡最多 1 次，依流程紀錄計算；policy.yml 加 auto_resume: false 可關閉）"}`,
    );
  }
  lines.push(
    "等級：L0 只在 worktree／分支工作、不 push；L1 push 分支並開 PR、由人 merge；L2 review、測試與 CI 都過後自動 merge。",
    "目前只有載入與查詢：尚未有任何動作依政策行為（還沒有 push／PR 功能）。政策檔只放在 plugin 設定目錄、由你手寫，bridge 不會寫它。",
  );
  return lines.join("\n");
}

/** 任務在這些狀態時可以清理 worktree（blocked 在等人處理，不擋清理，避免卡死）。 */
const CLEANUP_READY_STATES = new Set([
  "completed",
  "failed",
  "cancelled",
  "blocked",
]);

/** 移除卡片的 worktree。永不強制；有未提交修改就保留並說明；最新任務還在跑時拒絕。 */
async function cleanupCard(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  if (args[0] === "--stale") return cleanupStale(args.slice(1), deps);
  if (args.length !== 1)
    throw new Error(
      "usage: card cleanup <id> | card cleanup --stale [--confirm]",
    );
  const id = args[0];
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  // ISSUE-070：最新任務還在跑，移除 worktree 會連 Agent 的 pane 一起拿掉。
  const known = deps.assignments.forCard(id);
  const latest = known[known.length - 1];
  const info = latest ? deps.taskInfo(latest.taskId) : undefined;
  if (latest && info && !CLEANUP_READY_STATES.has(info.state))
    throw new Error(
      `任務 ${latest.taskId}（${info.state}）尚未結束，不清理 worktree；請等它完成，或先 \`team cancel ${latest.taskId}\` 並確認收尾後再 \`card cleanup ${id}\`。`,
    );
  const result = await deps.cleanupWorktree(id);
  const lines: string[] = [];
  // 記到卡片（流程紀錄與 `## 異動專案` 的 worktree 狀態）；與 PR merge 後的自動清理共用。
  const recording = recordCleanupOnCard(
    openDirectory(deps),
    id,
    result,
    deps.now,
  );
  if (result.removed) {
    lines.push(
      ...describeRemoval(result),
      `分支 ${result.branch} 仍保留（不自動刪分支）；來源 repo 的 workspace 也不會被關閉。`,
      "如果這個 thread 的路由還指向已移除的 workspace，請用 `wk use <workspace>` 切回。",
    );
  } else {
    lines.push(
      `worktree ${result.path} 有未提交的修改，已保留（bridge 永不強制移除，強制會永久丟失修改）。`,
      "請先在該 worktree 提交或處理修改，再重下 `card cleanup " + id + "`。",
    );
  }
  if (!recording.exists) lines.push("（卡片檔不存在，沒有寫入流程紀錄。）");
  else if (recording.logError) lines.push(`⚠️ 紀錄失敗：${recording.logError}`);
  if (recording.projectError)
    lines.push(`⚠️ 卡片的 worktree 狀態更新失敗：${recording.projectError}`);
  return lines.join("\n");
}

/** 目錄已不存在的舊索引項目：先列出，同一個對話加 `--confirm` 才寫入。 */
function cleanupStale(args: string[], deps: CardCommandDeps): string {
  const confirm = args.length === 1 && args[0] === "--confirm";
  if (args.length && !confirm)
    throw new Error("usage: card cleanup --stale [--confirm]");
  const stale = deps.staleWorktrees;
  if (!stale) throw new Error("這裡不支援舊紀錄整理");
  const viewer = deps.notifyThread ?? deps.source;
  const line = (entry: StaleWorktree) => `- ${entry.cardId}：${entry.path}`;
  if (confirm) {
    const marked = stale.confirm(viewer, deps.now());
    return [
      `已標記 ${marked.length} 筆為已移除（只改索引）。`,
      ...marked.map(line),
    ].join("\n");
  }
  const { stale: found, unknown } = stale.list(viewer);
  return [
    found.length
      ? `目錄已不存在、仍記為作用中的 worktree 紀錄共 ${found.length} 筆（尚未寫入）：`
      : "沒有目錄已不存在的作用中 worktree 紀錄。",
    ...found.map(line),
    ...(found.length
      ? [
          "確認後執行 `card cleanup --stale --confirm`（只改索引，不碰 git、Herdr、檔案與卡片）。",
        ]
      : []),
    ...(unknown.length
      ? [
          `另有 ${unknown.length} 筆無法確認目錄是否存在（不會標記）：`,
          ...unknown.map(line),
        ]
      : []),
  ].join("\n");
}

/** 卡片被刪除、任務還在跑時，由人決定要重建（ADR-0002 階段 2c，Q6）。 */
function recreateCard(args: string[], deps: CardCommandDeps): string {
  if (args.length !== 1) throw new Error("usage: card recreate <id>");
  const id = args[0];
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  const known = deps.assignments.forCard(id);
  if (known.length === 0)
    throw new Error(`沒有找到由卡片 ${id} 指派過的任務，無法重建`);
  const latest = known[known.length - 1];
  const info = deps.taskInfo(latest.taskId);
  if (!info) throw new Error(`任務紀錄已不存在（${latest.taskId}），無法重建`);
  const parsed = parseAssignmentPrompt(info.originalPrompt, id);
  if (!parsed.ok) throw new Error(parsed.error);

  const check = ensureCardsDirectory(deps.rootDir, { create: true });
  if (!check.ok) throw new Error(check.error);
  const store = new CardStore(deps.rootDir, {
    maxFileBytes: LEDGER_MAX_FILE_BYTES,
  });
  const today = deps.now().slice(0, 10);
  const body = [
    `# ${parsed.title}`,
    "",
    "> 這張卡片是 bridge 從任務紀錄重建的（原卡片已被刪除）。只還原了當初交給 Agent 的標題、描述與驗收條件；背景、風險等其他段落無法還原。",
    "",
    "## 描述",
    parsed.description,
    ...(parsed.acceptance ? ["", "## 驗收條件", parsed.acceptance] : []),
    "",
  ].join("\n");
  const created = store.create({
    id,
    type: latest.type as CardType,
    status: "in_progress",
    title: parsed.title,
    version: 1,
    created: today,
    updated: today,
    tasks: known.map((entry) => entry.taskId),
    body,
  });
  if (!created.ok) {
    if (created.code === "exists")
      throw new Error(`卡片 ${id} 已存在，不需要重建`);
    throw new Error(`重建失敗：${created.error}`);
  }

  const warnings: string[] = [];
  const events = [
    {
      event: "assigned" as const,
      machine: info.lead.machine,
      agent: info.lead.agent,
      eventId: `${latest.taskId}-assigned`,
    },
    {
      event: "started" as const,
      taskId: latest.taskId,
      eventId: `${latest.taskId}-started`,
    },
  ];
  for (const event of events) {
    const logged = store.recordEvent(id, { ...event, time: latest.assignedAt });
    if (!logged.ok) warnings.push(`紀錄 ${event.event}：${logged.error}`);
  }
  const lines = [
    `已重建 ${id}（in_progress），任務 ${latest.taskId} 目前是 ${info.state}。內容是當初交給 Agent 的標題、描述與驗收條件（已遮蔽機敏內容，可能被截斷），其他段落無法還原。`,
    "任務結束後 bridge 會照常把結果同步回這張卡。",
  ];
  if (warnings.length) lines.push(`⚠️ ${warnings.join("；")}`);
  return lines.join("\n");
}

async function importCardText(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  let slug: string | undefined;
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--slug") {
      slug = args[++i];
      if (slug === undefined) throw new Error(USAGE);
    } else if (arg.startsWith("--")) throw new Error(USAGE);
    else paths.push(arg);
  }
  if (paths.length > 1) throw new Error(USAGE);

  let text: string;
  if (deps.source === "discord") {
    if (paths.length)
      throw new Error(
        "Discord 不能指定伺服器上的路徑；請直接附上 .md 檔再下 `card import`",
      );
    if (deps.attachments.length !== 1)
      throw new Error("請附上恰好一個 .md 檔再下 `card import`");
    const item = deps.attachments[0];
    if (!item.name || !item.name.toLowerCase().endsWith(".md"))
      throw new Error("附件必須是 .md 檔");
    if (!(item.size > 0 && item.size <= IMPORT_MAX_FILE_BYTES))
      throw new Error("附件大小必須在 1 byte 到 512 KiB 之間");
    text = await deps.download(item, IMPORT_MAX_FILE_BYTES);
  } else {
    if (paths.length !== 1) throw new Error(USAGE);
    if (!paths[0].toLowerCase().endsWith(".md"))
      throw new Error("路徑必須是 .md 檔");
    text = deps.readLocalFile(paths[0]);
  }

  const check = ensureCardsDirectory(deps.rootDir, { create: true });
  if (!check.ok) throw new Error(check.error);
  const store = new CardStore(deps.rootDir, {
    maxFileBytes: LEDGER_MAX_FILE_BYTES,
  });
  const result = store.importText(text, { slug, today: deps.today() });
  if (!result.ok) {
    if (result.code === "exists")
      throw new Error(`匯入失敗：卡片已存在（${result.error}），不會覆蓋`);
    throw new Error(`匯入失敗：${result.error}`);
  }
  rememberThread(store, result.card.id, deps);
  const lines = [`已匯入 ${result.card.id}（draft）`];
  if (result.notes.length) lines.push(`調整：${result.notes.join("；")}`);
  lines.push(
    "請審閱並編輯卡片檔案；確認後把 status 改成 ready，才能指派給 Agent。",
  );
  return lines.join("\n");
}

function findingCardCommand(args: string[], deps: CardCommandDeps): string {
  const { source } = deps;
  if (deps.allowFindingStatus === false || (source !== "console" && source !== "discord"))
    throw new Error("只有互動 console 或已授權的 Discord 使用者可執行 card finding");

  const [id, findingId, status, ...reasonParts] = args;
  if (!id || !findingId || !status) throw new Error(USAGE);
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  if (!/^F[0-9]{1,10}$/.test(findingId))
    throw new Error("finding 編號須為 F 加上 1 到 10 位數字");
  if (status === "resolved")
    throw new Error(`不能直接標為 resolved，請先標為 fixed，再執行 card review ${id}`);
  if (status !== "fixed" && status !== "dismissed") throw new Error(USAGE);

  const rawReason = reasonParts.join(" ");
  if (CONTROL.test(rawReason) || rawReason.includes(" | "))
    throw new Error('理由不能包含控制字元或 " | "');
  const reason = rawReason.trim();
  if (status === "dismissed" && !reason) throw new Error("dismissed 必須附理由");
  if (Array.from(reason).length > MAX_REASON_CHARS)
    throw new Error(`理由最多 ${MAX_REASON_CHARS} 字元`);
  if (reviewing.has(id)) throw new Error(`卡片 ${id} 正在執行 review、fix、loop 或 merge`);

  const store = openDirectory(deps);
  if (!store) throw new Error(`找不到卡片 ${id}`);
  const result = store.transitionFinding(id, {
    findingId,
    status,
    source,
    reason: reason || undefined,
    time: deps.now(),
  });
  if (!result.ok)
    throw new Error(result.code === "not_found" ? `找不到卡片 ${id}` : result.error);
  const lines = [`已更新 ${id} ${findingId}：${result.from} → ${result.to}（來源：${source}）`];
  if (result.omitted) lines.push("理由已省略：疑似含機敏資料");
  else if (reason) lines.push(`理由：${reason}`);
  if (status === "fixed")
    lines.push(`請重新執行 card review ${id}，通過後會轉為 resolved。`);
  return lines.join("\n");
}

export async function runCardCommand(
  args: string[],
  deps: CardCommandDeps,
): Promise<string> {
  const [subcommand, ...rest] = args;
  let text: string;
  switch (subcommand) {
    case "list":
      text = listCards(rest, deps);
      break;
    case "show":
      text = showCard(rest, deps);
      break;
    case "resume":
      text = await resumeCardCommand(rest, deps);
      break;
    case "commit":
      text = await commitCard(rest, deps);
      break;
    case "pr":
      text = await pullRequestForCard(rest, deps);
      break;
    case "attach-pr":
      text = await attachPullRequestToCard(rest, deps);
      break;
    case "review":
      text = await reviewCard(rest, deps);
      break;
    case "finding":
      text = findingCardCommand(rest, deps);
      break;
    case "fix":
      text = await fixCardCommand(rest, deps);
      break;
    case "loop":
      text = await loopCardCommand(rest, deps);
      break;
    case "merge":
      text = await mergeCardCommand(rest, deps);
      break;
    case "policy":
      text = showPolicy(rest, deps);
      break;
    case "cleanup":
      text = await cleanupCard(rest, deps);
      break;
    case "recreate":
      text = recreateCard(rest, deps);
      break;
    case "import":
      text = await importCardText(rest, deps);
      break;
    case "assign":
      text = await assignCard(rest, deps);
      break;
    default:
      throw new Error(USAGE);
  }
  // 卡片可能來自 Mantis 等外部內容；顯示到 Discord 前一律過機敏遮蔽。
  return redactOutbound(redactSecrets(text), "card-command");
}
