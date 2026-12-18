import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Card } from "../src/card.js";
import { CardStore } from "../src/card-store.js";
import { CardWorktreeStore } from "../src/card-worktrees.js";
import { createCardNotifier } from "../src/card-notify.js";
import { buildAssignmentPrompt, parseAssignmentPrompt, RESUME_CONTINUATION_NOTE } from "../src/card-handoff.js";
import { buildLogEntry } from "../src/card-events.js";
import { parsePolicy, type LoadedPolicy } from "../src/policy.js";
import { TeamTaskEngine } from "../src/team-task-engine.js";
import { TeamTaskStore } from "../src/team-task-store.js";
import { continueAfterCodingTask, type AutopickSteps } from "../src/autopick.js";
import { runCardCommand, type CardCommandDeps } from "../src/card-command.js";
import { createAutopicker, MACHINE_WAIT_TIMEOUT_MS, machineWaitExpiredEvent, type AutopickReport } from "../src/autopick.js";
import type { LogEntry } from "../src/card-ledger.js";
import {
  AUTO_RESUME_MAX_ATTEMPTS,
  autoResumeCount,
  autoResumedEventId,
  endResume,
  isResumeActive,
  pickAutoResumeCandidate,
  resolveAutoResumeJob,
  runAutoResume,
  tryBeginResume,
  wasAutopickTask,
  type AutoResumeJob,
  type PickAutoResumeInput,
  interruptedEventId,
  recordInterruptedCardTasks,
  resumeCardFlow,
  validateCardResume,
  type ResumeDeps,
  type ResumeTaskView,
} from "../src/card-resume.js";
import type { AgentRecord, WorkspaceRecord } from "../src/types.js";

const ID = "REQ-20261216-resume";
const NOW = "2026-12-16T00:00:00Z";
const REPO = "/example/repo/Proj";
const PROJECT = "local:Proj";
const BODY = "## 描述\n實作功能 X\n\n## 驗收條件\n- X 可用\n";

const agent = (over: Partial<AgentRecord> = {}): AgentRecord => ({
  pane_id: "w9:p1",
  terminal_id: "term-1",
  workspace_id: "w9",
  tab_id: "t1",
  agent: "claude",
  agent_status: "idle",
  ...over,
});

function loaded(): LoadedPolicy {
  const parsed = parsePolicy(`version: 1\nprojects:\n  ${PROJECT}: L1\n`);
  assert.ok(parsed.ok);
  return { status: "loaded", policy: parsed.policy, file: "policy.yml" };
}

function baseCard(over: Partial<Card> = {}): Card {
  return {
    id: ID,
    type: "requirement",
    status: "in_progress",
    title: "接續測試",
    version: 1,
    created: "2026-12-15",
    updated: "2026-12-15",
    projects: [PROJECT],
    tasks: ["task-old"],
    body: BODY,
    ...over,
  } as Card;
}

const tmp = (t: TestContext, prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function world(t: TestContext, options: { card?: Partial<Card>; task?: Partial<ResumeTaskView> | null; allowed?: string[]; agents?: AgentRecord[]; workspaceListed?: boolean; workspaces?: WorkspaceRecord[]; leadKind?: string } = {}) {
  const dir = tmp(t, "card-resume-");
  const rootDir = path.join(dir, "cards");
  fs.mkdirSync(rootDir, { mode: 0o700 });
  const worktreePath = path.join(dir, "wt");
  fs.mkdirSync(worktreePath);
  fs.writeFileSync(path.join(worktreePath, "dirty.txt"), "uncommitted work");
  const store = new CardStore(rootDir);
  assert.ok(store.create(baseCard(options.card)).ok);
  const worktrees = new CardWorktreeStore(path.join(dir, "card-worktrees.json"));
  worktrees.record({ cardId: ID, workspaceId: "w9", sourceWorkspaceId: "w1", path: worktreePath, repoPath: REPO, branch: "card/req" }, NOW);

  const tasks = new Map<string, ResumeTaskView>();
  if (options.task !== null)
    tasks.set("task-old", { taskId: "task-old", state: "blocked", codingMode: true, recovery: { status: "recoverable" }, lead: agent(), ...options.task });
  const agents = options.agents ?? [agent({ agent_status: "idle" })];
  const calls: string[] = [];
  const requests: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const trusted: string[] = [];
  const workspaceListed = options.workspaceListed ?? true;
  const authorized: string[] = [];
  const started: Array<{ prompt: string; options: Parameters<ResumeDeps["startTask"]>[1] }> = [];
  let cancelResult: { state: string; detail?: string } = { state: "cancelled" };

  const port = {
    prepareWorkspaceTrust: (kind: string, paneId: string, cwd?: string) => void trusted.push(`${kind}:${paneId}:${cwd}`),
    listAgentsWithWorkspaceNames: async () => agents,
    request: async (method: string, params?: Record<string, unknown>) => {
      requests.push({ method, params });
      if (method === "workspace.list") return { workspaces: options.workspaces ?? (workspaceListed ? [{ workspace_id: "w9", worktree: { checkout_path: worktreePath } }] : []) };
      if (method === "tab.create") return { root_pane: { pane_id: "w9:p5" } };
      if (method === "workspace.create") return { workspace: { workspace_id: "w12" }, root_pane: { pane_id: "w12:p1" } };
      if (method === "agent.start") {
        const paneId = String(params?.pane_id);
        agents.push(agent({ pane_id: paneId, workspace_id: paneId.split(":")[0]!, terminal_id: "term-new", agent: String(params?.kind), agent_status: "idle" }));
      }
      return {};
    },
  };

  const deps: ResumeDeps = {
    rootDir,
    today: () => "2026-12-16",
    now: () => NOW,
    worktrees,
    task: (id) => tasks.get(id),
    cancelTask: async (id) => (calls.push(`cancel:${id}`), cancelResult),
    port,
    assignments: { record: (input) => void calls.push(`assign:${input.taskId}`) },
    authorize: (id, source) => void authorized.push(`${source}>${id}`),
    allowedWorkspaceIds: options.allowed ?? [],
    resolveLead: () => ({ kind: options.leadKind ?? "claude", args: [] }),
    awaitReady: async (a) => a,
    policy: () => loaded(),
    startTask: async (prompt, taskOptions) => (
      started.push({ prompt, options: taskOptions }),
      { taskId: "task-new", lead: { agent: taskOptions.lead.agent ?? "claude", machine: "local" } }
    ),
  };
  const read = (file: string) => fs.readFileSync(file, "utf8");
  const snapshot = () => ({
    card: read(path.join(rootDir, `${ID}.md`)),
    worktrees: read(path.join(dir, "card-worktrees.json")),
    files: fs.existsSync(worktreePath) ? fs.readdirSync(worktreePath).sort().join(",") : "(missing)",
  });
  return {
    dir, rootDir, worktreePath, store, worktrees, tasks, deps, calls, requests, trusted, authorized, started, agents, snapshot,
    setCancel: (value: { state: string; detail?: string }) => { cancelResult = value; },
  };
}

async function assertRejectedUntouched(t: TestContext, w: ReturnType<typeof world>, pattern: RegExp, methods: string[] = []) {
  const before = w.snapshot();
  await assert.rejects(resumeCardFlow(w.deps, { cardId: ID }), pattern);
  assert.deepEqual(w.snapshot(), before, "no card / worktree / file change");
  assert.deepEqual([w.started, w.calls, w.authorized, w.trusted], [[], [], [], []],
    "no new task, cancellation, assignment, authorization or trust change");
  assert.deepEqual(w.requests.map((r) => r.method), methods, "only expected Herdr reads");
  void t;
}

test("restart records one task_interrupted per card-referenced task; unreferenced ones are ignored", (t) => {
  const w = world(t);
  const reconciled = [
    { taskId: "task-old", recovery: { status: "recoverable" as const } },
    { taskId: "task-team-ask", recovery: { status: "unknown" as const } },
  ];
  const options = { rootDir: w.rootDir, now: () => NOW };
  assert.deepEqual(recordInterruptedCardTasks(reconciled, options).recorded, [`${ID}:task-old`]);
  recordInterruptedCardTasks(reconciled, options);
  const log = w.store.readLog(ID);
  assert.ok(log.ok);
  const interrupted = log.entries.filter((e) => e.event === "task_interrupted");
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0]!.eventId, interruptedEventId("task-old"));
  assert.equal(interrupted[0]!.text, "task task-old 因 bridge 重啟中斷（recovery=recoverable）");
  assert.ok(!log.entries.some((e) => e.text.includes("task-team-ask")));
});

test("restart touches nothing without tasks or a cards directory", (t) => {
  const dir = tmp(t, "card-resume-empty-");
  const missing = path.join(dir, "cards");
  assert.deepEqual(recordInterruptedCardTasks([], { rootDir: missing, now: () => NOW }), { recorded: [], problems: [] });
  assert.deepEqual(recordInterruptedCardTasks([{ taskId: "task-old" }], { rootDir: missing, now: () => NOW }), { recorded: [], problems: [] });
  assert.equal(fs.existsSync(missing), false);
});

test("unusual task ids give valid deterministic event ids", () => {
  const weird = "task-" + "x".repeat(80);
  assert.match(interruptedEventId(weird), /^interrupted-[0-9a-f]{40}$/);
  assert.equal(interruptedEventId(weird), interruptedEventId(weird));
  assert.equal(interruptedEventId("task-abc"), "task-abc-interrupted");
});

test("task_interrupted event validates its fields", () => {
  const base = { event: "task_interrupted" as const, taskId: "task-1", recovery: "unknown" as const, time: NOW, eventId: "e1" };
  assert.equal(buildLogEntry({ ...base, recovery: "bogus" as never }).ok, false);
  assert.equal(buildLogEntry({ ...base, taskId: "bad id" }).ok, false);
  assert.equal(buildLogEntry(base).ok, true);
});

test("interruption is notified once with the resume command and no card text", async (t) => {
  const w = world(t, { card: { notify: "discord:555", body: `${BODY}\n私密內容 SECRET-BODY` } });
  recordInterruptedCardTasks([{ taskId: "task-old", recovery: { status: "unknown" } }], { rootDir: w.rootDir, now: () => NOW });
  const sent: string[] = [];
  const none = async () => undefined;
  const notifier = createCardNotifier({
    store: w.store, now: () => "2026-12-16T00:00:05Z", startedAt: NOW, prUrl: () => undefined,
    discord: async (_thread, text) => void sent.push(text), pane: none, agent: none, log: () => undefined,
  });
  await notifier.tick();
  await notifier.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0], `[bridge 通知] ${ID} · task_interrupted · 任務因 bridge 重啟中斷；用 \`card resume ${ID}\` 接續`);
  assert.ok(!sent[0]!.includes("SECRET-BODY"));
});

test("reconcile() returns the tasks it marked interrupted", async (t) => {
  const dir = tmp(t, "card-resume-engine-");
  const lead = agent({ agent_session: { kind: "id", value: "s" } });
  const store = new TeamTaskStore(path.join(dir, "tasks"));
  store.create({ taskId: "task-old", prompt: "x", lead, workers: [], replan: true, timeoutMs: 500 });
  store.update("task-old", "fixture", (task) => {
    task.state = "running";
  });
  const engine = new TeamTaskEngine(store, { listAgentsWithWorkspaceNames: async () => [lead] } as never, new Set());
  const result = await engine.reconcile();
  assert.deepEqual(result.map((task) => [task.taskId, task.state, task.recovery?.status]), [["task-old", "blocked", "recoverable"]]);
  assert.equal((await engine.reconcile()).length, 1);
});

test("resume prompt stays parsable and ends with the continuation note", () => {
  const card = baseCard();
  const plain = buildAssignmentPrompt(card);
  const resume = buildAssignmentPrompt(card, { resume: true });
  assert.ok(plain.ok && resume.ok);
  assert.ok(!plain.prompt.includes(RESUME_CONTINUATION_NOTE) && resume.prompt.startsWith(plain.prompt));
  assert.ok(resume.prompt.endsWith(RESUME_CONTINUATION_NOTE));
  assert.deepEqual(parseAssignmentPrompt(resume.prompt, ID), parseAssignmentPrompt(plain.prompt, ID));
});

for (const [label, card, pattern] of [
  ["a card that is not in_progress", { status: "ready" }, /in_progress/],
  ["a readonly card", { mode: "readonly" }, /readonly/],
  ["a card without tasks", { tasks: [] }, /沒有任何 task/],
] as Array<[string, Partial<Card>, RegExp]>)
  test(`resume rejects ${label}, with no change`, async (t) => {
    await assertRejectedUntouched(t, world(t, { card }), pattern);
  });

for (const [label, task, pattern] of [
  ["running", { state: "running", recovery: undefined }, /running/],
  ["blocked without restart recovery", { state: "blocked", recovery: undefined }, /不是 bridge 重啟/],
  ["cancelling without restart recovery", { state: "cancelling", recovery: undefined }, /cancelling/],
  ["completed", { state: "completed" }, /completed/],
  ["failed", { state: "failed" }, /failed/],
  ["not a coding task", { codingMode: false }, /coding/],
] as Array<[string, Partial<ResumeTaskView>, RegExp]>)
  test(`resume rejects a last task that is ${label}, with no change`, async (t) => {
    await assertRejectedUntouched(t, world(t, { task }), pattern);
  });

test("resume rejects when the last task is missing from the task store", async (t) => {
  await assertRejectedUntouched(t, world(t, { task: null }), /找不到/);
});

test("resume rejects a missing worktree index or directory, with no change", async (t) => {
  const gone = world(t);
  fs.rmSync(gone.worktreePath, { recursive: true });
  await assertRejectedUntouched(t, gone, /worktree 目錄已不存在/);
  const none = world(t);
  none.deps.worktrees = { active: () => undefined, updateWorkspaceId: () => { throw new Error("must not"); } } as never;
  await assertRejectedUntouched(t, none, /沒有作用中的 worktree/);
});

test("resume enforces the workspace allow-list", async (t) => {
  await assertRejectedUntouched(t, world(t, { allowed: ["w1"] }), /worktree 的 workspace 不在授權名單/, ["workspace.list"]);
  const caller = world(t, { allowed: ["w9"] });
  const before = caller.snapshot();
  await assert.rejects(resumeCardFlow(caller.deps, { cardId: ID, callerWorkspaceId: "w77" }), /下指令的 workspace/);
  assert.deepEqual(caller.snapshot(), before);
  const ok = world(t, { allowed: ["w9", "w1"] });
  assert.doesNotThrow(() => validateCardResume(ok.deps, { cardId: ID, callerWorkspaceId: "w1" }));
});

test("resume rejects invalid prompt or roles before side effects", async (t) => {
  const noDescription = world(t, { card: { body: "沒有描述" } });
  await assertRejectedUntouched(t, noDescription, /描述/);
  const roles = world(t);
  roles.deps.validateRoleCard = () => { throw new Error("卡片角色指定無效"); };
  await assertRejectedUntouched(t, roles, /角色/);
});

test("resume stops when the old task stays in cancelling", async (t) => {
  const w = world(t);
  w.setCancel({ state: "cancelling", detail: "舊 turn 尚未停下" });
  const before = w.snapshot();
  await assert.rejects(resumeCardFlow(w.deps, { cardId: ID }), /仍在 cancelling.*舊 turn 尚未停下/);
  assert.deepEqual(w.snapshot(), before);
  assert.deepEqual(w.calls, ["cancel:task-old"]);
  assert.equal(w.started.length, 0);
  assert.deepEqual(w.requests.map((r) => r.method), ["workspace.list"]);
});

test("resume refuses while an agent in the worktree workspace is working or blocked", async (t) => {
  for (const status of ["working", "blocked"] as const) {
    const w = world(t, { agents: [agent({ pane_id: "w9:p2", terminal_id: "other", agent_status: status })] });
    await assert.rejects(resumeCardFlow(w.deps, { cardId: ID }), /還有 Agent 在工作.*w9:p2/);
    assert.equal(w.started.length, 0);
    assert.deepEqual(w.requests.map((r) => r.method), ["workspace.list"]);
    assert.equal((w.store.read(ID) as { card: Card }).card.tasks?.length, 1);
  }
});

test("resume reuses the idle Lead, worktree and uncommitted files", async (t) => {
  const w = world(t);
  const before = w.snapshot();
  const outcome = await resumeCardFlow(w.deps, { cardId: ID, callerWorkspaceId: "w1" });
  assert.equal(outcome.leadMode, "reused");
  assert.equal(outcome.taskId, "task-new");
  assert.equal(outcome.cancelledPrevious, true);
  assert.deepEqual(w.calls, ["cancel:task-old", "assign:task-new"]);
  assert.equal(w.started.length, 1);
  assert.deepEqual([w.started[0]!.options.workspaceId, w.started[0]!.options.lead.pane_id], ["w9", "w9:p1"]);
  assert.ok(w.started[0]!.prompt.includes(RESUME_CONTINUATION_NOTE));
  assert.deepEqual(w.requests.map((r) => r.method), ["workspace.list"]);
  assert.equal(w.snapshot().worktrees, before.worktrees);
  assert.equal(w.snapshot().files, before.files);
  assert.equal(fs.readFileSync(path.join(w.worktreePath, "dirty.txt"), "utf8"), "uncommitted work");
  const read = w.store.read(ID);
  assert.ok(read.ok);
  assert.equal(read.card.status, "in_progress");
  assert.deepEqual(read.card.tasks, ["task-old", "task-new"]);
  const log = w.store.readLog(ID);
  assert.ok(log.ok);
  assert.deepEqual(log.entries.map((e) => e.eventId).filter((id) => id.startsWith("task-new")), ["task-new-resumed", "task-new-assigned", "task-new-started"]);
  assert.equal(outcome.level, "L1");
});

test("resume starts a new Lead pane in the worktree workspace and pre-trusts agy", async (t) => {
  const w = world(t, { agents: [], leadKind: "agy", task: { lead: agent({ agent: "agy" }) } });
  const outcome = await resumeCardFlow(w.deps, { cardId: ID });
  assert.equal(outcome.leadMode, "started");
  assert.deepEqual(w.requests.map((r) => r.method), ["workspace.list", "tab.create", "agent.start"]);
  assert.deepEqual(w.requests[1]!.params, { workspace_id: "w9", cwd: w.worktreePath, focus: false });
  assert.deepEqual(w.trusted, [`agy:w9:p5:${w.worktreePath}`]);
  assert.deepEqual([w.started[0]!.options.workspaceId, w.started[0]!.options.lead.pane_id], ["w9", "w9:p5"]);
});

test("resume reopens a closed workspace, updates the index and authorizes it", async (t) => {
  const w = world(t, { agents: [], workspaceListed: false, task: { state: "cancelled" } });
  const outcome = await resumeCardFlow(w.deps, { cardId: ID });
  assert.equal(outcome.workspaceId, "w12");
  assert.deepEqual(w.calls, ["assign:task-new"], "an already cancelled task is not cancelled again");
  assert.equal(w.requests[1]!.method, "workspace.create");
  assert.equal(w.requests[1]!.params?.cwd, w.worktreePath);
  assert.equal(w.worktrees.active(ID)?.workspaceId, "w12");
  assert.deepEqual(w.authorized, ["w1>w12"]);
  assert.equal(w.started[0]!.options.workspaceId, "w12");
  assert.equal(outcome.cancelledPrevious, false);
});

const reusedWorkspace: WorkspaceRecord = { workspace_id: "w9", worktree: { checkout_path: "/example/other-checkout" } };

for (const status of ["working", "blocked"] as const) {
  test(`resume reopens a reused workspace id despite a ${status} agent and a matching idle pane`, async (t) => {
    const w = world(t, {
      allowed: ["w1"],
      agents: [agent(), agent({ pane_id: "w9:p2", agent_status: status })],
      workspaces: [reusedWorkspace],
    });
    w.deps.port.listAgentsWithWorkspaceNames = async () => {
      assert.equal(w.requests.at(-1)?.method, "agent.start", "only look up agents after starting the new Lead");
      return w.agents;
    };
    const outcome = await resumeCardFlow(w.deps, { cardId: ID, callerWorkspaceId: "w1" });
    assert.equal(outcome.leadMode, "started");
    assert.equal(outcome.workspaceId, "w12");
    assert.deepEqual(w.calls, ["cancel:task-old", "assign:task-new"]);
    assert.deepEqual(w.requests.map((r) => r.method), ["workspace.list", "workspace.create", "agent.start"]);
    assert.equal(w.requests[1]!.params?.cwd, w.worktreePath);
    assert.equal(w.worktrees.active(ID)?.workspaceId, "w12");
    assert.deepEqual(w.authorized, ["w1>w12"]);
    assert.equal(w.started.length, 1);
    assert.deepEqual([w.started[0]!.options.workspaceId, w.started[0]!.options.lead.pane_id], ["w12", "w12:p1"]);
  });
}

test("resume reopens a workspace whose matching id lacks checkout information", async (t) => {
  const w = world(t, { workspaces: [{ workspace_id: "w9" }] });
  const outcome = await resumeCardFlow(w.deps, { cardId: ID });
  assert.equal(outcome.workspaceId, "w12");
  assert.deepEqual(w.requests.map((r) => r.method), ["workspace.list", "workspace.create", "agent.start"]);
});

test("resume uses the source allowlist entry to reopen a closed workspace", async (t) => {
  const w = world(t, { allowed: ["w1"], workspaceListed: false });
  const outcome = await resumeCardFlow(w.deps, { cardId: ID, callerWorkspaceId: "w1" });
  assert.equal(outcome.workspaceId, "w12");
  assert.deepEqual(w.requests.map((r) => r.method), ["workspace.list", "workspace.create", "agent.start"]);
  assert.deepEqual(w.authorized, ["w1>w12"]);
});

test("resume rejects an allowlisted reused id before cancelling when the source is unauthorized", async (t) => {
  const w = world(t, { allowed: ["w9"], workspaces: [reusedWorkspace] });
  await assertRejectedUntouched(t, w, /worktree 的 workspace 不在授權名單/, ["workspace.list"]);
});

test("resume rejects before listing when neither recorded workspace id is authorized", async (t) => {
  const w = world(t, { allowed: ["w2"] });
  await assertRejectedUntouched(t, w, /worktree 的 workspace 不在授權名單/);
});

test("resume fails closed before cancelling when the workspace list throws or is malformed", async (t) => {
  const unavailable = world(t);
  unavailable.deps.port.listWorkspaces = async () => { throw new Error("Herdr unavailable"); };
  await assertRejectedUntouched(t, unavailable, /Herdr unavailable/);

  const malformed = world(t);
  malformed.deps.port.request = async (method) => {
    malformed.requests.push({ method });
    return { workspaces: {} };
  };
  await assertRejectedUntouched(t, malformed, /缺少 workspace 清單/, ["workspace.list"]);
});

test("resume preserves busy refusal, Lead reuse and tab creation for a normalized checkout match", async (t) => {
  const normalizedWorld = (agents: AgentRecord[]) => {
    const w = world(t, { allowed: ["w9"], agents });
    w.deps.port.listWorkspaces = async () => [{ workspace_id: "w9", worktree: { checkout_path: `${w.worktreePath}/` } }];
    return w;
  };

  const busy = normalizedWorld([agent({ agent_status: "blocked" })]);
  await assert.rejects(resumeCardFlow(busy.deps, { cardId: ID }), /還有 Agent 在工作/);
  assert.deepEqual(busy.requests, []);
  assert.equal(busy.started.length, 0);

  const idle = normalizedWorld([agent()]);
  const reused = await resumeCardFlow(idle.deps, { cardId: ID });
  assert.equal(reused.leadMode, "reused");
  assert.equal(idle.started[0]!.options.lead.pane_id, "w9:p1");
  assert.deepEqual(idle.requests, []);

  const missingLead = normalizedWorld([]);
  const opened = await resumeCardFlow(missingLead.deps, { cardId: ID });
  assert.equal(opened.workspaceId, "w9");
  assert.deepEqual(missingLead.requests.map((r) => r.method), ["tab.create", "agent.start"]);
  assert.equal(missingLead.started[0]!.options.lead.pane_id, "w9:p5");
});

test("resume does not dispatch when a restarted Lead never becomes ready", async (t) => {
  const w = world(t, { agents: [] });
  w.deps.awaitReady = async () => undefined;
  await assert.rejects(resumeCardFlow(w.deps, { cardId: ID }), /沒有就緒/);
  assert.equal(w.started.length, 0);
  assert.equal((w.store.read(ID) as { card: Card }).card.tasks?.length, 1);
});

test("worktree store refuses a workspace another live worktree uses", (t) => {
  const w = world(t);
  const other = path.join(w.dir, "other-wt");
  fs.mkdirSync(other);
  w.worktrees.record({ cardId: "REQ-20261216-other", workspaceId: "w20", sourceWorkspaceId: "w1", path: other, repoPath: REPO, branch: "card/other" }, NOW);
  assert.throws(() => w.worktrees.updateWorkspaceId(ID, "w20"), /already recorded/);
  assert.throws(() => w.worktrees.updateWorkspaceId(ID, "bad id"), /invalid/);
  assert.equal(w.worktrees.updateWorkspaceId(ID, "w21").workspaceId, "w21");
});

function fakeSteps(options: { merged?: boolean } = {}) {
  const commands: string[] = [];
  const steps: AutopickSteps = {
    startLead: async () => ({ close: async () => undefined }),
    command: async (text) => (commands.push(text), "ok"),
    waitTask: async () => ({ completed: true, detail: "completed" }),
    waitCardDone: async () => true,
    loop: async () => (commands.push("loop"), { merged: options.merged ?? true, text: "loop 結束：已 merge" }),
  };
  return { steps, commands };
}

for (const [level, expected, lastStep] of [
  ["L0", [`card commit ${ID}`], "commit"],
  ["L1", [`card commit ${ID}`, `card pr ${ID}`], "pr"],
  ["L2", [`card commit ${ID}`, `card pr ${ID}`, "loop"], "loop"],
] as const)
  test(`after a resumed task, ${level} continues to ${lastStep}`, async () => {
    const { steps, commands } = fakeSteps();
    const report = await continueAfterCodingTask({ card: baseCard(), project: PROJECT, level }, steps, undefined, ["resume"]);
    assert.deepEqual(commands, [...expected]);
    assert.equal(report.outcome, "reached");
    assert.equal(report.lastStep, lastStep);
    assert.equal(report.log[0], "resume");
  });

test("continuation stops without committing when the task did not complete", async () => {
  const { steps, commands } = fakeSteps();
  steps.waitTask = async () => ({ completed: false, detail: "blocked" });
  const report = await continueAfterCodingTask({ card: baseCard(), project: PROJECT, level: "L2" }, steps, undefined);
  assert.equal(report.outcome, "stopped");
  assert.equal(report.lastStep, "task");
  assert.deepEqual(commands, []);
});

// ───────────── 第 3 點：自動接續（ISSUE-271） ─────────────

let entrySeq = 0;
const entry = (event: string, text = ""): LogEntry => ({ time: NOW, event, text, eventId: `${event}-${++entrySeq}` });
const picked = (): LogEntry[] => [entry("autopick_picked", "bridge 已撿起卡片"), entry("started", "開始執行 task task-old")];
const AUTO_POLICY = (extra = "") => {
  const parsed = parsePolicy(`${extra}version: 1\nprojects:\n  ${PROJECT}: L1\nautopick:\n  ${PROJECT}: ${REPO}\n`);
  assert.ok(parsed.ok);
  return parsed.policy;
};
const view: ResumeTaskView = { taskId: "task-old", state: "blocked", codingMode: true, recovery: { status: "recoverable" }, lead: agent() };

function pickInput(over: Partial<PickAutoResumeInput> = {}, wt = os.tmpdir()): PickAutoResumeInput {
  return {
    policy: AUTO_POLICY(),
    cards: [baseCard()],
    skip: new Set(),
    entries: () => picked(),
    task: () => view,
    worktree: () => ({ path: wt, repoPath: REPO }),
    ...over,
  };
}

test("auto_resumed event validates and its event id always fits 64 chars", () => {
  const built = buildLogEntry({ event: "auto_resumed", fromTaskId: "task-1", time: NOW, eventId: "x-1" });
  assert.ok(built.ok);
  assert.equal(buildLogEntry({ event: "auto_resumed", fromTaskId: "bad id", time: NOW, eventId: "x-2" }).ok, false);
  for (const id of ["task-1", "a".repeat(51), "a".repeat(52), "a".repeat(80)]) {
    const eventId = autoResumedEventId(id);
    assert.ok(eventId.length <= 64 && /^[A-Za-z0-9_-]{1,64}$/.test(eventId), eventId);
    assert.equal(autoResumedEventId(id), eventId);
  }
  assert.equal(autoResumedEventId("task-1"), "task-1-auto-resumed");
});

test("wasAutopickTask finds the autopick origin of the exact task", () => {
  assert.equal(wasAutopickTask(picked(), "task-old"), true);
  assert.equal(wasAutopickTask([entry("assigned", "x"), entry("started", "開始執行 task task-old")], "task-old"), false);
  assert.equal(wasAutopickTask([...picked(), entry("resumed"), entry("started", "開始執行 task task-2")], "task-2"), false);
  assert.equal(wasAutopickTask([...picked(), entry("started", "開始執行 task task-2")], "task-2"), false);
  assert.equal(wasAutopickTask([entry("autopick_picked", "x")], "task-old"), true);
  const ten = [entry("autopick_picked", "x"), entry("started", "開始執行 task task-10"), entry("started", "開始執行 task task-1")];
  assert.equal(wasAutopickTask(ten, "task-10"), true);
  assert.equal(wasAutopickTask(ten, "task-1"), false);
});

test("pickAutoResumeCandidate picks the earliest interrupted autopick card", () => {
  const a = baseCard({ id: "REQ-20261216-b", created: "2026-12-14" });
  const b = baseCard({ id: "REQ-20261216-a", created: "2026-12-14" });
  const c = baseCard({ id: "REQ-20261216-c", created: "2026-12-10" });
  const job = pickAutoResumeCandidate(pickInput({ cards: [a, b, c] }));
  assert.equal(job?.card.id, "REQ-20261216-c");
  assert.equal(job?.fromTaskId, "task-old");
  assert.equal(job?.project, PROJECT);
  assert.equal(job?.level, "L1");
  assert.equal(pickAutoResumeCandidate(pickInput({ cards: [a, b] }))?.card.id, "REQ-20261216-a");
  assert.equal(AUTO_RESUME_MAX_ATTEMPTS, 1);
});

test("pickAutoResumeCandidate skips every ineligible card", () => {
  const none = (over: Partial<PickAutoResumeInput>) => assert.equal(pickAutoResumeCandidate(pickInput(over)), undefined);
  none({ policy: AUTO_POLICY("auto_resume: false\n") });
  const plain = parsePolicy(`version: 1\nprojects:\n  ${PROJECT}: L1\n`);
  assert.ok(plain.ok);
  none({ policy: plain.policy });
  none({ entries: () => [entry("assigned", "x"), entry("started", "開始執行 task task-old")] });
  none({ skip: new Set([ID]) });
  none({ isBusy: () => true });
  none({ cards: [baseCard({ status: "ready" })] });
  none({ cards: [baseCard({ mode: "readonly" })] });
  none({ cards: [baseCard({ tasks: [] })] });
  none({ task: () => ({ ...view, recovery: undefined }) });
  none({ task: () => ({ ...view, state: "running" }) });
  none({ task: () => ({ ...view, codingMode: false }) });
  none({ task: () => undefined });
  none({ worktree: () => undefined });
  none({ worktree: () => ({ path: path.join(os.tmpdir(), "no-such-dir-resume-test"), repoPath: REPO }) });
  none({ entries: () => undefined });
});

test("the auto-resume cap survives a restart because it is counted from the ledger", (t) => {
  const dir = tmp(t, "card-auto-cap-");
  const rootDir = path.join(dir, "cards");
  fs.mkdirSync(rootDir, { mode: 0o700 });
  assert.ok(new CardStore(rootDir).create(baseCard()).ok);
  const first = new CardStore(rootDir);
  const appended = first.appendLog(ID, picked());
  assert.ok(appended.ok, JSON.stringify(appended));
  const read = (store: CardStore) => {
    const log = store.readLog(ID);
    assert.ok(log.ok);
    return log.entries;
  };
  assert.equal(autoResumeCount(read(new CardStore(rootDir))), 0);
  assert.ok(pickAutoResumeCandidate(pickInput({ entries: () => read(new CardStore(rootDir)) })));
  assert.ok(first.recordEvent(ID, { event: "auto_resumed", fromTaskId: "task-old", time: NOW, eventId: autoResumedEventId("task-old") }).ok);
  const fresh = new CardStore(rootDir);
  assert.equal(autoResumeCount(read(fresh)), 1);
  assert.equal(pickAutoResumeCandidate(pickInput({ entries: () => read(fresh) })), undefined);
  assert.ok(pickAutoResumeCandidate(pickInput({ entries: () => read(fresh), maxAttempts: 2 })));
});

function jobFor(): AutoResumeJob {
  return { card: baseCard(), project: PROJECT, repoPath: REPO, level: "L1", fromTaskId: "task-old" };
}

test("runAutoResume records first, resumes, then continues like autopick", async () => {
  const { steps, commands } = fakeSteps();
  const order: string[] = [];
  const report = await runAutoResume(jobFor(), {
    steps,
    recordAutoResumed: () => (order.push("record"), true),
    resume: async () => void order.push("resume"),
  });
  assert.deepEqual(order, ["record", "resume"]);
  assert.deepEqual(commands, [`card commit ${ID}`, `card pr ${ID}`]);
  assert.equal(report.outcome, "reached");
  assert.equal(report.log[0], "resume");
});

test("runAutoResume does not resume when the record fails or throws", async () => {
  for (const record of [() => false, () => { throw new Error("disk"); }]) {
    const { steps, commands } = fakeSteps();
    let resumed = false;
    const report = await runAutoResume(jobFor(), { steps, recordAutoResumed: record, resume: async () => void (resumed = true) });
    assert.equal(resumed, false);
    assert.equal(report.outcome, "failed");
    assert.match(report.reason ?? "", /沒有接續/);
    assert.deepEqual(commands, []);
  }
});

test("runAutoResume reports a failed resume without commit, pr or loop", async () => {
  const { steps, commands } = fakeSteps();
  const report = await runAutoResume({ ...jobFor(), level: "L2" }, {
    steps,
    recordAutoResumed: () => true,
    resume: async () => { throw new Error("Lead 沒有就緒"); },
  });
  assert.equal(report.outcome, "failed");
  assert.match(report.reason ?? "", /自動接續失敗：Lead 沒有就緒/);
  assert.deepEqual(commands, []);
});

test("auto-resume shares the autopick single-card queue", async () => {
  const ready = baseCard({ id: "REQ-20261216-ready", status: "ready", tasks: [], projects: [PROJECT] });
  const policy = AUTO_POLICY();
  const events: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reports: AutopickReport[] = [];
  const attemptedByPick: ReadonlySet<string>[] = [];
  const { steps } = fakeSteps();
  steps.startLead = async () => (events.push("autopick-start"), { close: async () => undefined });
  const picker = createAutopicker({
    policy: () => ({ status: "loaded", policy, file: "policy.yml" }),
    readyCards: () => [ready],
    steps,
    onReport: (report) => void reports.push(report),
    autoResume: {
      pick: (_policy, skip) => {
        attemptedByPick.push(new Set(skip));
        return pickAutoResumeCandidate(pickInput({ policy, skip }));
      },
      run: async (job) => {
        events.push(`resume-start:${job.card.id}`);
        await gate;
        events.push("resume-end");
        return { cardId: job.card.id, project: job.project, level: job.level, outcome: "reached", lastStep: "pr", log: ["resume"] };
      },
    },
  });
  const first = picker.tick();
  assert.ok(first);
  assert.equal(picker.tick(), undefined);
  assert.deepEqual(events, [`resume-start:${ID}`]);
  release();
  await first;
  assert.equal(picker.busy, false);
  assert.deepEqual(events, [`resume-start:${ID}`, "resume-end"]);
  const second = picker.tick();
  assert.ok(second);
  await second;
  assert.ok(events.includes("autopick-start"));
  assert.equal(reports.length, 2);
  assert.equal(reports[0]!.cardId, ID);
  assert.equal(events.filter((item) => item.startsWith("resume-start")).length, 1);
  assert.ok(attemptedByPick.at(-1)?.has(ID));
});

test("the resume lock prevents concurrent resumes of one card", () => {
  assert.equal(isResumeActive("REQ-lock"), false);
  assert.equal(tryBeginResume("REQ-lock"), true);
  assert.equal(isResumeActive("REQ-lock"), true);
  assert.equal(tryBeginResume("REQ-lock"), false);
  endResume("REQ-lock");
  assert.equal(isResumeActive("REQ-lock"), false);
  assert.equal(tryBeginResume("REQ-lock"), true);
  endResume("REQ-lock");
});

test("card policy shows auto_resume on by default and off when disabled", async () => {
  const text = async (policy: PickAutoResumeInput["policy"]) =>
    runCardCommand(["policy"], { policy: () => ({ status: "loaded", policy, file: "policy.yml" }) } as unknown as CardCommandDeps);
  assert.match(await text(AUTO_POLICY()), /重啟後自動接續（auto_resume）：開啟/);
  assert.match(await text(AUTO_POLICY("auto_resume: false\n")), /auto_resume）：關閉.*auto_resume: false/);
});

test("auto-resume waits before recording its single attempt", async () => {
  let disconnected = true;
  const entries = picked();
  const wait = "machine 已斷線（pod）";
  let notices = 0;
  let resumes = 0;
  const { steps } = fakeSteps();
  const picker = createAutopicker({
    policy: () => ({ status: "loaded", policy: AUTO_POLICY(), file: "policy.yml" }),
    readyCards: () => [],
    steps,
    isMachineDisconnected: () => disconnected,
    onMachineWait: () => notices++,
    onReport: () => {},
    autoResume: {
      pick: (policy, skip) => pickAutoResumeCandidate(pickInput({ policy, skip, entries: () => entries })),
      roleGate: () => disconnected ? wait : undefined,
      run: (job) => runAutoResume(job, {
        steps,
        preflight: () => { if (disconnected) throw new Error(wait); },
        recordAutoResumed: () => (entries.push(entry("auto_resumed")), true),
        resume: async () => { resumes++; },
      }),
    },
  });
  picker.tick();
  picker.tick();
  assert.equal(autoResumeCount(entries), 0);
  assert.equal(notices, 1);
  disconnected = false;
  await picker.tick();
  picker.tick();
  assert.equal(resumes, 1);
  assert.equal(autoResumeCount(entries), AUTO_RESUME_MAX_ATTEMPTS);
  assert.equal(pickAutoResumeCandidate(pickInput({ entries: () => entries })), undefined);
});

test("a disconnect at auto-resume preflight leaves the ledger untouched", async () => {
  const { steps } = fakeSteps();
  const report = await runAutoResume(jobFor(), {
    steps,
    preflight: () => { throw new Error("machine 已斷線（pod）"); },
    recordAutoResumed: () => assert.fail("preflight must precede recording"),
    resume: async () => assert.fail("preflight must precede resume"),
  });
  assert.equal(report.disconnectedMachine, "pod");
});

test("a disconnect after recording auto-resume is a regular failure", async () => {
  const { steps, commands } = fakeSteps();
  const entries: LogEntry[] = [];
  const report = await runAutoResume(jobFor(), {
    steps,
    recordAutoResumed: () => (entries.push(entry("auto_resumed")), true),
    resume: async () => { throw new Error("machine 已斷線（pod）"); },
  });
  assert.equal(autoResumeCount(entries), 1);
  assert.equal(report.outcome, "failed");
  assert.equal(report.reason, "自動接續失敗：machine 已斷線（pod）");
  assert.equal(report.disconnectedMachine, undefined);
  assert.deepEqual(commands, []);
});

test("manual resume releases its lock before offering eligible cards automatic continuation", async (t) => {
  const rootDir = tmp(t, "resume-wait-");
  const error = new Error("卡片角色指定無效：verify：machine 已斷線（pod），不會 fallback 到本機，連線後再重試");
  const { steps } = fakeSteps();
  const eligible = baseCard();
  const other = baseCard({ id: "REQ-20261218-other" });
  let now = 0;
  let disconnected = true;
  const expired: ReturnType<typeof machineWaitExpiredEvent>[] = [];
  const picker = createAutopicker({
    policy: () => ({ status: "loaded", policy: AUTO_POLICY(), file: "policy.yml" }),
    readyCards: () => [],
    steps,
    now: () => now,
    isMachineDisconnected: () => disconnected,
    onMachineWaitExpired: (_card, info) => expired.push(machineWaitExpiredEvent(info.machine, info.waitedMs, NOW, "expired")),
    onReport: () => {},
    autoResume: {
      pick: (policy, skip) => pickAutoResumeCandidate(pickInput({ policy, skip })),
      roleGate: () => disconnected ? error.message : undefined,
      canWait: () => true,
      run: async () => assert.fail("expired cards must not run"),
    },
  });
  const deps = {
    rootDir,
    today: () => NOW.slice(0, 10),
    now: () => NOW,
    resumeCard: async () => { throw error; },
    onResumeMachineDisconnected: (id: string, machine: string) => {
      assert.equal(isResumeActive(id), false);
      const card = id === eligible.id ? eligible : other;
      const input = pickInput({ entries: () => id === eligible.id ? picked() : [] });
      return Boolean(resolveAutoResumeJob(card, input) && picker.waitForMachineResume(card, machine));
    },
  } as unknown as CardCommandDeps;
  await assert.rejects(runCardCommand(["resume", eligible.id], deps),
    (caught) => caught instanceof Error && caught.message === `${error.message}\nmachine 連回來後會自動接續`);
  await assert.rejects(runCardCommand(["resume", other.id], deps), (caught) => caught === error);
  now = MACHINE_WAIT_TIMEOUT_MS;
  picker.tick();
  disconnected = false;
  assert.equal(picker.tick(), undefined);
  assert.equal(picker.waitForMachineResume(eligible, "pod"), false);
  assert.equal(expired.length, 1);
  assert.match(expired[0] && "code" in expired[0] ? expired[0].code ?? "" : "", /^machine_wait_expired$/);
});
