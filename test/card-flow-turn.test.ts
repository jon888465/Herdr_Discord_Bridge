// ISSUE-175：卡片 PR 階段 reviewer 的 runTurn 經過正式接線（makeCardFlowRunTurn → runCardReview），
// 探測回合與 review 回合各用「當回合 nonce」，依 reviewer 實際所在 machine 查 codex rollout。
import test from "node:test";
import assert from "node:assert/strict";
import type { Card } from "../src/card.js";
import type { AgentStartPort } from "../src/agent-start.js";
import { runCardReview, type ReviewFlowDeps, type ReviewFlowInput } from "../src/card-review-flow.js";
import { codexSessionFinderFor, makeCardFlowRunTurn, type CodexSessionResolvers } from "../src/card-flow-turn.js";
import { machineOfActor } from "../src/card-role-assignment.js";
import { cardCodexResolvers } from "../src/main.js";
import { HerdrHub } from "../src/machines.js";
import { runTeamTurn } from "../src/team-turn.js";
import type { RemoteExec } from "../src/remote-checkout.js";
import type { AgentRecord } from "../src/types.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const card: Card = {
  id: "REQ-20261209-remote-codex-reviewer",
  type: "requirement",
  status: "done",
  title: "遠端 codex reviewer",
  version: 1,
  created: "2026-12-09",
  updated: "2026-12-09",
  body: "# x\n\n## 描述\n內容\n\n## 驗收條件\n- 可以\n",
};
const goodReply = JSON.stringify({ verdict: "pass", criteria: [{ index: 1, status: "met" }], findings: [] });
const id = (value: string) => ({ kind: "id" as const, value });
const author = { agent: "agy", paneId: "w5:p1", workspaceId: "w5", session: id("writer-session") };
const input = (): ReviewFlowInput => ({
  card,
  round: 1,
  scope: "whole",
  pr: { number: 42, headSha: HEAD },
  material: { files: ["src/a.ts"], diff: "diff --git a/src/a.ts b/src/a.ts\n+x\n" },
  author,
  worktreePath: "/work/tree",
  requestedKind: "codex",
});

type Found = { kind: "id"; value: string } | undefined;

/** 每個 nonce 對應一個結果；查不到的 nonce 回傳 undefined。 */
function harness(paneId: string, remoteResults: Record<number, Found | Error>, localResults: Record<number, Found> = {}, hasRemote = true) {
  const reviewerRecord: AgentRecord = {
    pane_id: paneId,
    terminal_id: "term_new",
    workspace_id: "w5",
    tab_id: "w5:t1",
    agent: "codex",
    agent_status: "idle",
    // Herdr 的 agent_session 不可信（ISSUE-088）：故意放成作者的 session，若被採用就會被擋。
    agent_session: id("writer-session"),
  };
  const remoteCalls: Array<{ machine: string; nonce: string }> = [];
  const localCalls: string[] = [];
  const reviewPrompts: string[] = [];
  let turns = 0;
  const resolvers: CodexSessionResolvers = {
    machineOf: machineOfActor,
    hasRemote: () => hasRemote,
    findLocal: async (nonce) => {
      localCalls.push(nonce);
      return localResults[localCalls.length];
    },
    findRemote: async (machine, nonce) => {
      remoteCalls.push({ machine, nonce });
      const r = remoteResults[remoteCalls.length];
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const panePort: AgentStartPort = {
    request: async (method) => {
      if (method === "pane.layout") return { layout: { panes: [{ pane_id: "w5:p1", rect: { width: 200, height: 40 } }] } };
      if (method === "pane.split") return { pane: { pane_id: paneId, workspace_id: "w5", terminal_id: "term_new" } };
      if (method === "pane.get") return { pane: { pane_id: paneId, terminal_id: "term_new" } };
      if (method === "agent.read") return { read: { text: "" } };
      return {};
    },
    listAgentsWithWorkspaceNames: async () => [reviewerRecord],
  };
  // 真的 runTeamTurn（會自己產生每回合的 nonce 並決定是否呼叫 context.findCodexSession），只替換 Herdr 與遠端／本機查詢。
  // 若 runTeamTurn 不再使用注入的 finder，下面的 remoteCalls／localCalls 斷言會失敗。
  let currentPrompt = "";
  const herdrPort = {
    promptAgent: async (_target: unknown, text: string) => {
      currentPrompt = text;
      turns += 1;
      if (text.includes("<<<REVIEW_DATA")) reviewPrompts.push(text.match(/BRIDGE_BEGIN_([a-f0-9]+)/)![1]!);
    },
    waitAgent: async () => reviewerRecord,
    readAgent: async () => {
      const begin = currentPrompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)?.[0] ?? "";
      const end = currentPrompt.match(/BRIDGE_END_[a-f0-9]+/)?.[0] ?? "";
      return `${begin}\n${currentPrompt.includes("<<<REVIEW_DATA") ? goodReply : "OK"}\n${end}`;
    },
  };
  const deps: ReviewFlowDeps = {
    panePort,
    readyTimeoutMs: 60,
    readyPollMs: 5,
    startAgent: async () => reviewerRecord,
    runTurn: makeCardFlowRunTurn({
      runTeamTurn,
      herdr: herdrPort,
      outputLines: 100,
      resolvers,
      baseContext: () => ({}),
    }),
    fingerprint: async () => "clean",
    timeoutMs: 1000,
  };
  return { deps, remoteCalls, localCalls, reviewPrompts };
}

const REMOTE = "pod:w5:p9";

test("remote codex reviewer: probe and review turns each look up their own nonce on the remote machine and pass", async () => {
  const h = harness(REMOTE, { 1: id("remote-probe-session"), 2: id("remote-review-session") });
  const result = await runCardReview(h.deps, input());
  assert.ok(result.ok, result.ok ? "" : result.error);
  assert.equal(h.remoteCalls.length, 2);
  assert.ok(h.remoteCalls.every((c) => c.machine === "pod"));
  assert.notEqual(h.remoteCalls[0]!.nonce, h.remoteCalls[1]!.nonce);
  assert.equal(h.remoteCalls[1]!.nonce, h.reviewPrompts[0]);
  assert.deepEqual(h.localCalls, []);
});

test("remote codex reviewer: probe turn without a unique remote session is refused before the review", async () => {
  const h = harness(REMOTE, { 1: undefined });
  await assert.rejects(runCardReview(h.deps, input()), /reviewer.*session 不明/);
  assert.deepEqual(h.reviewPrompts, []);
  assert.deepEqual(h.localCalls, []);
});

test("remote codex reviewer: remote lookup failure on the probe is refused and never falls back to local", async () => {
  const h = harness(REMOTE, { 1: new Error("ssh down") }, { 1: id("local-session") });
  await assert.rejects(runCardReview(h.deps, input()), /reviewer.*session 不明/);
  assert.deepEqual(h.localCalls, []);
});

test("remote codex reviewer: probe session equal to the author is refused", async () => {
  const h = harness(REMOTE, { 1: id("writer-session") });
  await assert.rejects(runCardReview(h.deps, input()), /同一個 session|同一 session/);
  assert.deepEqual(h.reviewPrompts, []);
});

test("remote codex reviewer: review turn without a session is refused even though the probe passed (no reuse of the earlier session)", async () => {
  const h = harness(REMOTE, { 1: id("remote-probe-session"), 2: undefined });
  await assert.rejects(runCardReview(h.deps, input()), /reviewer.*session 不明/);
  assert.equal(h.remoteCalls.length, 2);
});

test("remote codex reviewer: review turn session equal to the author is refused", async () => {
  const h = harness(REMOTE, { 1: id("remote-probe-session"), 2: id("writer-session") });
  await assert.rejects(runCardReview(h.deps, input()), /同一個 session|同一 session/);
});

test("local codex reviewer still uses the local rollout lookup only", async () => {
  const h = harness("w5:p9", {}, { 1: id("local-probe"), 2: id("local-review") });
  const result = await runCardReview(h.deps, input());
  assert.ok(result.ok, result.ok ? "" : result.error);
  assert.equal(h.localCalls.length, 2);
  assert.deepEqual(h.remoteCalls, []);
});

test("remote codex reviewer without a remote channel is refused on both turns and the local finder is never called, even if a local session looks valid", async () => {
  const h = harness(REMOTE, {}, { 1: id("local-looks-valid"), 2: id("local-also-valid") }, false);
  await assert.rejects(runCardReview(h.deps, input()), /reviewer.*session 不明/);
  assert.deepEqual(h.localCalls, []);
  assert.deepEqual(h.remoteCalls, []);
  assert.deepEqual(h.reviewPrompts, []);
});

test("codexSessionFinderFor: remote agent without a channel always gets undefined and never touches findLocal; local agent still uses findLocal", async () => {
  const calls: string[] = [];
  const base: CodexSessionResolvers = {
    machineOf: machineOfActor,
    hasRemote: () => false,
    findLocal: async () => (calls.push("local"), id("l")),
    findRemote: async () => (calls.push("remote"), id("r")),
  };
  assert.equal(await codexSessionFinderFor(base, { pane_id: REMOTE } as AgentRecord)("n", 0), undefined);
  assert.deepEqual(calls, []);
  assert.deepEqual(await codexSessionFinderFor(base, { pane_id: "w5:p9" } as AgentRecord)("n", 0), id("l"));
  assert.deepEqual(calls, ["local"]);
});

// 正式 resolver 組裝（cardCodexResolvers）：reviewer-only machine（沒有 write）、未知 machine、沒有 HerdrHub。
const NONCE = "a".repeat(32);
const reviewerOnly = { id: "pod", ssh: "pod", socket: "/s", cardReview: { root: "/srv/review", kinds: ["codex"] } };
const rolloutLine = "R rollout-2026-12-09T00-00-00-01a1a9e0-0000-7000-8000-000000000001.jsonl\n";

function podHub() {
  return new HerdrHub([reviewerOnly], "/nonexistent/l.sock", 100, 10, () => undefined, () => "/nonexistent/t.sock");
}

test("cardCodexResolvers: reviewer-only machine (no write) queries the remote rollout through the SSH stand-in", async () => {
  const hub = podHub();
  assert.equal((reviewerOnly as { write?: boolean }).write, undefined);
  const execs: string[] = [];
  const exec: RemoteExec = async (argv) => {
    execs.push(argv.join(" "));
    return { code: 0, stdout: rolloutLine, stderr: "" };
  };
  const resolvers = cardCodexResolvers(hub, (h) => ({ machine: (m) => h.machineConfig(m), exec: () => exec }));
  assert.equal(resolvers.hasRemote(), true);
  const found = await resolvers.findRemote("pod", NONCE, Date.now());
  assert.deepEqual(found, id("01a1a9e0-0000-7000-8000-000000000001"));
  assert.equal(execs.length, 1);
  assert.ok(execs[0]!.includes(NONCE));
});

test("cardCodexResolvers: unknown machine resolves to undefined without an SSH call", async () => {
  const hub = podHub();
  let execCalled = false;
  const resolvers = cardCodexResolvers(hub, (h) => ({
    machine: (m) => h.machineConfig(m),
    exec: () => async () => ((execCalled = true), { code: 0, stdout: rolloutLine, stderr: "" }),
  }));
  assert.equal(await resolvers.findRemote("nowhere", NONCE, Date.now()), undefined);
  assert.equal(execCalled, false);
});

test("cardCodexResolvers: default deps use the real reviewer-level machine lookup; a remote agent on an unknown machine is refused and local is never consulted", async () => {
  const resolvers = cardCodexResolvers(podHub());
  assert.equal(await resolvers.findRemote("nowhere", NONCE, Date.now()), undefined);
  assert.equal(resolvers.machineOf({ pane_id: "pod:w5:p9" } as AgentRecord), "pod");
});

test("cardCodexResolvers: without a HerdrHub there is no remote channel, so a remote codex agent gets an always-unknown finder", async () => {
  const resolvers = cardCodexResolvers({} as never);
  assert.equal(resolvers.hasRemote(), false);
  const finder = codexSessionFinderFor(resolvers, { pane_id: REMOTE } as AgentRecord);
  assert.equal(await finder(NONCE, 0), undefined);
});

test("remote agy through the real runTeamTurn: no codex probe, no rollout lookup, session still comes from the existing identity source", async () => {
  const agy: AgentRecord = {
    pane_id: REMOTE,
    terminal_id: "t-agy",
    workspace_id: "pod:w5",
    tab_id: "pod:w5:t1",
    agent: "agy",
    agent_status: "idle",
    agent_session: id("agy-session"),
  };
  let prompts = 0;
  let prompt = "";
  const port = {
    promptAgent: async (_t: unknown, text: string) => {
      prompts += 1;
      prompt = text;
    },
    waitAgent: async () => agy,
    readAgent: async () => {
      const begin = prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
      const end = prompt.match(/BRIDGE_END_[a-f0-9]+/)![0];
      return `${begin}\nOK\n${end}`;
    },
  };
  let finderCalls = 0;
  const resolvers: CodexSessionResolvers = {
    machineOf: machineOfActor,
    hasRemote: () => true,
    findLocal: async () => ((finderCalls += 1), id("local-rollout")),
    findRemote: async () => ((finderCalls += 1), id("remote-rollout")),
  };
  const runTurn = makeCardFlowRunTurn({ runTeamTurn, herdr: port, outputLines: 20, resolvers, baseContext: () => ({}) });
  const turn = await runTurn(agy, "hello", 2000);
  assert.equal(turn.state, "done");
  assert.deepEqual(turn.session, id("agy-session"));
  assert.equal(prompts, 1);
  assert.equal(finderCalls, 0);
});
