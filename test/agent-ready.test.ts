import { prepareCardWorktree } from "../src/card-worktree-flow.js";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { doneAsReady, waitUntilReady } from "../src/agent-ready.js";
import type { ReadyDeps } from "../src/agent-ready.js";
import type { AgentStartPort } from "../src/agent-start.js";
import type { AgentRecord } from "../src/types.js";
import { agyReady } from "./helpers/agy-screen.js";

const pane = { paneId: "w5:p9", terminalId: "term_new" };
const update =
  "Update available · 0.166.0 → 0.167.0\n1. Update now\n2. Skip\n3. Skip until next version";
function agent(kind = "codex", status = "blocked"): AgentRecord {
  return {
    pane_id: pane.paneId,
    terminal_id: pane.terminalId,
    workspace_id: "w5",
    tab_id: "t1",
    agent: kind,
    agent_status: status,
  };
}
// 自動跳過會 console.log；測試輸出不要混進 node:test 子行程的 stdout。
function quiet(t: TestContext) {
  return t.mock.method(console, "log", () => {});
}
function fixture(screens: unknown[], statuses = [agent("codex", "idle")]) {
  const calls: {
    method: string;
    params?: Record<string, unknown>;
    options?: unknown;
  }[] = [];
  const port: AgentStartPort = {
    request: async (method, params, options) => {
      calls.push({ method, params, options });
      if (method === "agent.read") {
        const screen = screens.length > 1 ? screens.shift() : screens[0];
        if (screen instanceof Error) throw screen;
        return screen;
      }
      if (method === "pane.send_keys") return {};
      throw new Error(`unexpected ${method}`);
    },
    listAgentsWithWorkspaceNames: async () =>
      calls.some((c) => c.method === "agent.read") &&
      !calls.some((c) => c.method === "pane.send_keys")
        ? [agent()]
        : statuses,
  };
  return {
    deps: {
      panePort: port,
      readyPollMs: 1,
      readyTimeoutMs: 1000,
      skipConfirmMs: 30,
      skipConfirmPollMs: 1,
    },
    calls,
  };
}

test("known update is skipped once and then readiness succeeds", async (t) => {
  const log = quiet(t);
  const { deps, calls } = fixture([
    { read: { text: update } },
    { read: { text: "Ready" } },
  ]);
  const result = await waitUntilReady(deps, pane, agent());
  assert.equal(result.ok, true);
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [["已自動跳過 codex 的更新提示（pane w5:p9、按鍵 2）"]],
  );
  assert.deepEqual(
    calls.filter((c) => c.method === "pane.send_keys"),
    [
      {
        method: "pane.send_keys",
        params: { pane_id: pane.paneId, keys: ["2"] },
        options: { retries: 0 },
      },
    ],
  );
  assert.equal(calls.filter((c) => c.method === "agent.read").length, 2);
});

// ISSUE-181：2026-11-20 實機畫面。跳過選單後 codex 會在頂端顯示「✨ Update available!」橫幅，不能被當成選單還在。
const bannerAfterSkip = [
  "╭─────────────────────────────────────────────────╮",
  "│ ✨ Update available! 0.170.0 -> 0.171.0         │",
  "│ Run brew upgrade --cask codex to update.        │",
  "│                                                 │",
  "│ See full release notes:                         │",
  "│ https://github.com/openai/codex/releases/latest │",
  "╰─────────────────────────────────────────────────╯",
  "  >_ OpenAI Codex (v0.170.0)",
  "› Ask Codex to do anything",
].join("\n");

test("the update banner shown after the skip does not count as the menu still being there", async (t) => {
  quiet(t);
  const { deps } = fixture([
    { read: { text: update } },
    { read: { text: bannerAfterSkip } },
  ]);
  const result = await waitUntilReady(deps, pane, agent());
  assert.equal(result.ok, true);
});

// ISSUE-184：選單已被跳過、畫面已不是選單，但 Herdr 的 agent_status 還停在 blocked 一小段時間（實測約 0.25 秒，
// 而 Worker 池的輪詢間隔是 300 ms）。這段落後不能被當成「又卡在啟動提示」。
test("a status that lags at blocked right after a successful skip is polled again instead of failing", async (t) => {
  quiet(t);
  const { deps, calls } = fixture([
    { read: { text: update } },
    { read: { text: bannerAfterSkip } },
  ]);
  let polls = 0;
  deps.panePort.listAgentsWithWorkspaceNames = async () => [
    agent("codex", ++polls <= 2 ? "blocked" : "idle"),
  ];
  const result = await waitUntilReady(deps, pane, agent("codex", "blocked"));
  assert.equal(result.ok, true);
  assert.equal(calls.filter((c) => c.method === "pane.send_keys").length, 1);
});

test("a status that stays blocked well after the skip still fails as blocked", async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["Date"] });
  const { deps, calls } = fixture([
    { read: { text: update } },
    { read: { text: bannerAfterSkip } },
  ]);
  deps.panePort.listAgentsWithWorkspaceNames = async () => {
    t.mock.timers.tick(6_000);
    return [agent("codex", "blocked")];
  };
  const result = await waitUntilReady(deps, pane, agent("codex", "blocked"));
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, blockedReason);
  assert.equal(calls.filter((c) => c.method === "pane.send_keys").length, 1);
});

// ISSUE-184：2026-11-20 實測，多個 codex 同時啟動時，送鍵後「立即重讀」仍可能讀到舊選單（重畫要幾百毫秒），
// 單一次重讀會把已經成功跳過的 Agent 判成還卡在選單。送鍵後要在確認窗口內持續重讀。
function confirmClock(deps: ReadyDeps) {
  let elapsed = 0;
  const polls: number[] = [];
  const request = deps.panePort.request;
  const calls: [string, number][] = [];
  deps.panePort.request = (method, params, options) => {
    calls.push([method, elapsed]);
    return request(method, params, options);
  };
  deps.skipConfirmPollMs = 10;
  deps.now = () => elapsed;
  deps.sleep = async (ms) => {
    polls.push(ms);
    elapsed += ms;
  };
  return { calls, polls };
}

test("a stale menu on the first re-reads after the skip key is polled until the screen changes", async (t) => {
  quiet(t);
  // Keep the separate startup readiness deadline stable as well.
  t.mock.timers.enable({ apis: ["Date"] });
  const { deps } = fixture([
    { read: { text: update } },
    { read: { text: update } },
    { read: { text: update } },
    { read: { text: bannerAfterSkip } },
  ]);
  const { calls, polls } = confirmClock(deps);
  const result = await waitUntilReady(deps, pane, agent("codex", "blocked"));
  assert.equal(result.ok, true);
  assert.deepEqual(polls, [10, 10]);
  assert.deepEqual(calls, [
    ["agent.read", 0],
    ["pane.send_keys", 0],
    ["agent.read", 0],
    ["agent.read", 10],
    ["agent.read", 20],
  ]);
});

test("a menu that never goes away within the confirm window still fails and never sends a second key", async (t) => {
  quiet(t);
  const { deps } = fixture([
    { text: update },
    { text: update },
    { text: update },
    { text: update },
    { text: update },
    { text: bannerAfterSkip },
  ]);
  const { calls, polls } = confirmClock(deps);
  const result = await waitUntilReady(deps, pane, agent("codex", "blocked"));
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, blockedReason);
  assert.deepEqual(polls, [10, 10, 10]);
  assert.deepEqual(calls, [
    ["agent.read", 0],
    ["pane.send_keys", 0],
    ["agent.read", 0],
    ["agent.read", 10],
    ["agent.read", 20],
    ["agent.read", 30],
  ]);
});

const blockedReason =
  "reviewer 卡在啟動提示（blocked）。常見原因：Agent 自己的更新提示或新資料夾的信任提示；bridge 不會替人確認，請先在要用的種類上處理一次";

test("persistent update fails blocked and never sends again for that pane", async (t) => {
  quiet(t);
  const { deps, calls } = fixture([{ text: update }]);
  assert.deepEqual(await waitUntilReady(deps, pane, agent()), {
    ok: false,
    reason: blockedReason,
    updateSkip: { kind: "codex", paneId: pane.paneId, key: "2" },
  });
  assert.deepEqual(await waitUntilReady(deps, pane, agent()), {
    ok: false,
    reason: blockedReason,
  });
  assert.equal(calls.filter((c) => c.method === "pane.send_keys").length, 1);
  // 送鍵後會在確認窗口內重讀畫面（ISSUE-184），選單一直在就讀到窗口結束；第二次等待不會再讀。
  assert.ok(calls.filter((c) => c.method === "agent.read").length >= 2);
  assert.ok(
    calls.every((c) => ["agent.read", "pane.send_keys"].includes(c.method)),
  );
});

const guardedScreens: [string, string][] = [
  ["agy", "Do you trust the contents of this project?"],
  ["claude", "Yes, I trust this folder"],
  ["codex", "Permission required: approve or allow this command"],
  ["codex", "Unknown startup menu"],
  ["codex", update + "\nDo you trust the contents of this project?"],
  ["codex", update + "\nI trust this folder"],
  ["codex", update + "\nPermission required"],
  ["codex", update + "\nApprove this action"],
  ["codex", update + "\nAllow this action"],
  ["codex", update + "\nLogin required"],
  ["codex", update + "\nYes, proceed (y)\nNo (esc)"],
  ["claude", update],
  ["codex", "Update available\n2. Skip"],
];
for (const [index, [kind, screen]] of guardedScreens.entries()) {
  test(`guarded or unknown screen #${index} (${kind}) sends no keys`, async (t) => {
    quiet(t);
    const { deps, calls } = fixture([{ read: { text: screen } }]);
    assert.deepEqual(await waitUntilReady(deps, pane, agent(kind)), {
      ok: false,
      reason: blockedReason,
    });
    assert.deepEqual(
      calls.map((c) => c.method),
      ["agent.read"],
    );
  });
}

const badReads: unknown[] = [
  new Error("read failed"),
  {},
  { read: { text: 123 } },
];
for (const [index, screen] of badReads.entries()) {
  test(`failed or invalid screen read #${index} keeps original blocked behavior`, async (t) => {
    quiet(t);
    const { deps, calls } = fixture([screen]);
    const outcome = await waitUntilReady(deps, pane, agent());
    assert.equal(outcome.ok, false);
    assert.equal(!outcome.ok && outcome.reason, blockedReason);
    assert.deepEqual(
      calls.map((c) => c.method),
      ["agent.read"],
    );
  });
}

test("update encountered during startup polling is skipped too", async (t) => {
  quiet(t);
  const { deps, calls } = fixture([{ text: update }, { text: "Ready" }]);
  let polls = 0;
  deps.panePort.listAgentsWithWorkspaceNames = async () => [
    agent("codex", ++polls <= 2 ? "blocked" : "idle"),
  ];
  assert.equal(
    (await waitUntilReady(deps, pane, agent("codex", "working"))).ok,
    true,
  );
  assert.equal(calls.filter((c) => c.method === "pane.send_keys").length, 1);
});

test("idle returns without reading or sending input", async () => {
  const { deps, calls } = fixture([]);
  assert.equal(
    (await waitUntilReady(deps, pane, agent("codex", "idle"))).ok,
    true,
  );
  assert.deepEqual(calls, []);
});

test("uncertain key delivery and failed post-send read are never retried", async (t) => {
  quiet(t);
  for (const failSend of [true, false]) {
    const { deps, calls } = fixture([
      { text: update },
      new Error("post-send read failed"),
    ]);
    const request = deps.panePort.request;
    deps.panePort.request = async (...args) => {
      const result = await request(...args);
      if (failSend && args[0] === "pane.send_keys")
        throw new Error("delivery unknown");
      return result;
    };
    const outcome = await waitUntilReady(deps, pane, agent());
    assert.equal(outcome.ok, false);
    assert.equal(!outcome.ok && outcome.reason, blockedReason);
    await waitUntilReady(deps, pane, agent());
    assert.equal(calls.filter((c) => c.method === "pane.send_keys").length, 1);
  }
});

test("a skipped update prompt is returned so callers can record it", async (t) => {
  quiet(t);
  const { deps } = fixture([{ text: update }, { text: "ready" }]);
  const result = await waitUntilReady(deps, pane, agent());
  assert.equal(result.ok, true);
  assert.deepEqual(result.updateSkip, {
    kind: "codex",
    paneId: pane.paneId,
    key: "2",
  });
});

// Lead 啟動後可能先 working、再直接變 done（REQ-20261109-codex-lead-agy，review F4）。
test("the plain wait never treats done as ready, but the done-as-ready adapter does after a working → done transition", async () => {
  const { deps } = fixture([{}], [agent("codex", "done")]);
  const plain = await waitUntilReady(deps, pane, agent("codex", "working"));
  assert.equal(plain.ok, false);
  const adapted = await waitUntilReady(
    { ...deps, panePort: doneAsReady(deps.panePort) },
    pane,
    agent("codex", "working"),
  );
  assert.equal(adapted.ok, true);
});

test("the done-as-ready adapter is one object per port, so the once-per-pane update guard keeps working", () => {
  const { deps } = fixture([{}]);
  assert.equal(doneAsReady(deps.panePort), doneAsReady(deps.panePort));
});

test("the role label replaces reviewer in the failure messages, and the default stays reviewer", async () => {
  const { deps } = fixture([{}], [agent("codex", "working")]);
  const lead = await waitUntilReady(
    { ...deps, role: "Lead" },
    pane,
    agent("codex", "working"),
  );
  assert.equal(lead.ok, false);
  assert.match(!lead.ok ? lead.reason : "", /^Lead 在 /);
  const reviewer = await waitUntilReady(deps, pane, agent("codex", "working"));
  assert.match(!reviewer.ok ? reviewer.reason : "", /^reviewer 在 /);
});

test("concurrent waits send the skip key once", async (t) => {
  quiet(t);
  const { deps, calls } = fixture([{ text: update }, { text: update }, { text: "Ready" }]);
  const results = await Promise.all([waitUntilReady(deps, pane, agent()), waitUntilReady(deps, pane, agent())]);
  assert.equal(calls.filter((c) => c.method === "pane.send_keys").length, 1);
  assert.equal(results.filter((r) => r.updateSkip).length, 1);
});

const agyShell = "<user>@<host> demo-project % agy";
const agySigningIn = [
  agyShell,
  "Antigravity CLI",
  "Signing in as <account>",
].join("\n");
test("ISSUE-253 等到 agy 畫出輸入框才送第一個 prompt", async () => {
  const idle = agent("agy", "idle");
  const screens = [agyShell, agySigningIn, agyReady];
  let elapsed = 0;
  let sends = 0;
  const port: AgentStartPort = {
    listAgentsWithWorkspaceNames: async () => [idle],
    request: async (method, params) => {
      if (method === "agent.prompt") {
        sends++;
        assert.equal(elapsed, 20);
        return {};
      }
      assert.equal(method, "agent.read");
      assert.equal(params?.source, "visible");
      assert.equal(sends, 0);
      return { read: { text: screens.shift() } };
    },
  };
  const result = await waitUntilReady(
    {
      panePort: port,
      now: () => elapsed,
      sleep: async (ms) => {
        elapsed += ms;
      },
      readyPollMs: 10,
      readyTimeoutMs: 100,
    },
    pane,
    idle,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(screens, []);
  if (result.ok)
    await port.request("agent.prompt", { target: result.agent.pane_id });
  assert.equal(sends, 1);
});

for (const screen of [agySigningIn, new Error("agent.read 失敗")]) {
  test(`ISSUE-253 agy 無法確認輸入框時在期限內結束（${typeof screen}）`, async () => {
    const idle = agent("agy", "idle");
    let elapsed = 0;
    const reads: number[] = [];
    const result = await waitUntilReady(
      {
        panePort: {
          listAgentsWithWorkspaceNames: async () => [idle],
          request: async (method) => {
            assert.equal(method, "agent.read");
            reads.push(elapsed);
            if (screen instanceof Error) throw screen;
            return { text: screen };
          },
        },
        role: "Lead",
        now: () => elapsed,
        sleep: async (ms) => {
          elapsed += ms;
        },
        readyPollMs: 400,
        readyTimeoutMs: 1000,
      },
      pane,
      idle,
    );
    assert.deepEqual(reads, [0, 400, 800]);
    assert.equal(elapsed, 1000);
    assert.deepEqual(result, {
      ok: false,
      reason: "Lead 在 1 秒內沒有就緒（狀態 idle）",
    });
  });
}

for (const status of ["idle", "done"]) {
  for (const drawsInput of [true, false]) {
    test(`ISSUE-253 worktree Lead 為 ${status} 時依 agy 畫面決定是否可派送（${drawsInput}）`, async () => {
      const agy = agent("agy", status);
      let elapsed = 0;
      const panePort = doneAsReady({
        request: async (method, params) => {
          assert.equal(method, "agent.read");
          assert.equal(params?.source, "visible");
          return { text: drawsInput && elapsed >= 10 ? agyReady : agySigningIn };
        },
        listAgentsWithWorkspaceNames: async () => [agy],
      });
      const result = await prepareCardWorktree(
        {
          port: {
            async request<T>(method: string) {
              if (method === "ping") return { version: "0.9.1" } as T;
              if (method === "worktree.create")
                return {
                  type: "worktree_created",
                  workspace: { workspace_id: agy.workspace_id },
                  worktree: { path: "/tmp/demo-worktree", branch: "card/demo" },
                  root_pane: { pane_id: pane.paneId },
                } as T;
              throw new Error(`unexpected ${method}`);
            },
          },
          lead: { ...agy, cwd: "/tmp/demo-repo" },
          repoRoot: async (directory) => directory,
          headSha: async () => undefined,
          startAgent: async () => agy,
          awaitReady: async (initial) => {
            const ready = await waitUntilReady(
              {
                panePort,
                role: "Lead",
                now: () => elapsed,
                sleep: async (ms) => {
                  elapsed += ms;
                },
                readyPollMs: 10,
                readyTimeoutMs: 30,
              },
              pane,
              initial,
            );
            return ready.ok ? ready.agent : undefined;
          },
          worktrees: { active: () => undefined, record: () => {} },
          authorize: () => {},
          switchRoute: () => {},
          now: () => "2026-12-11T00:00:00Z",
        },
        "REQ-20000101-demo",
      );
      assert.equal(result.agentReady, drawsInput);
      assert.equal(elapsed, drawsInput ? 10 : 30);
    });
  }
}

test("ISSUE-288: blank Agent never becomes ready, even with idle status", async () => {
  for (const expectedKind of [undefined, "codex"]) {
    for (const kind of ["", " \t "]) {
      const { deps, calls } = fixture([]);
      deps.readyTimeoutMs = 0;
      const result = await waitUntilReady(
        { ...deps, expectedKind },
        pane,
        agent(kind, "idle"),
      );
      assert.deepEqual(result, {
        ok: false,
        reason: "reviewer 的 Agent 未啟動或已結束（pane 只有 shell）",
      });
      assert.deepEqual(
        calls.map(({ method }) => method),
        ["agent.read", "pane.read"],
      );
    }
  }
});

test("ISSUE-288: a detected Agent returning to shell fails on the first empty poll", async () => {
  const { deps } = fixture([]);
  let polls = 0;
  deps.panePort.listAgentsWithWorkspaceNames = async () => [
    ++polls === 1 ? agent("codex", "working") : agent("", "idle"),
  ];
  const result = await waitUntilReady(
    { ...deps, readyTimeoutMs: 30_000 },
    pane,
    agent("", "unknown"),
  );
  assert.equal(polls, 2);
  assert.deepEqual(result, {
    ok: false,
    reason: "reviewer 的 Agent 未啟動或已結束（pane 只有 shell）",
  });
});

test("ISSUE-288: startup diagnostics fall back to pane.read and redact before capping the tail", async (t) => {
  for (const unavailable of [
    new Error("agent.read unavailable"),
    { text: " " },
  ]) {
    const { deps } = fixture([]);
    deps.readyTimeoutMs = 0;
    const request = t.mock.method(
      deps.panePort,
      "request",
      async (method: string) => {
        if (method === "agent.read") {
          if (unavailable instanceof Error) throw unavailable;
          return unavailable;
        }
        return {
          read: {
            text: `omitted\n second \n\n\x1b[31mprovider rejected\x1b[0m\npassword=synthetic-fixture\nfourth\n${"x".repeat(450)}`,
          },
        };
      },
    );
    const result = await waitUntilReady(deps, pane, agent("", "idle"));
    assert.deepEqual(
      request.mock.calls.map((call) => call.arguments),
      [
        [
          "agent.read",
          { target: pane.paneId, source: "recent_unwrapped", lines: 20 },
          { timeoutMs: 3000, retries: 0 },
        ],
        [
          "pane.read",
          { pane_id: pane.paneId, source: "recent_unwrapped", lines: 20 },
          { timeoutMs: 3000, retries: 0 },
        ],
      ],
    );
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("expected a startup failure");
    const tail = result.reason.split("：")[1]!;
    assert.equal(tail.length, 400);
    assert.equal(tail.endsWith("…"), true);
    assert.deepEqual(tail.split("\n").slice(0, -1), [
      "second",
      "provider rejected",
      "password=[redacted]",
      "fourth",
    ]);
    assert.doesNotMatch(tail, /\x1b|synthetic-fixture|omitted/);
  }
});
