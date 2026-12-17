import type { WorkspaceIdentity } from "./card-worktrees.js";
import {
  teamMember,
  validateRoleSnapshot,
  type RoleSnapshot,
} from "./card-role-assignment.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentRecord } from "./types.js";
import {
  validateAssignmentCoding,
  type CodingArtifactRecord,
  type CodingStage,
  type CodingTaskState,
} from "./coding-workflow.js";
import type {
  AssignmentPlan,
  AssignmentState,
  TeamTaskInput,
} from "./team-orchestration.js";

export type TaskState =
  | "planning"
  | "running"
  | "blocked"
  | "cancelling"
  | "synthesizing"
  | "completed"
  | "failed"
  | "cancelled";
export const terminalTask = (state: TaskState): boolean =>
  ["completed", "failed", "cancelled"].includes(state);
const transitions: Record<TaskState, TaskState[]> = {
  planning: ["running", "blocked", "synthesizing", "cancelling", "failed"],
  running: ["planning", "blocked", "synthesizing", "cancelling", "failed"],
  blocked: ["planning", "running", "synthesizing", "cancelling", "failed"],
  synthesizing: ["completed", "blocked", "failed", "cancelling"],
  cancelling: ["cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};
export function assertTaskTransition(from: TaskState, to: TaskState): void {
  if (from !== to && !transitions[from]?.includes(to))
    throw new Error(`invalid task transition ${from} -> ${to}`);
}
export interface DurableAssignment {
  plan: AssignmentPlan["assignments"][number];
  state: AssignmentState;
  agent?: AgentRecord;
  continuity?: string;
  report?: string;
  blocker?: string;
  createdAt: string;
  updatedAt: string;
}
export interface TaskTurn {
  agent: AgentRecord;
  phase: "planning" | "assignment" | "synthesis";
  assignmentId?: string;
  state: "dispatched" | "blocked" | "uncertain";
  cancelAttempted?: boolean;
  recovered?: boolean;
}
export interface TeamQuestion {
  id: string;
  agent: AgentRecord;
  phase: TaskTurn["phase"];
  assignmentId?: string;
  snapshot: string;
  fingerprint: string;
  createdAt: string;
  expiresAt: string;
  state: "pending" | "sending" | "answered" | "stale" | "unknown" | "cancelled";
}
export interface DurableTeamTask {
  readonly workspaceIdentity?: WorkspaceIdentity;
  roleSnapshot?: RoleSnapshot;
  planRejections?: Array<{
    round: number;
    rejectionCount: number;
    errorMessage: string;
  }>;
  questions?: TeamQuestion[];
  origin?: TeamTaskInput["origin"];
  taskId: string;
  workspaceId: string;
  lead: AgentRecord;
  originalPrompt: string;
  roster: AgentRecord[];
  assignments: DurableAssignment[];
  turns: TaskTurn[];
  state: TaskState;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  synthesis?: string;
  detail?: string;
  /** ISSUE-238：要求 Agent 重送報告的紀錄。 */
  reportResends?: Array<{
    at: string;
    phase: "planning" | "assignment" | "synthesis";
    assignmentId?: string;
  }>;
  /** Absent on general team ask and on schema v1/v2 journals. */
  codingMode?: true;
  coding?: CodingTaskState;
  recovery?: {
    status: "unknown" | "recoverable";
    reason: string;
    observations: string[];
  };
}
export interface TaskJournalEvent {
  sequence: number;
  at: string;
  type: string;
  // Each event is a complete after-image: replay is deterministic, including reports.
  task: DurableTeamTask;
}
/** 壓縮後的事件索引：不含完整 task，只保留序號、時間、類型與當時的狀態。 */
export interface TaskJournalEventIndex {
  sequence: number;
  at: string;
  type: string;
  state: TaskState;
}
/** 完整格式（schemaVersion 1/2/3）：每個事件都是完整 after-image。 */
export interface FullJournal {
  schemaVersion: 1 | 2 | 3;
  events: TaskJournalEvent[];
}
/** 壓縮格式（schemaVersion 4）：前 n-1 個事件是索引，最後一個事件保留完整 task。 */
export interface CompactJournal {
  schemaVersion: 4;
  events: Array<TaskJournalEventIndex | TaskJournalEvent>;
}
export type Journal = FullJournal | CompactJournal;

const isFullEvent = (
  event: TaskJournalEventIndex | TaskJournalEvent,
): event is TaskJournalEvent => (event as TaskJournalEvent).task !== undefined;
const indexOf = (
  event: TaskJournalEventIndex | TaskJournalEvent,
): TaskJournalEventIndex => ({
  sequence: event.sequence,
  at: event.at,
  type: event.type,
  state: isFullEvent(event) ? event.task.state : event.state,
});

/** 讀取並驗證 journal 文字；完整與壓縮格式共用，遷移工具也用同一份規則。 */
export function parseTaskJournal(raw: string, name: string): Journal {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error(`unsupported or invalid task journal: ${name}`);
  const journal = parsed as Journal;
  if (
    ![1, 2, 3, 4].includes(journal.schemaVersion) ||
    !Array.isArray(journal.events) ||
    !journal.events.length
  )
    throw new Error(`unsupported or invalid task journal: ${name}`);
  const events: unknown[] = journal.events;
  for (const [index, event] of events.entries()) {
    const value = event as TaskJournalEvent | null;
    if (
      !value ||
      typeof value !== "object" ||
      value.sequence !== index + 1 ||
      typeof value.type !== "string" ||
      !value.type ||
      !validDate(value.at)
    )
      throw new Error(`invalid task journal event: ${name}`);
  }
  if (journal.schemaVersion === 4) return parseCompact(journal, name);
  let previous: DurableTeamTask | undefined;
  for (const event of journal.events as TaskJournalEvent[]) {
    if (!event.task || typeof event.task !== "object")
      throw new Error(`invalid task journal event: ${name}`);
    if (journal.schemaVersion < 3 && event.task.codingMode)
      throw new Error("coding task requires schema v3");
    if (journal.schemaVersion >= 3 && !event.task.codingMode)
      throw new Error("schema v3 task is not a coding task");
    validateTask(event.task);
    if (name !== `${event.task.taskId}.json`)
      throw new Error("task journal identity mismatch");
    if (previous) validateUpdate(previous, event.task);
    else if (event.task.state !== "planning")
      throw new Error("task journal must start in planning");
    previous = event.task;
  }
  return journal;
}
function parseCompact(journal: CompactJournal, name: string): CompactJournal {
  const last = journal.events.length - 1;
  let previous: TaskState | undefined;
  for (const [index, event] of journal.events.entries()) {
    if (index < last) {
      if ((event as { task?: unknown }).task !== undefined)
        throw new Error(
          `compact task journal prefix event must not carry a task: ${name}`,
        );
      const state = (event as TaskJournalEventIndex).state;
      if (typeof state !== "string" || !Object.hasOwn(transitions, state))
        throw new Error(`invalid task journal event state: ${name}`);
      if (previous === undefined) {
        if (state !== "planning")
          throw new Error("task journal must start in planning");
      } else assertTaskTransition(previous, state);
      previous = state;
      continue;
    }
    if (index === 0)
      throw new Error(
        `compact task journal needs at least two events: ${name}`,
      );
    const final = event as TaskJournalEvent;
    if (!final.task || typeof final.task !== "object")
      throw new Error(`compact task journal final event needs a task: ${name}`);
    validateTask(final.task);
    if (name !== `${final.task.taskId}.json`)
      throw new Error("task journal identity mismatch");
    const declared = (final as { state?: unknown }).state;
    if (declared !== undefined && declared !== final.task.state)
      throw new Error(`compact task journal final state mismatch: ${name}`);
    assertTaskTransition(previous!, final.task.state);
    if (!terminalTask(final.task.state))
      throw new Error(`compact task journal must end in a terminal state: ${name}`);
  }
  return journal;
}
/** 已結束的完整 journal → 事件索引＋最後一份完整快照。 */
export function compactTaskJournal(journal: FullJournal): CompactJournal {
  return {
    schemaVersion: 4,
    events: journal.events.map((event, index) =>
      index === journal.events.length - 1 ? event : indexOf(event),
    ),
  };
}
/** tmp（wx、0600）＋fsync＋rename＋目錄 fsync；失敗時清掉 tmp。 */
export function writeTaskJournalAtomic(
  directory: string,
  name: string,
  journal: Journal,
): void {
  const file = path.join(directory, name);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(journal) + "\n");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    if (process.platform !== "win32") {
      const dir = fs.openSync(directory, "r");
      try {
        fs.fsyncSync(dir);
      } finally {
        fs.closeSync(dir);
      }
    }
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

/** One atomically replaced, fsynced journal per task; no separately committed snapshot. */
export class TeamTaskStore {
  private readonly latestEvents = new Map<string, TaskJournalEvent>();
  private poisoned = false;
  constructor(private readonly directory: string) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const name of fs
      .readdirSync(directory)
      .filter((n) => n.endsWith(".json"))) {
      const journal = this.readJournal(name);
      const latest = journal.events.at(-1) as TaskJournalEvent;
      this.latestEvents.set(latest.task.taskId, latest);
    }
  }
  private readJournal(name: string): Journal {
    return parseTaskJournal(
      fs.readFileSync(path.join(this.directory, name), "utf8"),
      name,
    );
  }
  list(workspaceId?: string): DurableTeamTask[] {
    return [...this.latestEvents.values()]
      .filter(({ task }) => !workspaceId || task.workspaceId === workspaceId)
      .map(({ task }) => structuredClone(task));
  }
  get(id: string): DurableTeamTask {
    const task = this.latestEvents.get(id)?.task;
    if (!task) throw new Error("Team Task not found");
    return structuredClone(task);
  }
  /** 完整格式（v1/v2/v3）的事件；壓縮 journal 沒有完整歷史，請改用 eventIndex() 或 get()。 */
  events(id: string): TaskJournalEvent[] {
    if (!this.latestEvents.has(id)) throw new Error("Team Task not found");
    const journal = this.readJournal(`${id}.json`);
    if (journal.schemaVersion === 4)
      throw new Error(
        "task journal is compact (schema v4) and has no full event history; use eventIndex() or get()",
      );
    return journal.events;
  }
  /** 每個事件的序號、時間、類型與狀態；完整與壓縮 journal 都可用。 */
  eventIndex(id: string): TaskJournalEventIndex[] {
    if (!this.latestEvents.has(id)) throw new Error("Team Task not found");
    return this.readJournal(`${id}.json`).events.map(indexOf);
  }
  create(input: TeamTaskInput): DurableTeamTask {
    if (this.latestEvents.has(input.taskId))
      throw new Error("duplicate task ID");
    const now = new Date().toISOString();
    const task: DurableTeamTask = {
      taskId: input.taskId,
      ...(input.roleSnapshot
        ? { roleSnapshot: structuredClone(input.roleSnapshot) }
        : {}),
      ...(input.origin ? { origin: structuredClone(input.origin) } : {}),
      workspaceId: input.lead.workspace_id,
      ...(input.workspaceIdentity ? { workspaceIdentity: structuredClone(input.workspaceIdentity) } : {}),
      lead: structuredClone(input.lead),
      originalPrompt: input.prompt,
      roster: structuredClone(input.workers),
      assignments: [],
      turns: [],
      state: "planning",
      createdAt: now,
      updatedAt: now,
      ...(input.coding
        ? {
            codingMode: true as const,
            coding: structuredClone(requiredBaseline(input)),
          }
        : {}),
    };
    this.write(task, "task_created");
    return this.get(task.taskId);
  }
  update(
    id: string,
    type: string,
    change: (task: DurableTeamTask) => void,
  ): DurableTeamTask {
    const cached = this.latestEvents.get(id);
    if (!cached) throw new Error("Team Task not found");
    let events = this.historyForUpdate(id);
    const latest = events.at(-1) as TaskJournalEvent;
    const task = structuredClone(
      cached.sequence === latest.sequence ? cached.task : latest.task,
    );
    change(task);
    task.updatedAt = new Date().toISOString();
    if (terminalTask(task.state)) task.finishedAt ??= task.updatedAt;
    // A synchronous change callback may itself commit an event for this task.
    if (this.latestEvents.get(id) !== cached)
      events = this.historyForUpdate(id);
    this.write(task, type, events);
    return this.get(id);
  }
  journalDirectory(): string {
    return this.directory;
  }
  private historyForUpdate(
    id: string,
  ): Array<TaskJournalEventIndex | TaskJournalEvent> {
    this.assertWritable();
    try {
      return this.readJournal(`${id}.json`).events;
    } catch (error) {
      this.poisoned = true;
      throw error;
    }
  }
  private assertWritable(): void {
    if (this.poisoned)
      throw new Error(
        "task persistence failed; restart and inspect journals before dispatch",
      );
  }
  private write(
    task: DurableTeamTask,
    type: string,
    events: Array<TaskJournalEventIndex | TaskJournalEvent> = [],
  ): void {
    this.assertWritable();
    validateTask(task);
    const old = events.at(-1) as TaskJournalEvent | undefined;
    if (old) validateUpdate(old.task, task);
    const event: TaskJournalEvent = {
      sequence: (old?.sequence ?? 0) + 1,
      at: task.updatedAt,
      type,
      task: structuredClone(task),
    };
    try {
      // 結束時壓縮：之前的事件只留索引，最後一個事件保留完整 task。
      const journal: Journal = terminalTask(task.state)
        ? { schemaVersion: 4, events: [...events.map(indexOf), event] }
        : {
            schemaVersion: task.codingMode ? 3 : 2,
            events: [...(events as TaskJournalEvent[]), event],
          };
      writeTaskJournalAtomic(this.directory, `${task.taskId}.json`, journal);
      this.latestEvents.set(task.taskId, event);
    } catch (error) {
      this.poisoned = true;
      throw error;
    }
  }
}
const STAGES: CodingStage[] = [
  "diagnose",
  "implement",
  "review",
  "verify",
  "ready-to-integrate",
];
function validateCodingState(state: CodingTaskState | undefined): void {
  if (
    !state ||
    !STAGES.includes(state.stage) ||
    !path.isAbsolute(state.repository) ||
    !/^[0-9a-f]{40}$/.test(state.baseSha) ||
    !/^[0-9a-f]{64}$/.test(state.baselineFingerprint) ||
    state.baseline?.headSha !== state.baseSha ||
    state.baseline.repository !== state.repository ||
    !Array.isArray(state.artifacts) ||
    !Array.isArray(state.findings)
  )
    throw new Error("invalid coding task state");
  const ids = new Set<string>();
  for (const artifact of state.artifacts) validateArtifact(artifact, ids);
  const findingIds = new Set<string>();
  for (const finding of state.findings) {
    if (
      !finding.id ||
      findingIds.has(finding.id) ||
      !ids.has(finding.artifactId) ||
      !finding.summary ||
      finding.summary.length > 500 ||
      !/^[0-9a-f]{64}$/.test(finding.versionFingerprint) ||
      !["open", "resolved"].includes(finding.status)
    )
      throw new Error("invalid coding finding");
    findingIds.add(finding.id);
  }
}
function validateArtifact(
  artifact: CodingArtifactRecord,
  ids: Set<string>,
): void {
  if (
    !/^a-[A-Za-z0-9_-]{1,120}$/.test(artifact.id) ||
    ids.has(artifact.id) ||
    !artifact.assignmentId ||
    !["diagnose", "implement", "review", "verify"].includes(artifact.role) ||
    !/^[0-9a-f]{64}$/.test(artifact.versionFingerprint) ||
    !["committed", "uncommitted", "mixed"].includes(artifact.mode) ||
    !/^[0-9a-f]{40}$/.test(artifact.baseSha) ||
    !/^[0-9a-f]{40}$/.test(artifact.headSha) ||
    !Array.isArray(artifact.deliveryPaths) ||
    !Array.isArray(artifact.untracked) ||
    !Array.isArray(artifact.findingIds) ||
    !Array.isArray(artifact.commands) ||
    !["recorded", "missing"].includes(artifact.evidence) ||
    (artifact.driftReason !== undefined &&
      (typeof artifact.driftReason !== "string" ||
        !artifact.driftReason ||
        artifact.driftReason.length > 500)) ||
    (artifact.reportedVerdict !== undefined &&
      !["pass", "changes_requested", "inconclusive"].includes(
        artifact.reportedVerdict,
      )) ||
    [artifact.startVersionFingerprint, artifact.endVersionFingerprint].some(
      (value) => value !== undefined && !/^[0-9a-f]{64}$/.test(value),
    ) ||
    (Boolean(artifact.driftReason) &&
      (artifact.verdict === "pass" || artifact.verificationPassed === true))
  )
    throw new Error("invalid coding artifact");
  ids.add(artifact.id);
}
function requiredBaseline(input: TeamTaskInput): CodingTaskState {
  if (!input.codingBaseline)
    throw new Error("coding task is missing a baseline snapshot");
  return input.codingBaseline;
}
function validDate(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
function validateAgent(a: AgentRecord): void {
  if (
    !a ||
    [a.pane_id, a.terminal_id, a.workspace_id].some(
      (v) => typeof v !== "string" || !v,
    )
  )
    throw new Error("invalid durable Agent identity");
}
function validateTask(t: DurableTeamTask): void {
  if (
    !t ||
    typeof t.taskId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(t.taskId) ||
    !Object.hasOwn(transitions, t.state) ||
    typeof t.originalPrompt !== "string" ||
    !validDate(t.createdAt) ||
    !validDate(t.updatedAt) ||
    !Array.isArray(t.roster) ||
    !Array.isArray(t.assignments) ||
    !Array.isArray(t.turns)
  )
    throw new Error("invalid durable task");
  if (t.roleSnapshot) {
    if (!t.codingMode) throw new Error("role constraints require coding mode");
    validateRoleSnapshot(t.roleSnapshot);
  }
  validateAgent(t.lead);
  for (const a of [t.lead, ...t.roster]) {
    validateAgent(a);
    if (a.workspace_id !== t.workspaceId)
      throw new Error("durable task workspace mismatch");
  }
  const ids = new Set<string>();
  for (const a of t.assignments) {
    if (
      !a.plan ||
      typeof a.plan.id !== "string" ||
      !a.plan.id ||
      ids.has(a.plan.id) ||
      typeof a.plan.instruction !== "string" ||
      !t.roster.some((r) => r.pane_id === a.plan.workerPaneId) ||
      ![
        "pending",
        "assigned",
        "working",
        "blocked",
        "done",
        "failed",
        "cancelled",
      ].includes(a.state) ||
      !validDate(a.createdAt) ||
      !validDate(a.updatedAt)
    )
      throw new Error("invalid durable assignment");
    ids.add(a.plan.id);
    if (a.plan.coding) validateAssignmentCoding(a.plan.coding);
    if (t.codingMode && !a.plan.coding)
      throw new Error("coding assignment is missing role and access");
    if (a.agent) {
      validateAgent(a.agent);
      if (!teamMember(a.agent, t.workspaceId, t.roster))
        throw new Error("assignment workspace mismatch");
    }
  }
  for (const turn of t.turns) {
    validateAgent(turn.agent);
    if (
      !teamMember(turn.agent, t.workspaceId, t.roster) ||
      !["planning", "assignment", "synthesis"].includes(turn.phase) ||
      !["dispatched", "blocked", "uncertain"].includes(turn.state) ||
      (turn.phase === "assignment" && !ids.has(turn.assignmentId!))
    )
      throw new Error("invalid durable turn");
  }
  const questions = new Set<string>();
  if (t.questions !== undefined && !Array.isArray(t.questions))
    throw new Error("invalid question queue");
  for (const q of t.questions ?? []) {
    validateAgent(q.agent);
    if (
      !q.id ||
      questions.has(q.id) ||
      !teamMember(q.agent, t.workspaceId, t.roster) ||
      !["planning", "assignment", "synthesis"].includes(q.phase) ||
      (q.phase === "assignment" && !ids.has(q.assignmentId!)) ||
      typeof q.snapshot !== "string" ||
      q.snapshot.length > 6000 ||
      typeof q.fingerprint !== "string" ||
      !validDate(q.createdAt) ||
      !validDate(q.expiresAt) ||
      ![
        "pending",
        "sending",
        "answered",
        "stale",
        "unknown",
        "cancelled",
      ].includes(q.state)
    )
      throw new Error("invalid durable question");
    questions.add(q.id);
  }
  const writers = new Set(
    t.assignments
      .filter((a) => a.plan.coding?.access === "write")
      .map((a) => a.plan.workerPaneId),
  );
  if (writers.size > 1) throw new Error("coding v1 allows only one writer");
  if (t.codingMode) validateCodingState(t.coding);
  else if (t.coding) throw new Error("coding state without coding mode");
  if (terminalTask(t.state) && t.turns.length)
    throw new Error("terminal task still owns unsettled turns");
}
function validateUpdate(old: DurableTeamTask, next: DurableTeamTask): void {
  assertTaskTransition(old.state, next.state);
  for (const key of [
    "taskId",
    "origin",
    "workspaceId",
    "workspaceIdentity",
    "lead",
    "originalPrompt",
    "roster",
    "createdAt",
    "roleSnapshot",
  ] as const)
    if (JSON.stringify(old[key]) !== JSON.stringify(next[key]))
      throw new Error(`immutable task field: ${key}`);
  if (Boolean(old.codingMode) !== Boolean(next.codingMode))
    throw new Error("immutable task field: codingMode");
  if (
    JSON.stringify(old.coding?.baseline) !==
    JSON.stringify(next.coding?.baseline)
  )
    throw new Error("immutable coding field: baseline");
  if (old.coding && next.coding) {
    for (const artifact of old.coding.artifacts) {
      const kept = next.coding.artifacts.find(
        (item) => item.id === artifact.id,
      );
      if (!kept || JSON.stringify(kept) !== JSON.stringify(artifact))
        throw new Error("coding artifact changed");
    }
    for (const finding of old.coding.findings) {
      const kept = next.coding.findings.find((item) => item.id === finding.id);
      if (
        !kept ||
        kept.summary !== finding.summary ||
        kept.sourceAssignmentId !== finding.sourceAssignmentId ||
        kept.versionFingerprint !== finding.versionFingerprint ||
        (finding.status === "resolved" && kept.status !== "resolved") ||
        (finding.status === "open" &&
          !["open", "resolved"].includes(kept.status))
      )
        throw new Error("coding finding changed");
    }
  }
  for (const q of old.questions ?? []) {
    const nextQuestion = next.questions?.find((v) => v.id === q.id);
    if (!nextQuestion) throw new Error("question history removed");
    for (const field of [
      "agent",
      "phase",
      "assignmentId",
      "snapshot",
      "fingerprint",
      "createdAt",
      "expiresAt",
    ] as const)
      if (JSON.stringify(q[field]) !== JSON.stringify(nextQuestion[field]))
        throw new Error("question identity changed");
    const allowed = {
      pending: ["sending", "stale", "unknown", "cancelled"],
      sending: ["answered", "unknown", "cancelled"],
      answered: [],
      stale: [],
      unknown: ["cancelled"],
      cancelled: [],
    };
    if (
      q.state !== nextQuestion.state &&
      !(allowed[q.state] as string[]).includes(nextQuestion.state)
    )
      throw new Error("invalid question transition");
  }
  for (const a of old.assignments) {
    const b = next.assignments.find((v) => v.plan.id === a.plan.id);
    if (!b || JSON.stringify(a.plan) !== JSON.stringify(b.plan))
      throw new Error("assignment plan changed");
    const allowed: Record<AssignmentState, AssignmentState[]> = {
      pending: ["assigned", "failed", "cancelled"],
      assigned: ["working", "blocked", "failed", "cancelled"],
      working: ["done", "blocked", "failed", "cancelled"],
      blocked: ["working", "done", "failed", "cancelled"],
      done: [],
      failed: [],
      cancelled: [],
    };
    if (a.state !== b.state && !allowed[a.state].includes(b.state))
      throw new Error(`invalid assignment transition ${a.state} -> ${b.state}`);
  }
}
