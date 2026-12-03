import assert from "node:assert/strict";
import test from "node:test";
import { validateProfiles } from "../src/agent-pool.js";
import type { Card } from "../src/card.js";
import type { OpenFinding } from "../src/card-fix.js";
import { fixCardWorktree, type FixWiringDeps } from "../src/card-fix-wiring.js";
import { preflightRoles, type RoleContext } from "../src/card-role-assignment.js";
import type { CardWorktree } from "../src/card-worktrees.js";
import { remoteRoleWork } from "../src/machine-busy.js";
import type { AgentRecord } from "../src/types.js";
import type { CardFixer } from "../src/card-fixers.js";
import { formalWriterRecord } from "./card-author-fixtures.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const profiles = validateProfiles([{ id: "agy", kind: "agy", capabilities: ["implementation", "review"] }]);
const writable = [{ id: "pod", kinds: ["agy"], write: true }];
const context: RoleContext = { machineIds: ["pod"], profiles, remoteMachines: writable };
const snapshot = preflightRoles({ fixer: { machine: "pod", agent: "agy" } }, context);

const card: Card = {
  id: "REQ-20261118-remote-fix",
  type: "requirement",
  status: "done",
  title: "遠端修正",
  version: 1,
  created: "2026-11-18",
  updated: "2026-11-18",
  body: "# x\n\n## 描述\n內容\n\n## 驗收條件\n- 可以\n",
  roles: { fixer: { machine: "pod", agent: "agy" } },
};
const worktree: CardWorktree = {
  cardId: card.id,
  workspaceId: "w7",
  sourceWorkspaceId: "w1",
  path: "/local/worktree",
  repoPath: "/local/repo",
  branch: `card/${card.id}`,
  createdAt: "2026-11-18T01:00:00Z",
};
const author: AgentRecord = { pane_id: "w7:p1", terminal_id: "term_author", workspace_id: "w7", tab_id: "w7:t1", agent: "claude", agent_status: "idle" };
const sess = (value: string) => ({ kind: "id", value });
const podAgent: AgentRecord = { pane_id: "pod:w3:p1", terminal_id: "pod:t", workspace_id: "pod:w3", tab_id: "", agent: "agy", agent_status: "idle", machine: "pod", profileId: "agy", agent_session: sess("pod-fixer") as never };
const findings: OpenFinding[] = [{ id: "F1", severity: "high", path: "src/a.ts", summary: "x", round: 1 }];

function setup(overrides: Partial<FixWiringDeps> = {}) {
  const log: string[] = [];
  const local: string[] = [];
  const recorded: CardFixer[] = [];
  const turns: string[] = [];
  const states = [{ head: A, dirty: false }, { head: B, dirty: false }];
  const deps: FixWiringDeps = {
    worktrees: { active: () => worktree },
    assignments: { forCard: () => [{ taskId: "task-1" }] },
    taskLead: () => author,
    taskRoleSnapshot: () => snapshot,
    taskWriter: () => formalWriterRecord("claude", sess("writer-session")),
    workspace: { create: async () => (local.push("workspace.create"), { workspaceId: "w20", paneId: "w20:p1" }), close: async () => void local.push("workspace.close") },
    fixers: { record: (entry) => void recorded.push(entry), forTask: () => [] },
    now: () => "2026-12-03T00:00:00Z",
    roleContext: context,
    remote: {
      start: async (input) => {
        log.push(`start:${input.machineId}:${input.role}:${[...remoteRoleWork.entries().values()].join(",")}`);
        return { agent: podAgent, continuity: "new-session", afterTurn: async () => void log.push("afterTurn"), cleanup: async () => void log.push("cleanup") };
      },
    },
    flow: {
      panePort: { request: async (m) => (local.push(m), Promise.reject(new Error("本機 pane 不該被使用"))), listAgentsWithWorkspaceNames: async () => [] },
      startAgent: async () => (local.push("startAgent"), author),
      recordRoleStrict: async () => undefined,
      runTurn: async (a) => (turns.push(String(a.agent)), { state: "done", text: JSON.stringify({ fixed: ["F1"], skipped: [] }) }),
      state: async () => states.shift() ?? { head: B, dirty: false },
      changedFiles: async () => ["src/a.ts"],
    },
    ...overrides,
  };
  return { deps, log, local, recorded, turns };
}

test("roles.fixer 指到開放寫入的遠端：走遠端流程，不碰本機 pane，進行中工作在執行期間登記、結束後釋放", async () => {
  const h = setup();
  const result = await fixCardWorktree(h.deps, card, { round: 1, findings });
  assert.ok(result.ok && result.outcome.kind === "fixed");
  assert.deepEqual(h.local, []);
  assert.deepEqual(h.log, ["start:pod:fixer:pod", "afterTurn", "cleanup"]);
  assert.equal(remoteRoleWork.entries().size, 0, "結束後釋放");
});

test("目前配置已不開放寫入或這個 agent 種類、介面不存在、machine 已手動斷線：啟動前拒絕", async () => {
  const cases: Array<[Partial<FixWiringDeps>, RegExp]> = [
    [{ roleContext: { ...context, remoteMachines: [{ id: "pod", kinds: ["agy"] }] } }, /未開放寫入/],
    [{ roleContext: { ...context, remoteMachines: [{ id: "pod", kinds: ["codex"], write: true }] } }, /未開放這個 agent 種類/],
    [{ roleContext: { ...context, remoteMachines: [] } }, /未開放寫入/],
    [{ remote: undefined }, /remote fixer 介面不存在/],
    [{ roleContext: { ...context, isDisconnected: () => true } }, /已手動斷線/],
  ];
  for (const [overrides, reason] of cases) {
    const h = setup(overrides);
    await assert.rejects(fixCardWorktree(h.deps, card, { round: 1, findings }), reason);
    assert.deepEqual(h.log, []);
    assert.deepEqual(h.local, []);
    assert.equal(remoteRoleWork.entries().size, 0);
  }
});

test("roles.fixer 在本機或沒有 roles：仍走本機流程（行為不變）", async () => {
  const localCard: Card = { ...card };
  delete localCard.roles;
  const h = setup({ taskRoleSnapshot: () => undefined });
  const result = await fixCardWorktree(h.deps, localCard, { round: 1, findings });
  assert.ok(!result.ok && result.stage === "open", "本機流程在開 pane 時失敗（假的 pane 介面）");
  assert.ok(h.local.length > 0, "本機的 pane 被呼叫");
  assert.deepEqual(h.log, [], "沒有走遠端");
});

test("遠端 fixer 成功後記錄 fixer 身分（種類、machine、session），本機沒有建 workspace", async () => {
  const h = setup();
  const result = await fixCardWorktree(h.deps, card, { round: 1, findings });
  assert.ok(result.ok && result.outcome.kind === "fixed");
  assert.deepEqual(h.recorded, [{ cardId: card.id, taskId: "task-1", round: 1, kind: "agy", machine: "pod", session: sess("pod-fixer"), headSha: B, recordedAt: "2026-12-03T00:00:00Z" }]);
  assert.deepEqual(h.local, []);
});

test("遠端 fixer 的 session 不明、或與 writer（或先前 fixer）相同：派工前拒絕，且遠端資源會清掉", async () => {
  const cases: Array<[Partial<AgentRecord>, Partial<FixWiringDeps>, RegExp]> = [
    [{ agent_session: undefined }, {}, /session 不明/],
    [{ agent_session: sess("writer-session") as never }, {}, /同一個 session/],
    [{ agent_session: sess("earlier-fixer") as never }, { fixers: { record: () => undefined, forTask: () => [{ cardId: card.id, taskId: "task-1", round: 1, kind: "agy", machine: "pod", session: sess("earlier-fixer"), headSha: A, recordedAt: "2026-12-02T00:00:00Z" }] } }, /同一個 session/],
  ];
  for (const [patch, overrides, reason] of cases) {
    const h = setup({
      ...overrides,
      remote: { start: async () => ({ agent: { ...podAgent, ...patch }, continuity: "new-session", afterTurn: async () => void h.log.push("afterTurn"), cleanup: async () => void h.log.push("cleanup") }) },
    });
    await assert.rejects(fixCardWorktree(h.deps, card, { round: 2, findings }), reason);
    assert.deepEqual(h.turns, [], "沒有送出任何提示");
    assert.deepEqual(h.log, ["cleanup"]);
    assert.deepEqual(h.recorded, []);
  }
});

test("遠端 fixer 的作者（writer）紀錄不明時，派工前拒絕，不啟動遠端", async () => {
  const h = setup({ taskWriter: () => ({ ok: false, code: "session_unknown", reason: "作者（implement impl-1）的 session 不明，無法確認" }) });
  await assert.rejects(fixCardWorktree(h.deps, card, { round: 1, findings }), /session 不明/);
  assert.deepEqual(h.log, []);
});

test("遠端 codex fixer：先用探測回合觀察 session，才與 writer 比對；相同就拒絕", async () => {
  const probes: string[] = [];
  const codexAgent = { ...podAgent, agent: "codex", agent_session: undefined };
  const codexContext: RoleContext = { machineIds: ["pod"], profiles: validateProfiles([{ id: "codex", kind: "codex", capabilities: ["implementation", "review"] }]), remoteMachines: [{ id: "pod", kinds: ["codex"], write: true }] };
  const codexSnapshot = preflightRoles({ fixer: { machine: "pod", agent: "codex" } }, codexContext);
  const base = (observed: string) =>
    setup({
      taskRoleSnapshot: () => codexSnapshot,
      roleContext: codexContext,
      remote: { start: async () => ({ agent: codexAgent, continuity: "new-session", afterTurn: async () => undefined, cleanup: async () => undefined }) },
      flow: { ...setup().deps.flow, runTurn: async (_a, prompt) => (probes.push(prompt), { state: "done", text: prompt.startsWith("只回覆 OK") ? "OK" : JSON.stringify({ fixed: ["F1"], skipped: [] }), session: sess(observed) }) },
    });
  const ok = base("codex-fixer");
  const result = await fixCardWorktree(ok.deps, { ...card, roles: { fixer: { machine: "pod", agent: "codex" } } }, { round: 1, findings });
  assert.ok(result.ok && result.outcome.kind === "fixed");
  assert.equal(probes[0]?.startsWith("只回覆 OK"), true);
  assert.deepEqual(ok.recorded[0]?.session, sess("codex-fixer"));
  probes.length = 0;
  const same = base("writer-session");
  await assert.rejects(fixCardWorktree(same.deps, { ...card, roles: { fixer: { machine: "pod", agent: "codex" } } }, { round: 1, findings }), /同一個 session/);
  assert.deepEqual(probes.filter((p) => !p.startsWith("只回覆 OK")), []);
});
