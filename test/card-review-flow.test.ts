import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Card } from "../src/card.js";
import type { AgentStartPort } from "../src/agent-start.js";
import {
  reviewerAgentName,
  runCardReview,
  type ReviewFlowDeps,
  type ReviewFlowInput,
} from "../src/card-review-flow.js";
import type { AgentRecord } from "../src/types.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const WORKTREE = "/Users/example/.herdr/worktrees/repo/card-req-20261104-export";

const BODY = [
  "# 加入匯出功能",
  "",
  "## 描述",
  "把報表匯出成 CSV。",
  "",
  "## 驗收條件",
  "- 可以下載 CSV",
  "- 欄位順序固定",
  "",
].join("\n");

const card: Card = {
  id: "REQ-20261104-export",
  type: "requirement",
  status: "done",
  title: "加入匯出功能",
  version: 1,
  created: "2026-11-04",
  updated: "2026-11-04",
  body: BODY,
};

const input = (patch: Partial<ReviewFlowInput> = {}): ReviewFlowInput => ({
  card,
  round: 1,
  scope: "whole",
  pr: { number: 42, headSha: HEAD },
  material: {
    files: ["src/export.ts"],
    diff: "diff --git a/src/export.ts b/src/export.ts\n+export const x = 1;\n",
  },
  author: {
    agent: "agy",
    paneId: "w5:p1",
    workspaceId: "w5",
    session: { kind: "id", value: "writer-session" },
  },
  worktreePath: WORKTREE,
  ...patch,
});

const goodReply = JSON.stringify({
  verdict: "pass",
  criteria: [
    { index: 1, status: "met" },
    { index: 2, status: "met" },
  ],
  findings: [],
});

const reviewer = (patch: Partial<AgentRecord> = {}): AgentRecord => ({
  pane_id: "w5:p9",
  terminal_id: "term_new",
  workspace_id: "w5",
  tab_id: "w5:t1",
  agent: "claude",
  agent_status: "idle",
  agent_session: { kind: "id", value: "reviewer-session" },
  ...patch,
});

interface Setup {
  deps: ReviewFlowDeps;
  log: string[];
  prompts: string[];
}

function setup(
  options: {
    fingerprints?: Array<string | Error>;
    start?: () => AgentRecord | Error;
    turn?: () => { state: "done" | "blocked"; text: string } | Error;
    /** runTurn 觀察到的 session；null＝觀察不到。 */
    turnSession?: { kind: string; value: string } | null;
    split?: () => unknown;
    closeFails?: boolean;
    /** 啟動後輪詢用的 Agent 清單（每次呼叫回傳一次；用完後重複最後一筆）。 */
    listing?: Array<AgentRecord[]>;
    /** agent.read 依序回傳的畫面（用完重複最後一筆）。 */
    screens?: string[];
  } = {},
): Setup {
  const log: string[] = [];
  const prompts: string[] = [];
  const fingerprints = [...(options.fingerprints ?? ["clean", "clean"])];
  const panePort: AgentStartPort = {
    request: async (method, params) => {
      log.push(
        method === "pane.split"
          ? `pane.split:${JSON.stringify(params)}`
          : method,
      );
      if (method === "pane.rename") return {};
      if (method === "pane.layout")
        return {
          layout: {
            panes: [{ pane_id: "w5:p1", rect: { width: 200, height: 40 } }],
          },
        };
      if (method === "pane.split")
        return (
          options.split?.() ?? {
            pane: {
              pane_id: "w5:p9",
              workspace_id: "w5",
              terminal_id: "term_new",
            },
          }
        );
      if (method === "pane.get")
        return { pane: { pane_id: "w5:p9", terminal_id: "term_new" } };
      if (method === "agent.read") {
        const queue = options.screens ?? [""];
        const text = queue.length > 1 ? (queue.shift() as string) : queue[0];
        return { read: { text } };
      }
      if (method === "pane.send_keys") return {};
      if (method === "pane.close") {
        if (options.closeFails) throw new Error("close refused");
        return {};
      }
      throw new Error(`unexpected ${method}`);
    },
    listAgentsWithWorkspaceNames: async () => {
      log.push("listAgents");
      const queue = options.listing;
      if (!queue || queue.length === 0) return [];
      return queue.length > 1 ? (queue.shift() as AgentRecord[]) : queue[0];
    },
  };
  const deps: ReviewFlowDeps = {
    panePort,
    readyTimeoutMs: 60,
    readyPollMs: 5,
    startAgent: async (start) => {
      log.push(`startAgent:${start.kind}@${start.paneId}:${start.name}`);
      const result = options.start?.() ?? reviewer({ agent: start.kind });
      if (result instanceof Error) throw result;
      return result;
    },
    runTurn: async (agent, prompt) => {
      log.push("runTurn");
      prompts.push(prompt);
      const result = options.turn?.() ?? { state: "done", text: goodReply };
      if (result instanceof Error) throw result;
      const observed =
        options.turnSession === undefined
          ? agent.agent === "codex"
            ? (agent.agent_session as { kind: string; value: string })
            : undefined
          : (options.turnSession ?? undefined);
      return { ...result, ...(observed ? { session: observed } : {}) };
    },
    fingerprint: async (cwd) => {
      log.push(`fingerprint:${cwd}`);
      const next = fingerprints.shift() ?? "clean";
      if (next instanceof Error) throw next;
      return next;
    },
    timeoutMs: 1000,
  };
  return { deps, log, prompts };
}

const methods = (log: string[]): string[] =>
  log.map((entry) => entry.split(":")[0]);

test("a clean review opens a fresh pane, starts a different kind, runs one turn, checks the tree before and after, and closes the pane", async () => {
  const { deps, log, prompts } = setup();
  const result = await runCardReview(deps, input());
  assert.ok(result.ok, result.ok ? "" : result.error);
  assert.equal(result.ok && result.batch.verdict, "pass");
  assert.equal(result.ok && result.reviewerKind, "claude");
  assert.equal(result.ok && result.sameKind, false);
  assert.equal(result.ok && result.closed, true);
  assert.deepEqual(
    methods(log),
    [
      "fingerprint",
      "pane.layout",
      "pane.split",
      "pane.rename",
      "startAgent",
      "runTurn",
      "fingerprint",
      "pane.get",
      "pane.close",
    ],
    log.join("\n"),
  );
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /<<<REVIEW_DATA id=REQ-20261104-export/);
  assert.match(log[0], new RegExp(WORKTREE));
  const split = log.find((entry) => entry.startsWith("pane.split"));
  assert.match(split ?? "", /"cwd":"\/Users\/example\/\.herdr\/worktrees\/repo\/card-req-20261104-export"/);
  assert.match(split ?? "", /"target_pane_id":"w5:p1"/);
});

test("the reviewer's agent name is valid for Herdr, short, and stable for a card and round", () => {
  const name = reviewerAgentName("REQ-20261104-sensitive-accept-and-more", 3);
  assert.match(name, /^[a-z][a-z0-9_-]{0,31}$/);
  assert.equal(name, reviewerAgentName("REQ-20261104-sensitive-accept-and-more", 3));
  assert.notEqual(name, reviewerAgentName("REQ-20261104-sensitive-accept-and-more", 4));
  assert.notEqual(name, reviewerAgentName("REQ-20261104-sensitive-other", 3));
});

test("an explicitly requested kind is used and reported as the author's own kind when it is", async () => {
  const { deps, log } = setup();
  const result = await runCardReview(deps, input({ requestedKind: "agy" }));
  assert.ok(result.ok);
  assert.equal(result.ok && result.reviewerKind, "agy");
  assert.equal(result.ok && result.sameKind, true);
  assert.ok(log.some((entry) => entry.startsWith("startAgent:agy@")));
});

test("when the prompt cannot be built nothing is opened or started", async () => {
  const { deps, log } = setup();
  const result = await runCardReview(
    deps,
    input({ card: { ...card, body: "# x\n\n## 描述\nx\n" } }),
  );
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.stage, "prompt");
  assert.match(!result.ok ? result.error : "", /驗收條件/);
  assert.deepEqual(log, []);
});

test("an invalid requested kind or a failing tree fingerprint stops before a pane is opened", async () => {
  const kind = setup();
  const badKind = await runCardReview(kind.deps, input({ requestedKind: "Bad Kind" }));
  assert.equal(!badKind.ok && badKind.stage, "kind");
  assert.deepEqual(kind.log, []);

  const print = setup({ fingerprints: [new Error("git failed")] });
  const noPrint = await runCardReview(print.deps, input());
  assert.equal(!noPrint.ok && noPrint.stage, "fingerprint");
  assert.equal(print.log.some((entry) => entry.startsWith("pane.")), false);
});

test("when the pane cannot be opened nothing is started and there is nothing to close", async () => {
  const { deps, log } = setup({ split: () => ({ pane: { pane_id: "w5:p9", workspace_id: "w5" } }) });
  const result = await runCardReview(deps, input());
  assert.equal(!result.ok && result.stage, "open");
  assert.equal(log.some((entry) => entry.startsWith("startAgent")), false);
  assert.equal(log.includes("pane.close"), false);
});

test("when the Agent cannot start the pane is closed and the failure is reported, without switching kind", async () => {
  const { deps, log } = setup({ start: () => new Error("agent.start: unsupported_agent_kind") });
  const result = await runCardReview(deps, input());
  assert.equal(!result.ok && result.stage, "start");
  assert.match(!result.ok ? result.error : "", /unsupported_agent_kind/);
  assert.equal(log.filter((entry) => entry.startsWith("startAgent")).length, 1);
  assert.equal(log.includes("runTurn"), false);
  assert.ok(log.includes("pane.close"));
});

test("a reviewer that is not ready (for example waiting at a trust prompt) gives inconclusive and its pane is kept for a human; nobody confirms the prompt", async () => {
  const { deps, log } = setup({ start: () => reviewer({ agent_status: "blocked" }) });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "inconclusive");
  assert.match(result.ok ? (result.inconclusiveReason ?? "") : "", /blocked/);
  assert.equal(log.includes("runTurn"), false);
  assert.equal(log.includes("pane.close"), false);
  assert.equal(result.ok && result.closed, false);
});

test("a turn that fails, gets blocked, or returns something unusable gives inconclusive with the reason, and the pane is still closed", async () => {
  const cases: Array<[string, Parameters<typeof setup>[0], RegExp]> = [
    ["throws", { turn: () => new Error("Agent identity changed while waiting") }, /identity changed/],
    ["blocked", { turn: () => ({ state: "blocked", text: "" }) }, /卡住|blocked/],
    ["not json", { turn: () => ({ state: "done", text: "看起來不錯" }) }, /JSON/],
    ["bad shape", { turn: () => ({ state: "done", text: JSON.stringify({ verdict: "pass" }) }) }, /criteria/],
  ];
  for (const [label, options, reason] of cases) {
    const { deps, log } = setup(options);
    const result = await runCardReview(deps, input());
    assert.ok(result.ok, label);
    assert.equal(result.ok && result.batch.verdict, "inconclusive", label);
    assert.deepEqual(result.ok && result.batch.findings, [], label);
    assert.match(result.ok ? (result.inconclusiveReason ?? "") : "", reason, label);
    assert.ok(log.includes("pane.close"), label);
  }
});

test("a reviewer that changed the working tree makes even a pass inconclusive, with its findings dropped", async () => {
  const { deps } = setup({ fingerprints: ["clean", "dirty"] });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "inconclusive");
  assert.deepEqual(result.ok && result.batch.findings, []);
  assert.match(result.ok ? (result.inconclusiveReason ?? "") : "", /工作樹/);
});

test("a tree fingerprint that cannot be read after the review is also inconclusive", async () => {
  const { deps } = setup({ fingerprints: ["clean", new Error("git failed")] });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "inconclusive");
  assert.match(result.ok ? (result.inconclusiveReason ?? "") : "", /工作樹/);
});

test("a pane that cannot be closed is reported but does not change the review result", async () => {
  const { deps } = setup({ closeFails: true });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "pass");
  assert.equal(result.ok && result.closed, false);
  assert.match(result.ok ? (result.closeNote ?? "") : "", /close refused/);
});

test("findings, downgrades and the per-criterion results of a usable reply are carried through", async () => {
  const reply = JSON.stringify({
    verdict: "pass",
    criteria: [
      { index: 1, status: "unmet", note: "沒有下載按鈕" },
      { index: 2, status: "met" },
    ],
    findings: [{ severity: "high", path: "src/export.ts", summary: "缺少錯誤處理" }],
  });
  const { deps } = setup({ turn: () => ({ state: "done", text: reply }) });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "changes_requested");
  assert.match(result.ok ? (result.downgraded ?? "") : "", /未達成/);
  assert.equal(result.ok && result.batch.findings.length, 1);
  assert.equal(result.ok && result.criteria[0].status, "unmet");
  assert.equal(result.ok && result.inconclusiveReason, undefined);
});

const working = (status: string) => reviewer({ agent_status: status });

/** 用受控時鐘跑啟動等待（setup 的期限 60 ms、間隔 5 ms），結果不依賴機器速度。 */
async function runWithClock(t: TestContext, { deps, log }: Setup) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let settled = false;
  const run = runCardReview(deps, input()).finally(() => {
    settled = true;
  });
  for (let step = 0; step < 100 && !settled; step++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(5);
  }
  assert.ok(settled, `啟動等待沒有結束；最後的呼叫：${log.slice(-10).join(", ")}`);
  return run;
}

test("an Agent that is still starting up (working) is waited for until it is idle, and then the review goes on with the fresh record", async (t) => {
  const run = setup({
    start: () => working("working"),
    listing: [[working("working")], [working("working")], [working("idle")]],
  });
  const { log } = run;
  const result = await runWithClock(t, run);
  assert.ok(result.ok, result.ok ? "" : result.error);
  assert.equal(result.ok && result.batch.verdict, "pass");
  assert.ok(log.includes("runTurn"));
  assert.equal(log.filter((entry) => entry === "listAgents").length >= 3, true);
  assert.ok(log.includes("pane.close"));
});

test("an Agent whose status is still unknown right after start is waited for too", async (t) => {
  const run = setup({
    start: () => working("unknown"),
    listing: [[working("idle")]],
  });
  const { log } = run;
  const result = await runWithClock(t, run);
  assert.equal(result.ok && result.batch.verdict, "pass");
  assert.ok(log.includes("runTurn"));
});

test("an Agent that is already idle is not polled at all", async () => {
  const { deps, log } = setup();
  await runCardReview(deps, input());
  assert.equal(log.includes("listAgents"), false);
});

test("an Agent that turns out to be blocked while starting stops the wait at once, naming start-up prompts as the usual cause", async (t) => {
  const run = setup({
    start: () => working("working"),
    listing: [[working("working")], [working("blocked")]],
  });
  const { log } = run;
  const result = await runWithClock(t, run);
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "inconclusive");
  const reason = result.ok ? (result.inconclusiveReason ?? "") : "";
  assert.match(reason, /blocked/);
  assert.match(reason, /更新|信任/);
  assert.equal(log.includes("runTurn"), false);
  assert.equal(log.includes("pane.close"), false);
});

test("an Agent that never becomes idle in time gives inconclusive with its last status, not a guess about trust prompts", async (t) => {
  const run = setup({
    start: () => working("working"),
    listing: [[working("working")]],
  });
  const { log } = run;
  const result = await runWithClock(t, run);
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "inconclusive");
  const reason = result.ok ? (result.inconclusiveReason ?? "") : "";
  assert.match(reason, /working/);
  assert.match(reason, /沒有就緒/);
  assert.doesNotMatch(reason, /信任提示/);
  assert.equal(log.includes("runTurn"), false);
  assert.ok(log.includes("pane.close"));
});

for (const [idleAt, verdict] of [
  [12, "pass"],
  [13, "inconclusive"],
] as const)
  test(`the start-up wait boundary: idle on listing ${idleAt} gives ${verdict}`, async (t) => {
    const run = setup({
      start: () => working("working"),
      listing: [
        ...Array.from({ length: idleAt - 1 }, () => [working("working")]),
        [working("idle")],
      ],
    });
    const result = await runWithClock(t, run);
    assert.equal(result.ok && result.batch.verdict, verdict);
    assert.equal(run.log.filter((entry) => entry === "listAgents").length, 12);
  });

test("a reviewer pane that disappears while it is being waited for is reported, and the close is still attempted", async (t) => {
  const run = setup({
    start: () => working("working"),
    listing: [[]],
  });
  const { log } = run;
  const result = await runWithClock(t, run);
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "inconclusive");
  assert.match(result.ok ? (result.inconclusiveReason ?? "") : "", /不見|消失|不在/);
  assert.ok(log.includes("pane.close"));
});

test("a failing agent listing while waiting is inconclusive with the reason, and the pane is still closed", async () => {
  const { deps, log } = setup({ start: () => working("working") });
  deps.panePort.listAgentsWithWorkspaceNames = async () => {
    throw new Error("socket closed");
  };
  const result = await runCardReview(deps, input());
  assert.ok(result.ok);
  assert.equal(result.ok && result.batch.verdict, "inconclusive");
  assert.match(result.ok ? (result.inconclusiveReason ?? "") : "", /socket closed/);
  assert.ok(log.includes("pane.close"));
});

test("a skipped update prompt is reported in the review result; a pane still blocked afterwards is kept and marked as kept, not as a failed close", async (t) => {
  // 自動跳過會 console.log；不要讓測試輸出混進 node:test 子行程的 stdout。
  t.mock.method(console, "log", () => {});
  const update = "Update available · 0.166.0 → 0.167.0\n1. Update now\n2. Skip\n3. Skip until next version";
  const done = setup({
    start: () => reviewer({ agent: "codex", agent_status: "blocked" }),
    listing: [[reviewer({ agent: "codex", agent_status: "blocked" })], [reviewer({ agent: "codex", agent_status: "idle" })]],
    screens: [update, "ready"],
  });
  const ok = await runCardReview(done.deps, input({ requestedKind: "codex" }));
  assert.ok(ok.ok);
  assert.deepEqual(ok.ok && ok.updateSkip, { kind: "codex", paneId: "w5:p9", key: "2" });

  const stuck = setup({
    start: () => reviewer({ agent: "codex", agent_status: "blocked" }),
    screens: [update],
    listing: [[reviewer({ agent: "codex", agent_status: "blocked" })]],
  });
  const kept = await runCardReview(stuck.deps, input({ requestedKind: "codex" }));
  assert.ok(kept.ok);
  assert.equal(kept.ok && kept.paneKept, true);
  assert.match(kept.ok ? (kept.closeNote ?? "") : "", /保留/);
  assert.equal(kept.ok && kept.updateSkip?.key, "2");
  assert.equal(stuck.log.includes("pane.close"), false);
});

test("review records the actual reviewer identity each round before work and tolerates ledger failure", async () => {
  const records: unknown[] = [];
  for (const round of [1, 2]) {
    const { deps } = setup({
      start: () =>
        reviewer({
          agent: "codex",
          model: "gpt-6.1-sol",
          machine: "local",
          profileId: "reviewer",
          agent_session: { kind: "id", value: "PRIVATE" },
        }),
    });
    Object.assign(deps, {
      onRoleAssigned: (identity: unknown) => records.push(identity),
    });
    const result = await runCardReview(deps, input({ round }));
    assert.ok(result.ok);
  }
  assert.deepEqual(
    records,
    [1, 2].map((round) => ({
      role: "reviewer",
      agent: "codex",
      model: "gpt-6.1-sol",
      machine: "local",
      profileId: "reviewer",
      round,
    })),
  );
});

test("role sink failure does not change runCardReview result", async (t) => {
  const errors: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => {
    errors.push(args);
  });
  const { deps } = setup();
  Object.assign(deps, {
    onRoleAssigned: () => {
      throw new Error("PRIVATE");
    },
  });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.batch.verdict, "pass");
  assert.deepEqual(errors, [["Role ledger write failed"]]);
});

test("an Agent that shows done instead of idle after start is treated as ready, so the review goes on (ISSUE-173)", async () => {
  const { deps, log } = setup({
    start: () => working("done"),
    listing: [[working("done")]],
  });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok, result.ok ? "" : result.error);
  assert.equal(result.ok && result.batch.verdict, "pass");
  assert.ok(log.includes("runTurn"));
  assert.ok(log.includes("pane.close"));
});

const SAME = /同一個 session|同一 session/;
const id = (value: string) => ({ kind: "id", value });
const author = (patch: Partial<ReviewFlowInput["author"]> = {}) => ({ agent: "agy", paneId: "w5:p1", workspaceId: "w5", session: id("writer-session"), ...patch });

test("a reviewer with the same session as the writer is refused, before the turn, and its pane is still closed", async () => {
  const { deps, log } = setup({ start: () => reviewer({ agent_session: id("writer-session") }) });
  await assert.rejects(runCardReview(deps, input()), SAME);
  assert.ok(!log.includes("runTurn"));
  assert.ok(log.includes("pane.close"));
});

test("one of the recorded writers' sessions equal to the reviewer's is refused", async () => {
  const { deps, log } = setup({ start: () => reviewer({ agent_session: id("older-writer") }) });
  await assert.rejects(runCardReview(deps, input({ author: author({ sessions: [id("older-writer"), id("writer-session")] }) })), SAME);
  assert.ok(!log.includes("runTurn"));
});

test("an unknown reviewer session is refused, not treated as different", async () => {
  for (const session of [undefined, "PRIVATE", id("")]) {
    const { deps, log, prompts } = setup({ start: () => reviewer({ agent_session: session as never }) });
    await assert.rejects(runCardReview(deps, input()), /reviewer.*session 不明/);
    // 沒有 session 的 reviewer 只會收到探測提示，不會收到正式 review 提示（ISSUE-266）。
    assert.equal(prompts.filter((p) => p.includes("<<<REVIEW_DATA")).length, 0);
    assert.ok(log.includes("pane.close"));
  }
});

test("an unknown writer session is refused even when the reviewer's session is known", async () => {
  const { deps, log } = setup();
  await assert.rejects(runCardReview(deps, input({ author: author({ session: undefined }) })), /作者.*session 不明/);
  assert.ok(!log.includes("runTurn"));
  assert.ok(log.includes("pane.close"));
});

const codexRoleCard: Card = { ...card, roles: { reviewer: { machine: "local", agent: "codex" } } };
const codexLaunch = { id: "codex", kind: "codex" } as ReviewFlowInput["launch"];

for (const withRoles of [false, true]) {
  const label = withRoles ? "with roles" : "without roles";
  const make = () => input({ author: author({ agent: "claude" }), requestedKind: "codex", ...(withRoles ? { card: codexRoleCard, launch: codexLaunch } : {}) });
  const codexSetup = (turnSession: { kind: string; value: string } | null, herdrSession: unknown = id("mis-bound-other-pane")) => {
    const herdr = reviewer({ agent: "codex", agent_session: herdrSession as never });
    const { deps, log, prompts } = setup({ start: () => herdr, listing: [[herdr]], turnSession });
    let records = 0;
    Object.assign(deps, { recordRoleStrict: () => { records += 1; } });
    return { deps, log, reviews: () => prompts.filter((p) => p.includes("<<<REVIEW_DATA")).length, records: () => records };
  };
  const passes = async (turn: ReturnType<typeof id>, herdrSession?: unknown) => {
    const { deps, reviews } = codexSetup(turn, herdrSession);
    const result = await runCardReview(deps, make());
    assert.ok(result.ok, result.ok ? "" : result.error);
    assert.equal(reviews(), 1);
  };

  test(`codex observed as the writer: refused before the review prompt (${label})`, async () => {
    const { deps, log, reviews } = codexSetup(id("writer-session"));
    await assert.rejects(runCardReview(deps, make()), SAME);
    assert.equal(reviews(), 0);
    assert.ok(log.includes("pane.close"));
  });

  test(`codex without a trusted observation: refused before the review prompt (${label})`, async () => {
    const { deps, log, reviews, records } = codexSetup(null);
    await assert.rejects(runCardReview(deps, make()), /reviewer.*session 不明/);
    assert.equal(reviews(), 0);
    assert.equal(records(), 0);
    assert.ok(log.includes("pane.close"));
  });

  test(`codex with the writer session does not record reviewer assignment (${label})`, async () => {
    const { deps, records } = codexSetup(id("writer-session"));
    await assert.rejects(runCardReview(deps, make()), SAME);
    assert.equal(records(), 0);
  });

  test(`the trusted observation, not Herdr's session, decides independence (${label})`, async () => {
    await passes(id("real-reviewer-session"), undefined);
    await passes(id("real-reviewer-session"), id("writer-session"));
  });

  test(`codex with a trusted different session passes (${label})`, () => passes(id("real-reviewer-session")));
}

const agyRoleCard: Card = { ...card, roles: { reviewer: { machine: "local", agent: "agy" } } };
const agyLaunch = { id: "agy", kind: "agy" } as ReviewFlowInput["launch"];

for (const withRoles of [false, true]) {
  const label = withRoles ? "with roles" : "without roles";
  const make = () => input({ author: author({ agent: "claude" }), requestedKind: "agy", ...(withRoles ? { card: agyRoleCard, launch: agyLaunch } : {}) });
  const agySetup = (
    turnSession: { kind: string; value: string } | null,
    opts: {
      turn?: () => never;
      /** 探測後 Herdr 清單回報的 session（預設等於探測觀測值；null＝消失）。 */
      after?: { kind: string; value: string } | null;
      /** 啟動時 Herdr 回報的 session。 */
      startSession?: { kind: string; value: string };
    } = {},
  ) => {
    const { turn, after, startSession } = opts;
    const herdr = reviewer({ agent: "agy", agent_session: startSession });
    const { deps, log, prompts } = setup({ start: () => herdr, listing: [[herdr]], turnSession, screens: ["──\n>\n──\n? for shortcuts\n"], ...(turn ? { turn } : {}) });
    // 事件序列：probe → assign → review；同一份序列兩個入口共用。
    const events: string[] = [];
    let probed = false;
    const baseRun = deps.runTurn;
    deps.runTurn = async (agent, prompt, timeout) => {
      events.push(prompt.includes("<<<REVIEW_DATA") ? "review" : "probe");
      try {
        return await baseRun(agent, prompt, timeout);
      } finally {
        probed = true;
      }
    };
    const afterSession = after === undefined ? (turnSession ?? undefined) : (after ?? undefined);
    deps.panePort.listAgentsWithWorkspaceNames = async () => {
      log.push("listAgents");
      return [probed ? { ...herdr, agent_session: afterSession as never } : herdr];
    };
    const assigned: unknown[] = [];
    const strict: unknown[] = [];
    Object.assign(deps, {
      recordRoleStrict: (r: unknown) => { events.push("assign"); strict.push(r); },
      onRoleAssigned: (r: unknown) => { events.push("assign"); assigned.push(r); },
    });
    return { deps, log, prompts, events, reviews: () => prompts.filter((p) => p.includes("<<<REVIEW_DATA")).length, records: () => strict.length + assigned.length, strictCalls: () => strict.length, assignedCalls: () => assigned.length };
  };

  test(`agy without a start session: probe first, then independent session passes (${label})`, async () => {
    const { deps, prompts, events, reviews, records, strictCalls, assignedCalls } = agySetup(id("agy-real-session"));
    const result = await runCardReview(deps, make());
    assert.ok(result.ok, result.ok ? "" : result.error);
    assert.equal(reviews(), 1);
    assert.match(prompts[0], /只回覆 OK/);
    assert.match(prompts[1], /<<<REVIEW_DATA/);
    assert.equal(records(), 1);
    // 兩個入口各自只呼叫自己的指派回呼，且順序為 探測 → 指派 → 正式提示。
    assert.equal(strictCalls(), withRoles ? 1 : 0);
    assert.equal(assignedCalls(), withRoles ? 0 : 1);
    assert.deepEqual(events, ["probe", "assign", "review"]);
  });

  test(`agy probed as the writer: refused, zero formal prompts and zero records (${label})`, async () => {
    const { deps, log, reviews, records } = agySetup(id("writer-session"));
    await assert.rejects(runCardReview(deps, make()), SAME);
    assert.equal(reviews(), 0);
    assert.equal(records(), 0);
    assert.ok(log.includes("pane.close"));
  });

  test(`agy still without a session after the probe: refused (${label})`, async () => {
    const { deps, log, reviews, records } = agySetup(null);
    await assert.rejects(runCardReview(deps, make()), /reviewer.*session 不明/);
    assert.equal(reviews(), 0);
    assert.equal(records(), 0);
    assert.ok(log.includes("pane.close"));
  });

  test(`agy probe failure or timeout: refused, nothing recorded (${label})`, async () => {
    const { deps, log, reviews, records } = agySetup(id("agy-real-session"), { turn: () => new Error("timeout") as never });
    await assert.rejects(runCardReview(deps, make()), /timeout/);
    assert.equal(reviews(), 0);
    assert.equal(records(), 0);
    assert.ok(log.includes("pane.close"));
  });

  test(`agy probed as A but the same pane then reports the writer session: refused before assignment (${label})`, async () => {
    const { deps, log, reviews, records, events } = agySetup(id("agy-real-session"), { after: id("writer-session") });
    await assert.rejects(runCardReview(deps, make()), /探測後身分已改變|同一個 session|同一 session/);
    assert.equal(reviews(), 0);
    assert.equal(records(), 0);
    assert.deepEqual(events, ["probe"]);
    assert.ok(log.includes("pane.close"));
  });

  test(`agy session vanishes from the pane after the probe: refused, observed values kept (${label})`, async () => {
    const { deps, reviews, records } = agySetup(id("agy-real-session"), { after: null });
    await assert.rejects(runCardReview(deps, make()), /session 消失/);
    assert.equal(reviews(), 0);
    assert.equal(records(), 0);
  });

  test(`reviewer with a start session that is gone at ready: no probe, refused, zero formal prompts (${label})`, async () => {
    const herdr = reviewer({ agent: "agy", agent_status: "working", agent_session: id("start-session") });
    const gone = { ...herdr, agent_status: "idle" as const, agent_session: undefined };
    const { deps, log, prompts } = setup({ start: () => herdr, listing: [[gone]], turnSession: id("agy-real-session"), screens: ["──\n>\n──\n? for shortcuts\n"] });
    await assert.rejects(runCardReview(deps, make()), /session/);
    assert.equal(prompts.length, 0);
    assert.ok(log.includes("pane.close"));
  });

  test(`reviewer with a start session replaced at ready: refused without probe (${label})`, async () => {
    const herdr = reviewer({ agent: "agy", agent_status: "working", agent_session: id("start-session") });
    const swapped = { ...herdr, agent_status: "idle" as const, agent_session: id("other-session") };
    const { deps, prompts } = setup({ start: () => herdr, listing: [[swapped]], turnSession: id("agy-real-session"), screens: ["──\n>\n──\n? for shortcuts\n"] });
    await assert.rejects(runCardReview(deps, make()), /session/);
    assert.equal(prompts.length, 0);
  });

  test(`start A, ready snapshot B, later listing back to A: refused, zero probe, zero formal prompts (${label})`, async () => {
    const started = reviewer({ agent: "agy", agent_status: "working", agent_session: id("start-session") });
    const atReady = { ...started, agent_status: "idle" as const, agent_session: id("other-session") };
    const later = { ...started, agent_status: "idle" as const };
    const { deps, log, prompts } = setup({ start: () => started, listing: [[atReady], [later]], turnSession: id("start-session"), screens: ["──\n>\n──\n? for shortcuts\n"] });
    let strict = 0;
    let assigned = 0;
    Object.assign(deps, {
      recordRoleStrict: async () => void (strict += 1),
      onRoleAssigned: () => void (assigned += 1),
    });
    await assert.rejects(runCardReview(deps, make()), /session/);
    assert.equal(prompts.length, 0);
    assert.ok(log.includes("pane.close"));
    // 有角色入口零指派；無角色入口保留啟動時已有 session 的既有早期指派（一次）。
    assert.equal(strict, 0);
    assert.equal(assigned, withRoles ? 0 : 1);
  });

  test(`probed reviewer swapped before first dispatch or before a retry: replacement gets zero formal prompts (${label})`, async () => {
    for (const swapAt of [1, 2]) {
      const { deps, reviews, events, strictCalls, assignedCalls } = agySetup(id("agy-real-session"));
      const baseRun = deps.runTurn;
      let swapped = false;
      const baseList = deps.panePort.listAgentsWithWorkspaceNames;
      deps.panePort.listAgentsWithWorkspaceNames = async () => {
        const list = await baseList();
        return swapped ? list.map((a) => ({ ...a, agent_session: id("writer-session") as never })) : list;
      };
      deps.runTurn = async (agent, prompt, timeout, context) => {
        if (!prompt.includes("<<<REVIEW_DATA")) return baseRun(agent, prompt, timeout, context);
        // 模擬 runTeamTurn：第 1 次嘗試被拒（未送達），第 2 次是重試；swapAt 指出哪次嘗試前換人。
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          if (attempt === swapAt) swapped = true;
          await context?.beforePromptAttempt?.();
          if (attempt === 2) return baseRun(agent, prompt, timeout, context);
        }
        throw new Error("unreachable");
      };
      // 派送前核對丟錯：正式回合視為 reviewer 沒有回覆（inconclusive），結果不採用。
      const result = await runCardReview(deps, make());
      assert.ok(result.ok && result.inconclusiveReason, "inconclusive");
      assert.equal(reviews(), 0);
      // 兩種時點都在成功指派之後：指派恰好一筆，替換者收到零正式提示。
      assert.equal(strictCalls() + assignedCalls(), 1);
      assert.ok(!events.includes("review"));
    }
  });
}

test("a reviewer that started with a session keeps the early assignment timing and gets no probe (roleless)", async () => {
  const herdr = reviewer({ agent: "claude", agent_session: id("claude-session") });
  const { deps, prompts } = setup({ start: () => herdr, listing: [[herdr]], turnSession: id("claude-session") });
  const events: string[] = [];
  const baseRun = deps.runTurn;
  deps.runTurn = async (...args) => { events.push("turn"); return baseRun(...args); };
  Object.assign(deps, { onRoleAssigned: () => events.push("assign") });
  const result = await runCardReview(deps, input());
  assert.ok(result.ok, result.ok ? "" : result.error);
  assert.deepEqual(events, ["assign", "turn"]);
  assert.equal(prompts.filter((p) => /只回覆 OK/.test(p)).length, 0);
});

// ISSUE-273：唯一原因是字數超長時，同一個 reviewer 重寫一次。
const longReply = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    verdict: "changes_requested",
    criteria: [{ index: 1, status: "unmet" }, { index: 2, status: "met" }],
    findings: [{ severity: "high", path: "src/a.ts", summary: "字".repeat(401) }],
    ...extra,
  });
const shortReply = JSON.stringify({
  verdict: "changes_requested",
  criteria: [{ index: 1, status: "unmet" }, { index: 2, status: "met" }],
  findings: [{ severity: "high", path: "src/a.ts", summary: "已壓縮" }],
});
const queued = (...replies: string[]) => {
  const queue = [...replies];
  return { turn: () => ({ state: "done" as const, text: queue.length > 1 ? (queue.shift() as string) : queue[0] }) };
};
const reviewTurns = (prompts: string[]) => prompts.filter((p) => !/只回覆 OK/.test(p));
const reasonOf = (r: Awaited<ReturnType<typeof runCardReview>>) => (r.ok ? (r.inconclusiveReason ?? "") : "");
const FILES_INPUT = () => input({ material: { files: ["src/a.ts"], diff: "+x\n" } as ReviewFlowInput["material"] });

test("a reply whose only problem is an over-limit summary is sent back once to the same reviewer, and the rewrite is adopted (ISSUE-273)", async () => {
  const { deps, log, prompts } = setup({ ...queued(longReply(), shortReply), fingerprints: ["clean", "clean", "clean"] });
  const result = await runCardReview(deps, FILES_INPUT());
  assert.ok(result.ok, result.ok ? "" : result.error);
  assert.equal(result.batch.verdict, "changes_requested");
  assert.equal(result.batch.findings[0].summary, "已壓縮");
  assert.equal(reviewTurns(prompts).length, 2);
  assert.match(prompts[1], /finding 1 的 summary：目前 401 字/);
  assert.match(prompts[1], /400/);
  assert.equal(log.filter((e) => e.startsWith("startAgent")).length, 1);
});

test("a rewrite that is still over the limit gives inconclusive after exactly one resend", async () => {
  const { deps, prompts } = setup({ ...queued(longReply(), longReply()), fingerprints: ["clean", "clean", "clean"] });
  const result = await runCardReview(deps, FILES_INPUT());
  assert.ok(result.ok);
  assert.equal(result.batch.verdict, "inconclusive");
  assert.match(reasonOf(result), /重寫後仍不合格/);
  assert.equal(reviewTurns(prompts).length, 2);
});

test("a rewrite that fails or is blocked is inconclusive and is not resent again", async () => {
  for (const second of [new Error("timeout"), { state: "blocked" as const, text: "" }]) {
    let n = 0;
    const { deps, prompts } = setup({ turn: () => (++n === 1 ? { state: "done", text: longReply() } : second), fingerprints: ["clean", "clean", "clean"] });
    const result = await runCardReview(deps, FILES_INPUT());
    assert.ok(result.ok);
    assert.equal(result.batch.verdict, "inconclusive");
    assert.match(reasonOf(result), /重寫後仍不合格/);
    assert.equal(reviewTurns(prompts).length, 2);
  }
});

test("a length-only note error is also rewritten once", async () => {
  const noteReply = JSON.stringify({ verdict: "pass", criteria: [{ index: 1, status: "met", note: "n".repeat(401) }, { index: 2, status: "met" }], findings: [] });
  const { deps, prompts } = setup({ ...queued(noteReply, goodReply), fingerprints: ["clean", "clean", "clean"] });
  const result = await runCardReview(deps, FILES_INPUT());
  assert.ok(result.ok);
  assert.equal(result.batch.verdict, "pass");
  assert.match(prompts[1], /criteria 1 的 note：目前 401 字/);
});

test("other format errors are never resent: not JSON, bad path, newline, or over-limit mixed with another error", async () => {
  const cases = [
    "看起來不錯",
    longReply({ findings: [{ severity: "high", path: "nope.ts", summary: "短" }] }),
    longReply({ findings: [{ severity: "high", path: "src/a.ts", summary: "a\nb" }] }),
    longReply({ findings: [{ severity: "high", path: "src/a.ts", summary: `${"字".repeat(401)} | x` }] }),
    longReply({ findings: [{ severity: "high", path: "nope.ts", summary: "字".repeat(401) }] }),
  ];
  for (const text of cases) {
    const { deps, prompts } = setup({ ...queued(text) });
    const result = await runCardReview(deps, FILES_INPUT());
    assert.ok(result.ok);
    assert.equal(result.batch.verdict, "inconclusive");
    assert.equal(reviewTurns(prompts).length, 1);
  }
});

test("a normal one-turn review makes no extra listing or fingerprint calls", async () => {
  const { deps, log } = setup();
  await runCardReview(deps, input());
  assert.equal(log.filter((e) => e.startsWith("fingerprint")).length, 2);
});

test("a reviewer whose session changes before or during the rewrite is not adopted (non-codex)", async () => {
  const herdr = reviewer({ agent: "claude", agent_session: id("claude-session") });
  let n = 0;
  const { deps } = setup({ start: () => herdr, listing: [[herdr]], fingerprints: ["clean", "clean", "clean"], turn: () => ({ state: "done", text: ++n === 1 ? longReply() : shortReply }) });
  const base = deps.runTurn;
  let turns = 0;
  deps.runTurn = async (...args) => {
    const r = await base(...args);
    return { ...r, session: id(++turns === 1 ? "claude-session" : "someone-else") };
  };
  await assert.rejects(runCardReview(deps, FILES_INPUT()), /session 在 review 期間改變/);
});

test("a codex reviewer whose session changes between the two turns is not adopted", async () => {
  const herdr = reviewer({ agent: "codex", agent_session: id("codex-session") });
  const { deps } = setup({ start: () => herdr, listing: [[herdr]], fingerprints: ["clean", "clean", "clean"], turnSession: id("codex-session") });
  const sessions = ["codex-session", "codex-session", "codex-other"];
  const texts = ["ok", longReply(), shortReply];
  let i = 0;
  deps.runTurn = async () => {
    const at = i++;
    return { state: "done" as const, text: texts[at], session: id(sessions[at]) };
  };
  await assert.rejects(
    runCardReview(deps, input({ author: author({ agent: "claude" }), requestedKind: "codex", material: { files: ["src/a.ts"], diff: "+x\n" } as ReviewFlowInput["material"] })),
    /session 在 review 期間改變/,
  );
});

test("a trusted (probed) reviewer that is rebound to another session before the rewrite is not adopted", async () => {
  const herdr = reviewer({ agent: "agy", agent_session: undefined });
  const { deps, prompts } = setup({ start: () => herdr, turnSession: id("agy-real"), screens: ["──\n>\n──\n? for shortcuts\n"], fingerprints: ["clean", "clean", "clean"] });
  const texts = ["OK", longReply(), shortReply];
  let i = 0;
  deps.runTurn = async (_agent, prompt) => {
    prompts.push(prompt);
    return { state: "done" as const, text: texts[i++], session: id("agy-real") };
  };
  deps.panePort.listAgentsWithWorkspaceNames = async () => [{ ...herdr, agent_session: id(i >= 2 ? "agy-swapped" : "agy-real") as never }];
  await assert.rejects(
    runCardReview(deps, input({ author: author({ agent: "claude" }), requestedKind: "agy", material: { files: ["src/a.ts"], diff: "+x\n" } as ReviewFlowInput["material"] })),
    /探測後身分已改變|session/,
  );
  assert.equal(prompts.filter((p) => /<<<REVIEW_DATA/.test(p) || /欄位超過|目前 401/.test(p)).length, 1);
});

test("a changed working tree before or after the rewrite means the review is not adopted", async () => {
  // 重寫前（第 2 次指紋）已變動：不重送。
  const mid = setup({ ...queued(longReply(), shortReply), fingerprints: ["clean", "dirty"] });
  const midResult = await runCardReview(mid.deps, FILES_INPUT());
  assert.ok(midResult.ok);
  assert.equal(midResult.batch.verdict, "inconclusive");
  assert.match(reasonOf(midResult), /工作樹/);
  assert.equal(reviewTurns(mid.prompts).length, 1);
  // 重寫期間變動：重寫過但不採用。
  const after = setup({ ...queued(longReply(), shortReply), fingerprints: ["clean", "clean", "dirty"] });
  const afterResult = await runCardReview(after.deps, FILES_INPUT());
  assert.ok(afterResult.ok);
  assert.equal(afterResult.batch.verdict, "inconclusive");
  assert.deepEqual(afterResult.batch.findings, []);
  assert.match(reasonOf(afterResult), /工作樹/);
  assert.equal(reviewTurns(after.prompts).length, 2);
});
