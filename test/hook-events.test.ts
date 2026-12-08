import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  HookEventStore,
  hookEvents,
  parseHookEvent,
  sendHookEvent,
  startHookServer,
} from "../src/hook-events.js";
import { streamAgent } from "../src/main.js";

// ISSUE-090：codex 的 hook 訊息只在 session 的 rollout 工作目錄等於 pane 的工作目錄時才採用。
const codexHome = mkdtempSync(join(tmpdir(), "hook-codex-home-"));
process.env.CODEX_HOME = codexHome;
const rolloutDay = join(codexHome, "sessions", "2026", "11", "05");
mkdirSync(rolloutDay, { recursive: true });
function codexRollout(id: string, cwd: string): void {
  writeFileSync(
    join(rolloutDay, `rollout-2026-11-05T10-00-00-${id}.jsonl`),
    JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n",
  );
}
for (const id of Object.values([
  "01a1a9f0-0000-7000-8000-00000000c001",
  "01a1a9f0-0000-7000-8000-00000000c002",
  "01a1a9f0-0000-7000-8000-00000000c003",
  "01a1a9f0-0000-7000-8000-00000000c004",
]))
  codexRollout(id, "/work/p");

test("parseHookEvent accepts Stop and rejects malformed input (ISSUE-045)", () => {
  assert.deepEqual(
    parseHookEvent({
      event: "Stop",
      sessionId: "s1",
      message: "hi",
      paneId: "w1:p1",
    }),
    {
      event: "Stop",
      sessionId: "s1",
      paneId: "w1:p1",
      promptId: undefined,
      message: "hi",
      toolName: undefined,
      toolInput: undefined,
    },
  );
  assert.equal(
    parseHookEvent({ event: "Other", sessionId: "s", message: "" }),
    undefined,
  );
  assert.equal(
    parseHookEvent({ event: "Stop", sessionId: "", message: "" }),
    undefined,
  );
  assert.equal(parseHookEvent({ event: "Stop", sessionId: "s" }), undefined);
  assert.equal(parseHookEvent(null), undefined);
});

test("HookEventStore only returns events at or after the turn started", () => {
  const store = new HookEventStore();
  store.record({ event: "Stop", sessionId: "s1", message: "old" }, 1000);
  assert.equal(store.stopSince("s1", 2000), undefined);
  store.record({ event: "Stop", sessionId: "s1", message: "new" }, 3000);
  assert.equal(store.stopSince("s1", 2000)?.message, "new");
  assert.equal(store.stopSince("other", 0), undefined);
  assert.equal(store.stopSince(undefined, 0), undefined);
});

test("hook socket delivers a Stop event into the store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hk-"));
  const path = join(dir, "h.sock");
  const store = new HookEventStore();
  const stop = await startHookServer(store, path);
  try {
    assert.equal(
      await sendHookEvent(
        { event: "Stop", sessionId: "sx", message: "答案" },
        path,
      ),
      true,
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(store.stopSince("sx", 0)?.message, "答案");
    assert.equal(
      await sendHookEvent(
        { event: "Stop", sessionId: "sx", message: "" },
        join(dir, "none.sock"),
      ),
      false,
    );
  } finally {
    stop();
  }
});

test("Claude Stop hook completes the stream without the screen footer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const agent = {
    terminal_id: "term",
    pane_id: "w2:p1",
    workspace_id: "w2",
    tab_id: "w2:t1",
    agent: "claude",
    agent_status: "working",
    agent_session: { kind: "id", value: "sess-hook" },
  };
  const sent: string[] = [];
  const runtime = {
    config: { streamIntervalMs: 2000, outputLines: 40 },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [agent],
      readAgent: async () => "❯ question\n\n⏺ partial",
    },
    discord: {
      editProgress: async () => {},
      postOutput: async (_m: unknown, text: string) => {
        sent.push(text);
      },
    },
  } as unknown as Parameters<typeof streamAgent>[2];
  const task = streamAgent(
    agent as never,
    {} as Parameters<typeof streamAgent>[1],
    runtime,
    "question",
    "",
  );
  hookEvents.record({
    event: "Stop",
    sessionId: "sess-hook",
    message: "hook final",
  });
  t.mock.timers.tick(2000);
  await task;
  assert.deepEqual(sent, ["hook final"]);
});

test("permissionDecisionFromText maps only explicit words (ISSUE-045)", async () => {
  const { permissionDecisionFromText } = await import("../src/hook-events.js");
  for (const t of ["allow", "Yes", " y ", "continue", "OK"])
    assert.equal(permissionDecisionFromText(t), "allow");
  for (const t of ["deny", "No", "n", "cancel"])
    assert.equal(permissionDecisionFromText(t), "deny");
  for (const t of ["1", "4", "yes please run it", ""])
    assert.equal(permissionDecisionFromText(t), undefined);
});

test("PermissionRequest hook waits for a Discord decision, cancel and drop leave TUI flow", async () => {
  const { PermissionBroker, requestPermission } =
    await import("../src/hook-events.js");
  const dir = mkdtempSync(join(tmpdir(), "hk-"));
  const path = join(dir, "p.sock");
  const store = new HookEventStore();
  const broker = new PermissionBroker();
  const stop = await startHookServer(store, path, broker);
  const event = {
    event: "PermissionRequest" as const,
    sessionId: "s",
    paneId: "w1:p1",
    message: "",
    toolName: "Bash",
  };
  try {
    const allowed = requestPermission(event, path, 5000);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(broker.peek("w1:p1")?.toolName, "Bash");
    assert.equal(broker.decide("w1:p1", "allow"), true);
    assert.equal(await allowed, "allow");
    assert.equal(broker.has("w1:p1"), false);
    assert.equal(broker.decide("w1:p1", "allow"), false);

    const cancelled = requestPermission(event, path, 5000);
    await new Promise((r) => setTimeout(r, 50));
    broker.cancel("w1:p1");
    assert.equal(await cancelled, undefined);

    // hook 行程自己結束（連線中斷）→ 不再保留等待項目
    const lost = requestPermission(event, path, 100);
    assert.equal(await lost, undefined);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(broker.has("w1:p1"), false);

    // 沒有 pane id 的請求不等待
    assert.equal(
      await requestPermission({ ...event, paneId: undefined }, path, 5000),
      undefined,
    );
    assert.equal(store.stopSince("s", 0), undefined);
  } finally {
    stop();
  }
});

test("Codex Stop hook also completes the stream (ISSUE-045)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const agent = {
    terminal_id: "term",
    pane_id: "w2:p2",
    workspace_id: "w2",
    tab_id: "w2:t1",
    agent: "codex",
    agent_status: "working",
    cwd: "/work/p",
    agent_session: {
      kind: "id",
      value: "01a1a9f0-0000-7000-8000-00000000c001",
    },
  };
  const sent: string[] = [];
  let reads = 0;
  const runtime = {
    config: { streamIntervalMs: 2000, outputLines: 40 },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [agent],
      readAgent: async () => {
        reads++;
        return "› question\n• partial";
      },
    },
    discord: {
      editProgress: async () => {},
      postOutput: async (_m: unknown, text: string) => {
        sent.push(text);
      },
    },
  } as unknown as Parameters<typeof streamAgent>[2];
  const task = streamAgent(
    agent as never,
    {} as Parameters<typeof streamAgent>[1],
    runtime,
    "question",
    "",
  );
  hookEvents.record({
    event: "Stop",
    sessionId: "01a1a9f0-0000-7000-8000-00000000c001",
    message: "codex hook final",
  });
  t.mock.timers.tick(2000);
  await task;
  assert.deepEqual(sent, ["codex hook final"]);
  assert.equal(reads, 0, "received final must bypass terminal reads");
});

test("working Codex reads only visible output before Stop arrives (ISSUE-050)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const agent = {
    terminal_id: "term",
    pane_id: "w2:p2",
    workspace_id: "w2",
    tab_id: "w2:t1",
    agent: "codex",
    agent_status: "working",
    cwd: "/work/p",
    agent_session: {
      kind: "id",
      value: "01a1a9f0-0000-7000-8000-00000000c002",
    },
  };
  const sent: string[] = [];
  let reads = 0;
  const runtime = {
    config: { streamIntervalMs: 2000, outputLines: 40 },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [agent],
      readAgent: async (_pane: string, source: string) => {
        reads++;
        assert.equal(source, "visible");
        hookEvents.record({
          event: "Stop",
          sessionId: "01a1a9f0-0000-7000-8000-00000000c002",
          message: "codex hook final",
        });
        return "› question\n• partial";
      },
    },
    discord: {
      editProgress: async () => {},
      postOutput: async (_m: unknown, text: string) => {
        sent.push(text);
      },
    },
  } as unknown as Parameters<typeof streamAgent>[2];
  const task = streamAgent(
    agent as never,
    {} as Parameters<typeof streamAgent>[1],
    runtime,
    "question",
    "",
  );
  t.mock.timers.tick(2000);
  await task;
  assert.deepEqual(sent, ["codex hook final"]);
  assert.equal(reads, 1);
});

test("idle Codex fallback may read history when no final exists (ISSUE-050)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const agent = {
    terminal_id: "term",
    pane_id: "w2:p2",
    workspace_id: "w2",
    tab_id: "w2:t1",
    agent: "codex",
    agent_status: "idle",
    cwd: "/work/p",
    agent_session: {
      kind: "id",
      value: "01a1a9f0-0000-7000-8000-00000000c003",
    },
  };
  const sent: string[] = [];
  let reads = 0;
  const sources: string[] = [];
  const runtime = {
    config: { streamIntervalMs: 2000, outputLines: 40 },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [agent],
      readAgent: async (_pane: string, source: string) => {
        reads++;
        sources.push(source);
        hookEvents.record({
          event: "Stop",
          sessionId: "01a1a9f0-0000-7000-8000-00000000c003",
          message: "codex hook final",
        });
        return "› question\n• partial";
      },
    },
    discord: {
      editProgress: async () => {},
      postOutput: async (_m: unknown, text: string) => {
        sent.push(text);
      },
    },
  } as unknown as Parameters<typeof streamAgent>[2];
  const task = streamAgent(
    agent as never,
    {} as Parameters<typeof streamAgent>[1],
    runtime,
    "question",
    "",
  );
  t.mock.timers.tick(2000);
  await task;
  assert.deepEqual(sent, ["codex hook final"]);
  assert.equal(reads, 1);
  assert.deepEqual(sources, ["recent_unwrapped"]);
});

test("hookTransport validation, mode lookup and status text (ISSUE-045)", async () => {
  const {
    validateHookTransport,
    hookModeFor,
    hookStatusText,
    registeredEvents,
  } = await import("../src/hook-status.js");
  assert.deepEqual(validateHookTransport(undefined), {
    claude: "auto",
    codex: "auto",
    agy: "auto",
    pi: "auto",
  });
  assert.deepEqual(validateHookTransport({ codex: "parser", agy: "parser" }), {
    claude: "auto",
    codex: "parser",
    agy: "parser",
    pi: "auto",
  });
  assert.throws(() => validateHookTransport({ claude: "hook" }), /auto/);
  assert.equal(hookModeFor({ claude: "parser" }, "claude"), "parser");
  assert.equal(hookModeFor({}, "claude"), "auto");
  assert.equal(hookModeFor(undefined, "codex"), "auto");
  assert.equal(hookModeFor({ agy: "parser" }, "agy"), "parser");
  assert.equal(hookModeFor({}, "agy"), "auto");
  assert.equal(hookModeFor({}, "pi"), "auto");
  assert.equal(hookModeFor({}, "grok"), "parser");

  const home = mkdtempSync(join(tmpdir(), "hk-home-"));
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(join(home, ".claude"));
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ command: "/x/scripts/herdr-discord-hook" }] }],
      },
    }),
  );
  assert.deepEqual(registeredEvents(join(home, ".claude", "settings.json")), {
    Stop: true,
    PermissionRequest: false,
  });
  const text = hookStatusText({ codex: "parser" }, home);
  assert.match(text, /claude\*\*：模式 `auto`｜Stop ✅｜PermissionRequest ❌/);
  assert.match(text, /codex\*\*：模式 `parser`｜Stop ❌/);
});

test("parser mode ignores a Claude Stop hook event (ISSUE-045)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const agent = {
    terminal_id: "term",
    pane_id: "w2:p3",
    workspace_id: "w2",
    tab_id: "w2:t1",
    agent: "claude",
    agent_status: "working",
    agent_session: { kind: "id", value: "sess-parser" },
  };
  const sent: string[] = [];
  const runtime = {
    config: {
      streamIntervalMs: 2000,
      outputLines: 40,
      hookTransport: { claude: "parser", codex: "auto" },
    },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [agent],
      readAgent: async () => "❯ question\n\n⏺ partial",
    },
    discord: {
      editProgress: async () => {},
      postOutput: async (_m: unknown, text: string) => {
        sent.push(text);
      },
    },
  } as unknown as Parameters<typeof streamAgent>[2];
  const task = streamAgent(
    agent as never,
    {} as Parameters<typeof streamAgent>[1],
    runtime,
    "question",
    "",
  );
  hookEvents.record({
    event: "Stop",
    sessionId: "sess-parser",
    message: "hook final",
  });
  t.mock.timers.tick(2000);
  t.mock.timers.tick(2000);
  // 只有一次 tick 後仍未完成：hook 被忽略，沒有立即貼出
  assert.deepEqual(sent, []);
  agent.agent_status = "idle";
  for (let i = 0; i < 40 && sent.length === 0; i++) {
    t.mock.timers.tick(2000);
    await Promise.resolve();
  }
  await task;
  assert.ok(sent.length > 0);
  assert.ok(!(sent as string[]).includes("hook final"));
});

test("Codex approval replies allow/deny become y/esc keys (ISSUE-045)", async () => {
  const { deliverApproval } = await import("../src/main.js");
  const agent = {
    terminal_id: "t1",
    pane_id: "w4:p1",
    workspace_id: "w4",
    agent: "codex",
    agent_status: "blocked",
  };
  const calls: string[] = [];
  const herdr = {
    listAgentsWithWorkspaceNames: async () => [agent],
    sendKeys: async (_t: string, keys: string[]) => {
      calls.push(`keys:${keys.join("+")}`);
    },
    sendAgent: async (_t: string, text: string) => {
      calls.push(`text:${text}`);
    },
  };
  const routing = { deactivateApproval: () => {} };
  const approval = {
    token: "x",
    terminalId: "t1",
    paneId: "w4:p1",
    workspaceId: "w4",
  };
  const run = (text: string) =>
    deliverApproval(
      approval as never,
      text,
      herdr as never,
      routing as never,
      {},
    );
  await run("allow");
  await run("deny");
  await run("2");
  assert.deepEqual(calls, ["keys:y", "keys:esc", "text:2"]);
  agent.agent = "agy";
  calls.length = 0;
  await run("allow");
  assert.deepEqual(calls, ["text:allow"]);
});

test("agy Stop: final message comes from the transcript's last tool-free PLANNER_RESPONSE (ISSUE-045)", async () => {
  const { agyFinalMessage, isAgyStopInput } =
    await import("../src/hook-agy.js");
  const line = (o: object) => JSON.stringify(o);
  const transcript = [
    line({ type: "USER_INPUT", content: "old" }),
    line({ type: "PLANNER_RESPONSE", content: "old answer" }),
    line({ type: "USER_INPUT", content: "new" }),
    line({ type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command" }] }),
    line({ type: "GENERIC", content: "exit 0" }),
    line({ type: "PLANNER_RESPONSE", content: "DONE" }),
    '{"type":"PLANNER_RESPONSE","content":"par',
  ].join("\n");
  assert.equal(agyFinalMessage(transcript), "DONE");
  assert.equal(agyFinalMessage(line({ type: "USER_INPUT" })), "");
  assert.equal(
    isAgyStopInput({ conversationId: "c", terminationReason: "NO_TOOL_CALL" }),
    true,
  );
  assert.equal(
    isAgyStopInput({ hook_event_name: "Stop", session_id: "s" }),
    false,
  );
});

test("approval follow-up posts the hook Stop message once when no stream exists (ISSUE-042)", async () => {
  const { relayApprovalFollowup } = await import("../src/main.js");
  const { hookEvents } = await import("../src/hook-events.js");
  const posted: string[] = [];
  const discord = {
    postApprovalFollowup: async (_a: unknown, text: string) => {
      posted.push(text);
    },
  };
  const agent = {
    terminal_id: "t-follow",
    agent: "codex",
    cwd: "/work/p",
    agent_session: {
      kind: "id",
      value: "01a1a9f0-0000-7000-8000-00000000c004",
    },
  } as never;
  const followups = new Map([
    ["t-follow", { approval: { id: "a" } as never, since: Date.now() - 1000 }],
  ]);
  const config = {
    hookTransport: { claude: "auto", codex: "auto", agy: "auto", pi: "auto" },
  } as never;
  // 沒有 Stop 事件：不貼、保留記錄。
  assert.equal(
    await relayApprovalFollowup(agent, followups, discord, config, 1, 2),
    false,
  );
  assert.equal(followups.size, 1);
  hookEvents.record({
    event: "Stop",
    sessionId: "01a1a9f0-0000-7000-8000-00000000c004",
    message: " done! ",
  });
  assert.equal(
    await relayApprovalFollowup(agent, followups, discord, config, 1, 2),
    true,
  );
  assert.deepEqual(posted, ["done!"]);
  assert.equal(followups.size, 0);
  assert.equal(
    await relayApprovalFollowup(agent, followups, discord, config, 1, 2),
    false,
  );
});

test("agents without agent_session match Stop events by pane id (remote machines, ISSUE-045)", async () => {
  const { HookEventStore } = await import("../src/hook-events.js");
  const store = new HookEventStore();
  const at = Date.now();
  store.record(
    { event: "Stop", sessionId: "s1", paneId: "agy-machine:w2:p1", message: "hi" },
    at,
  );
  assert.equal(store.stopForPane("agy-machine:w2:p1", at - 1)?.message, "hi");
  assert.equal(store.stopForPane("agy-machine:w2:p1", at + 1), undefined);
  assert.equal(store.stopForPane("w2:p1", at - 1), undefined);
  assert.equal(store.stopForPane(undefined, 0), undefined);
});

test("ISSUE-090: a codex hook reply from a session of another cwd is not posted to this pane", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const foreign = "01a1a9f0-0000-7000-8000-00000000c0ff";
  codexRollout(foreign, "/work/another");
  const agent = {
    terminal_id: "term",
    pane_id: "w4:p1",
    workspace_id: "w4",
    tab_id: "w4:t1",
    agent: "codex",
    agent_status: "idle",
    cwd: "/work/p",
    agent_session: { kind: "id", value: foreign },
  };
  const sent: string[] = [];
  const runtime = {
    config: { streamIntervalMs: 2000, outputLines: 40 },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [agent],
      readAgent: async () => "› question\n• parser reply\n",
    },
    discord: {
      editProgress: async () => {},
      postOutput: async (_m: unknown, text: string) => {
        sent.push(text);
      },
    },
  } as unknown as Parameters<typeof streamAgent>[2];
  const task = streamAgent(
    agent as never,
    {} as Parameters<typeof streamAgent>[1],
    runtime,
    "question",
    "",
  );
  hookEvents.record({
    event: "Stop",
    sessionId: foreign,
    message: "reply that belongs to another codex",
  });
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(2000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  // 這個 pane 的回合不會因為別人的 hook 訊息而結束（畫面 parser 沒有穩定結果，所以不 await）；
  // 只要確認別人的回覆沒有被貼出來。
  void task;
  assert.ok(
    !sent.some((text) => text.includes("another codex")),
    `posted: ${JSON.stringify(sent)}`,
  );
});

test("REQ-20261127-hook-install：hooks 狀態列出每台遠端 machine 有沒有設 hookSocket", async () => {
  const { hookStatusText } = await import("../src/hook-status.js");
  const text = hookStatusText({}, "/nonexistent-home", [
    { id: "m-with", hookSocket: "/h.sock" },
    { id: "m-without" },
  ]);
  assert.match(text, /遠端 machine m-with\*\*：hookSocket ✅ 已設定/);
  assert.match(text, /遠端 machine m-without\*\*：hookSocket ❌ 未設定/);
  assert.doesNotMatch(hookStatusText({}, "/nonexistent-home"), /遠端 machine/);
});

test("ISSUE-242: parseHookEvent 保留合法的 stopReason，不合法值只丟掉該欄位", () => {
  const base = { event: "Stop", sessionId: "s", message: "" };
  assert.equal(parseHookEvent({ ...base, stopReason: "length" })?.stopReason, "length");
  assert.equal(parseHookEvent({ ...base, stopReason: "tool_use" })?.message, "");
  for (const stopReason of ["", "Length", "a b", "x".repeat(33), "len\n", 3, null]) {
    const parsed = parseHookEvent({ ...base, stopReason });
    assert.ok(parsed, String(stopReason));
    assert.equal("stopReason" in parsed, false, String(stopReason));
  }
  assert.equal("stopReason" in parseHookEvent(base)!, false);
});

test("ISSUE-242: 空訊息加 stopReason 經 socket 進到 store，team 回合查得到", async () => {
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const path = join(mkdtempSync("/tmp/hs-"), "h.sock");
  const store = new HookEventStore();
  const close = await startHookServer(store, path);
  try {
    await sendHookEvent({ event: "Stop", sessionId: "pi-s", paneId: "p1", message: "", stopReason: "length" }, path);
    for (let i = 0; i < 50 && !store.stopSince("pi-s", 0); i++) await new Promise((r) => setTimeout(r, 10));
    const hookFinal = createTurnHookFinal(undefined, store);
    const agent = { pane_id: "p1", terminal_id: "t", workspace_id: "w", tab_id: "t1", agent: "pi", agent_status: "idle" as const };
    assert.equal(hookFinal(agent, 0), "");
    assert.equal(hookFinal.stopReason!(agent, 0), "length");
    assert.equal(hookFinal.stopReason!({ ...agent, agent_session: { kind: "path", value: "pi-s" } }, 0), "length");
    // 同一 pane、但另一個 session 的事件不算。
    assert.equal(hookFinal.stopReason!({ ...agent, agent_session: { kind: "path", value: "other" } }, 0), undefined);
    assert.equal(hookFinal.stopReason!(agent, Date.now() + 1000), undefined);
    assert.equal(createTurnHookFinal({ pi: "parser" }, store).stopReason!(agent, 0), undefined);
  } finally {
    close();
  }
});

test("ISSUE-242: 只有種類完全是 pi 才預期停止原因（PR #451 review F7）", async () => {
  const { createTurnHookFinal } = await import("../src/turn-hook-final.js");
  const hookFinal = createTurnHookFinal(undefined, new HookEventStore());
  const agent = { pane_id: "p1", terminal_id: "t", workspace_id: "w", tab_id: "t1", agent: "pi", agent_status: "idle" as const };
  assert.equal(hookFinal.expectsStopReason!(agent), true);
  assert.equal(hookFinal.expectsStopReason!({ ...agent, agent: "PI" }), true);
  for (const name of ["pipeline", "copilot", "api", "claude", "codex", "agy"])
    assert.equal(hookFinal.expectsStopReason!({ ...agent, agent: name }), false, name);
  assert.equal(createTurnHookFinal({ pi: "parser" }, new HookEventStore()).expectsStopReason!(agent), false);
});
