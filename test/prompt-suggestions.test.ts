import assert from "node:assert/strict";
import test from "node:test";
import type { Card } from "../src/card.js";
import type { CardPullRequest } from "../src/card-prs.js";
import type { StoredCard } from "../src/card-store.js";
import {
  buildSuggestions,
  checkSnapshotFreshness,
  extractAgentNextSteps,
  inspectAgentInputBox,
  isSafeSingleLineSuggestion,
  PROMPT_SUGGESTIONS_LABEL,
  sanitizeSuggestionText,
  sessionKeyFromRef,
  SUGGESTION_STALE_MS,
  updateBoundTarget,
  verifyInjection,
  type AgentPaneSnapshot,
  type BoundTarget,
  type SuggestionSnapshot,
} from "../src/prompt-suggestions.js";

function makeCard(
  id: string,
  status: Card["status"],
  extra: Partial<Card> = {},
): StoredCard {
  return {
    file: `/tmp/cards/${id}.md`,
    hash: "abc",
    card: {
      id,
      type: "requirement",
      status,
      title: `Title ${id}`,
      version: 1,
      created: "2026-12-14",
      updated: "2026-12-14",
      body: "",
      ...extra,
    },
  };
}

function makePr(
  cardId: string,
  number: number,
  state: CardPullRequest["state"] = "OPEN",
): CardPullRequest {
  return {
    cardId,
    repo: "owner/repo-a",
    number,
    url: `https://github.com/owner/repo-a/pull/${number}`,
    headSha: "0".repeat(40),
    openedAt: "2026-12-14T00:00:00Z",
    state,
  };
}

function makeClaudeEmptyAnsi(): string {
  return [
    "\r",
    "──────────────────────────────────────────────────────────────────────\r",
    "❯\u00a0\x1b[0m\x1b[2m開卡查 team-discuss 的閒置等待\x1b[0m\r",
    "──────────────────────────────────────────────────────────────────────\r",
    "  ctx:20% 5h:20% 7d:22%",
  ].join("\n");
}

function makeCodexEmptyAnsi(): string {
  return [
    " \r",
    "\x1b[0m\x1b[38;2;128;128;128m──────────────────────────────────────────────────────────────────────\x1b[0m\r",
    "\x1b[0m\x1b[1m› \x1b[0m\x1b[2mAsk Codex to do anything\x1b[0m\r",
    "\x1b[0m\x1b[38;2;128;128;128m──────────────────────────────────────────────────────────────────────\x1b[0m\r",
    "  GPT-6.2-Sol low · 5h 99% left",
  ].join("\n");
}

test("buildSuggestions prioritizes CI failure, review changes, stopped cards, and target cwd", () => {
  const cards: StoredCard[] = [
    makeCard("REQ-20261214-draft", "draft", { project: "local:other" }),
    makeCard("REQ-20261214-stopped", "in_progress", {
      project: "local:Herdr_Discord_Bridge",
      body: "## 流程紀錄\n\n- 2026-12-14T01:00:00Z | failed | 失敗：test | ev:e1",
    }),
    makeCard("REQ-20261214-review", "in_progress", {
      project: "local:Herdr_Discord_Bridge",
      body: "## 流程紀錄\n\n- 2026-12-14T01:00:00Z | review_verdict | review: changes_requested | ev:e2",
    }),
    makeCard("REQ-20261214-cifail", "in_progress", {
      project: "local:Herdr_Discord_Bridge",
      body: "## 流程紀錄\n\n- 2026-12-14T01:00:00Z | ci_result | CI failure | ev:e3",
    }),
  ];
  const prs = [
    makePr("REQ-20261214-cifail", 501, "OPEN"),
    makePr("REQ-20261214-review", 502, "OPEN"),
  ];

  const items = buildSuggestions({
    cards,
    pullRequests: prs,
    targetCwd: "/tmp/work/Herdr_Discord_Bridge",
    maxItems: 3,
  });

  assert.equal(items.length, 3);
  assert.equal(items[0]!.sourceCardId, "REQ-20261214-cifail");
  assert.match(items[0]!.text, /PR #501 CI 失敗/);
  assert.equal(items[1]!.sourceCardId, "REQ-20261214-review");
  assert.match(items[1]!.text, /review 意見/);
  assert.equal(items[2]!.sourceCardId, "REQ-20261214-stopped");
  assert.match(items[2]!.text, /停住的原因/);
  for (const item of items) {
    assert.equal(isSafeSingleLineSuggestion(item.text), true);
  }
});

test("buildSuggestions returns fallback suggestion when no active cards or PRs exist", () => {
  const items = buildSuggestions({
    cards: [makeCard("REQ-20261214-done", "done")],
    pullRequests: [makePr("REQ-20261214-done", 10, "MERGED")],
  });
  assert.equal(items.length, 1);
  assert.equal(isSafeSingleLineSuggestion(items[0]!.text), true);
});

test("sanitizeSuggestionText and isSafeSingleLineSuggestion strip and reject control characters", () => {
  const dirty = "檢查\nPR\r#1\t\x1b[31m失敗\x1b[0m\u202e原因\x07";
  const cleaned = sanitizeSuggestionText(dirty);
  assert.equal(cleaned, "檢查 PR #1 失敗 原因");
  assert.equal(isSafeSingleLineSuggestion(cleaned), true);

  assert.equal(isSafeSingleLineSuggestion("line1\nline2"), false);
  assert.equal(isSafeSingleLineSuggestion("line1\rline2"), false);
  assert.equal(isSafeSingleLineSuggestion("bad\x00char"), false);
  assert.equal(isSafeSingleLineSuggestion("bidi\u202etest"), false);
  assert.equal(isSafeSingleLineSuggestion("sep\u2028line"), false);
  assert.equal(isSafeSingleLineSuggestion("zw\u200bspace"), false);
  assert.equal(isSafeSingleLineSuggestion("\x1b[31mred\x1b[0m"), false);
});

test("checkSnapshotFreshness rejects expired and errored snapshots", () => {
  const snap: SuggestionSnapshot = {
    loadedAtMs: 1_000,
    suggestions: [{ id: "1", label: "a", text: "檢查進度" }],
  };
  assert.equal(checkSnapshotFreshness(snap, 1_000 + SUGGESTION_STALE_MS).fresh, true);
  assert.equal(checkSnapshotFreshness(snap, 1_000 + SUGGESTION_STALE_MS + 1).fresh, false);
  assert.equal(
    checkSnapshotFreshness({ ...snap, loadError: "io" }, 1_500).fresh,
    false,
  );
});

test("updateBoundTarget tracks last focused agent pane across two panes and ignores sidebar focus", () => {
  const claudePane: AgentPaneSnapshot = {
    paneId: "w5D:p1",
    workspaceId: "w5D",
    terminalId: "term-c",
    agent: "claude",
    agentStatus: "idle",
    sessionKey: "herdr:claude:sess-c",
    focused: true,
    cwd: "/tmp/repo",
  };
  const codexPane: AgentPaneSnapshot = {
    paneId: "w5D:pC",
    workspaceId: "w5D",
    terminalId: "term-x",
    agent: "codex",
    agentStatus: "idle",
    sessionKey: "herdr:codex:sess-x",
    focused: false,
    cwd: "/tmp/repo",
  };
  const sidebarPane: AgentPaneSnapshot = {
    paneId: "w5D:pS",
    workspaceId: "w5D",
    terminalId: "term-s",
    focused: false,
    label: PROMPT_SUGGESTIONS_LABEL,
  };

  let bound = updateBoundTarget(undefined, [claudePane, codexPane, sidebarPane], "w5D:pS", "w5D");
  assert.equal(bound?.paneId, "w5D:p1");
  assert.equal(bound?.sessionKey, "herdr:claude:sess-c");

  // 點擊側欄讓側欄取得焦點，綁定目標仍保留原本的 Claude pane
  bound = updateBoundTarget(
    bound,
    [
      { ...claudePane, focused: false },
      codexPane,
      { ...sidebarPane, focused: true },
    ],
    "w5D:pS",
    "w5D",
  );
  assert.equal(bound?.paneId, "w5D:p1");

  // 切換焦點到第二個 Codex pane，目標跟著更新
  bound = updateBoundTarget(
    bound,
    [
      { ...claudePane, focused: false },
      { ...codexPane, focused: true },
      sidebarPane,
    ],
    "w5D:pS",
    "w5D",
  );
  assert.equal(bound?.paneId, "w5D:pC");
  assert.equal(bound?.agent, "codex");
  assert.equal(bound?.sessionKey, "herdr:codex:sess-x");

  // 切換到尚未登記 sessionKey 的 agent 或普通 shell pane，清空舊綁定以免誤寫
  const clearedNoSession = updateBoundTarget(
    bound,
    [{ ...codexPane, focused: false }, { ...claudePane, sessionKey: undefined, focused: true }],
    "w5D:pS",
    "w5D",
  );
  assert.equal(clearedNoSession, undefined);

  const clearedShell = updateBoundTarget(
    bound,
    [{ paneId: "w5D:p9", workspaceId: "w5D", terminalId: "term-sh", focused: true }],
    "w5D:pS",
    "w5D",
  );
  assert.equal(clearedShell, undefined);

  // initialTarget 在無聚焦時可綁定，多 workspace 同聚焦時優先同 workspace
  const fromInit = updateBoundTarget(
    undefined,
    [{ ...claudePane, focused: false }],
    "w5D:pS",
    "w5D",
    { paneId: "w5D:p1", sessionKey: "herdr:claude:sess-c" },
  );
  assert.equal(fromInit?.paneId, "w5D:p1");

  const multiWs = updateBoundTarget(
    undefined,
    [
      { ...claudePane, workspaceId: "w2", paneId: "w2:p1", focused: true },
      { ...codexPane, workspaceId: "w5D", focused: true },
    ],
    "w5D:pS",
    "w5D",
  );
  assert.equal(multiWs?.paneId, "w5D:pC");
});

test("inspectAgentInputBox distinguishes empty placeholder, focused cursor, drafts, and dialogs", () => {
  assert.equal(inspectAgentInputBox("claude", makeClaudeEmptyAnsi()).state, "empty");
  assert.equal(inspectAgentInputBox("codex", makeCodexEmptyAnsi()).state, "empty");

  // 聚焦時反白游標落在灰字 placeholder 第一個字元
  const focusedPlaceholder = [
    "──────────────────────────────────────────────────────────────────────",
    "❯ \x1b[7m開\x1b[0m\x1b[2m卡查進度\x1b[0m",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.equal(inspectAgentInputBox("claude", focusedPlaceholder).state, "empty");

  const claudeDraft = [
    "──────────────────────────────────────────────────────────────────────",
    "❯ 已輸入的草稿",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.equal(inspectAgentInputBox("claude", claudeDraft).state, "draft");

  const codexDraft = [
    "──────────────────────────────────────────────────────────────────────",
    "\x1b[1m› \x1b[0mdraft text",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.equal(inspectAgentInputBox("codex", codexDraft).state, "draft");

  const dialog = [
    "──────────────────────────────────────────────────────────────────────",
    "❯ ",
    "──────────────────────────────────────────────────────────────────────",
    "Do you trust the contents of this project?",
  ].join("\n");
  assert.equal(inspectAgentInputBox("claude", dialog).state, "unverifiable");

  assert.equal(inspectAgentInputBox("claude", "no borders at all").state, "unverifiable");
  assert.equal(inspectAgentInputBox("agy", makeClaudeEmptyAnsi()).state, "unverifiable");

  const multiLineDraft = [
    "──────────────────────────────────────────────────────────────────────",
    "❯ ",
    "第二行草稿",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.equal(inspectAgentInputBox("claude", multiLineDraft).state, "draft");

  const multiLineBlank = [
    "──────────────────────────────────────────────────────────────────────",
    "❯ ",
    "   ",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.equal(inspectAgentInputBox("claude", multiLineBlank).state, "unverifiable");

  const oversizedBox = [
    "──────────────────────────────────────────────────────────────────────",
    ...Array.from({ length: 12 }, (_, idx) => (idx === 0 ? "❯ " : `line ${idx}`)),
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.equal(inspectAgentInputBox("claude", oversizedBox).state, "unverifiable");
});

test("verifyInjection enforces pane, session, busy/blocked, draft, freshness, and single-line gates", () => {
  const bound: BoundTarget = {
    paneId: "w5D:p1",
    workspaceId: "w5D",
    terminalId: "term-c",
    agent: "claude",
    sessionKey: sessionKeyFromRef({
      source: "herdr:claude",
      kind: "id",
      value: "sess-1",
    })!,
  };
  const livePane: AgentPaneSnapshot = {
    paneId: "w5D:p1",
    workspaceId: "w5D",
    terminalId: "term-c",
    agent: "claude",
    agentStatus: "idle",
    sessionKey: bound.sessionKey,
    focused: false,
  };
  const freshSnap: SuggestionSnapshot = {
    loadedAtMs: 10_000,
    suggestions: [{ id: "1", label: "ok", text: "查看卡點" }],
  };

  const pass = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [livePane],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(pass.ok, true);

  // 忙碌狀態
  const busy = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [{ ...livePane, agentStatus: "working" }],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(busy.ok, false);
  if (!busy.ok) {
    assert.match(busy.reason, /執行中/);
    assert.equal(busy.copyText, "查看卡點");
  }

  // session 改變
  const changedSession = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [{ ...livePane, sessionKey: "herdr:claude:sess-2" }],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(changedSession.ok, false);
  if (!changedSession.ok) assert.match(changedSession.reason, /session 已改變/);

  // 目標消失
  const missing = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.reason, /已消失/);

  // 資料過期
  const stale = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [livePane],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 10_000 + SUGGESTION_STALE_MS + 100,
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.match(stale.reason, /過期/);

  // 含換行
  const multiline = verifyInjection({
    text: "第一行\n第二行",
    snapshot: freshSnap,
    bound,
    panes: [livePane],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(multiline.ok, false);

  // blocked、unknown、terminalId 改變、目標為側欄
  const blocked = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [{ ...livePane, agentStatus: "blocked" }],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.match(blocked.reason, /阻擋/);

  const unknownStatus = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [{ ...livePane, agentStatus: "unknown" }],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(unknownStatus.ok, false);
  if (!unknownStatus.ok) assert.match(unknownStatus.reason, /狀態不明/);

  const changedTerm = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound,
    panes: [{ ...livePane, terminalId: "term-new" }],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(changedTerm.ok, false);

  const targetSidebar = verifyInjection({
    text: "查看卡點",
    snapshot: freshSnap,
    bound: { ...bound, paneId: "w5D:pS" },
    panes: [{ ...livePane, paneId: "w5D:pS" }],
    selfPaneId: "w5D:pS",
    liveAnsiText: makeClaudeEmptyAnsi(),
    nowMs: 12_000,
  });
  assert.equal(targetSidebar.ok, false);
});

test("extractAgentNextSteps extracts inline, bullet, and numbered next steps from latest reply only", () => {
  const codexReply = [
    "› 上一輪請求",
    "",
    "• 32,768、並行 1 重測仍然 OOM。下一步建議維持 LM Studio 現有設定，用較短的輸入逐步加長，量出這台機器能穩定處理的輸入範圍。",
    "──────────────────────────────────────────────────────────────────────",
    "› Ask Codex to do anything",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  const codexItems = extractAgentNextSteps("codex", codexReply, 3);
  assert.equal(codexItems.length, 1);
  assert.equal(
    codexItems[0]!.text,
    "維持 LM Studio 現有設定，用較短的輸入逐步加長，量出這台機器能穩定處理的輸入範圍",
  );

  // 有新的 prompt 但之後只有錯誤訊息時，不可沿用更早之前回合的建議
  const staleAfterNewPrompt = [
    "• 下一步建議：舊回合的建議",
    "› 新的請求",
    "■ You’ve hit your usage limit. Upgrade to Pro",
    "──────────────────────────────────────────────────────────────────────",
    "› Ask Codex to do anything",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.deepEqual(extractAgentNextSteps("codex", staleAfterNewPrompt, 3), []);

  // Claude 灰字 placeholder 不得被誤讀為建議
  const claudeOnlyGhost = [
    "› 幫我看一下",
    "",
    "已檢查完成，沒有其他問題。",
    "──────────────────────────────────────────────────────────────────────",
    "❯\u00a0開卡查 team-discuss 的閒置等待",
    "──────────────────────────────────────────────────────────────────────",
  ].join("\n");
  assert.deepEqual(extractAgentNextSteps("claude", claudeOnlyGhost, 3), []);

  // 標題 + 多條編號選項，同時清理控制字元
  const bulletReply = [
    "❯ 給我下一步",
    "",
    "### Next steps",
    "1. 先跑 typecheck 與 lint\x1b[31m確認\x1b[0m",
    "2. 檢查 PR #501 CI 日誌",
    "3. 補齊單元測試",
    "4. 第四條超過上限",
  ].join("\n");
  const listItems = extractAgentNextSteps("claude", bulletReply, 3);
  assert.deepEqual(
    listItems.map((item) => item.text),
    ["先跑 typecheck 與 lint確認", "檢查 PR #501 CI 日誌", "補齊單元測試"],
  );

  // 粗體標題「**下一步建議：**」後接條列不得產生只有 ** 的項目
  const boldHeadingReply = [
    "❯ 下一步？",
    "",
    "**下一步建議：**",
    "- 檢查單元測試",
    "- 跑一次實機驗證",
  ].join("\n");
  assert.deepEqual(
    extractAgentNextSteps("claude", boldHeadingReply, 3).map((item) => item.text),
    ["檢查單元測試", "跑一次實機驗證"],
  );
});
