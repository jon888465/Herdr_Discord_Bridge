import assert from "node:assert/strict";
import test from "node:test";
import {
  hitTestSuggestion,
  parseTuiInput,
  parseTuiInputChunk,
  renderSidebar,
} from "../src/prompt-suggestions-tui.js";
import type { BoundTarget, SuggestionSnapshot } from "../src/prompt-suggestions.js";

test("parseTuiInput parses SGR mouse clicks and keyboard controls", () => {
  assert.deepEqual(parseTuiInput("\x1b[<0;12;6M\x1b[<0;12;6m"), [
    { type: "click", row: 6, col: 12 },
  ]);
  assert.deepEqual(parseTuiInput("1j\r"), [
    { type: "select_index", index: 0 },
    { type: "move", delta: 1 },
    { type: "activate" },
  ]);
  assert.deepEqual(parseTuiInput("\x1b[A\x1b[Bqr"), [
    { type: "move", delta: -1 },
    { type: "move", delta: 1 },
    { type: "quit" },
    { type: "refresh" },
  ]);

  // Ctrl+Up、Home、F5、SS3 F1 等未知控制序列不得誤觸發 1/2/3/q/r
  assert.deepEqual(parseTuiInput("\x1b[1;5A\x1b[1~\x1b[15~\x1bOP"), []);

  // 被分段送達的 SGR、X10 滑鼠序列與 SS3 序列必須完整緩衝，不能把後半段字元當成按鍵
  const part1 = parseTuiInputChunk("\x1b[<0;1");
  assert.deepEqual(part1.events, []);
  assert.equal(part1.rest, "\x1b[<0;1");
  const part2 = parseTuiInputChunk("2;3M", part1.rest);
  assert.deepEqual(part2.events, [{ type: "click", row: 3, col: 12 }]);
  assert.equal(part2.rest, "");

  const x10Part1 = parseTuiInputChunk("\x1b[M !");
  assert.deepEqual(x10Part1.events, []);
  const x10Part2 = parseTuiInputChunk("#", x10Part1.rest);
  assert.deepEqual(x10Part2.events, [{ type: "click", row: 3, col: 1 }]);
  assert.equal(x10Part2.rest, "");

  const ss3Part1 = parseTuiInputChunk("\x1bO");
  assert.deepEqual(ss3Part1.events, []);
  const ss3Part2 = parseTuiInputChunk("P1", ss3Part1.rest);
  assert.deepEqual(ss3Part2.events, [{ type: "select_index", index: 0 }]);
  assert.equal(ss3Part2.rest, "");
});

test("renderSidebar computes exact hitBoxes for wrapped suggestions and shows copyText on refusal", () => {
  const bound: BoundTarget = {
    paneId: "w5D:p1",
    workspaceId: "w5D",
    terminalId: "term-1",
    agent: "claude",
    sessionKey: "herdr:claude:12345678-abcd",
  };
  const snapshot: SuggestionSnapshot = {
    loadedAtMs: 10_000,
    suggestions: [
      {
        id: "s1",
        label: "CI",
        text: "檢查 REQ-20261214-alpha 的 PR #101 CI 失敗原因並提出修正計畫",
      },
      {
        id: "s2",
        label: "Review",
        text: "檢視 REQ-20261214-beta 的 review 意見",
      },
    ],
  };

  const rendered = renderSidebar(
    {
      bound,
      liveTarget: {
        paneId: "w5D:p1",
        workspaceId: "w5D",
        terminalId: "term-1",
        agent: "claude",
        agentStatus: "working",
        sessionKey: bound.sessionKey,
        focused: false,
      },
      snapshot,
      cursor: 0,
      feedback: {
        kind: "error",
        text: "目標 claude（w5D:p1）正在執行中，已保留可複製文字",
        copyText: "檢查 REQ-20261214-alpha 的 PR #101 CI 失敗原因並提出修正計畫",
      },
      nowMs: 11_000,
    },
    32,
    24,
  );

  assert.equal(rendered.hitBoxes.length, 2);
  const first = rendered.hitBoxes[0]!;
  const second = rendered.hitBoxes[1]!;
  assert.ok(first.endRow >= first.startRow);
  assert.equal(second.startRow, first.endRow + 1);
  assert.equal(hitTestSuggestion(rendered.hitBoxes, first.startRow), 0);
  assert.equal(hitTestSuggestion(rendered.hitBoxes, first.endRow), 0);
  assert.equal(hitTestSuggestion(rendered.hitBoxes, second.startRow), 1);
  assert.equal(hitTestSuggestion(rendered.hitBoxes, 1), -1);
  assert.match(rendered.text, /可複製文字：/);
  assert.match(rendered.text.replace(/\n/g, ""), /正在執行中/);
});

test("renderSidebar hides stale suggestions and clears hitBoxes", () => {
  const rendered = renderSidebar(
    {
      snapshot: {
        loadedAtMs: 1_000,
        suggestions: [{ id: "old", label: "old", text: "不該出現的舊建議" }],
        source: "agent_reply",
      },
      cursor: 0,
      mode: "popup",
      nowMs: 100_000,
    },
    44,
    20,
  );

  assert.equal(rendered.hitBoxes.length, 0);
  assert.doesNotMatch(rendered.text, /不該出現的舊建議/);
  assert.match(rendered.text, /來源：agent 回覆/);
  assert.match(rendered.text, /Esc\/q 關閉/);
  assert.match(rendered.text, /過期/);
});
