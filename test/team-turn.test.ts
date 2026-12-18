import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CardStore } from "../src/card-store.js";
import { cardReportResendRecorder } from "../src/main.js";
import { HerdrError } from "../src/herdr.js";
import { hookEvents } from "../src/hook-events.js";
import {
  AgentNotRunningError,
  isTurnDeadlineError,
  runTeamTurn,
  waitForAgentBeforePrompt,
} from "../src/team-turn.js";
import type { OrchestrationPort } from "../src/team-orchestration.js";
import type { AgentRecord } from "../src/types.js";

const session = (value: string) => ({ kind: "id", value });

const base: AgentRecord = {
  pane_id: "w17:p1",
  terminal_id: "t-1",
  workspace_id: "w17",
  tab_id: "w17:t1",
  agent: "agy",
  agent_status: "idle",
};

/** 假的 Herdr：送出 prompt 後，輸出裡才有完整的 BEGIN／END 框。 */
function fakePort(waits: AgentRecord[]) {
  let prompt = "";
  const queue = [...waits];
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompt = text;
    },
    waitAgent: async () => queue.shift() ?? waits.at(-1),
    readAgent: async () => {
      if (!prompt) return "";
      const begin = prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
      const end = prompt.match(/BRIDGE_END_[a-f0-9]+/)![0];
      return `${begin}\n{"assignments": []}\n${end}`;
    },
  };
  return port;
}

const run = (
  agent: AgentRecord,
  waits: AgentRecord[],
  onBlocked?: (agent: AgentRecord) => void,
) =>
  runTeamTurn(agent, "plan", fakePort(waits), 2_000, 20, undefined, onBlocked);

test("an Agent that had no session when the turn was sent may register its first session during the turn", async () => {
  const result = await run(base, [{ ...base, agent_session: session("s1") }]);
  assert.equal(result.state, "done");
  assert.match(result.text, /assignments/);
});

test("an Agent that still has no session at the end of the turn is fine", async () => {
  const result = await run(base, [{ ...base }]);
  assert.equal(result.state, "done");
});

test("once a first session was seen, a different session later in the same turn is an identity change", async () => {
  let blocks = 0;
  await assert.rejects(
    run(
      base,
      [
        { ...base, agent_status: "blocked", agent_session: session("s1") },
        { ...base, agent_status: "idle", agent_session: session("s2") },
      ],
      () => {
        blocks += 1;
      },
    ),
    /Agent identity changed/,
  );
  assert.equal(blocks, 1);
});

test("a session that appears later in the turn and then disappears again is also an identity change", async () => {
  await assert.rejects(
    run(
      base,
      [
        { ...base, agent_status: "blocked", agent_session: session("s1") },
        { ...base, agent_status: "idle" },
      ],
      () => undefined,
    ),
    /Agent identity changed/,
  );
});

test("an Agent that already had a session must keep exactly that session", async () => {
  const known = { ...base, agent_session: session("s1") };
  const ok = await run(known, [{ ...known }]);
  assert.equal(ok.state, "done");
  for (const changed of [
    { ...known, agent_session: session("s2") },
    { ...known, agent_session: undefined },
  ])
    await assert.rejects(run(known, [changed]), /Agent identity changed/);
});

test("the pane, terminal, workspace and Agent kind must still match even when a first session appears", async () => {
  for (const changed of [
    { ...base, pane_id: "w17:p2" },
    { ...base, terminal_id: "t-2" },
    { ...base, workspace_id: "w18" },
    { ...base, agent: "claude" },
  ])
    await assert.rejects(
      run(base, [{ ...changed, agent_session: session("s1") }]),
      /Agent identity changed/,
      JSON.stringify(changed),
    );
});

/** ISSUE-086：畫面上的 JSON 被 pane 寬度硬換行切斷，hook 訊息則是完整的。 */
function wrappedPort(waits: AgentRecord[]) {
  let prompt = "";
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompt = text;
    },
    waitAgent: async () => waits[0],
    readAgent: async () => {
      if (!prompt) return "";
      const begin = prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
      const end = prompt.match(/BRIDGE_END_[a-f0-9]+/)![0];
      const frame = `${begin}\n{"assignments":[{"id":"a1","acces\ns":"write"}]}\n${end}`;
      return waits[0]?.agent === "claude"
        ? "⏺ " + frame.split("\n").join("\n  ")
        : frame;
    },
  };
  const markers = () => ({
    begin: prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0],
    end: prompt.match(/BRIDGE_END_[a-f0-9]+/)![0],
  });
  return { port, markers };
}

test("a hook final message is used instead of a screen frame that the pane width broke", async () => {
  const { port, markers } = wrappedPort([{ ...base }]);
  const result = await runTeamTurn(base, "plan", port, 2_000, 20, {
    taskId: "t",
    phase: "planning",
    hookFinal: () => {
      const { begin, end } = markers();
      return `${begin}\n{"assignments":[]}\n${end}`;
    },
  });
  assert.equal(result.state, "done");
  assert.equal(result.terminal, false);
  assert.equal(result.text, '{"assignments":[]}');
});

/**
 * ISSUE-186：claude 的回覆完整，卻漏寫開頭標記，只有結尾標記。pane 與 hook 都取不到框，
 * 原本會一路等到回合上限。hook 的訊息是這一回合的最後一則回覆，所以只在 hook 路徑容許缺開頭標記。
 */
function silentPort() {
  let prompt = "";
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompt = text;
    },
    waitAgent: async () => ({ ...base, agent_status: "done" }),
    readAgent: async () => "",
  };
  const end = () => prompt.match(/BRIDGE_END_[a-f0-9]+/)![0];
  const begin = () => prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
  return { port, begin, end };
}

test("a hook reply that lost its opening marker is accepted when the closing marker ends it", async () => {
  const { port, end } = silentPort();
  const result = await runTeamTurn(base, "plan", port, 2_000, 20, {
    taskId: "t",
    phase: "planning",
    hookFinal: () => `## 診斷結果\n\n內容第一行\n內容第二行\n${end()}\n`,
  });
  assert.equal(result.state, "done");
  assert.equal(result.terminal, false);
  assert.equal(result.text, "## 診斷結果\n\n內容第一行\n內容第二行");
});

test("a hook reply with a closing marker split by a narrow terminal is still accepted", async () => {
  const { port, end } = silentPort();
  const result = await runTeamTurn(base, "plan", port, 2_000, 20, {
    taskId: "t",
    phase: "planning",
    hookFinal: () => {
      const marker = end();
      return `只有結尾標記的回覆\n${marker.slice(0, 20)}\n${marker.slice(20)}`;
    },
  });
  assert.equal(result.text, "只有結尾標記的回覆");
});

test("a hook reply with no opening marker is not accepted when text follows the closing marker", async () => {
  const { port, end } = silentPort();
  await assert.rejects(
    runTeamTurn(base, "plan", port, 250, 20, {
      taskId: "t",
      phase: "planning",
      hookFinal: () => `回覆\n${end()}\n之後還有別的文字`,
    }),
    /no verified completion/,
  );
});

test("a hook reply that has an opening marker but no closing marker is still not accepted", async () => {
  const { port, begin } = silentPort();
  await assert.rejects(
    runTeamTurn(base, "plan", port, 250, 20, {
      taskId: "t",
      phase: "planning",
      hookFinal: () => `${begin()}\n沒有結尾的回覆`,
    }),
    /no verified completion/,
  );
});

test("a hook reply that only quotes the closing marker with no body is reported as an empty report", async () => {
  const { port, end } = silentPort();
  await assert.rejects(
    runTeamTurn(base, "plan", port, 2_000, 20, {
      taskId: "t",
      phase: "planning",
      hookFinal: () => end(),
    }),
    /completed without a report/,
  );
});

test("a screen read with only the closing marker is not relaxed (the pane can show the prompt echo)", async () => {
  let prompt = "";
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompt = text;
    },
    waitAgent: async () => ({ ...base, agent_status: "done" }),
    readAgent: async () =>
      prompt ? `畫面上的回覆\n${prompt.match(/BRIDGE_END_[a-f0-9]+/)![0]}` : "",
  };
  await assert.rejects(
    runTeamTurn(base, "plan", port, 250, 20, {
      taskId: "t",
      phase: "planning",
      hookFinal: () => undefined,
    }),
    /no verified completion/,
  );
});

test("without a hook message the screen frame is still used after a short grace period", async () => {
  const { port } = wrappedPort([{ ...base }]);
  const result = await runTeamTurn(base, "plan", port, 5_000, 20, {
    taskId: "t",
    phase: "planning",
    hookFinal: () => undefined,
  });
  assert.equal(result.terminal, true);
  assert.match(result.text, /acces\ns/);
});

test("the hook lookup is bounded by the time the turn started", async () => {
  const { port } = wrappedPort([{ ...base }]);
  const before = Date.now();
  const seen: number[] = [];
  await runTeamTurn(base, "plan", port, 5_000, 20, {
    taskId: "t",
    phase: "planning",
    hookFinal: (_agent, since) => {
      seen.push(since);
      return undefined;
    },
  });
  assert.ok(seen.length > 0 && seen.every((s) => s >= before));
});

/**
 * ISSUE-089：codex 的回覆比 pane 可視高度長時，終端讀取只剩最後幾列、框遺失；
 * rollout 檔有完整的最終訊息，應優先採用，而且不受硬換行影響。
 */
test("a codex reply that scrolled out of the pane is read from its rollout file", async () => {
  const home = mkdtempSync(join(tmpdir(), "codex-home-"));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const codex: AgentRecord = { ...base, agent: "codex" };
  let prompt = "";
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompt = text;
      const begin = text.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
      const end = text.match(/BRIDGE_END_[a-f0-9]+/)![0];
      const day = join(home, "sessions", "2026", "11", "05");
      mkdirSync(day, { recursive: true });
      const event = (payload: object) =>
        JSON.stringify({ type: "event_msg", payload });
      writeFileSync(
        join(
          day,
          "rollout-2026-11-05T10-00-00-01a1a9e0-0000-7000-8000-000000000001.jsonl",
        ),
        [
          event({ type: "task_started", turn_id: "t1" }),
          event({ type: "user_message", message: text }),
          event({
            type: "agent_message",
            phase: "final_answer",
            message: `${begin}\n${"line\n".repeat(40)}{"ok":true}\n${end}`,
          }),
          event({ type: "task_complete", turn_id: "t1" }),
        ].join("\n") + "\n",
      );
    },
    waitAgent: async () => ({ ...codex, agent_status: "done" }),
    // 終端畫面只剩輸入框：框已經捲出去，讀不到。
    readAgent: async () => (prompt ? "› Ask Codex to do anything" : ""),
  };
  try {
    const result = await runTeamTurn(codex, "plan", port, 5_000, 20, {
      taskId: "t",
      phase: "planning",
      observeSession: true,
    });
    assert.equal(result.state, "done");
    assert.equal(result.terminal, false);
    assert.match(result.text, /\{"ok":true\}$/);
    assert.equal(result.text.split("\n").length, 41);
    assert.equal(result.session?.value, "01a1a9e0-0000-7000-8000-000000000001");
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

// ISSUE-107：agy 要處理完第一個 prompt 才被 Herdr 登記 session；coding 引擎需要回合內驗證過的 session。
const observing = {
  taskId: "t",
  phase: "assignment" as const,
  observeSession: true,
};
const runObserving = (agent: AgentRecord, waits: AgentRecord[]) =>
  runTeamTurn(agent, "work", fakePort(waits), 2_000, 20, observing);

// ISSUE-175：遠端 codex 的 rollout 在遠端機器上，由呼叫端提供查詢方式；有提供時不會用本機的 rollout 搜尋。
test("a codex Agent's session comes from the caller's finder when one is provided, and the finder gets this turn's nonce", async () => {
  const codex = { ...base, agent: "codex" };
  const seen: Array<{ nonce: string; since: number }> = [];
  const result = await runTeamTurn(
    codex,
    "work",
    fakePort([{ ...codex }]),
    2_000,
    20,
    {
      ...observing,
      findCodexSession: async (nonce, since) => {
        seen.push({ nonce, since });
        return { kind: "id", value: "remote-session" };
      },
    },
  );
  assert.deepEqual(result.session, { kind: "id", value: "remote-session" });
  assert.equal(seen.length > 0, true);
  assert.match(seen[0]!.nonce, /^[a-f0-9]{16,}$/);
  assert.equal(typeof seen[0]!.since, "number");
});

test("a codex Agent's session stays unknown when the provided finder finds none", async () => {
  const codex = { ...base, agent: "codex" };
  const result = await runTeamTurn(
    codex,
    "work",
    fakePort([{ ...codex }]),
    2_000,
    20,
    {
      ...observing,
      findCodexSession: async () => undefined,
    },
  );
  assert.equal(result.session, undefined);
});

test("a non-codex Agent's session first seen during the turn is returned when the caller asks to observe it", async () => {
  const result = await runObserving(base, [
    { ...base, agent_session: session("s1") },
  ]);
  assert.deepEqual(result.session, { kind: "id", value: "s1" });
});

test("a non-codex Agent that already had a session returns exactly that session", async () => {
  const known = { ...base, agent: "opencode", agent_session: session("s0") };
  const result = await runObserving(known, [{ ...known }]);
  assert.deepEqual(result.session, { kind: "id", value: "s0" });
});

test("no session is returned when none appeared, or when the caller did not ask", async () => {
  assert.equal((await runObserving(base, [{ ...base }])).session, undefined);
  const result = await runTeamTurn(
    base,
    "work",
    fakePort([{ ...base, agent_session: session("s1") }]),
    2_000,
    20,
    { taskId: "t", phase: "assignment" },
  );
  assert.equal(result.session, undefined);
});

test("a session that changed during the turn is never returned", async () => {
  await assert.rejects(
    runTeamTurn(
      base,
      "work",
      fakePort([
        { ...base, agent_status: "blocked", agent_session: session("s1") },
        { ...base, agent_session: session("s2") },
      ]),
      2_000,
      20,
      observing,
      () => {},
    ),
    /Agent identity changed/,
  );
});

test("codex never takes its session from Herdr's agent_session, only from its rollout", async () => {
  const codex = { ...base, agent: "codex" };
  const result = await runObserving(codex, [
    { ...codex, agent_session: session("hook-pane-session") },
  ]);
  assert.equal(result.session, undefined);
});

// ISSUE-154：遠端 pane 沒有 Herdr agent_session 時，採用本回合內該 pane 的 Stop hook 的 session。
const remote = { ...base, pane_id: "pod:w8:p1", machine: "pod" } as AgentRecord;
const stopFor = (
  paneId: string,
  sessionId: string,
  port: OrchestrationPort,
) => {
  const send = port.promptAgent.bind(port);
  port.promptAgent = async (target, text) => {
    await send(target, text);
    hookEvents.record({ event: "Stop", sessionId, paneId, message: "" });
  };
  return port;
};

test("a remote pane without Herdr agent_session takes the session from this turn's Stop hook (ISSUE-154)", async () => {
  const result = await runTeamTurn(
    remote,
    "work",
    stopFor(remote.pane_id, "hook-s1", fakePort([{ ...remote }])),
    2_000,
    20,
    observing,
  );
  assert.deepEqual(result.session, { kind: "id", value: "hook-s1" });
});

test("hook sessions are ignored for local panes, other panes, stale events, or when Herdr already has a session (ISSUE-154)", async () => {
  // 本機 pane 沒有 machine：不採用 hook。
  assert.equal(
    (
      await runTeamTurn(
        base,
        "work",
        stopFor(base.pane_id, "hook-local", fakePort([{ ...base }])),
        2_000,
        20,
        observing,
      )
    ).session,
    undefined,
  );
  // 事件屬於別的 pane。
  // 用沒被前面測試記過 hook 的 pane：同一毫秒內 `found.at >= since` 會把前一個測試的事件當成本回合（macOS CI 偶發，ISSUE-155）。
  const otherPane = { ...remote, pane_id: "pod:w8:p4" } as AgentRecord;
  assert.equal(
    (
      await runTeamTurn(
        otherPane,
        "work",
        stopFor("pod:w8:p9", "hook-other", fakePort([{ ...otherPane }])),
        2_000,
        20,
        observing,
      )
    ).session,
    undefined,
  );
  // 本回合開始前就存在的舊事件。
  hookEvents.record(
    {
      event: "Stop",
      sessionId: "hook-stale",
      paneId: "pod:w8:p2",
      message: "",
    },
    Date.now() - 60_000,
  );
  const stale = { ...remote, pane_id: "pod:w8:p2" } as AgentRecord;
  assert.equal(
    (
      await runTeamTurn(
        stale,
        "work",
        fakePort([{ ...stale }]),
        2_000,
        20,
        observing,
      )
    ).session,
    undefined,
  );
  // Herdr 已經有 session：以它為準，不看 hook。
  const known = { ...remote, agent_session: session("herdr-s") } as AgentRecord;
  assert.deepEqual(
    (
      await runTeamTurn(
        known,
        "work",
        stopFor(known.pane_id, "hook-ignored", fakePort([{ ...known }])),
        2_000,
        20,
        observing,
      )
    ).session,
    { kind: "id", value: "herdr-s" },
  );
});

// ISSUE-134: card callers have hook context without a Team task id or phase.
test("card hook context preserves complete review JSON and omits missing debug fields", async () => {
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const { HookEventStore } = await import("../src/hook-events.js");
  const agent = { ...base, agent: "claude" };
  const events = new HookEventStore();
  const full = JSON.stringify({
    verdict: "pass",
    summary: "complete review ".repeat(20),
    findings: [],
  });
  const wrapped = full.replace("complete review", "complete\nreview");
  let prompt = "";
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompt = text;
      events.record({
        event: "Stop",
        sessionId: "review-session",
        paneId: agent.pane_id,
        message: frame(full),
      });
    },
    waitAgent: async () => agent,
    readAgent: async () =>
      prompt ? "⏺ " + frame(wrapped).split("\n").join("\n  ") : "",
  };
  function frame(body: string) {
    return `${prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0]}\n${body}\n${prompt.match(/BRIDGE_END_[a-f0-9]+/)![0]}`;
  }
  const result = await runTeamTurn(agent, "review", port, 2000, 20, {
    hookFinal: createTurnHookFinal({ claude: "auto" }, events),
  });
  assert.equal(result.text, full);
  assert.notEqual(result.text, wrapped);
  assert.equal(result.terminal, false);
  const debug = prompt
    .split("\n")
    .find((line) => line.startsWith("Debug context:"))!;
  assert.doesNotMatch(debug, /undefined|taskId=|phase=/);
});

test("shared hook lookup falls back to screen for missing messages and never reads hooks in parser mode", async () => {
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const agent = { ...base, agent: "claude" };
  for (const mode of ["auto", "parser"] as const) {
    let lookups = 0;
    const events = {
      stopSince: () => {
        lookups++;
        return undefined;
      },
      stopForPane: () => {
        lookups++;
        return undefined;
      },
    };
    const { port } = wrappedPort([agent]);
    const result = await runTeamTurn(agent, "review", port, 2000, 20, {
      hookFinal: createTurnHookFinal({ claude: mode }, events),
    });
    assert.equal(result.terminal, true);
    assert.match(result.text, /acces\ns/);
    assert.equal(lookups > 0, mode === "auto");
  }
});

test("remote hook lookup falls back from missing session event to machine-prefixed pane", async () => {
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const calls: string[] = [];
  const fn = createTurnHookFinal(
    { claude: "auto" },
    {
      stopSince: (session) => {
        calls.push(`session:${session}`);
        return undefined;
      },
      stopForPane: (pane) => {
        calls.push(`pane:${pane}`);
        return { message: "hook plan" } as never;
      },
    },
  );
  const agent = {
    ...base,
    agent: "claude",
    pane_id: "pod:w1:p1",
    agent_session: { kind: "id", value: "s1" },
  };
  assert.equal(fn(agent, 1), "hook plan");
  assert.deepEqual(calls, ["session:s1", "pane:pod:w1:p1"]);

  calls.length = 0;
  const matched = createTurnHookFinal(
    { claude: "auto" },
    {
      stopSince: (session) => {
        calls.push(`session:${session}`);
        return { message: "session plan" } as never;
      },
      stopForPane: (pane) => {
        calls.push(`pane:${pane}`);
        return { message: "pane plan" } as never;
      },
    },
  );
  assert.equal(matched(agent, 1), "session plan");
  assert.deepEqual(calls, ["session:s1"]);
});

test("Team engine and both card flows wire the shared hook lookup", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(
    new URL("../../src/main.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /createTurnHookFinal\(config\.hookTransport, hookEvents\)/,
  );
  // 各 handler 只檢查自己的區段（到下一個 handler 為止），不會被相鄰 handler 的接線掩護。
  const handlers: Array<[string, string]> = [
    ["fixCard:", "reviewPullRequest:"],
    ["reviewPullRequest:", "openPullRequest:"],
  ];
  for (const [name, next] of handlers) {
    const start = source.indexOf(name);
    assert.ok(start >= 0, name);
    const end = source.indexOf(next, start);
    assert.ok(end > start, `${name} → ${next}`);
    // ISSUE-175：兩個流程的 runTurn 改由 makeCardFlowRunTurn 組成（共用 runTeamTurn、輸出行數、codex session resolver）。
    const turn = source.slice(start, end);
    assert.match(
      turn,
      /makeCardFlowRunTurn\(\{\s*runTeamTurn,\s*herdr: runtime\.herdr,\s*outputLines: runtime\.config\.outputLines,\s*resolvers: cardCodexResolvers\(runtime\.herdr\),\s*baseContext: \(agent\) => \(\{\s*hookFinal: createTurnHookFinal\(\s*runtime\.config\.hookTransport,\s*hookEvents,/,
      name,
    );
  }
});

function retryClock() {
  let now = 0;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
  };
}

for (const atomic of [true, false]) {
  test(`ISSUE-137 retries rejected first prompt exactly until accepted (atomic=${atomic})`, async () => {
    const port = fakePort([base]);
    const send = port.promptAgent;
    let calls = 0,
      accepted = 0,
      dispatched = 0;
    const dispatch = async (target: string, text: string) => {
      if (++calls <= 3)
        throw new HerdrError(
          "agent.prompt",
          "agent_not_ready",
          "agent w5V:p1 is not an active named agent",
        );
      accepted++;
      await send(target, text);
      return base;
    };
    if (atomic) port.promptAgentAndWait = dispatch;
    else
      port.promptAgent = async (target, text) => {
        await dispatch(target, text);
      };
    const clock = retryClock();
    const result = await runTeamTurn(base, "plan", port, 5000, 20, {
      promptRetry: { clock },
      beforeDispatch: () => {
        dispatched++;
      },
    });
    assert.equal(result.state, "done");
    assert.equal(calls, 4);
    assert.equal(accepted, 1);
    assert.equal(dispatched, 1);
    assert.deepEqual(clock.sleeps, [500, 500, 500]);
  });
}

test("ISSUE-137 other errors propagate unchanged without retry", async () => {
  const port = fakePort([base]);
  const error = new HerdrError("agent.prompt", "agent_blocked", "blocked");
  let calls = 0;
  port.promptAgentAndWait = async () => {
    calls++;
    throw error;
  };
  await assert.rejects(
    runTeamTurn(base, "plan", port, 2000, 20),
    (e) => e === error,
  );
  assert.equal(calls, 1);
});

for (const timeoutMs of [1200, 5000]) {
  test(`ISSUE-137 exhaustion is bounded by retry and turn budgets (${timeoutMs})`, async () => {
    const port = fakePort([base]);
    const clock = retryClock();
    let calls = 0;
    port.promptAgent = async () => {
      calls++;
      throw new HerdrError(
        "agent.prompt",
        "agent_not_ready",
        "agent w5V:p1 is not an active named agent",
      );
    };
    await assert.rejects(
      runTeamTurn(base, "plan", port, timeoutMs, 20, {
        promptRetry: { clock, timeoutMs: 1200 },
      }),
      /Waited 1\.2 seconds.*first prompt was not delivered:.*agent_not_ready.*active named agent/,
    );
    assert.equal(calls, 3);
    assert.equal(clock.now(), 1200);
  });
}

test("ISSUE-137 never dispatches when setup already used the turn budget", async () => {
  const clock = retryClock();
  const port = fakePort([base]);
  const read = port.readAgent;
  port.readAgent = async (...args) => {
    clock.now = () => 120;
    return read(...args);
  };
  let calls = 0;
  port.promptAgentAndWait = async () => {
    calls++;
    return base;
  };
  await assert.rejects(
    runTeamTurn(base, "plan", port, 100, 20, { promptRetry: { clock } }),
    /used up before the first prompt was dispatched; nothing was sent/,
  );
  assert.equal(calls, 0);
});

for (const outcome of ["ok", "undefined", "stalled"]) {
  test(`ISSUE-137 ${outcome} is never resent`, async () => {
    const port = fakePort([base]);
    const send = port.promptAgent;
    let calls = 0;
    port.promptAgentAndWait = async (target, text) => {
      calls++;
      await send(target, text);
      if (outcome === "stalled")
        throw new HerdrError("agent.prompt", "agent_prompt_stalled", "stalled");
      return outcome === "undefined" ? undefined : base;
    };
    assert.equal(
      (await runTeamTurn(base, "plan", port, 2000, 20)).state,
      "done",
    );
    assert.equal(calls, 1);
  });
}

for (const scenario of [
  "idle",
  "visible-echo",
  "claude-idle",
  "codex-idle",
  "pi-idle",
  "prompt-in-input",
  "working",
  "blocked",
  "report",
  "working-then-report",
  "marker",
  "hook",
]) {
  test(`ISSUE-253 stalled 後依觀察證據處理回合（${scenario}）`, async () => {
    const clock = retryClock();
    const otherAgent = scenario.endsWith("-idle")
      ? scenario.replace("-idle", "")
      : undefined;
    const agent = otherAgent ? { ...base, agent: otherAgent } : base;
    const status = scenario.startsWith("working")
      ? "working"
      : scenario === "blocked"
        ? "blocked"
        : "idle";
    const port = fakePort([{ ...agent, agent_status: status }, agent]);
    const wait = port.waitAgent;
    const waits: Array<{ at: number; working: boolean }> = [];
    port.waitAgent = (target, until, timeout) => {
      waits.push({ at: clock.now(), working: until?.includes("working") ?? false });
      return wait(target, until, timeout);
    };
    const send = port.promptAgent;
    const report = port.readAgent;
    const emptyInput = otherAgent
      ? "❯ Ask anything"
      : [
          "Antigravity CLI",
          "────────────────────────────",
          "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
          "────────────────────────────",
          "  ? for shortcuts          auto · Orchestrator",
        ].join("\n");
    let prompt = "";
    let calls = 0;
    port.promptAgent = async () => assert.fail("stalled 不得重送");
    port.promptAgentAndWait = async (target, text) => {
      calls++;
      prompt = text;
      await send(target, text);
      await clock.sleep(100);
      throw new HerdrError("agent.prompt", "agent_prompt_stalled", "stalled");
    };
    port.readAgent = async (target, source, lines) => {
      if (!prompt) return emptyInput;
      const reportAt = scenario === "report" ? 300 : 400;
      if (scenario.endsWith("report") && clock.now() >= reportAt)
        return report(target, source, lines);
      if (scenario === "prompt-in-input" && source === "visible") {
        const nonce = prompt.match(/BRIDGE_BEGIN_([a-f0-9]+)/)![1];
        return emptyInput.replace(/^> .*$/m, `> ${nonce}`);
      }
      if (scenario === "marker" && clock.now() === 100 && source === "recent")
        return prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
      if (
        source === "recent_unwrapped" ||
        (source === "visible" && scenario === "visible-echo")
      )
        return `${prompt}\n${emptyInput}`;
      return emptyInput;
    };
    const claudeIdle = otherAgent !== undefined;
    let blockedCalls = 0;
    const result = runTeamTurn(
      agent,
      "plan",
      port,
      claudeIdle ? 120_000 : 600,
      20,
      {
        promptRetry: claudeIdle ? { clock } : { clock, stallFailMs: 250 },
        ...(scenario === "hook"
          ? { hookFinal: () => (clock.now() === 100 ? "已收到" : undefined) }
          : {}),
      },
      scenario === "blocked"
        ? () => {
            blockedCalls++;
          }
        : undefined,
    );
    if (claudeIdle) {
      // claude／codex／pi：stalled 後不提早失敗，照舊等到回合期限。
      await assert.rejects(result, isTurnDeadlineError);
      assert.equal(clock.now(), 120_000);
    } else if (scenario === "idle" || scenario === "visible-echo") {
      await assert.rejects(result, (error: unknown) => {
        assert.match(
          String(error),
          /prompt 沒有進入輸入框：agent_prompt_stalled.*已送出的 prompt 不會重送/,
        );
        assert.equal(isTurnDeadlineError(error), false);
        return true;
      });
      assert.equal(clock.now(), 350);
    } else if (scenario.endsWith("report")) {
      assert.equal((await result).state, "done");
      assert.equal(clock.now(), scenario === "report" ? 300 : 400);
    } else {
      await assert.rejects(result, isTurnDeadlineError);
      assert.equal(clock.now(), 600);
    }
    assert.equal(calls, 1);
    assert.equal(blockedCalls, scenario === "blocked" ? 1 : 0);
    // 只有 agy 才在 stalled 後額外等 working；其他 Agent 與 b4721cb 相同（stalled 後的每次等待都不含 working）。
    const afterStall = waits.filter((w) => w.at >= 100);
    assert.ok(afterStall.length > 0);
    if (otherAgent !== undefined)
      assert.ok(afterStall.every((w) => !w.working), JSON.stringify(afterStall));
  });
}

test("ISSUE-253 提早失敗訊息的秒數取自 stallFailMs，不寫死 60 秒", async () => {
  const clock = retryClock();
  const port = fakePort([{ ...base, agent_status: "idle" }, base]);
  port.promptAgent = async () => assert.fail("stalled 不得重送");
  port.promptAgentAndWait = async () => {
    await clock.sleep(100);
    throw new HerdrError("agent.prompt", "agent_prompt_stalled", "stalled");
  };
  port.readAgent = async () =>
    [
      "Antigravity CLI",
      "────────────────────────────",
      "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
      "────────────────────────────",
      "  ? for shortcuts          auto · Orchestrator",
    ].join("\n");
  await assert.rejects(
    runTeamTurn(base, "plan", port, 20_000, 20, {
      promptRetry: { clock, stallFailMs: 3_000 },
    }),
    (error: unknown) => {
      const text = String(error);
      assert.match(text, /agent_prompt_stalled 後 3 秒內/);
      assert.doesNotMatch(text, /60 秒/);
      assert.doesNotMatch(
        text,
        /^Error: Timed out waiting for current response/,
      );
      assert.equal(isTurnDeadlineError(error), false);
      return true;
    },
  );
});

test("ISSUE-253 stalled 後有本回合的 transcript 就繼續等待報告", async (t) => {
  const clock = retryClock();
  const agent = { ...base, agent: "codex" };
  const home = mkdtempSync(join(tmpdir(), "codex-stalled-"));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const day = join(home, "sessions", "2026", "12", "11");
  mkdirSync(day, { recursive: true });
  const file = join(
    day,
    "rollout-2026-12-11T10-00-00-01a1a9e0-0000-7000-8000-000000000253.jsonl",
  );
  const event = (payload: object) =>
    JSON.stringify({ type: "event_msg", payload }) + "\n";
  const port = fakePort([agent]);
  let calls = 0;
  port.promptAgent = async () => assert.fail("stalled 不得重送");
  port.promptAgentAndWait = async (_target, prompt) => {
    calls++;
    await clock.sleep(100);
    writeFileSync(
      file,
      event({ type: "task_started", turn_id: "t1" }) +
        event({ type: "user_message", message: prompt }),
    );
    throw new HerdrError("agent.prompt", "agent_prompt_stalled", "stalled");
  };
  port.readAgent = async () => "› Ask Codex to do anything";
  await assert.rejects(
    runTeamTurn(agent, "plan", port, 600, 20, {
      promptRetry: { clock, stallFailMs: 250 },
    }),
    isTurnDeadlineError,
  );
  assert.equal(clock.now(), 600);
  assert.equal(calls, 1);
});

test("ISSUE-137 abort during retry sleep prevents another dispatch", async () => {
  const port = fakePort([base]);
  const controller = new AbortController();
  let calls = 0;
  port.promptAgent = async () => {
    calls++;
    throw new HerdrError("agent.prompt", "agent_not_ready", "not ready");
  };
  const clock = {
    now: () => 0,
    sleep: async () => {
      controller.abort();
    },
  };
  await assert.rejects(
    runTeamTurn(base, "plan", port, 2000, 20, {
      signal: controller.signal,
      promptRetry: { clock },
    }),
    /abort/i,
  );
  assert.equal(calls, 1);
});

for (const atomicMs of [60, 90]) {
  test(`ISSUE-137 retry-deadline-1 shares the turn deadline after retry then stalled (${atomicMs} ms atomic wait)`, async () => {
    const clock = retryClock();
    let calls = 0,
      accepted = 0,
      dispatched = 0;
    const observationBudgets: number[] = [];
    const port: OrchestrationPort = {
      async promptAgent() {
        throw new Error("unexpected fallback");
      },
      async promptAgentAndWait(_target, _text, remaining) {
        calls++;
        if (calls === 1)
          throw new HerdrError(
            "agent.prompt",
            "agent_not_ready",
            "not registered",
          );
        accepted++;
        assert.equal(remaining, 90);
        await clock.sleep(atomicMs);
        throw new HerdrError("agent.prompt", "agent_prompt_stalled", "stalled");
      },
      async waitAgent(_target, _states, remaining) {
        assert.ok(remaining !== undefined);
        observationBudgets.push(remaining);
        await clock.sleep(remaining);
        return base;
      },
      async readAgent() {
        return "no current marker";
      },
    };
    await assert.rejects(
      runTeamTurn(base, "plan", port, 120, 20, {
        promptRetry: { clock, intervalMs: 30 },
        beforeDispatch: () => {
          dispatched++;
        },
      }),
      /Timed out waiting for current response/,
    );
    assert.equal(
      clock.now(),
      120,
      "observation must not create a new turn budget",
    );
    assert.deepEqual(observationBudgets, atomicMs === 60 ? [30] : []);
    assert.equal(calls, 2);
    assert.equal(accepted, 1);
    assert.equal(dispatched, 1);
  });
}

// ISSUE-186：agy 偶爾回覆完整卻被判 no verified completion，原因未確認；逾時前要把兩條取框路徑各自看到什麼記成一行。
test("a turn that times out logs one diagnostics line with counts only and keeps the original timeout error", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const secret = "REPLY-BODY-THAT-MUST-NOT-BE-LOGGED";
  let prompt = "";
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompt = text;
    },
    waitAgent: async () => ({ ...base, agent_status: "done" }),
    // 只有 BEGIN、沒有 END：取不到框，會一路等到逾時。
    readAgent: async () =>
      prompt ? `${prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0]}\n${secret}` : "",
  };
  await assert.rejects(
    runTeamTurn(base, "plan", port, 250, 20, {
      hookFinal: () => `${secret} but no frame`,
    }),
    /Timed out waiting for current response from w17:p1 \(last state: done\); no verified completion/,
  );
  const lines = warn.mock.calls
    .map((call) => String(call.arguments[0]))
    .filter((line) => line.startsWith("[turn-timeout-diag] "));
  assert.equal(lines.length, 1);
  const diag = JSON.parse(lines[0].slice("[turn-timeout-diag] ".length));
  assert.equal(diag.pane, "w17:p1");
  assert.equal(diag.lastStatus, "done");
  assert.equal(diag.hookMode, "wired");
  assert.deepEqual(diag.hook, {
    present: true,
    chars: `${secret} but no frame`.length,
    begins: 0,
    ends: 0,
    frame: false,
  });
  assert.ok(diag.reads.length > 0);
  assert.equal(diag.reads[0].raw.begins, 1);
  assert.equal(diag.reads[0].raw.ends, 0);
  assert.equal(diag.reads[0].raw.frame, false);
  assert.ok(!lines[0].includes(secret), "診斷不能記回覆內容");
});

test("a turn that completes normally logs no diagnostics", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const result = await run(base, [{ ...base }]);
  assert.equal(result.state, "done");
  assert.equal(
    warn.mock.calls.filter((c) =>
      String(c.arguments[0]).startsWith("[turn-timeout-diag]"),
    ).length,
    0,
  );
});

// ISSUE-238：回合完成、標記成對但中間是空的時，要求同一個 Agent 以新的標記重送一次。
const REPORT = '{"codingResult":{"kind":"verify","commands":[]}}';
const RESENT = /report resend was already requested/;
const markers = (prompt: string) => ({
  begin: prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0],
  end: prompt.match(/BRIDGE_END_[a-f0-9]+/)![0],
});
const framedBy = (prompt: string, body: string) =>
  `${markers(prompt).begin}\n${body}\n${markers(prompt).end}`;
/** 實機樣本的形狀：JSON 寫在標記之前，兩個標記之間是空的。 */
const outside = (prompt: string) => `${REPORT}\n${framedBy(prompt, "  ")}`;

/** `reply(n, prompts)`：第 n 次送出之後，畫面上看到的內容。 */
function resendPort(
  reply: (n: number, prompts: string[]) => string,
  agent: AgentRecord = base,
) {
  const prompts: string[] = [];
  const port: OrchestrationPort = {
    promptAgent: async (_target, text) => {
      prompts.push(text);
    },
    waitAgent: async () => ({ ...agent, agent_status: "done" }),
    readAgent: async () =>
      prompts.length ? reply(prompts.length, prompts) : "",
  };
  return { port, prompts };
}
const emptyThenFilled = (n: number, prompts: string[]) =>
  n === 1 ? outside(prompts[0]!) : framedBy(prompts[1]!, "resent report");

function assertResendPrompt(prompts: string[]) {
  assert.equal(prompts.length, 2);
  const [first, second] = prompts as [string, string];
  assert.notEqual(markers(first).begin, markers(second).begin);
  assert.ok(!second.includes(markers(first).begin));
  assert.ok(!second.includes(markers(first).end));
  assert.ok(
    second.indexOf(markers(second).end) < second.indexOf(markers(second).begin),
  );
  assert.match(second, /FULL report/);
}

test("ISSUE-238 an empty screen frame is resent once and the resent content is used", async () => {
  const { port, prompts } = resendPort(emptyThenFilled);
  let requested = 0,
    dispatched = 0,
    validated = 0;
  const result = await runTeamTurn(base, "verify", port, 2_000, 20, {
    onReportResend: () => {
      requested++;
    },
    beforeDispatch: () => {
      dispatched++;
    },
    beforePromptAttempt: () => {
      validated++;
    },
  });
  assert.equal(result.text, "resent report");
  assert.equal(result.terminal, true);
  assert.deepEqual([requested, dispatched, validated], [1, 1, 2]);
  assertResendPrompt(prompts);
});

test("ISSUE-238 an empty hook frame is resent; the hook lookup restarts and old messages are ignored", async () => {
  const { port, prompts } = resendPort(() => "");
  const since: number[] = [];
  let stale = 0;
  const result = await runTeamTurn(base, "verify", port, 3_000, 20, {
    hookFinal: (_agent, from) => {
      since[prompts.length - 1] ??= from;
      if (prompts.length === 1) return outside(prompts[0]!);
      // 重送後 hook 先給舊訊息（舊標記），之後才是新的回覆。
      return ++stale < 3
        ? framedBy(prompts[0]!, "old report")
        : framedBy(prompts[1]!, "resent report");
    },
  });
  assert.equal(result.text, "resent report");
  assert.equal(result.terminal, false);
  assert.ok(since[1]! >= since[0]!);
  assertResendPrompt(prompts);
});

for (const mode of ["known", "registered", "missing", "replaced"] as const) {
  test(`ISSUE-238 checks the session from an empty rollout before resending (${mode})`, async () => {
    const home = mkdtempSync(join(tmpdir(), "codex-resend-"));
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    const id = "01a1a9e0-0000-7000-8000-000000000238";
    const codex: AgentRecord = {
      ...base,
      agent: "codex",
      ...(mode === "known" ? { agent_session: session(id) } : {}),
    };
    const day = join(home, "sessions", "2026", "12", "07");
    mkdirSync(day, { recursive: true });
    const file = join(day, `rollout-2026-12-07T10-00-00-${id}.jsonl`);
    const replacement = join(
      day,
      "rollout-2026-12-07T10-00-00-01a1a9e0-0000-7000-8000-000000000239.jsonl",
    );
    writeFileSync(file, "");
    const { port, prompts } = resendPort(
      () => "› Ask Codex to do anything",
      codex,
    );
    let waits = 0;
    port.waitAgent = async () => ({
      ...codex,
      ...(++waits >= 2 && mode === "registered"
        ? { agent_session: session(id) }
        : {}),
      agent_status: "done",
    });
    const send = port.promptAgent;
    port.promptAgent = async (target, text) => {
      await send(target, text);
      const turn = `t${prompts.length}`;
      const event = (payload: object) =>
        JSON.stringify({ type: "event_msg", payload }) + "\n";
      appendFileSync(
        mode === "replaced" && prompts.length === 2 ? replacement : file,
        event({ type: "task_started", turn_id: turn }) +
          event({ type: "user_message", message: text }) +
          event({
            type: "agent_message",
            phase: "final_answer",
            message:
              prompts.length === 1
                ? outside(text)
                : framedBy(text, "resent report"),
          }) +
          event({ type: "task_complete", turn_id: turn }),
      );
    };
    const found: string[] = [];
    try {
      const report = runTeamTurn(codex, "verify", port, 5_000, 20, {
        observeSession: true,
        findCodexSession: async (nonce) => {
          found.push(nonce);
          return { kind: "id", value: id };
        },
      });
      if (mode === "missing" || mode === "replaced") {
        await assert.rejects(report, /Agent identity changed/);
        assert.equal(prompts.length, 1);
        return;
      }
      const result = await report;
      assert.equal(result.text, "resent report");
      assert.equal(result.terminal, false);
      assertResendPrompt(prompts);
      assert.deepEqual(found, [markers(prompts[1]!).begin.slice(13)]);
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test("ISSUE-238 a second empty frame fails distinguishably and is never resent again", async () => {
  const { port, prompts } = resendPort((n, all) => outside(all[n - 1]!));
  await assert.rejects(
    runTeamTurn(base, "verify", port, 2_000, 20),
    /completed without a report \(report resend was already requested\)/,
  );
  assert.equal(prompts.length, 2);
});

for (const [name, second] of [
  ["only the old frame", (p: string[]) => framedBy(p[0]!, "old report")],
  ["JSON without markers", () => REPORT],
  ["only the closing marker", (p: string[]) => `x\n${markers(p[1]!).end}`],
  ["only the prompt echo", (p: string[]) => p[1]!.replace("verify", "")],
] as const) {
  test(`ISSUE-238 a resend answered with ${name} times out as a turn deadline`, async (t) => {
    t.mock.method(console, "warn", () => {});
    const { port, prompts } = resendPort((n, all) =>
      n === 1 ? outside(all[0]!) : second(all),
    );
    await assert.rejects(
      runTeamTurn(base, "verify", port, 300, 20),
      (error: Error) =>
        isTurnDeadlineError(error) && RESENT.test(error.message),
    );
    assert.equal(prompts.length, 2);
  });
}

test("ISSUE-238 a resent hook reply without an opening marker is not relaxed", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { port, prompts } = resendPort(() => "");
  await assert.rejects(
    runTeamTurn(base, "verify", port, 300, 20, {
      hookFinal: () =>
        prompts.length === 1
          ? outside(prompts[0]!)
          : `${REPORT}\n${markers(prompts[1]!).end}`,
    }),
    RESENT,
  );
});

test("ISSUE-238 a non-empty frame is not resent", async () => {
  const { port, prompts } = resendPort((_n, all) => framedBy(all[0]!, "ok"));
  let requested = 0;
  const result = await runTeamTurn(base, "verify", port, 2_000, 20, {
    onReportResend: () => {
      requested++;
    },
  });
  assert.equal(result.text, "ok");
  assert.deepEqual([prompts.length, requested], [1, 0]);
});

for (const [name, change, expected] of [
  ["terminal change", { terminal_id: "t-2" }, /Agent identity changed/],
  ["pane change", { pane_id: "w17:p9" }, /Agent identity changed/],
  ["session change", { agent_session: session("s2") }, /identity changed/],
  ["unknown", { agent_status: "unknown" }, /ended in unknown/],
] as const) {
  test(`ISSUE-238 ${name} while waiting for the resend fails as before`, async () => {
    const known = { ...base, agent_session: session("s1") };
    const { port, prompts } = resendPort(emptyThenFilled, known);
    port.waitAgent = async () =>
      prompts.length === 1 ? known : ({ ...known, ...change } as AgentRecord);
    await assert.rejects(
      runTeamTurn(known, "verify", port, 2_000, 20),
      expected,
    );
    assert.equal(prompts.length, 2);
  });
}

test("ISSUE-238 blocked and abort while waiting for the resend follow the existing rules", async () => {
  const blocked = resendPort(emptyThenFilled);
  blocked.port.waitAgent = async () => ({
    ...base,
    agent_status: blocked.prompts.length === 1 ? "done" : "blocked",
  });
  assert.equal(
    (await runTeamTurn(base, "verify", blocked.port, 2_000, 20)).state,
    "blocked",
  );

  const aborted = resendPort(emptyThenFilled);
  const controller = new AbortController();
  aborted.port.waitAgent = async () => {
    if (aborted.prompts.length === 2) controller.abort(new Error("cancelled"));
    return base;
  };
  await assert.rejects(
    runTeamTurn(base, "verify", aborted.port, 2_000, 20, {
      signal: controller.signal,
    }),
    /cancelled/,
  );
});

for (const atomic of [false, true]) {
  test(`ISSUE-238 checks the tracked session before each resend dispatch (atomic=${atomic})`, async () => {
    const registered = { ...base, agent_session: session("original") };
    const replacement = { ...base, agent_session: session("replacement") };
    const { port, prompts } = resendPort(emptyThenFilled, registered);
    let live = registered;
    const read = port.readAgent;
    port.readAgent = async (...args) => {
      const output = await read(...args);
      if (prompts.length === 1) live = replacement;
      return output;
    };
    port.waitAgent = async () => live;
    if (atomic) {
      port.promptAgentAndWait = async (target, text) => {
        await port.promptAgent(target, text);
        return live;
      };
    }
    let requested = 0;
    await assert.rejects(
      runTeamTurn(base, "verify", port, 2_000, 20, {
        onReportResend: () => {
          requested++;
        },
      }),
      /Agent identity changed/,
    );
    assert.deepEqual([prompts.length, requested], [1, 0]);
  });
}

test("ISSUE-238 checks the session again after a rejected resend dispatch", async () => {
  const agent = { ...base, agent_session: session("original") };
  const { port, prompts } = resendPort(emptyThenFilled, agent);
  let live = agent;
  let attempts = 0;
  port.waitAgent = async () => live;
  const send = port.promptAgent;
  port.promptAgent = async (target, prompt) => {
    if (++attempts === 2) {
      live = { ...agent, agent_session: session("replacement") };
      throw new HerdrError("agent.prompt", "agent_not_ready", "not ready");
    }
    await send(target, prompt);
  };
  await assert.rejects(
    runTeamTurn(agent, "verify", port, 2_000, 20, {
      promptRetry: { clock: retryClock() },
    }),
    /Agent identity changed/,
  );
  assert.equal(attempts, 2);
  assert.equal(prompts.length, 1);
});

for (const change of [
  { terminal_id: "replacement" },
  { agent_session: session("replacement") },
]) {
  test(`ISSUE-238 rejects a changed ${Object.keys(change)[0]} even when the resend settles blocked`, async () => {
    const agent = { ...base, agent_session: session("original") };
    const { port, prompts } = resendPort(emptyThenFilled, agent);
    port.promptAgentAndWait = async (target, text) => {
      await port.promptAgent(target, text);
      return agent;
    };
    port.waitAgent = async () =>
      prompts.length === 1
        ? agent
        : { ...agent, ...change, agent_status: "blocked" };
    await assert.rejects(
      runTeamTurn(agent, "verify", port, 2_000, 20),
      /Agent identity changed/,
    );
    assert.equal(prompts.length, 2);
  });
}

test("ISSUE-238 records after dispatch and still enforces the original deadline", async () => {
  const clock = retryClock();
  const { port, prompts } = resendPort(emptyThenFilled);
  port.promptAgentAndWait = async (target, text) => {
    await port.promptAgent(target, text);
    return base;
  };
  await assert.rejects(
    runTeamTurn(base, "verify", port, 100, 20, {
      promptRetry: { clock },
      onReportResend: async () => {
        assert.equal(prompts.length, 2);
        await clock.sleep(100);
      },
    }),
    RESENT,
  );
  assert.equal(prompts.length, 2);
});

for (const late of ["wait", "read"] as const) {
  test(`ISSUE-238 rejects a complete resend after the original deadline during ${late}`, async () => {
    const clock = retryClock();
    const { port, prompts } = resendPort(emptyThenFilled);
    const wait = port.waitAgent;
    port.waitAgent = async (...args) => {
      if (prompts.length === 2 && late === "wait") await clock.sleep(100);
      return wait(...args);
    };
    const read = port.readAgent;
    port.readAgent = async (...args) => {
      if (prompts.length === 2 && late === "read") await clock.sleep(100);
      return read(...args);
    };
    await assert.rejects(
      runTeamTurn(base, "verify", port, 100, 20, {
        promptRetry: { clock },
      }),
      (error: Error) =>
        isTurnDeadlineError(error) && RESENT.test(error.message),
    );
    assert.equal(prompts.length, 2);
  });
}

test("ISSUE-238 the resend only gets what is left of the original deadline", async (t) => {
  t.mock.method(console, "warn", () => {});
  const clock = retryClock();
  const { port, prompts } = resendPort(emptyThenFilled);
  const budgets: number[] = [];
  let atomic = 0;
  port.promptAgentAndWait = async (_target, text, timeout) => {
    atomic++;
    await port.promptAgent(_target, text);
    budgets.push(timeout);
    await clock.sleep(60);
    return base;
  };
  const waits: number[] = [];
  port.waitAgent = async (_target, _statuses, timeout) => {
    waits.push(timeout ?? -1);
    if (prompts.length === 2) await clock.sleep(60);
    return { ...base, agent_status: "done" };
  };
  await assert.rejects(
    runTeamTurn(base, "verify", port, 100, 20, { promptRetry: { clock } }),
    (error: Error) => isTurnDeadlineError(error) && RESENT.test(error.message),
  );
  // 第一次用 atomic（回合上限）；重送只送出，之後的等待只拿剩下的 40。
  assert.deepEqual([atomic, budgets, waits], [1, [100], [40, 40]]);
  assert.equal(prompts.length, 2);
});

test("ISSUE-238 a valid resent screen frame read in time survives a hook grace that reaches the deadline (review F9)", async () => {
  const clock = retryClock();
  const { port, prompts } = resendPort(emptyThenFilled);
  const result = await runTeamTurn(base, "verify", port, 100, 20, {
    promptRetry: { clock },
    hookFinal: () => undefined,
  });
  assert.equal(result.text, "resent report");
  assert.equal(result.terminal, true);
  assert.equal(clock.now(), 100, "寬限等到截止時間為止");
  assert.equal(prompts.length, 2);
});

test("ISSUE-238 the resend is dispatched without the atomic wait and recorded at once, even if no reply follows (review F10)", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { port, prompts } = resendPort((n, all) =>
    n === 1 ? outside(all[0]!) : framedBy(all[0]!, "old report"),
  );
  let atomic = 0;
  const recordedAt: number[] = [];
  port.promptAgentAndWait = async (target, text) => {
    atomic++;
    await port.promptAgent(target, text);
    return { ...base, agent_status: "done" };
  };
  await assert.rejects(
    runTeamTurn(base, "verify", port, 300, 20, {
      onReportResend: () => {
        recordedAt.push(prompts.length);
      },
    }),
    (error: Error) => isTurnDeadlineError(error) && RESENT.test(error.message),
  );
  assert.deepEqual([atomic, prompts.length, recordedAt], [1, 2, [2]]);
});

test("ISSUE-238 abort while waiting for the resent reply is not held up by a dispatch RPC (review F11)", async () => {
  const { port, prompts } = resendPort(emptyThenFilled);
  port.promptAgentAndWait = async (target, text) => {
    await port.promptAgent(target, text);
    return { ...base, agent_status: "done" };
  };
  const controller = new AbortController();
  port.waitAgent = (async () => {
    if (prompts.length < 2) return { ...base, agent_status: "done" };
    setTimeout(() => controller.abort(new Error("cancelled")), 5);
    return new Promise<AgentRecord>(() => {});
  }) as OrchestrationPort["waitAgent"];
  const started = Date.now();
  await assert.rejects(
    runTeamTurn(base, "verify", port, 60_000, 20, {
      signal: controller.signal,
    }),
    /cancelled/,
  );
  assert.ok(Date.now() - started < 5_000);
  assert.equal(prompts.length, 2);
});

for (const [name, resentSession, expected] of [
  ["same", "hook-a", "resent report"],
  ["replaced", "hook-b", /Agent identity changed/],
  ["missing", undefined, RESENT],
] as const) {
  test(`ISSUE-238 without a Herdr session the empty hook frame's Stop session is checked on resend (${name}, review F12)`, async (t) => {
    t.mock.method(console, "warn", () => {});
    const agent: AgentRecord = { ...base, pane_id: `w238:${name}` };
    const { port, prompts } = resendPort(() => "", agent);
    const stop = (sessionId: string) =>
      hookEvents.record({
        event: "Stop",
        sessionId,
        paneId: agent.pane_id,
        message: "",
      });
    const turn = runTeamTurn(agent, "verify", port, 400, 20, {
      hookFinal: () => {
        if (prompts.length === 1) {
          stop("hook-a");
          return outside(prompts[0]!);
        }
        if (resentSession) stop(resentSession);
        return framedBy(prompts[1]!, "resent report");
      },
    });
    if (typeof expected === "string") assert.equal((await turn).text, expected);
    else await assert.rejects(turn, expected);
    assert.equal(prompts.length, 2);
  });
}

test("ISSUE-238 nothing is resent or recorded when no time is left or revalidation fails", async () => {
  for (const mode of ["expired", "invalid"] as const) {
    const clock = retryClock();
    const { port, prompts } = resendPort(emptyThenFilled);
    const read = port.readAgent;
    port.readAgent = async (...args) => {
      if (prompts.length && mode === "expired") await clock.sleep(500);
      return read(...args);
    };
    let attempts = 0,
      requested = 0;
    await assert.rejects(
      runTeamTurn(base, "verify", port, 100, 20, {
        promptRetry: { clock },
        beforePromptAttempt: () => {
          if (++attempts === 2) throw new Error("pane is gone");
        },
        onReportResend: () => {
          requested++;
        },
      }),
      mode === "expired" ? /no time left to resend/ : /pane is gone/,
    );
    assert.deepEqual([prompts.length, requested], [1, 0]);
  }
});

test("ISSUE-238 the resend retries agent_not_ready and observes a stalled prompt without resending", async () => {
  const { port, prompts } = resendPort(emptyThenFilled);
  let calls = 0,
    requested = 0;
  const send = port.promptAgent;
  port.promptAgent = async (target, text) => {
    calls++;
    if (calls === 2)
      throw new HerdrError("agent.prompt", "agent_not_ready", "not ready");
    await send(target, text);
    if (calls === 3)
      throw new HerdrError("agent.prompt", "agent_prompt_stalled", "stalled");
  };
  const result = await runTeamTurn(base, "verify", port, 5_000, 20, {
    promptRetry: { clock: retryClock() },
    onReportResend: () => {
      requested++;
    },
  });
  assert.equal(result.text, "resent report");
  assert.deepEqual([calls, prompts.length, requested], [3, 2, 1]);
});

test("ISSUE-238 an undeliverable resend says so", async () => {
  const { port } = resendPort(emptyThenFilled);
  const send = port.promptAgent;
  let calls = 0;
  let requested = 0;
  port.promptAgent = async (target, text) => {
    if (++calls > 1)
      throw new HerdrError("agent.prompt", "agent_not_ready", "not ready");
    await send(target, text);
  };
  await assert.rejects(
    runTeamTurn(base, "verify", port, 60_000, 20, {
      onReportResend: () => {
        requested++;
      },
      promptRetry: { clock: retryClock(), timeoutMs: 1_000 },
    }),
    /completed without a report; report resend prompt was not delivered/,
  );
  assert.equal(requested, 0);
});

for (const status of ["blocked", "unknown", "approval"] as const) {
  test(`ISSUE-238 handles ${status} before attempting dispatch`, async () => {
    const { port, prompts } = resendPort(emptyThenFilled);
    let waits = 0;
    let requested = 0;
    let approved = false;
    port.waitAgent = async () => ({
      ...base,
      agent_status:
        ++waits === 1 || approved
          ? "done"
          : status === "unknown"
            ? "unknown"
            : "blocked",
    });
    const turn = runTeamTurn(
      base,
      "verify",
      port,
      2_000,
      20,
      {
        promptRetry: { clock: retryClock() },
        onReportResend: () => {
          requested++;
        },
      },
      status === "approval"
        ? () => {
            assert.equal(prompts.length, 1);
            approved = true;
          }
        : undefined,
    );
    if (status === "unknown") await assert.rejects(turn, /ended in unknown/);
    else
      assert.equal(
        (await turn).state,
        status === "blocked" ? "blocked" : "done",
      );
    assert.deepEqual(
      [prompts.length, requested],
      status === "approval" ? [2, 1] : [1, 0],
    );
  });
}

for (const phase of ["review", "fix"] as const) {
  test(`ISSUE-238 card ${phase} records one readable resend event across dispatch retries`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "card-resend-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const id = "REQ-20261207-report-resend";
    writeFileSync(
      join(root, `${id}.md`),
      `---
id: ${id}
type: requirement
status: draft
title: Report resend
version: 1
created: 2026-12-07
updated: 2026-12-07
---

# Report resend
`,
    );
    const { port, prompts } = resendPort(emptyThenFilled);
    const send = port.promptAgent;
    let calls = 0;
    port.promptAgent = async (target, prompt) => {
      if (++calls === 2)
        throw new HerdrError("agent.prompt", "agent_not_ready", "not ready");
      await send(target, prompt);
    };
    const turn = await runTeamTurn(base, "verify", port, 2_000, 20, {
      promptRetry: { clock: retryClock() },
      onReportResend: cardReportResendRecorder(id, phase, 2, root),
    });
    assert.equal(turn.text, "resent report");
    assert.equal(calls, 3);
    assertResendPrompt(prompts);
    const log = new CardStore(root).readLog(id);
    assert.ok(log.ok);
    assert.deepEqual(
      log.entries.map(({ event, text }) => ({ event, text })),
      [
        {
          event: "report_resend_requested",
          text: `已要求重送報告：phase=${phase}，第 2 輪`,
        },
      ],
    );
  });
}

// ISSUE-242：Stop 事件帶非 stop 的停止原因且沒有報告框時，立即失敗。
const piAgent: AgentRecord = { ...base, agent: "pi", agent_session: { kind: "path", value: "pi-s" } };

async function stoppedTurn(
  events: InstanceType<typeof import("../src/hook-events.js").HookEventStore>,
  screen: (prompt: string) => string,
  record: (prompt: string) => void,
  timeoutMs = 5_000,
) {
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const { port, prompts } = resendPort((_n, sent) => screen(sent[0]!), piAgent);
  const original = port.promptAgent;
  port.promptAgent = async (target, text) => {
    await original(target, text);
    record(text);
  };
  const outcome = await runTeamTurn(piAgent, "implement", port, timeoutMs, 20, {
    hookFinal: createTurnHookFinal(undefined, events),
  }).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error: error as Error }),
  );
  return { ...outcome, prompts };
}

const stop = (extra: { message?: string; stopReason?: string; sessionId?: string }) => ({
  event: "Stop" as const,
  sessionId: "pi-s",
  paneId: base.pane_id,
  message: "",
  ...extra,
});

test("ISSUE-242 a non-stop reason fails the turn at once, not as a deadline, without a resend", async () => {
  const { HookEventStore } = await import("../src/hook-events.js");
  const { isTurnStoppedError } = await import("../src/team-turn.js");
  for (const screen of [() => "", (prompt: string) => framedBy(prompt, "  ")]) {
    const events = new HookEventStore();
    const started = Date.now();
    const { error, prompts } = await stoppedTurn(events, screen, () =>
      events.record(stop({ stopReason: "length" })),
    );
    assert.ok(isTurnStoppedError(error), String(error));
    assert.match(error.message, /completed without a report \(stop reason: length\)/);
    assert.equal(isTurnDeadlineError(error), false);
    assert.equal(prompts.length, 1);
    assert.ok(Date.now() - started < 3_000);
  }
});

for (const arrival of ["during grace", "before resend dispatch"] as const) {
  test(`ISSUE-242 a Stop arriving ${arrival} still belongs to the empty screen turn`, async () => {
    const { HookEventStore } = await import("../src/hook-events.js");
    const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
    const events = new HookEventStore();
    const { port, prompts } = resendPort(emptyThenFilled, piAgent);
    const clock = retryClock();
    const recordStop = () => events.record(stop({ stopReason: "length" }));
    await assert.rejects(
      runTeamTurn(piAgent, "implement", port, 5_000, 20, {
        hookFinal: createTurnHookFinal(undefined, events),
        promptRetry: {
          clock: {
            ...clock,
            sleep: async (ms) => {
              await clock.sleep(ms);
              if (arrival === "during grace" && clock.now() >= 100) recordStop();
            },
          },
        },
        beforePromptAttempt: () => {
          if (arrival === "before resend dispatch" && prompts.length) recordStop();
        },
      }),
      /completed without a report \(stop reason: length\)/,
    );
    assert.equal(prompts.length, 1);
  });
}

test("ISSUE-242 a paired report frame wins over the stop reason, from the hook or the screen", async () => {
  const { HookEventStore } = await import("../src/hook-events.js");
  let events = new HookEventStore();
  const fromHook = await stoppedTurn(events, () => "", (prompt) =>
    events.record(stop({ stopReason: "length", message: framedBy(prompt, "hook report") })),
  );
  assert.equal(fromHook.result?.text, "hook report");
  events = new HookEventStore();
  const fromScreen = await stoppedTurn(
    events,
    (prompt) => framedBy(prompt, "screen report"),
    () => events.record(stop({ stopReason: "error" })),
  );
  assert.equal(fromScreen.result?.text, "screen report");
});

test("ISSUE-242 uses a paired hook report arriving during an empty screen read", async () => {
  const { HookEventStore } = await import("../src/hook-events.js");
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const events = new HookEventStore();
  const { port, prompts } = resendPort((_n, sent) => framedBy(sent[0]!, ""), piAgent);
  const readAgent = port.readAgent;
  port.readAgent = async (target, source, lines) => {
    const output = await readAgent(target, source, lines);
    if (prompts.length && source === "recent_unwrapped") {
      events.record(stop({
        stopReason: "length",
        message: framedBy(prompts[0]!, "late hook report"),
      }));
    }
    return output;
  };
  const result = await runTeamTurn(piAgent, "implement", port, 5_000, 20, {
    hookFinal: createTurnHookFinal(undefined, events),
  });
  assert.equal(result.text, "late hook report");
  assert.equal(result.terminal, false);
  assert.equal(prompts.length, 1);
});

test("ISSUE-242 ignores a same-session Stop arriving during the first dispatch check", async (t) => {
  const { HookEventStore } = await import("../src/hook-events.js");
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const events = new HookEventStore();
  const { port, prompts } = resendPort(() => "", piAgent);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const clock = retryClock();
  await assert.rejects(
    runTeamTurn(piAgent, "implement", port, 200, 20, {
      hookFinal: createTurnHookFinal(undefined, events),
      promptRetry: { clock },
      beforeDispatch: async () => {
        await Promise.resolve();
        now++;
        events.record(stop({ stopReason: "length" }));
        now++;
      },
    }),
    isTurnDeadlineError,
  );
  assert.equal(prompts.length, 1);
});

test("ISSUE-242 uses another screen source when Stop arrives during resend preparation", async () => {
  const { HookEventStore } = await import("../src/hook-events.js");
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const events = new HookEventStore();
  const { port, prompts } = resendPort(emptyThenFilled, piAgent);
  const readAgent = port.readAgent;
  port.readAgent = async (target, source, lines) => {
    if (prompts.length === 1 && source === "visible")
      return framedBy(prompts[0]!, "report from visible source");
    return readAgent(target, source, lines);
  };
  const result = await runTeamTurn(piAgent, "implement", port, 5_000, 20, {
    hookFinal: createTurnHookFinal(undefined, events),
    promptRetry: { clock: retryClock() },
    beforePromptAttempt: () => {
      if (prompts.length === 1) events.record(stop({ stopReason: "length" }));
    },
  });
  assert.equal(result.text, "report from visible source");
  assert.equal(result.terminal, true);
  assert.equal(prompts.length, 1);
});

test("ISSUE-242 older events, other sessions and events without a stop reason change nothing", async () => {
  const { HookEventStore } = await import("../src/hook-events.js");
  const cases = [
    (events: InstanceType<typeof HookEventStore>) => events.record(stop({ stopReason: "length" }), Date.now() - 60_000),
    (events: InstanceType<typeof HookEventStore>) => events.record(stop({ stopReason: "length", sessionId: "other" })),
    (events: InstanceType<typeof HookEventStore>) => events.record(stop({})),
  ];
  for (const record of cases) {
    const events = new HookEventStore();
    const { error } = await stoppedTurn(events, () => "", () => record(events), 300);
    assert.ok(error && isTurnDeadlineError(error), String(error));
  }
});

for (const [name, final, expected] of [
  ["an empty paired frame", (p: string) => outside(p), undefined],
  ["unframed text", () => "partial text", undefined],
  ["a usable paired frame", (p: string) => framedBy(p, "rollout report"), "rollout report"],
] as const) {
  test(`ISSUE-242 a completed transcript with ${name} and a non-stop reason`, async () => {
    const { HookEventStore } = await import("../src/hook-events.js");
    const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
    const { isTurnStoppedError } = await import("../src/team-turn.js");
    const home = mkdtempSync(join(tmpdir(), "codex-stopped-"));
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    const id = "01a1a9e0-0000-7000-8000-000000000242";
    const codex: AgentRecord = { ...base, agent: "codex", agent_session: session(id) };
    const day = join(home, "sessions", "2026", "12", "08");
    mkdirSync(day, { recursive: true });
    const file = join(day, `rollout-2026-12-08T10-00-00-${id}.jsonl`);
    writeFileSync(file, "");
    const events = new HookEventStore();
    const { port, prompts } = resendPort(() => "", codex);
    const send = port.promptAgent;
    port.promptAgent = async (target, text) => {
      await send(target, text);
      const event = (payload: object) =>
        JSON.stringify({ type: "event_msg", payload }) + "\n";
      appendFileSync(
        file,
        event({ type: "task_started", turn_id: "t1" }) +
          event({ type: "user_message", message: text }) +
          event({ type: "agent_message", phase: "final_answer", message: final(text) }) +
          event({ type: "task_complete", turn_id: "t1" }),
      );
      events.record(stop({ stopReason: "length", sessionId: id }));
    };
    try {
      const report = runTeamTurn(codex, "verify", port, 3_000, 20, {
        hookFinal: createTurnHookFinal(undefined, events),
      });
      if (expected) assert.equal((await report).text, expected);
      else
        await assert.rejects(report, (error) => {
          assert.ok(isTurnStoppedError(error), String(error));
          assert.match(error.message, /stop reason: length/);
          return true;
        });
      assert.equal(prompts.length, 1);
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test("ISSUE-242 a hook message without its opening marker is not a report when the turn stopped", async () => {
  const { HookEventStore } = await import("../src/hook-events.js");
  const { isTurnStoppedError } = await import("../src/team-turn.js");
  const events = new HookEventStore();
  const { error } = await stoppedTurn(events, () => "", (prompt) =>
    events.record(stop({ stopReason: "length", message: `partial\n${markers(prompt).end}` })),
  );
  assert.ok(isTurnStoppedError(error), String(error));
});

test("ISSUE-287: classifies transient socket errors and excludes explicit stops", async () => {
  const { isRemoteDisconnectError } = await import("../src/team-turn.js");
  for (const code of [
    "ECONNREFUSED",
    "ENOENT",
    "EPIPE",
    "ECONNRESET",
    "ETIMEDOUT",
    "EHOSTUNREACH",
    "ENOTFOUND",
    "ECONNABORTED",
    "ENETUNREACH",
    "ENETDOWN",
    "EAI_AGAIN",
  ]) {
    assert.equal(
      isRemoteDisconnectError(Object.assign(new Error("transport"), { code })),
      true,
    );
  }
  assert.equal(
    isRemoteDisconnectError(
      new Error("herdr agent.wait socket closed before response"),
    ),
    true,
  );
  assert.equal(isRemoteDisconnectError(new Error("socket hang up")), true);
  assert.equal(isRemoteDisconnectError(new Error("machine 已斷線（pod）")), true);
  for (const error of [
    undefined,
    "socket closed",
    { code: "ECONNRESET" },
    new HerdrError("agent.wait", "timeout", "socket closed"),
    Object.assign(new Error("socket closed"), { name: "AbortError" }),
  ]) {
    assert.equal(isRemoteDisconnectError(error), false);
  }
});

const remoteTurnAgent = { ...base, machine: "pod" };
const turnSocketClosed = () =>
  new Error("herdr agent.wait socket closed before response");
const turnReset = () =>
  Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });

function remoteTurnFixture(
  wait: (index: number) => AgentRecord | Promise<AgentRecord>,
  options: {
    dispatchError?: Error;
    agent?: AgentRecord;
    showReport?: boolean;
  } = {},
) {
  const agent = options.agent ?? remoteTurnAgent;
  const sleeps: number[] = [];
  const calls: { until?: string[]; timeout?: number }[] = [];
  let now = 0;
  let prompt = "";
  let sent = 0;
  let atomic = 0;
  let connects = 0;
  const port: OrchestrationPort & { connectMachine(): void } = {
    connectMachine() { connects++; },
    async promptAgent(_pane, text) {
      sent++;
      prompt = text;
      if (options.dispatchError) throw options.dispatchError;
    },
    async promptAgentAndWait() {
      atomic++;
      if (options.dispatchError) throw options.dispatchError;
      return undefined;
    },
    async waitAgent(_pane, until, timeout) {
      calls.push({
        ...(until ? { until } : {}),
        ...(timeout === undefined ? {} : { timeout }),
      });
      return wait(calls.length - 1);
    },
    async readAgent() {
      if (!prompt || options.showReport === false) return "";
      return `${prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0]}\nverified report\n${prompt.match(/BRIDGE_END_[a-f0-9]+/)![0]}`;
    },
  };
  return {
    calls,
    sleeps,
    dispatches: () => [sent, atomic],
    connects: () => connects,
    run: (timeout = 240_000, signal?: AbortSignal) =>
      runTeamTurn(agent, "verify", port, timeout, 20, {
        ...(signal ? { signal } : {}),
        promptRetry: {
          clock: {
            now: () => now,
            sleep: async (ms) => {
              sleeps.push(ms);
              now += ms;
            },
          },
        },
      }),
  };
}

test("ISSUE-287: reconnect resumes a working turn or reads an already settled report", async () => {
  for (const status of ["working", "idle", "done"] as const) {
    const h = remoteTurnFixture((index) => {
      if (index === 0)
        throw status === "working" ? turnSocketClosed() : turnReset();
      return {
        ...remoteTurnAgent,
        agent_status: index === 1 ? status : "done",
      };
    });
    assert.equal((await h.run()).text, "verified report");
    assert.deepEqual(h.dispatches(), [1, 0]);
    assert.equal(h.calls.length, status === "working" ? 3 : 2);
    assert.equal(h.calls[0]?.until?.includes("working"), false);
    assert.equal(h.calls[1]?.until?.includes("working"), true);
    assert.equal(h.calls[1]?.timeout, 10_000);
    if (status === "working")
      assert.equal(h.calls[2]?.until?.includes("working"), false);
  }
});

test("ISSUE-287: reconnect retries a bridge socket timeout before retrieving the report", async () => {
  const h = remoteTurnFixture((index) => {
    if (index === 0) throw turnSocketClosed();
    if (index === 1) throw new Error("herdr agent.wait timed out");
    return { ...remoteTurnAgent, agent_status: "done" };
  });
  assert.equal((await h.run()).text, "verified report");
  assert.deepEqual(h.dispatches(), [1, 0]);
  assert.deepEqual(h.sleeps, [2_000, 4_000]);
});

test("ISSUE-287: disconnect budget and earlier turn deadline bound retries", async () => {
  const { REMOTE_DISCONNECT_RETRY_MS, RemoteTurnDisconnectError } =
    await import("../src/team-turn.js");
  for (const [timeout, elapsed, retries] of [
    [240_000, REMOTE_DISCONNECT_RETRY_MS, 14],
    [6_000, 6_000, 1],
  ] as const) {
    const h = remoteTurnFixture(() => {
      throw turnReset();
    });
    await assert.rejects(h.run(timeout), (error: unknown) => {
      assert.ok(error instanceof RemoteTurnDisconnectError);
      assert.equal(error.retries, retries);
      assert.equal(error.paneId, remoteTurnAgent.pane_id);
      assert.equal(error.causeMessage, "read ECONNRESET");
      assert.match(
        error.message,
        new RegExp(`^遠端連線中斷，已重試 ${retries} 次`),
      );
      return true;
    });
    assert.deepEqual(h.dispatches(), [1, 0]);
    assert.equal(
      h.sleeps.reduce((sum, ms) => sum + ms, 0),
      elapsed,
    );
    assert.equal(h.calls.length, retries + 1);
    assert.equal(h.calls[1]?.timeout, Math.min(10_000, timeout - 2_000));
  }
});

test("ISSUE-287: uncertain dispatch fails without retry or resend", async () => {
  for (const [dispatchError, waits] of [
    [turnSocketClosed(), 0],
    [turnReset(), 0],
    [new HerdrError("agent.prompt", "agent_prompt_stalled", "stalled"), 1],
  ] as const) {
    const disconnect = waits ? turnReset() : dispatchError;
    const h = remoteTurnFixture(
      () => {
        throw disconnect;
      },
      { dispatchError },
    );
    await assert.rejects(h.run(), (error) => error === disconnect);
    assert.deepEqual(h.dispatches(), [1, 0]);
    assert.equal(h.calls.length, waits);
    assert.deepEqual(h.sleeps, []);
  }
});

test("ISSUE-287: working confirms a stalled remote dispatch before disconnect", async () => {
  const h = remoteTurnFixture(
    (index) => {
      if (index === 1) throw turnReset();
      return {
        ...remoteTurnAgent,
        agent_status: index === 0 ? "working" : "done",
      };
    },
    {
      dispatchError: new HerdrError(
        "agent.prompt",
        "agent_prompt_stalled",
        "stalled",
      ),
    },
  );
  assert.equal((await h.run()).text, "verified report");
  assert.deepEqual(h.dispatches(), [1, 0]);
  assert.deepEqual(
    h.calls.map(({ until }) => until?.includes("working")),
    [true, false, true],
  );
});

test("ISSUE-287: reconnect stops on identity change or abort", async () => {
  for (const mode of ["identity", "abort"] as const) {
    const ac = new AbortController();
    const stopped = new Error("cancelled by test");
    const h = remoteTurnFixture((index) => {
      if (!index) throw turnReset();
      if (mode === "identity")
        return { ...remoteTurnAgent, terminal_id: "replacement" };
      ac.abort(stopped);
      return new Promise(() => {});
    });
    await assert.rejects(
      h.run(240_000, ac.signal),
      mode === "identity"
        ? /Agent identity changed/
        : (error) => error === stopped,
    );
    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.dispatches(), [1, 0]);
  }
});

test("ISSUE-287: manual reconnect retrieves the original remote report", async () => {
  const h = remoteTurnFixture((index) => {
    if (index < 2) throw new Error("machine 已斷線（pod）");
    return { ...remoteTurnAgent, agent_status: "done" };
  });
  assert.equal((await h.run()).text, "verified report");
  assert.deepEqual(h.sleeps, [2_000, 4_000]);
  assert.deepEqual(h.dispatches(), [1, 0]);
  assert.equal(h.connects(), 0);
});

test("ISSUE-287: manual disconnect uses the remote retry deadline", async () => {
  const { RemoteTurnDisconnectError } = await import("../src/team-turn.js");
  const h = remoteTurnFixture(() => { throw new Error("machine 已斷線（pod）"); });
  await assert.rejects(h.run(5_000), RemoteTurnDisconnectError);
  assert.deepEqual(h.sleeps, [2_000, 3_000]);
  assert.deepEqual(h.dispatches(), [1, 0]);
  assert.equal(h.connects(), 0);
});

test("ISSUE-287: local atomic dispatch and wait errors propagate without reconnect", async () => {
  for (const agent of [base, { ...base, machine: "local" }]) {
    for (const dispatchFails of [true, false]) {
      const disconnect = turnReset();
      const h = remoteTurnFixture(
        () => {
          throw disconnect;
        },
        {
          agent,
          ...(dispatchFails ? { dispatchError: disconnect } : {}),
        },
      );
      await assert.rejects(h.run(), (error) => error === disconnect);
      assert.deepEqual(h.dispatches(), [0, 1]);
      assert.equal(h.calls.length, dispatchFails ? 0 : 1);
      assert.deepEqual(h.sleeps, []);
    }
  }
});

test("ISSUE-287: reconnect probe uses the remaining retry budget and accepts a result at its boundary", async () => {
  const turnTimeout = 60_000;
  const disconnectTimeout = 5_000;
  const backoff = 2_000;
  let now = 0;
  const probeTimeouts: (number | undefined)[] = [];
  const reportPort = fakePort([]);
  const port: OrchestrationPort = {
    ...reportPort,
    async waitAgent(_pane, until, timeout) {
      if (!until?.includes("working")) throw turnReset();
      probeTimeouts.push(timeout);
      now += disconnectTimeout - backoff;
      return { ...remoteTurnAgent, agent_status: "done" };
    },
  };

  const result = await runTeamTurn(remoteTurnAgent, "verify", port, turnTimeout, 20, {
    promptRetry: {
      clock: {
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
    },
    remoteDisconnect: {
      timeoutMs: disconnectTimeout,
      initialIntervalMs: backoff,
      probeTimeoutMs: 10_000,
    },
  });

  assert.equal(now, disconnectTimeout);
  assert.deepEqual(probeTimeouts, [disconnectTimeout - backoff]);
  assert.equal(result.text, '{"assignments": []}');
});

test("ISSUE-288: local and remote pre-send failures never send or retry", async () => {
  for (const machine of [undefined, "pod"]) {
    const target = { ...base, machine, agent_session: session("original") };
    const cases: Array<[Partial<AgentRecord> | Error | undefined, RegExp]> = [
      [{ agent: " " }, /Agent 未啟動或已結束/],
      [undefined, /pane 已不存在/],
      [{ pane_id: "another-pane" }, /pane 不符/],
      [{ agent: "claude" }, /kind 不符/],
      [{ terminal_id: "another-terminal" }, /terminal 不符/],
      [{ workspace_id: "another-workspace" }, /workspace 不符/],
      [{ agent_session: session("replacement") }, /session 不符/],
      [new Error("unavailable"), /無法讀取即時 Agent 身分/],
    ];
    for (const [patch, reason] of cases) {
      let reads = 0;
      let sends = 0;
      const port: OrchestrationPort = {
        ...fakePort([target]),
        liveAgent: async (paneId) => {
          assert.equal(paneId, target.pane_id);
          reads++;
          if (patch instanceof Error) throw patch;
          return patch && { ...target, ...patch };
        },
        promptAgent: async () => {
          sends++;
        },
        promptAgentAndWait: async () => {
          sends++;
          return target;
        },
      };
      await assert.rejects(runTeamTurn(target, "plan", port, 2000, 20), {
        name: AgentNotRunningError.name,
        message: reason,
      });
      assert.deepEqual([reads, sends], [1, 0]);
    }
  }
});

test("ISSUE-288: a blank expected Agent is rejected without live lookup or send", async () => {
  let reads = 0;
  let sends = 0;
  const port = {
    ...fakePort([base]),
    liveAgent: async () => {
      reads++;
      return base;
    },
    promptAgent: async () => {
      sends++;
    },
  };
  await assert.rejects(
    runTeamTurn({ ...base, agent: " " }, "plan", port, 2000, 20),
    {
      name: "AgentNotRunningError",
      message: /Agent 未啟動或已結束/,
    },
  );
  assert.deepEqual([reads, sends], [0, 0]);
});

test("ISSUE-288: working settles to idle or done before local and remote dispatch", async () => {
  for (const machine of [undefined, "pod"]) {
    for (const status of ["idle", "done"]) {
      const agent = { ...base, machine, agent_status: status };
      const port = fakePort([agent]);
      const send = port.promptAgent;
      const events: string[] = [];
      port.liveAgent = async () => {
        events.push("check");
        return events.length === 2
          ? { ...agent, agent_status: "working" }
          : agent;
      };
      port.promptAgent = async (pane, text) => {
        events.push("send");
        await send(pane, text);
      };
      port.promptAgentAndWait = async (pane, text) => {
        events.push("atomic send");
        await send(pane, text);
        return agent;
      };
      const result = await runTeamTurn(agent, "plan", port, 2000, 20, {
        beforePromptAttempt: () => {
          events.push("callback");
        },
        promptRetry: { clock: retryClock() },
      });
      assert.equal(result.state, "done");
      assert.deepEqual(events, [
        "callback",
        "check",
        "callback",
        "check",
        machine ? "send" : "atomic send",
      ]);
    }
  }
});

test("ISSUE-288: a new live check blocks retry after agent_not_ready", async () => {
  let reads = 0;
  let sends = 0;
  const port = fakePort([base]);
  port.liveAgent = async () => (++reads === 1 ? base : { ...base, agent: "" });
  port.promptAgent = async () => {
    sends++;
    throw new HerdrError(
      "agent.prompt",
      "agent_not_ready",
      "active named agent missing",
    );
  };
  await assert.rejects(
    runTeamTurn(base, "verify", port, 2000, 20, {
      promptRetry: { clock: retryClock() },
    }),
    { name: "AgentNotRunningError", message: /Agent 未啟動或已結束/ },
  );
  assert.deepEqual([reads, sends], [2, 1]);
});

test("ISSUE-288: an empty report cannot be resent to a pane that became a shell", async () => {
  const { port, prompts } = resendPort(emptyThenFilled);
  port.liveAgent = async () => (prompts.length ? { ...base, agent: "" } : base);
  await assert.rejects(runTeamTurn(base, "verify", port, 2000, 20), {
    name: "AgentNotRunningError",
    message: /Agent 未啟動或已結束/,
  });
  assert.equal(prompts.length, 1);
});

test("ISSUE-288: pre-send retries expire without sending a first prompt or report resend", async () => {
  for (const resend of [false, true]) {
    for (const status of ["working", "unknown", "blocked"]) {
      const { port, prompts } = resendPort(emptyThenFilled);
      const clock = retryClock();
      let guarded = 0;
      let reads = 0;
      port.liveAgent = async () => {
        reads++;
        return resend && !prompts.length
          ? base
          : { ...base, agent_status: status };
      };
      await assert.rejects(
        runTeamTurn(base, "verify", port, 100, 20, {
          beforePromptAttempt: () => {
            guarded++;
          },
          promptRetry: { clock, timeoutMs: 12, intervalMs: 5 },
        }),
        resend
          ? /report resend prompt was not delivered/
          : /first prompt was not delivered/,
      );
      assert.equal(prompts.length, resend ? 1 : 0);
      assert.equal(reads, resend ? 4 : 3);
      assert.equal(guarded, reads);
      assert.deepEqual(clock.sleeps, [5, 5, 2]);
    }
  }
});

test("ISSUE-288: local and remote turn retry stops when the pane or Agent changes", async () => {
  for (const machine of [undefined, "pod"]) {
    for (const patch of [
      undefined,
      { agent: "" },
      { terminal_id: "replacement" },
    ]) {
      const agent = { ...base, machine };
      const { port, prompts } = resendPort(emptyThenFilled, agent);
      const clock = retryClock();
      let reads = 0;
      port.liveAgent = async () =>
        ++reads === 1
          ? { ...agent, agent_status: "working" }
          : patch && { ...agent, ...patch };
      await assert.rejects(
        runTeamTurn(agent, "verify", port, 100, 20, {
          promptRetry: { clock, intervalMs: 5 },
        }),
        AgentNotRunningError,
      );
      assert.deepEqual([reads, prompts.length], [2, 0]);
      assert.deepEqual(clock.sleeps, [5]);
    }
  }
});

test("ISSUE-288: direct guard retries status changes and stops on exhaustion or identity errors", async () => {
  const working = { ...base, agent_status: "working" };
  for (const [snapshots, error, sleeps] of [
    [[working, base], undefined, [5]],
    [[working, working], /prompt was not delivered/, [5, 2]],
    [[{ ...base, agent: "" }], AgentNotRunningError, []],
    [[{ ...base, terminal_id: "replacement" }], AgentNotRunningError, []],
    [[new Error("lookup failed")], AgentNotRunningError, []],
    [[working, { ...base, agent: "" }], AgentNotRunningError, [5]],
  ] as const) {
    const { port, prompts } = resendPort(emptyThenFilled);
    let reads = 0;
    let attempts = 0;
    const clock = retryClock();
    port.liveAgent = async () => {
      const snapshot = snapshots[reads++];
      if (snapshot instanceof Error) throw snapshot;
      return snapshot;
    };
    const send = async () => {
      await waitForAgentBeforePrompt(port, base, {
        clock,
        timeoutMs: 7,
        intervalMs: 5,
        beforeAttempt: () => {
          attempts++;
        },
      });
      await port.promptAgent(base.pane_id, "verify");
    };
    if (error) await assert.rejects(send(), error);
    else await send();
    assert.equal(prompts.length, error ? 0 : 1);
    assert.equal(reads, snapshots.length);
    assert.equal(attempts, reads);
    assert.deepEqual(clock.sleeps, sleeps);
  }
});
