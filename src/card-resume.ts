// bridge 重啟後中斷的卡片任務（REQ-20261216，ISSUE-271）：1. 記錄 `task_interrupted`；2. `card resume <id>`。
// 外部動作（Herdr、task 引擎、Lead 啟動）都經注入的 `ResumeDeps`，可單元測試。

import { createHash } from "node:crypto";
import path from "node:path";
import type { AgentRecord, WorkspaceRecord } from "./types.js";
import type { Card } from "./card.js";
import { LEDGER_MAX_FILE_BYTES, isCardId } from "./card.js";
import { ensureCardsDirectory } from "./card-directory.js";
import { CardStore } from "./card-store.js";
import { buildAssignmentPrompt } from "./card-handoff.js";
import { projectName } from "./card-projects.js";
import { directoryMissing, isCardWorktreeWorkspace, type CardWorktree, type CardWorktreeStore } from "./card-worktrees.js";
import { agentNameForCard } from "./card-worktree-flow.js";
import { roleEvent, recordRoleSafely } from "./card-events.js";
import type { LogEntry } from "./card-ledger.js";
import { autopickFor, levelFor, type LoadedPolicy, type Policy, type PolicyLevel } from "./policy.js";
import type { AgentStartPort } from "./agent-start.js";
import { startAgentInPane } from "./agent-start.js";
import type { CardAssignment } from "./card-assignments.js";
import { continueAfterCodingTask, disconnectedMachineFromReason, type AutopickReport, type AutopickSteps } from "./autopick.js";
import type { TeamTaskEngine } from "./team-task-engine.js";

export { continueAfterCodingTask };

const SAFE_ID = /^[A-Za-z0-9_-]{1,52}$/;
/** 事件 id 由 task id 決定：同一 task 只會有一筆中斷事件。 */
export function interruptedEventId(taskId: string): string {
  return SAFE_ID.test(taskId)
    ? `${taskId}-interrupted`
    : `interrupted-${createHash("sha256").update(taskId).digest("hex").slice(0, 40)}`;
}

// ───────────────────────── 第 1 點：記錄中斷 ─────────────────────────

export interface InterruptedRecordResult {
  recorded: string[];
  problems: string[];
}

/** 把 `reconcile()` 剛標成中斷的 task 寫進引用它的卡片流程紀錄；沒被卡引用的不記，重複 reconcile 不重複。 */
export function recordInterruptedCardTasks(
  reconciled: ReadonlyArray<{ taskId: string; recovery?: { status: "unknown" | "recoverable" } }>,
  options: { rootDir: string; now: () => string },
): InterruptedRecordResult {
  const result: InterruptedRecordResult = { recorded: [], problems: [] };
  if (reconciled.length === 0) return result;
  const check = ensureCardsDirectory(options.rootDir, { create: false });
  if (!check.ok) return { recorded: [], problems: [check.error] };
  if (!check.exists) return result;
  const store = new CardStore(options.rootDir, { maxFileBytes: LEDGER_MAX_FILE_BYTES });
  const cards = store.list().cards.map((item) => item.card);
  for (const task of reconciled) {
    for (const card of cards.filter((item) => item.tasks?.includes(task.taskId))) {
      const written = store.recordEvent(card.id, {
        event: "task_interrupted",
        taskId: task.taskId,
        recovery: task.recovery?.status ?? "unknown",
        time: options.now(),
        eventId: interruptedEventId(task.taskId),
      });
      if (written.ok) result.recorded.push(`${card.id}:${task.taskId}`);
      else result.problems.push(`${card.id}：${written.error}`);
    }
  }
  return result;
}

// ───────────────────────── 第 2 點：card resume ─────────────────────────

export interface ResumeTaskView {
  taskId: string;
  state: string;
  detail?: string;
  codingMode?: boolean;
  recovery?: unknown;
  lead: AgentRecord;
}

export interface ResumeDeps {
  rootDir: string;
  today(): string;
  now(): string;
  worktrees: Pick<CardWorktreeStore, "active" | "updateWorkspaceId">;
  task(taskId: string): ResumeTaskView | undefined;
  cancelTask(taskId: string): Promise<{ state: string; detail?: string }>;
  port: AgentStartPort & {
    listWorkspaces?(): Promise<WorkspaceRecord[]>;
    request(method: string, params?: Record<string, unknown>, options?: { timeoutMs?: number; retries?: number }): Promise<unknown>;
  };
  assignments: { record(input: { taskId: string; cardId: string; type: string }, at: string): void; forCard?(cardId: string): CardAssignment[] };
  authorize(workspaceId: string, sourceWorkspaceId: string): void;
  allowedWorkspaceIds: string[];
  /** 解析本機有效 Lead；不能用就丟出說明原因的錯誤。 */
  resolveLead(card: Card): { kind: string; args?: string[] };
  /** 等 Lead 就緒；逾時回傳 undefined。 */
  awaitReady(agent: AgentRecord): Promise<AgentRecord | undefined>;
  startAgent?(input: { paneId: string; kind: string; name: string; args?: string[]; cwd?: string }): Promise<AgentRecord>;
  validateRoleCard?(card: Card): void;
  policy(): LoadedPolicy;
  startTask(
    prompt: string,
    options: {
      coding: true;
      cardId: string;
      workspaceId: string;
      lead: AgentRecord;
      expectedRoles?: Card["roles"];
    },
  ): Promise<{ taskId: string; lead: { agent: string; machine: string; model?: string; profileId?: string } }>;
}

export interface ResumeInput {
  cardId: string;
  callerWorkspaceId?: string;
}

export interface ResumeContext { card: Card; lastTask: ResumeTaskView; worktree: CardWorktree }

function openCards(deps: Pick<ResumeDeps, "rootDir">): CardStore {
  const check = ensureCardsDirectory(deps.rootDir, { create: false });
  if (!check.ok) throw new Error(check.error);
  if (!check.exists) throw new Error("目前沒有卡片");
  return new CardStore(deps.rootDir, { maxFileBytes: LEDGER_MAX_FILE_BYTES });
}

/** 不依賴 Herdr 的拒絕條件都在任何副作用之前檢查；通過回傳後續要用的資料，否則丟出說明原因的錯誤。 */
export function validateCardResume(deps: ResumeDeps, input: ResumeInput): ResumeContext {
  const id = input.cardId;
  if (!isCardId(id)) throw new Error(`${id} 不是合法的卡片 id`);
  const read = openCards(deps).read(id);
  if (!read.ok) throw new Error(read.code === "not_found" ? `找不到卡片 ${id}` : read.error);
  const card = read.card;
  const refuse = (reason: string): never => {
    throw new Error(`卡片 ${id} 不能接續：${reason}`);
  };
  if (card.status !== "in_progress") refuse(`狀態是 ${card.status}；只有 in_progress 可以接續（ready 的卡用 \`card assign\`）`);
  if (card.mode === "readonly") refuse("readonly 卡沒有 worktree，不支援接續；請重新 `card assign`");
  const taskIds = card.tasks ?? [];
  if (!taskIds.length) refuse("卡片沒有任何 task 紀錄");
  const lastTask = deps.task(taskIds[taskIds.length - 1]!);
  if (!lastTask) refuse(`最後一個 task ${taskIds[taskIds.length - 1]} 在任務紀錄裡找不到`);
  const last = lastTask!;
  if (!last.codingMode) refuse("最後一個 task 不是 coding task");
  const interrupted =
    ((last.state === "blocked" || last.state === "cancelling") && Boolean(last.recovery)) ||
    last.state === "cancelled";
  if (!interrupted) {
    if (last.state === "blocked") refuse(`task ${last.taskId} 是 blocked 但不是 bridge 重啟造成的（沒有 recovery），需要人回答`);
    if (last.state === "cancelling") refuse(`task ${last.taskId} 正在 cancelling 且不是重啟造成的；等取消完成後再試`);
    refuse(`task ${last.taskId} 的狀態是 ${last.state}；只有重啟後 blocked（或已取消）的 task 可以接續`);
  }
  const worktree = deps.worktrees.active(id);
  if (!worktree) refuse("卡片沒有作用中的 worktree");
  if (directoryMissing(worktree!.path)) refuse("卡片的 worktree 目錄已不存在");
  if (deps.allowedWorkspaceIds.length) {
    if (input.callerWorkspaceId && !deps.allowedWorkspaceIds.includes(input.callerWorkspaceId))
      refuse("下指令的 workspace 不在授權名單內");
    if (!deps.allowedWorkspaceIds.includes(worktree!.workspaceId) &&
        !deps.allowedWorkspaceIds.includes(worktree!.sourceWorkspaceId))
      refuse("卡片 worktree 的 workspace 不在授權名單內");
  }
  const built = buildAssignmentPrompt(card, { resume: true });
  if (!built.ok) refuse(built.error);
  deps.validateRoleCard?.(card);
  return { card, lastTask: last, worktree: worktree! };
}

export interface ResumeOutcome {
  taskId: string;
  cardId: string;
  workspaceId: string;
  worktreePath: string;
  project: string | null;
  level: PolicyLevel;
  lead: { agent: string; machine: string; model?: string; profileId?: string };
  leadMode: "reused" | "started";
  cancelledPrevious: boolean;
  previousTaskId: string;
  warnings: string[];
}

async function fetchWorkspaces(port: ResumeDeps["port"]): Promise<WorkspaceRecord[]> {
  const workspaces = port.listWorkspaces
    ? await port.listWorkspaces()
    : ((await port.request("workspace.list")) as { workspaces?: unknown } | undefined)?.workspaces;
  if (!Array.isArray(workspaces)) throw new Error("workspace.list 的回應缺少 workspace 清單");
  return workspaces;
}

interface PaneCreated {
  root_pane?: { pane_id?: string };
  pane?: { pane_id?: string };
  tab?: { root_pane_id?: string };
  workspace?: { workspace_id?: string };
}

const BUSY = new Set(["working", "blocked"]);

/** 沿用既有 worktree 接續：核對 workspace → 取消舊 task → 確認沒有忙碌 Agent → 沿用／重開 Lead → 派新 coding task。 */
export async function resumeCardFlow(deps: ResumeDeps, input: ResumeInput): Promise<ResumeOutcome> {
  const { card, lastTask, worktree } = validateCardResume(deps, input);
  const workspaces = await fetchWorkspaces(deps.port);
  const sameWorkspace = workspaces.some((workspace) => isCardWorktreeWorkspace(workspace, worktree));
  const requiredWorkspaceId = sameWorkspace ? worktree.workspaceId : worktree.sourceWorkspaceId;
  if (deps.allowedWorkspaceIds.length && !deps.allowedWorkspaceIds.includes(requiredWorkspaceId))
    throw new Error(`卡片 ${card.id} 不能接續：卡片 worktree 的 workspace 不在授權名單內`);

  const warnings: string[] = [];
  let cancelledPrevious = false;
  if (lastTask.state !== "cancelled") {
    const cancelled = await deps.cancelTask(lastTask.taskId);
    if (cancelled.state !== "cancelled")
      throw new Error(
        `舊 task ${lastTask.taskId} 沒有停下來，仍在 ${cancelled.state}${cancelled.detail ? `：${cancelled.detail}` : ""}。為避免兩個 Agent 同寫同一個 worktree，沒有派新任務、卡片未改；處理舊 task 後再下 \`card resume ${card.id}\``,
      );
    cancelledPrevious = true;
  }

  // 同一個 worktree 不能有兩個 Agent 同時寫。
  const live = sameWorkspace ? await deps.port.listAgentsWithWorkspaceNames() : [];
  const busy = live.filter((agent) => agent.workspace_id === worktree.workspaceId && BUSY.has(agent.agent_status));
  if (busy.length)
    throw new Error(
      `worktree workspace ${worktree.workspaceId} 還有 Agent 在工作（${busy.map((a) => `${a.pane_id}:${a.agent_status}`).join("、")}）；為避免同時寫同一個 worktree，沒有派新任務。等它們停下後再下 \`card resume ${card.id}\``,
    );

  const kind = lastTask.lead.agent;
  const reusable = live.find(
    (agent) =>
      agent.pane_id === lastTask.lead.pane_id &&
      agent.workspace_id === worktree.workspaceId &&
      agent.agent === kind &&
      (agent.agent_status === "idle" || agent.agent_status === "done"),
  );
  let lead: AgentRecord;
  let leadMode: ResumeOutcome["leadMode"];
  let workspaceId = worktree.workspaceId;
  if (reusable) {
    lead = reusable;
    leadMode = "reused";
  } else {
    const resolved = deps.resolveLead(card);
    let paneId: string | undefined;
    if (sameWorkspace) {
      const created = (await deps.port.request("tab.create", {
        workspace_id: worktree.workspaceId,
        cwd: worktree.path,
        focus: false,
      })) as PaneCreated | undefined;
      paneId = created?.root_pane?.pane_id ?? created?.pane?.pane_id ?? created?.tab?.root_pane_id;
    } else {
      // workspace 已關閉、目錄還在：重開（不建新 git worktree），更新索引與授權。
      const created = (await deps.port.request("workspace.create", {
        cwd: worktree.path,
        label: agentNameForCard(card.id),
        focus: false,
      })) as PaneCreated | undefined;
      const newId = created?.workspace?.workspace_id;
      paneId = created?.root_pane?.pane_id;
      if (!newId || !paneId) throw new Error("workspace.create 的回應缺少 workspace 或 pane id");
      deps.worktrees.updateWorkspaceId(card.id, newId);
      deps.authorize(newId, worktree.sourceWorkspaceId);
      workspaceId = newId;
    }
    if (!paneId) throw new Error("開 Lead pane 的回應缺少 pane id；沒有派新任務");
    const started = await (deps.startAgent ?? ((item) => startAgentInPane(deps.port, item)))({
      paneId,
      kind: resolved.kind,
      name: agentNameForCard(card.id),
      ...(resolved.args?.length ? { args: resolved.args } : {}),
      cwd: worktree.path,
    });
    const ready = await deps.awaitReady(started);
    if (!ready || !["idle", "done"].includes(ready.agent_status))
      throw new Error(
        `Lead（${resolved.kind}）在 worktree ${worktree.path} 沒有就緒（pane ${paneId}，狀態 ${(ready ?? started).agent_status}）；沒有派新任務，卡片仍是 in_progress，處理該 pane 後再下 \`card resume ${card.id}\``,
      );
    lead = ready;
    leadMode = "started";
  }

  const built = buildAssignmentPrompt(card, { resume: true });
  if (!built.ok) throw new Error(built.error);
  const task = await deps.startTask(built.prompt, {
    coding: true,
    cardId: card.id,
    workspaceId,
    lead,
    ...(card.roles ? { expectedRoles: structuredClone(card.roles) } : {}),
  });

  // 任務已啟動：之後的紀錄失敗只警告，避免使用者重複接續。
  const store = openCards(deps);
  const at = deps.now();
  const today = deps.today();
  recordRoleSafely(() => store.recordEvent(card.id, roleEvent({ role: "lead", ...task.lead, taskId: task.taskId }, at)));
  try {
    deps.assignments.record({ taskId: task.taskId, cardId: card.id, type: card.type }, at);
  } catch (error) {
    warnings.push(`刪除偵測：${error instanceof Error ? error.message : "unknown error"}`);
  }
  const recorded = store.recordTask(card.id, task.taskId, today);
  if (!recorded.ok) warnings.push(`tasks：${recorded.error}`);
  for (const event of [
    { event: "resumed" as const, eventId: `${task.taskId}-resumed` },
    { event: "assigned" as const, machine: task.lead.machine, agent: task.lead.agent, eventId: `${task.taskId}-assigned` },
    { event: "started" as const, taskId: task.taskId, eventId: `${task.taskId}-started` },
  ]) {
    const result = store.recordEvent(card.id, { ...event, time: deps.now() });
    if (!result.ok) warnings.push(`紀錄 ${event.event}：${result.error}`);
  }

  const project = projectName("local", path.basename(worktree.repoPath));
  const policy = deps.policy().policy;
  return {
    taskId: task.taskId,
    cardId: card.id,
    workspaceId,
    worktreePath: worktree.path,
    project,
    level: project ? levelFor(policy, project) : policy.default,
    lead: task.lead,
    leadMode,
    cancelledPrevious,
    previousTaskId: lastTask.taskId,
    warnings,
  };
}

/** 給 main 接線：把 TeamTaskEngine 轉成 `ResumeDeps.task`。 */
export function taskViewFrom(tasks: Pick<TeamTaskEngine, "store">): ResumeDeps["task"] {
  return (taskId) => {
    try {
      const task = tasks.store.get(taskId);
      return {
        taskId: task.taskId,
        state: task.state,
        ...(task.detail ? { detail: task.detail } : {}),
        ...(task.codingMode ? { codingMode: true } : {}),
        ...(task.recovery ? { recovery: task.recovery } : {}),
        lead: task.lead,
      };
    } catch {
      return undefined;
    }
  };
}

// ───────────────────────── 第 3 點：重啟後自動接續（ISSUE-271） ─────────────────────────

/** 每張卡自動接續的次數上限；次數依卡片流程紀錄的 `auto_resumed` 計算，重啟後仍有效。 */
export const AUTO_RESUME_MAX_ATTEMPTS = 1;

const AUTO_RESUME_SAFE_ID = /^[A-Za-z0-9_-]{1,51}$/;
/** 事件 id 上限 64 字元；「-auto-resumed」佔 13 字元。 */
export function autoResumedEventId(fromTaskId: string): string {
  return AUTO_RESUME_SAFE_ID.test(fromTaskId)
    ? `${fromTaskId}-auto-resumed`
    : `auto-resumed-${createHash("sha256").update(fromTaskId).digest("hex").slice(0, 40)}`;
}

/** 手動 `card resume` 與自動接續共用的進行中鎖，避免同一張卡同時接續。 */
const activeResumes = new Set<string>();
export function isResumeActive(cardId: string): boolean {
  return activeResumes.has(cardId);
}
export function tryBeginResume(cardId: string): boolean {
  if (activeResumes.has(cardId)) return false;
  activeResumes.add(cardId);
  return true;
}
export function endResume(cardId: string): void {
  activeResumes.delete(cardId);
}

export interface AutoResumeJob {
  card: Card;
  project: string;
  repoPath: string;
  level: PolicyLevel;
  fromTaskId: string;
}

export function autoResumeCount(entries: readonly LogEntry[]): number {
  return entries.filter((entry) => entry.event === "auto_resumed").length;
}

/** 這個 task 是不是 autopick 撿起後啟動的：往前找最近的 `autopick_picked`，先遇到 `started`／`resumed` 就不是。 */
export function wasAutopickTask(entries: readonly LogEntry[], taskId: string): boolean {
  const startedAt = entries.findIndex((entry) => entry.event === "started" && entry.text === `開始執行 task ${taskId}`);
  for (let i = (startedAt >= 0 ? startedAt : entries.length) - 1; i >= 0; i--) {
    const event = entries[i]!.event;
    if (event === "autopick_picked") return true;
    if (event === "started" || event === "resumed") return false;
  }
  return false;
}

export interface PickAutoResumeInput {
  policy: Policy;
  cards: readonly Card[];
  skip: ReadonlySet<string>;
  entries(cardId: string): readonly LogEntry[] | undefined;
  task(taskId: string): ResumeTaskView | undefined;
  worktree(cardId: string): Pick<CardWorktree, "path" | "repoPath"> | undefined;
  isBusy?: (cardId: string) => boolean;
  maxAttempts?: number;
}

export function resolveAutoResumeJob(
  card: Card,
  input: Omit<PickAutoResumeInput, "cards" | "skip">,
): AutoResumeJob | undefined {
  if (input.policy.autoResume === false || card.status !== "in_progress" ||
      card.mode === "readonly" || input.isBusy?.(card.id)) return undefined;
  const max = input.maxAttempts ?? AUTO_RESUME_MAX_ATTEMPTS;
  const lastId = card.tasks?.at(-1);
  if (!lastId) return undefined;
  const task = input.task(lastId);
  if (!(task && task.codingMode && task.state === "blocked" && Boolean(task.recovery))) return undefined;
  const worktree = input.worktree(card.id);
  if (!worktree) return undefined;
  try {
    if (directoryMissing(worktree.path)) return undefined;
  } catch {
    return undefined;
  }
  const project = projectName("local", path.basename(worktree.repoPath));
  if (!project || !autopickFor(input.policy, project)) return undefined;
  const entries = input.entries(card.id);
  if (!entries || !wasAutopickTask(entries, lastId) || autoResumeCount(entries) >= max) return undefined;
  return { card, project, repoPath: worktree.repoPath, level: levelFor(input.policy, project), fromTaskId: lastId };
}

export function pickAutoResumeCandidate(input: PickAutoResumeInput): AutoResumeJob | undefined {
  if (input.policy.autoResume === false) return undefined;
  const candidates = input.cards
    .filter((card) => !input.skip.has(card.id))
    .sort((a, b) => (a.created === b.created ? a.id.localeCompare(b.id) : a.created < b.created ? -1 : 1));
  for (const card of candidates) {
    const job = resolveAutoResumeJob(card, input);
    if (job) return job;
  }
  return undefined;
}

export interface AutoResumeIo {
  preflight?(job: AutoResumeJob): void;
  recordAutoResumed(job: AutoResumeJob): boolean;
  resume(job: AutoResumeJob): Promise<unknown>;
  steps: AutopickSteps;
}

/** 先記錄 `auto_resumed`（記錄失敗就不接續，避免無上限重試），再接續並沿用 autopick 的後續流程。 */
export async function runAutoResume(job: AutoResumeJob, io: AutoResumeIo): Promise<AutopickReport> {
  const failed = (reason: string): AutopickReport => ({
    cardId: job.card.id,
    project: job.project,
    level: job.level,
    outcome: "failed",
    lastStep: "assign",
    reason,
    log: [],
  });
  const resumeFailure = (error: unknown): AutopickReport => {
    const disconnectedMachine = disconnectedMachineFromReason(error);
    return {
      ...failed(`自動接續失敗：${error instanceof Error ? error.message : String(error)}`),
      ...(disconnectedMachine ? { disconnectedMachine } : {}),
    };
  };
  try {
    io.preflight?.(job);
  } catch (error) {
    return resumeFailure(error);
  }
  let recorded = false;
  try {
    recorded = io.recordAutoResumed(job);
  } catch {
    recorded = false;
  }
  if (!recorded) return failed("自動接續紀錄寫入失敗，沒有接續");
  const log: string[] = [];
  try {
    await io.resume(job);
  } catch (error) {
    return resumeFailure(error);
  }
  log.push("resume");
  return continueAfterCodingTask(job, io.steps, undefined, log);
}
