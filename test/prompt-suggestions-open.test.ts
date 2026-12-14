import assert from "node:assert/strict";
import test from "node:test";
import {
  openPromptSuggestionsPane,
  parseOpenPlacementArgs,
  type HerdrRpc,
} from "../src/prompt-suggestions-open.js";
import { executeSelection } from "../src/prompt-suggestions-cli.js";
import {
  PROMPT_SUGGESTIONS_LABEL,
  type AgentPaneSnapshot,
  type BoundTarget,
} from "../src/prompt-suggestions.js";

test("openPromptSuggestionsPane defaults to popup placement with target env and no resize", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const fakeRpc: HerdrRpc = async <T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> => {
    calls.push({ method, params });
    if (method === "pane.list") {
      return {
        panes: [
          {
            pane_id: "w5D:pS",
            workspace_id: "w5D",
            terminal_id: "term-s",
            label: PROMPT_SUGGESTIONS_LABEL,
            focused: false,
          },
          {
            pane_id: "w5D:pC",
            workspace_id: "w5D",
            terminal_id: "term-x",
            agent: "codex",
            agent_status: "idle",
            agent_session: {
              agent: "codex",
              kind: "id",
              source: "herdr:codex",
              value: "sess-1",
            },
            focused: true,
          },
        ],
      } as T;
    }
    if (method === "plugin.pane.open") {
      return { plugin_pane: { pane: { pane_id: "w5D:p9" } } } as T;
    }
    return { type: "ok" } as T;
  };

  assert.equal(parseOpenPlacementArgs([]), "popup");
  assert.equal(parseOpenPlacementArgs(["--split"]), "split");
  assert.equal(parseOpenPlacementArgs(["--placement", "split"]), "split");

  const msg = await openPromptSuggestionsPane({ rpc: fakeRpc, env: {} });
  assert.match(msg, /w5D:pC/);
  assert.match(msg, /popup/);
  assert.match(msg, /w5D:p9/);

  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], { method: "pane.close", params: { pane_id: "w5D:pS" } });
  assert.deepEqual(calls[2], {
    method: "plugin.pane.open",
    params: {
      plugin_id: "herdr-discord-bridge",
      entrypoint: "prompt-suggestions",
      placement: "popup",
      width: "65%",
      height: "45%",
      focus: true,
      env: {
        HERDR_SUGGESTION_MODE: "popup",
        HERDR_SUGGESTION_TARGET_PANE: "w5D:pC",
        HERDR_SUGGESTION_TARGET_SESSION: "herdr:codex:id:sess-1",
      },
    },
  });
});

test("openPromptSuggestionsPane supports split placement with right resize", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const fakeRpc: HerdrRpc = async <T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> => {
    calls.push({ method, params });
    if (method === "pane.list") {
      return {
        panes: [
          {
            pane_id: "w5D:p1",
            workspace_id: "w5D",
            terminal_id: "term-c",
            agent: "claude",
            agent_status: "idle",
            agent_session: {
              agent: "claude",
              kind: "id",
              source: "herdr:claude",
              value: "sess-c",
            },
            focused: true,
          },
        ],
      } as T;
    }
    if (method === "plugin.pane.open") {
      return { plugin_pane: { pane: { pane_id: "w5D:p9" } } } as T;
    }
    return { type: "ok" } as T;
  };

  const msg = await openPromptSuggestionsPane({
    rpc: fakeRpc,
    env: {},
    placement: "split",
  });
  assert.match(msg, /右側/);
  assert.deepEqual(calls[1], {
    method: "plugin.pane.open",
    params: {
      plugin_id: "herdr-discord-bridge",
      entrypoint: "prompt-suggestions",
      placement: "split",
      direction: "right",
      workspace_id: "w5D",
      target_pane_id: "w5D:p1",
      focus: false,
      env: {
        HERDR_SUGGESTION_MODE: "split",
        HERDR_SUGGESTION_TARGET_PANE: "w5D:p1",
        HERDR_SUGGESTION_TARGET_SESSION: "herdr:claude:id:sess-c",
      },
    },
  });
  assert.deepEqual(calls[2], {
    method: "pane.resize",
    params: { pane_id: "w5D:p9", direction: "right", amount: 0.25 },
  });
});

test("openPromptSuggestionsPane refuses to bind to sidebar and scopes envPane to workspace", async () => {
  const fakeRpc: HerdrRpc = async <T = unknown>(method: string): Promise<T> => {
    if (method === "pane.list") {
      return {
        panes: [
          {
            pane_id: "w2:p1",
            workspace_id: "w2",
            terminal_id: "term-w2",
            agent: "claude",
            agent_status: "idle",
            agent_session: {
              agent: "claude",
              kind: "id",
              source: "herdr:claude",
              value: "sess-w2",
            },
            focused: false,
          },
          {
            pane_id: "w5D:pS",
            workspace_id: "w5D",
            terminal_id: "term-s",
            label: PROMPT_SUGGESTIONS_LABEL,
            focused: true,
          },
        ],
      } as T;
    }
    return { type: "ok" } as T;
  };

  await assert.rejects(
    () => openPromptSuggestionsPane({ rpc: fakeRpc, env: { HERDR_PANE_ID: "w2:p1" } }),
    /找不到可用的目標 pane/,
  );
});

test("executeSelection freezes bound target before async read and re-verifies before sendText", async () => {
  const claudeEmpty = [
    "──────────────────────────────────────────────────────────────────────",
    "❯\u00a0\x1b[0m\x1b[2mplaceholder\x1b[0m",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  const bound: BoundTarget = {
    paneId: "w5D:p1",
    workspaceId: "w5D",
    terminalId: "term-c",
    agent: "claude",
    sessionKey: "herdr:claude:id:s1",
  };
  const paneA: AgentPaneSnapshot = {
    paneId: "w5D:p1",
    workspaceId: "w5D",
    terminalId: "term-c",
    agent: "claude",
    agentStatus: "idle",
    sessionKey: "herdr:claude:id:s1",
    focused: true,
  };
  const paneB: AgentPaneSnapshot = {
    paneId: "w5D:pC",
    workspaceId: "w5D",
    terminalId: "term-x",
    agent: "codex",
    agentStatus: "idle",
    sessionKey: "herdr:codex:id:s2",
    focused: true,
  };

  let fetchCount = 0;
  const sent: Array<{ paneId: string; text: string }> = [];
  const res = await executeSelection({
    item: { id: "1", label: "ok", text: "查看卡點" },
    snapshot: { loadedAtMs: 1_000, suggestions: [{ id: "1", label: "ok", text: "查看卡點" }] },
    boundSnapshot: bound,
    selfPaneId: "w5D:pS",
    now: () => 1_500,
    fetchPanes: async () => {
      fetchCount += 1;
      if (fetchCount === 1) return [paneA, paneB];
      // 第二次重查時 paneA 已經開始執行中（TOCTOU）
      return [{ ...paneA, agentStatus: "working" }, paneB];
    },
    readAnsi: async (paneId) => {
      assert.equal(paneId, "w5D:p1");
      return claudeEmpty;
    },
    sendText: async (paneId, text) => {
      sent.push({ paneId, text });
    },
    focusPane: async () => undefined,
  });

  assert.equal(sent.length, 0);
  assert.equal(res.feedback.kind, "error");
  assert.match(res.feedback.text, /正在執行中/);
  assert.equal(res.feedback.copyText, "查看卡點");
});
