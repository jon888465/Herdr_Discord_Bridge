import test from "node:test";
import assert from "node:assert/strict";
import type { Card } from "../src/card.js";
import type { CardWorktree } from "../src/card-worktrees.js";
import type { OpenFinding } from "../src/card-fix.js";
import { fixCardWorktree, type FixWiringDeps } from "../src/card-fix-wiring.js";
import type { AgentRecord } from "../src/types.js";
import { CardFixerStore, type CardFixer } from "../src/card-fixers.js";
import { localWorkspacePort, withWorkspace, type LocalWorkspacePort } from "../src/card-workspace.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formalWriterRecord } from "./card-author-fixtures.js";

const card: Card = {
  id: "REQ-20261104-export",
  type: "requirement",
  status: "done",
  title: "加入匯出功能",
  version: 1,
  created: "2026-11-04",
  updated: "2026-11-04",
  body: "# x\n\n## 描述\n內容\n\n## 驗收條件\n- 可以下載\n",
};

const worktree: CardWorktree = {
  cardId: card.id,
  workspaceId: "w7",
  sourceWorkspaceId: "w1",
  path: "/Users/example/.herdr/worktrees/repo/card-req-20261104-export",
  repoPath: "/Users/example/git_wk/repo",
  branch: `card/${card.id}`,
  createdAt: "2026-11-04T01:00:00Z",
};

const author: AgentRecord = {
  pane_id: "w7:p1",
  terminal_id: "term_author",
  workspace_id: "w7",
  tab_id: "w7:t1",
  agent: "claude",
  agent_status: "idle",
};

const findings: OpenFinding[] = [
  { id: "F1", severity: "high", path: "src/a.ts", summary: "x", round: 1 },
];

const sess = (value: string) => ({ kind: "id", value });
const A = "a".repeat(40);
const B = "b".repeat(40);

type Turn = { session?: { kind: string; value: string }; herdr?: { kind: string; value: string } };
function setup(overrides: Partial<FixWiringDeps> = {}, turn: Turn = {}) {
  const log: string[] = [];
  const recorded: CardFixer[] = [];
  const states = [{ head: A, dirty: false }, { head: B, dirty: false }];
  let fixerAgent: AgentRecord = { ...author, pane_id: "w20:p9", terminal_id: "term_new", workspace_id: "w20", ...(turn.herdr ? { agent_session: turn.herdr as never } : {}) };
  const deps: FixWiringDeps = {
    worktrees: { active: () => worktree },
    assignments: { forCard: () => [{ taskId: "task-1" }, { taskId: "task-2" }] },
    taskLead: (taskId) => (taskId === "task-2" ? author : undefined),
    taskWriter: () => formalWriterRecord("agy", sess("writer-session")),
    workspace: { create: async (cwd, label) => (log.push(`create:${cwd}:${label}`), { workspaceId: "w20", paneId: "w20:p1" }), close: async (id) => void log.push(`close:${id}`) },
    fixers: { record: (entry) => void recorded.push(entry), forTask: () => [] },
    now: () => "2026-12-03T00:00:00Z",
    flow: {
      panePort: {
        request: async (method, params) => {
          if (method === "pane.layout") return { layout: { panes: [{ pane_id: (params as { pane_id: string }).pane_id, rect: { width: 200, height: 40 } }] } };
          if (method === "pane.split") return { pane: { pane_id: "w20:p9", workspace_id: "w20", terminal_id: "term_new" } };
          return method === "pane.get" ? { pane: { terminal_id: "term_new" } } : {};
        },
        listAgentsWithWorkspaceNames: async () => [fixerAgent],
      },
      startAgent: async (start) => (log.push(`start:${start.kind}:${start.paneId}`), (fixerAgent = { ...fixerAgent, agent: start.kind })),
      runTurn: async () => ({ state: "done", text: JSON.stringify({ fixed: ["F1"], skipped: [] }), ...(turn.session ? { session: turn.session } : {}) }),
      state: async () => states.shift() ?? { head: B, dirty: false },
      changedFiles: async () => ["src/a.ts"],
      readyTimeoutMs: 200,
      readyPollMs: 2,
    },
    ...overrides,
  };
  return { deps, log, recorded };
}
const run = (deps: FixWiringDeps, agent?: string) => fixCardWorktree(deps, card, { round: 2, findings, ...(agent ? { agent } : {}) });
const lead = (patch: Partial<AgentRecord>) => ({ taskLead: () => ({ ...author, ...patch }) });

test("without an active worktree, or without a recorded Lead, the fix is refused before anything is created", async () => {
  for (const [overrides, reason] of [[{ worktrees: { active: () => undefined } }, /沒有作用中的 worktree/], [{ assignments: { forCard: () => [] } }, /Lead/], [{ taskLead: () => undefined }, /Lead/]] as const) {
    const h = setup(overrides);
    await assert.rejects(run(h.deps), reason);
    assert.deepEqual(h.log, []);
  }
});

test("without roles.fixer the author is the recorded Lead's kind (--agent wins) in a new local workspace of the worktree, closed afterwards", async () => {
  const h = setup(lead({ agent: "codex" }), { session: sess("fixer") });
  assert.ok((await run(h.deps)).ok);
  assert.match(h.log[0]!, new RegExp(`^create:${worktree.path}:fix-[0-9a-f]{6}-r2$`));
  assert.deepEqual([h.log[1], h.log.at(-1)], ["start:codex:w20:p9", "close:w20"]);
  const other = setup({}, { herdr: sess("s") });
  await run(other.deps, "codex");
  assert.ok(other.log.includes("start:codex:w20:p9"));
});

test("a Lead on a remote machine is no longer refused by card fix, and its pane need not exist", async () => {
  const h = setup(lead({ agent: "codex", machine: "codex-pod", pane_id: "codex-pod:w3:p1" }), { session: sess("fixer") });
  const result = await run(h.deps);
  assert.ok(result.ok && result.outcome.kind === "fixed");
  assert.ok(h.log[0]!.startsWith("create:") && h.log.includes("start:codex:w20:p9"), "a local workspace");
});

test("remote fixer refuses dispatch when an earlier fixer session is unknown", async () => {
  const h = setup({
    taskRoleSnapshot: () => ({ roles: { fixer: { machine: "pod", agent: "agy" } }, candidates: { fixer: [{ id: "agy", kind: "agy", capabilities: ["implementation"] }] }, remoteMachines: [{ id: "pod", kinds: ["agy"], write: true }] } as never),
    roleContext: { machineIds: ["pod"], profiles: [], remoteMachines: [{ id: "pod", write: true, kinds: ["agy"] }] } as never,
    fixers: { record: () => {}, forTask: () => [{ cardId: card.id, taskId: "task-2", round: 1, kind: "agy", machine: "pod", headSha: A, recordedAt: "now" }] },
    remote: { start: async () => assert.fail("unknown prior session must refuse before dispatch") },
  });
  await assert.rejects(run(h.deps), /先前 fixer 的 session 不明/);
});

test("remote Lead without roles.fixer or --agent: a new author of the Lead's kind starts in the local worktree workspace, not on the Lead's pane", async () => {
  const remotePane = "codex-pod:w3:p1";
  const h = setup({ ...lead({ agent: "codex", machine: "codex-pod", pane_id: remotePane }), remote: { start: async () => assert.fail("no remote fixer without roles.fixer") } }, { session: sess("fixer") });
  const result = await run(h.deps);
  assert.ok(result.ok && result.outcome.kind === "fixed");
  assert.match(h.log[0]!, new RegExp(`^create:${worktree.path}:fix-`));
  assert.deepEqual(h.log.filter((l) => l.startsWith("start:")), ["start:codex:w20:p9"]);
  assert.ok(!h.log.some((l) => l.includes(remotePane)));
  assert.deepEqual([h.recorded[0]?.kind, h.recorded[0]?.machine], ["codex", "local"]);
});

test("a successful fix records the fixer (codex: observed session; others: Herdr's session), task, round and head", async () => {
  const codex = setup(lead({ agent: "codex" }), { session: sess("fixer-session") });
  const result = await run(codex.deps);
  assert.ok(result.ok && !result.warning);
  assert.deepEqual(codex.recorded, [{ cardId: card.id, taskId: "task-2", round: 2, kind: "codex", machine: "local", session: sess("fixer-session"), headSha: B, recordedAt: "2026-12-03T00:00:00Z" }]);
  const claude = setup({}, { herdr: sess("herdr-session") });
  await run(claude.deps);
  assert.deepEqual([claude.recorded[0]?.kind, claude.recorded[0]?.session], ["claude", sess("herdr-session")]);
});

test("a failed round records no fixer", async () => {
  const h = setup({ flow: { ...setup().deps.flow, runTurn: async () => ({ state: "blocked", text: "" }) } });
  const result = await run(h.deps);
  assert.ok(result.ok && result.outcome.kind === "failed");
  assert.deepEqual(h.recorded, []);
});

test("a record failure or an unknown fixer session is reported as a warning (the next review refuses), without undoing the fix", async () => {
  const failing = setup({ fixers: { forTask: () => [], record: () => { throw new Error("disk full"); } } }, { herdr: sess("s") });
  const a = await run(failing.deps);
  assert.ok(a.ok && a.outcome.kind === "fixed" && /disk full.*review/.test(a.warning ?? ""));
  const unknown = setup();
  const b = await run(unknown.deps);
  assert.ok(b.ok && /session 不明/.test(b.warning ?? ""));
  assert.equal(unknown.recorded[0]?.session, undefined);
});

test("a workspace whose cleanup fails is reported on the result, not swallowed", async () => {
  const h = setup({ workspace: { create: async () => ({ workspaceId: "w20", paneId: "w20:p1" }), close: async () => Promise.reject(new Error("busy")) } }, { herdr: sess("s") });
  const result = await run(h.deps);
  assert.ok(result.ok && /w20.*busy/.test(result.closeNote ?? ""));
});

const entry = (patch: Partial<CardFixer> = {}): CardFixer => ({ cardId: card.id, taskId: "task-1", round: 1, kind: "codex", machine: "local", session: sess("s1"), headSha: A, recordedAt: "2026-12-03T00:00:00Z", ...patch });
const storeFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fixers-")), "card-fixers.json");

test("fixer records survive a restart, are listed per card and task by round, and the same round is replaced", () => {
  const file = storeFile();
  const store = new CardFixerStore(file);
  store.record(entry({ round: 2, kind: "claude" }));
  store.record(entry({ round: 1, kind: "agy" }));
  store.record(entry({ round: 1, kind: "codex" }));
  store.record(entry({ taskId: "task-2" }));
  const again = new CardFixerStore(file);
  assert.deepEqual(again.forTask(card.id, "task-1").map((f) => [f.round, f.kind]), [[1, "codex"], [2, "claude"]]);
  assert.equal(again.forTask(card.id, "task-2").length + again.forTask("REQ-20261203-other-card", "task-1").length, 1);
});

test("a fixer may be recorded without a session, invalid input is rejected and a corrupt file is never reset", () => {
  const file = storeFile();
  const store = new CardFixerStore(file);
  const { session: _unused, ...unknown } = entry();
  store.record(unknown);
  assert.equal(store.forTask(card.id, "task-1")[0]?.session, undefined);
  assert.throws(() => store.record(entry({ round: 2, session: { kind: "weird", value: "x" } })), /session/);
  assert.throws(() => store.record(entry({ cardId: "bad id" })), /cardId/);
  fs.writeFileSync(file, "{nope");
  assert.throws(() => store.forTask(card.id, "task-1"), /not valid JSON/);
});

type Request = (method: string, params: Record<string, unknown>) => Promise<unknown>;
const wsPort = (log: string[], created: unknown, closeError?: Error): LocalWorkspacePort =>
  localWorkspacePort((async (method, params) => (log.push(`${method}:${JSON.stringify(params)}`), method === "workspace.create" ? created : closeError ? Promise.reject(closeError) : {})) as Request);

test("a workspace created without a pane is closed again; a failing cleanup is named in the error, and a missing workspace id is just refused", async () => {
  const log: string[] = [];
  await assert.rejects(wsPort(log, { workspace: { workspace_id: "w9" } }).create("/wt", "fix"), /缺少 pane/);
  assert.deepEqual(log, ['workspace.create:{"cwd":"/wt","label":"fix","focus":false}', 'workspace.close:{"workspace_id":"w9"}']);
  await assert.rejects(wsPort([], { workspace: { workspace_id: "w9" } }, new Error("denied")).create("/wt", "fix"), (e: Error) => /缺少 pane/.test(e.message) && /清理失敗/.test(e.message) && /w9/.test(e.message) && /denied/.test(e.message));
  const none: string[] = [];
  await assert.rejects(wsPort(none, {}).create("/wt", "fix"), /缺少 workspace/);
  assert.equal(none.length, 1);
});

test("withWorkspace closes unless the result keeps the workspace; a failed close goes to closeNote, or onto the error when the run threw", async () => {
  const closed: string[] = [];
  const ok: LocalWorkspacePort = { create: async () => ({ workspaceId: "w1", paneId: "w1:p1" }), close: async (id) => void closed.push(id) };
  const done = async () => ({ closeNote: undefined as string | undefined });
  await withWorkspace(ok, "/wt", "x", done, () => false);
  await withWorkspace(ok, "/wt", "x", done, () => true);
  assert.deepEqual(closed, ["w1"]);
  const busy: LocalWorkspacePort = { ...ok, close: async () => Promise.reject(new Error("busy")) };
  assert.match((await withWorkspace(busy, "/wt", "x", async () => ({ closeNote: "pane" as string | undefined }), () => false)).closeNote ?? "", /pane.*w1.*busy/);
  await assert.rejects(withWorkspace(busy, "/wt", "x", async () => { throw new Error("boom"); }, () => false), (e: Error) => /boom/.test(e.message) && /w1/.test(e.message) && /busy/.test(e.message));
});
