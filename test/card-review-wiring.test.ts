import { agyReady } from "./helpers/agy-screen.js";
import test from "node:test";
import assert from "node:assert/strict";
import type { Card } from "../src/card.js";
import type { CardPullRequest } from "../src/card-prs.js";
import type { CardWorktree } from "../src/card-worktrees.js";
import {
  reviewCardPullRequest,
  type ReviewWiringDeps,
} from "../src/card-review-wiring.js";
import type { ReviewFlowInput } from "../src/card-review-flow.js";
import { DEFAULT_POLICY, type LoadedPolicy } from "../src/policy.js";
import type { AgentRecord } from "../src/types.js";
import type { CardAuthorResult } from "../src/card-author.js";
import { formalWriterRecord } from "./card-author-fixtures.js";
import type { CardFixer } from "../src/card-fixers.js";
import { validateProfiles } from "../src/agent-pool.js";
import { preflightRoles } from "../src/card-role-assignment.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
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

const pr = (patch: Partial<CardPullRequest> = {}): CardPullRequest => ({
  cardId: card.id,
  repo: "jon888465/repo",
  number: 42,
  url: "https://github.com/jon888465/repo/pull/42",
  headSha: "f".repeat(40),
  openedAt: "2026-11-04T01:10:00Z",
  state: "OPEN",
  ...patch,
});

const author: AgentRecord = {
  pane_id: "w7:p1",
  terminal_id: "term_author",
  workspace_id: "w7",
  tab_id: "w7:t1",
  agent: "agy",
  agent_status: "done",
};

const writer = (patch: Partial<Extract<CardAuthorResult, { ok: true }>["author"]> = {}): CardAuthorResult => {
  const base = { kind: "agy", machine: "local", session: { kind: "id", value: "writer-session" }, assignmentId: "impl-1", ...patch };
  return { ok: true, author: base, sessions: [base.session] };
};

const l1: LoadedPolicy = {
  status: "loaded",
  file: "/cfg/policy.yml",
  policy: { default: "L0", projects: { "local:repo": "L1" } },
};

interface Setup {
  deps: ReviewWiringDeps;
  seen: { input?: ReviewFlowInput; fetched?: Array<[string, string, number]>; workspaces: string[]; fixers: CardFixer[]; fixerQueries: string[] };
}

function setup(overrides: Partial<ReviewWiringDeps> = {}): Setup {
  const seen: Setup["seen"] = { workspaces: [], fixers: [], fixerQueries: [] };
  const deps: ReviewWiringDeps = {
    worktrees: { active: () => worktree },
    prs: { forCard: () => [pr()] },
    assignments: { forCard: () => [{ taskId: "task-1" }, { taskId: "task-2" }] },
    taskWriter: (taskId) => (taskId === "task-2" ? writer() : undefined),
    fixers: { forTask: (cardId, taskId) => (seen.fixerQueries.push(`${cardId}:${taskId}`), seen.fixers) },
    workspace: {
      create: async (cwd, label) => (seen.workspaces.push(`create:${cwd}:${label}`), { workspaceId: "w20", paneId: "w20:p1" }),
      close: async (id) => void seen.workspaces.push(`close:${id}`),
    },
    policy: () => l1,
    fetchMaterial: async (repo, number) => {
      (seen.fetched ??= []).push([repo.owner, repo.repo, number]);
      return { headSha: HEAD, files: ["src/a.ts"], diff: "diff --git a/src/a.ts b/src/a.ts\n+x\n" };
    },
    flow: {
      panePort: {
        request: async () => ({}),
        listAgentsWithWorkspaceNames: async () => [],
      },
      startAgent: async () => author,
      runTurn: async () => ({ state: "done", text: "" }),
      fingerprint: async () => "clean",
    },
    ...overrides,
  };
  return { deps, seen };
}

async function refused(overrides: Partial<ReviewWiringDeps>, reason: RegExp) {
  const { deps } = setup(overrides);
  await assert.rejects(reviewCardPullRequest(deps, card, { round: 1 }), reason);
}

test("without an active worktree the review is refused, since the reviewer starts there", async () => {
  await refused({ worktrees: { active: () => undefined } }, /沒有作用中的 worktree/);
});

test("a project whose policy is L0 is refused, because the review reads GitHub", async () => {
  await refused(
    { policy: () => ({ status: "missing", file: "/cfg/policy.yml", policy: DEFAULT_POLICY }) },
    /L0/,
  );
});

test("without an open pull request the review is refused and says to run card pr first", async () => {
  await refused({ prs: { forCard: () => [] } }, /card pr/);
  await refused({ prs: { forCard: () => [pr({ state: "MERGED" }), pr({ state: "CLOSED" })] } }, /card pr/);
});

test("the latest open pull request is the one that gets reviewed", async () => {
  const { deps, seen } = setup({
    prs: { forCard: () => [pr({ number: 7 }), pr({ number: 9 })] },
    flow: setup().deps.flow,
  });
  // 流程會真的被呼叫；讓它在第一步（組提示）以外的地方不被用到：只看 fetchMaterial 收到的編號
  await reviewCardPullRequest(deps, card, { round: 1 }).catch(() => undefined);
  assert.deepEqual(seen.fetched, [["jon888465", "repo", 9]]);
});

test("without a writer record the review is refused with an explicit reason, before anything is opened", async () => {
  await refused({ assignments: { forCard: () => [] } }, /作者/);
  await refused({ taskWriter: () => undefined }, /作者/);
  await refused({ taskWriter: () => ({ ok: false, code: "no_writer", reason: "沒有 implement 的 writer 記錄" }) }, /沒有 implement 的 writer 記錄/);
  await refused({ taskWriter: () => ({ ok: false, code: "session_unknown", reason: "作者的 session 不明" }) }, /session 不明/);
  const { deps, seen } = setup({ taskWriter: () => ({ ok: false, code: "no_writer", reason: "x" }) });
  await assert.rejects(reviewCardPullRequest(deps, card, { round: 1 }));
  assert.deepEqual(seen.workspaces, []);
  assert.equal(seen.fetched, undefined);
});

test("the author comes from the writer record; its pane need not be alive", async () => {
  let paneId = "";
  const { deps } = setup({
    flow: { ...setup().deps.flow, panePort: { request: async (method, params) => { if (method === "pane.layout") paneId = String((params as { pane_id?: string }).pane_id); throw new Error("stop"); }, listAgentsWithWorkspaceNames: async () => [] } },
    taskWriter: () => writer({ kind: "codex", session: { kind: "path", value: "/r/rollout.jsonl" } }),
  });
  const run = await reviewCardPullRequest(deps, card, { round: 1 });
  assert.equal(!run.result.ok && run.result.stage, "open");
  assert.equal(paneId, "w20:p1");
});

test("a card whose writer ran on a remote machine is no longer refused by card review", async () => {
  const { deps, seen } = setup({ taskWriter: () => writer({ machine: "agy-machine" }) });
  assert.equal((await reviewCardPullRequest(deps, card, { round: 1 })).pr.number, 42);
  assert.equal(seen.workspaces[0]?.startsWith("create:"), true);
});

test("without roles.reviewer the reviewer gets a new local workspace in the worktree, closed afterwards", async () => {
  const { deps, seen } = setup();
  await reviewCardPullRequest(deps, card, { round: 1 });
  assert.match(seen.workspaces[0], new RegExp(`^create:${worktree.path}:review-[0-9a-f]{6}-r1$`));
  assert.equal(seen.workspaces[1], "close:w20");
  const failing = setup({ fetchMaterial: async () => { throw new Error("PR 的 diff 太大"); } });
  await assert.rejects(reviewCardPullRequest(failing.deps, card, { round: 1 }));
  assert.deepEqual(failing.seen.workspaces, []);
});

test("a PR whose material cannot be fetched is refused with the reason, before a reviewer is started", async () => {
  let started = false;
  const { deps } = setup({
    fetchMaterial: async () => {
      throw new Error("PR 的 diff 太大；請 Lead 把需求重新切分");
    },
    flow: {
      ...setup().deps.flow,
      startAgent: async () => {
        started = true;
        return author;
      },
    },
  });
  await assert.rejects(reviewCardPullRequest(deps, card, { round: 1 }), /切分/);
  assert.equal(started, false);
});

test("the flow gets the worktree, the new reviewer workspace's pane, the requested kind, the round and the material read from GitHub", async () => {
  const requests: string[] = [];
  const { deps } = setup({
    flow: {
      panePort: {
        request: async (method, params) => {
          requests.push(`${method}:${JSON.stringify(params)}`);
          throw new Error("stop after the first pane call");
        },
        listAgentsWithWorkspaceNames: async () => [],
      },
      startAgent: async () => author,
      runTurn: async () => ({ state: "done", text: "" }),
      fingerprint: async () => "clean",
    },
  });
  const run = await reviewCardPullRequest(deps, card, { agent: "codex", round: 3 });
  assert.equal(run.pr.number, 42);
  assert.equal(run.pr.url, "https://github.com/jon888465/repo/pull/42");
  assert.equal(run.pr.headSha, HEAD, "the head comes from the material that was reviewed, not from the index");
  assert.equal(run.result.ok, false);
  assert.equal(!run.result.ok && run.result.stage, "open");
  assert.match(requests[0], /^pane\.layout:\{"pane_id":"w20:p1"\}$/);
});

type Sess = { kind: string; value: string };
const goodReply = JSON.stringify({ verdict: "pass", criteria: [{ index: 1, status: "met" }], findings: [] });
const sess = (value: string): Sess => ({ kind: "id", value });

function fullFlow(options: { reviewerSession?: Sess; observed?: Sess; status?: string }) {
  const started: string[] = [], prompts: string[] = [], closed: string[] = [];
  let reviewer: AgentRecord | undefined;
  const flow: ReviewWiringDeps["flow"] = {
    readyTimeoutMs: 40,
    readyPollMs: 5,
    panePort: {
      request: async (method) => {
        if (method === "pane.layout") return { layout: { panes: [{ pane_id: "w20:p1", rect: { width: 200, height: 40 } }] } };
        if (method === "pane.split") return { pane: { pane_id: "w20:p2", workspace_id: "w20", terminal_id: "term_r" } };
        if (method === "pane.get") return { pane: { pane_id: "w20:p2", terminal_id: "term_r" } };
        if (method === "agent.read") return { read: { text: "trust this folder?" } };
        if (method === "pane.close") closed.push("pane");
        return {};
      },
      listAgentsWithWorkspaceNames: async () => (reviewer ? [reviewer] : []),
    },
    startAgent: async (start) => {
      started.push(start.kind);
      return (reviewer = { pane_id: "w20:p2", terminal_id: "term_r", workspace_id: "w20", tab_id: "w20:t1", agent: start.kind, agent_status: (options.status ?? "idle") as AgentRecord["agent_status"], agent_session: options.reviewerSession ?? sess("reviewer-session") });
    },
    runTurn: async (_agent, prompt) => (prompts.push(prompt), { state: "done", text: goodReply, ...(options.observed ? { session: options.observed } : {}) }),
    fingerprint: async () => "clean",
  };
  return { flow, started, prompts, closed };
}
const kinds = (workspaces: string[]) => workspaces.map((w) => w.split(":")[0]);
const codexWriter = () => formalWriterRecord("codex", sess("writer-session"));

test("L1 wiring: remote writer, closed author pane: the other kind reviews and returns a verdict", async () => {
  for (const [writerKind, expected] of [["codex", "claude"], ["claude", "codex"]] as const) {
    const run = fullFlow({ reviewerSession: sess("herdr-claims-this"), observed: sess("trusted-reviewer-session") });
    const { deps, seen } = setup({ flow: run.flow, taskWriter: () => formalWriterRecord(writerKind, sess("writer-session")) });
    const result = await reviewCardPullRequest(deps, card, { round: 1 });
    assert.equal(result.result.ok && result.result.reviewerKind, expected);
    assert.deepEqual(run.started, [expected]);
    const reviews = run.prompts.filter((p) => p.includes("可以下載"));
    assert.equal(reviews.length, 1);
    assert.equal(run.prompts.length, expected === "codex" ? 2 : 1);
    assert.equal(result.result.ok && result.result.batch.verdict, "pass");
    assert.deepEqual(kinds(seen.workspaces), ["create", "close"]);
  }
});

test("L1 wiring: a codex reviewer observed as the writer's session is refused despite Herdr's other session", async () => {
  const run = fullFlow({ reviewerSession: sess("other-pane-session"), observed: sess("writer-session") });
  const { deps } = setup({ flow: run.flow, taskWriter: () => formalWriterRecord("claude", sess("writer-session")) });
  await assert.rejects(reviewCardPullRequest(deps, card, { round: 1 }), /同一個 session/);
});

test("L1 wiring: a blocked reviewer keeps its workspace; every other outcome closes it", async () => {
  const blocked = fullFlow({ status: "blocked" });
  const a = setup({ flow: blocked.flow, taskWriter: codexWriter });
  const kept = await reviewCardPullRequest(a.deps, card, { round: 1 });
  assert.equal(kept.result.ok && kept.result.paneKept, true);
  assert.deepEqual(kinds(a.seen.workspaces), ["create"]);
  assert.equal(blocked.closed.length, 0);
  const b = setup({ flow: fullFlow({ observed: sess("r") }).flow, taskWriter: codexWriter });
  await reviewCardPullRequest(b.deps, card, { round: 1 });
  assert.deepEqual(kinds(b.seen.workspaces), ["create", "close"]);
});

const fixer = (patch: Partial<CardFixer> = {}): CardFixer => ({ cardId: card.id, taskId: "task-2", round: 1, kind: "claude", machine: "local", session: sess("fixer-session"), headSha: "a".repeat(40), recordedAt: "2026-12-03T00:00:00Z", ...patch });

test("after a fix the next review's author is the task's last recorded fixer: kind preference and sessions follow it", async () => {
  const run = fullFlow({ observed: sess("reviewer-session") });
  const { deps, seen } = setup({ flow: run.flow, taskWriter: () => formalWriterRecord("claude", sess("writer-session")) });
  seen.fixers.push(fixer({ kind: "codex" }));
  const result = await reviewCardPullRequest(deps, card, { round: 2 });
  assert.deepEqual(seen.fixerQueries, [`${card.id}:task-2`]);
  assert.equal(result.result.ok && result.result.reviewerKind, "claude", "the fixer is codex, so claude reviews although the writer was claude");
  assert.deepEqual(run.started, ["claude"]);
});

test("a reviewer observed as the fixer's session is refused, even when it differs from the writer's", async () => {
  const run = fullFlow({ reviewerSession: sess("herdr-guess"), observed: sess("fixer-session") });
  const { deps, seen } = setup({ flow: run.flow, taskWriter: () => formalWriterRecord("claude", sess("writer-session")) });
  seen.fixers.push(fixer());
  await assert.rejects(reviewCardPullRequest(deps, card, { round: 2 }), /同一個 session/);
});

test("a fixer with an unknown session is refused before a workspace is created; without fixers the writer stays the author", async () => {
  const { session: _unused, ...unknown } = fixer();
  const a = setup();
  a.seen.fixers.push(unknown);
  await assert.rejects(reviewCardPullRequest(a.deps, card, { round: 2 }), /fixer.*session 不明/);
  assert.deepEqual(a.seen.workspaces, []);
  const b = setup();
  await reviewCardPullRequest(b.deps, card, { round: 1 });
  assert.equal(b.seen.workspaces.length, 2);
});

const ROOT = "/srv/reviews";
function remoteSetup(open: Record<string, unknown> = {}, writerKind = "agy") {
  const profiles = validateProfiles([{ id: "agy", kind: "agy", capabilities: ["review"] }]);
  const context = { machineIds: ["pod"], profiles, remoteMachines: [{ id: "pod", kinds: ["agy"], ...open }] };
  const roles = { reviewer: { machine: "pod", agent: "agy" } };
  const remoteCalls: string[] = [];
  const exec = async (argv: string[]) => ({ code: argv[0] === "test" ? 1 : 0, stdout: argv.includes("get-url") ? "git@github.com:owner/repo.git\n" : argv.includes("rev-parse") ? `${HEAD}\n` : argv[0] === "realpath" ? `${argv[2]}\n` : "" });
  const h = setup({
    roleContext: context,
    taskRoleSnapshot: () => preflightRoles(roles, context),
    prs: { forCard: () => [pr({ repo: "owner/repo" })] },
    taskWriter: (taskId) => (taskId === "task-2" ? writer({ kind: writerKind }) : undefined),
    remote: {
      machine: (id) => (remoteCalls.push(`machine:${id}`), { id, ssh: id, socket: "/s", cardReview: { root: ROOT, kinds: ["agy"] } }),
      exec: () => exec,
      originUrl: async () => "git@github.com:owner/repo.git",
      createWorkspace: async (machine, cwd, label) => (remoteCalls.push(`create:${machine}:${cwd}:${label}`), { workspaceId: `${machine}:w1`, paneId: `${machine}:w1:p1` }),
      closeWorkspace: async (machine, id) => void remoteCalls.push(`close:${machine}:${id}`),
      closeWorkspaceLabeled: async () => 1,
      panePort: () => ({ request: async (method, params) => (method === "pane.layout" ? { layout: { panes: [{ pane_id: (params as { pane_id: string }).pane_id, rect: { width: 200, height: 40 } }] } } : method === "pane.split" ? { pane: { pane_id: "pod:w1:p2", workspace_id: "pod:w1", terminal_id: "t" } } : method === "agent.read" ? { read: { text: agyReady } } : {}), listAgentsWithWorkspaceNames: async () => [{ ...author, pane_id: "pod:w1:p2", workspace_id: "pod:w1" }] }),
      startAgent: async () => ({ ...author, pane_id: "pod:w1:p2", workspace_id: "pod:w1" }),
    },
  });
  return { ...h, remoteCalls, review: () => reviewCardPullRequest(h.deps, { ...card, roles }, { round: 1 }) };
}

test("with writes open, the remote reviewer's workspace and cwd are remote, not local", async () => {
  const { seen, remoteCalls, review } = remoteSetup({ write: true }, "claude");
  const result = await review();
  assert.ok(result.result.ok);
  const creates = remoteCalls.filter((c) => c.startsWith("create:"));
  assert.equal(creates.length, 1);
  assert.match(creates[0]!, /^create:pod:\/srv\/reviews\/owner__repo__[0-9a-f]{10}:review-[0-9a-f]{10}-[0-9a-f]{8}$/);
  assert.deepEqual(seen.workspaces, []);
});

test("ISSUE-239: the expected head reaches fetchMaterial; a manual review passes none", async () => {
  const expected: Array<string | undefined> = [];
  const { deps } = setup({
    fetchMaterial: async (_repo, _number, expectedHead) => {
      expected.push(expectedHead);
      throw new Error("stop here");
    },
  });
  await assert.rejects(reviewCardPullRequest(deps, card, { round: 1, expectedHead: HEAD }), /stop here/);
  await assert.rejects(reviewCardPullRequest(deps, card, { round: 1 }), /stop here/);
  assert.deepEqual(expected, [HEAD, undefined]);
});
