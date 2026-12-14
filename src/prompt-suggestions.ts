import path from "node:path";
import type { CardPullRequest } from "./card-prs.js";
import type { StoredCard } from "./card-store.js";
import { logEntriesOf, type LogEntry } from "./card-ledger.js";

export const PROMPT_SUGGESTIONS_LABEL = "Prompt suggestions";
export const SUGGESTION_STALE_MS = 30_000;
export const MAX_SUGGESTION_CHARS = 160;

export interface AgentSessionRef {
  agent?: string;
  kind?: string;
  source?: string;
  value?: string;
}

export interface AgentPaneSnapshot {
  paneId: string;
  workspaceId: string;
  tabId?: string;
  terminalId?: string;
  agent?: string;
  agentStatus?: string;
  sessionKey?: string;
  focused: boolean;
  label?: string;
  cwd?: string;
}

export interface BoundTarget {
  paneId: string;
  workspaceId: string;
  terminalId: string;
  agent: string;
  sessionKey: string;
  cwd?: string;
}

export interface SuggestionItem {
  id: string;
  label: string;
  text: string;
  sourceCardId?: string;
  sourcePrNumber?: number;
}

export interface SuggestionSnapshot {
  loadedAtMs: number;
  suggestions: SuggestionItem[];
  source?: "agent_reply" | "cards";
  loadError?: string;
}

export type InputBoxCheck =
  | { state: "empty" }
  | { state: "draft"; reason: string }
  | { state: "unverifiable"; reason: string };

export type InjectionDecision =
  | { ok: true; target: BoundTarget; text: string }
  | { ok: false; reason: string; copyText: string };

const ANSI_ESCAPE_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const UNSAFE_CHAR_RE = /[\r\n\t\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_CHAR_GLOBAL_RE = /[\r\n\t\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const BORDER_LINE_RE = /^─{10,}$/;
const INTERACTIVE_PROMPT_PATTERNS = [
  /Do you trust the contents/i,
  /Yes,\s*I trust this folder/i,
  /Esc to cancel/i,
  /Press enter to confirm/i,
  /Allow once/i,
  /Allow for this session/i,
];

/** 從 Herdr `agent_session` 物件組出穩定的 session 識別字串。 */
export function sessionKeyFromRef(ref: AgentSessionRef | null | undefined): string | undefined {
  if (!ref) return undefined;
  const source = typeof ref.source === "string" ? ref.source.trim() : "";
  const kind = typeof ref.kind === "string" ? ref.kind.trim() : "";
  const value = typeof ref.value === "string" ? ref.value.trim() : "";
  if (!source || !kind || !value) return undefined;
  return `${source}:${kind}:${value}`;
}

export function sessionKeyOf(pane: {
  sessionKey?: string;
  agent_session?: AgentSessionRef | null;
}): string | undefined {
  if (typeof pane.sessionKey === "string" && pane.sessionKey.trim()) {
    return pane.sessionKey.trim();
  }
  return sessionKeyFromRef(pane.agent_session);
}

/** 判斷 pane 是否為可綁定的既有 agent pane（排除側欄自身）。 */
export function isEligibleAgentPane(
  pane: AgentPaneSnapshot,
  selfPaneId?: string,
): boolean {
  if (selfPaneId && pane.paneId === selfPaneId) return false;
  if (pane.label === PROMPT_SUGGESTIONS_LABEL) return false;
  if (!pane.agent || !pane.agent.trim()) return false;
  if (!pane.terminalId || !pane.terminalId.trim()) return false;
  return true;
}

function toBoundTarget(pane: AgentPaneSnapshot): BoundTarget | undefined {
  if (!pane.terminalId || !pane.agent || !pane.sessionKey) return undefined;
  return {
    paneId: pane.paneId,
    workspaceId: pane.workspaceId,
    terminalId: pane.terminalId,
    agent: pane.agent,
    sessionKey: pane.sessionKey,
    ...(pane.cwd ? { cwd: pane.cwd } : {}),
  };
}

/**
 * 更新最後聚焦的目標 agent pane + session。
 * 當使用者點選側欄（`selfPaneId` 或側欄標題）時保留原本綁定的目標，絕不改綁到側欄自身；
 * 若焦點移到不支援的 pane 或尚未取得 sessionKey 的 agent，清空綁定以免誤寫到舊目標。
 */
export function updateBoundTarget(
  current: BoundTarget | undefined,
  panes: readonly AgentPaneSnapshot[],
  selfPaneId?: string,
  selfWorkspaceId?: string,
  initialTarget?: { paneId?: string; sessionKey?: string },
): BoundTarget | undefined {
  const focused =
    (selfWorkspaceId
      ? panes.find((pane) => pane.focused && pane.workspaceId === selfWorkspaceId)
      : undefined) ?? panes.find((pane) => pane.focused);
  if (focused) {
    if (selfPaneId && focused.paneId === selfPaneId) return current;
    if (focused.label === PROMPT_SUGGESTIONS_LABEL) return current;
    if (isEligibleAgentPane(focused, selfPaneId) && focused.sessionKey) {
      return toBoundTarget(focused) ?? current;
    }
    return undefined;
  }

  if (!current && initialTarget?.paneId) {
    const matched = panes.find(
      (pane) =>
        pane.paneId === initialTarget.paneId &&
        isEligibleAgentPane(pane, selfPaneId) &&
        pane.sessionKey &&
        (!initialTarget.sessionKey || pane.sessionKey === initialTarget.sessionKey),
    );
    if (matched) return toBoundTarget(matched);
  }
  return current;
}

/** 清除 ANSI 與控制字元，壓縮成安全的單行建議文字。 */
export function sanitizeSuggestionText(raw: string): string {
  const withoutAnsi = raw.replace(ANSI_ESCAPE_RE, " ");
  const singleLine = withoutAnsi
    .replace(UNSAFE_CHAR_GLOBAL_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (singleLine.length <= MAX_SUGGESTION_CHARS) return singleLine;
  return singleLine.slice(0, MAX_SUGGESTION_CHARS).trimEnd();
}

export function isSafeSingleLineSuggestion(text: string): boolean {
  if (!text || !text.trim()) return false;
  if (UNSAFE_CHAR_RE.test(text)) return false;
  if (ANSI_ESCAPE_RE.test(text)) {
    ANSI_ESCAPE_RE.lastIndex = 0;
    return false;
  }
  ANSI_ESCAPE_RE.lastIndex = 0;
  return true;
}

export function checkSnapshotFreshness(
  snapshot: SuggestionSnapshot,
  nowMs: number,
  maxAgeMs = SUGGESTION_STALE_MS,
): { fresh: true } | { fresh: false; reason: string } {
  if (snapshot.loadError) {
    return { fresh: false, reason: `建議資料讀取失敗：${snapshot.loadError}` };
  }
  if (nowMs < snapshot.loadedAtMs || nowMs - snapshot.loadedAtMs > maxAgeMs) {
    return { fresh: false, reason: "建議資料已過期，請按 r 重新整理後再試" };
  }
  return { fresh: true };
}

function projectBasenames(card: StoredCard["card"]): string[] {
  const names = new Set<string>();
  const add = (value?: string) => {
    if (!value) return;
    const colon = value.indexOf(":");
    const repo = colon >= 0 ? value.slice(colon + 1) : value;
    if (repo) names.add(repo);
  };
  add(card.project);
  for (const p of card.projects ?? []) add(p);
  return [...names];
}

function matchesTargetCwd(card: StoredCard["card"], targetCwd?: string): boolean {
  if (!targetCwd) return false;
  const base = path.basename(targetCwd);
  if (!base) return false;
  return projectBasenames(card).includes(base);
}

interface ParsedCardSignals {
  lastEvent?: string;
  latestCiConclusion?: string;
  latestReviewVerdict?: string;
  latestStopOrBlock?: string;
}

function parseCardSignals(body: string): ParsedCardSignals {
  const entries: LogEntry[] = logEntriesOf(body);
  let latestCiConclusion: string | undefined;
  let latestReviewVerdict: string | undefined;
  let latestStopOrBlock: string | undefined;
  const lastEvent = entries.length ? entries[entries.length - 1]!.event : undefined;
  for (const entry of entries) {
    if (entry.event === "ci_result") {
      const m = entry.text.match(/\b(success|failure|cancelled|timed_out|neutral|skipped|action_required)\b/);
      if (m) latestCiConclusion = m[1];
    } else if (entry.event === "review_verdict") {
      const m = entry.text.match(/\b(pass|changes_requested|inconclusive)\b/);
      if (m) latestReviewVerdict = m[1];
    } else if (
      entry.event === "failed" ||
      entry.event === "autopick_stopped" ||
      entry.event === "loop_stopped" ||
      entry.event === "blocked"
    ) {
      latestStopOrBlock = entry.event;
    }
  }
  return { lastEvent, latestCiConclusion, latestReviewVerdict, latestStopOrBlock };
}

interface CandidateSuggestion {
  priority: number;
  cwdMatch: number;
  updatedOrder: string;
  item: SuggestionItem;
}

/** 依卡片、PR 與 CI 狀態產生 1–3 條規則式單行建議，不呼叫模型。 */
export function buildSuggestions(input: {
  cards: readonly StoredCard[];
  pullRequests: readonly CardPullRequest[];
  targetCwd?: string;
  maxItems?: number;
}): SuggestionItem[] {
  const maxItems = Math.max(1, Math.min(3, input.maxItems ?? 3));
  const openPrByCard = new Map<string, CardPullRequest>();
  for (const pr of input.pullRequests) {
    if (pr.state === "OPEN") {
      openPrByCard.set(pr.cardId, pr);
    }
  }

  const candidates: CandidateSuggestion[] = [];
  const pushCandidate = (
    priority: number,
    card: StoredCard["card"],
    id: string,
    label: string,
    rawText: string,
    sourcePrNumber?: number,
  ) => {
    const text = sanitizeSuggestionText(rawText);
    if (!isSafeSingleLineSuggestion(text)) return;
    candidates.push({
      priority,
      cwdMatch: matchesTargetCwd(card, input.targetCwd) ? 0 : 1,
      updatedOrder: card.updated,
      item: {
        id,
        label: sanitizeSuggestionText(label),
        text,
        sourceCardId: card.id,
        ...(sourcePrNumber !== undefined ? { sourcePrNumber } : {}),
      },
    });
  };

  for (const { card } of input.cards) {
    const pr = openPrByCard.get(card.id);
    const sig = parseCardSignals(card.body);
    const isStopped =
      sig.lastEvent === "failed" ||
      sig.lastEvent === "autopick_stopped" ||
      sig.lastEvent === "loop_stopped" ||
      sig.lastEvent === "blocked";

    if (pr) {
      if (
        sig.latestCiConclusion === "failure" ||
        sig.latestCiConclusion === "timed_out" ||
        sig.latestCiConclusion === "cancelled" ||
        sig.latestCiConclusion === "action_required"
      ) {
        pushCandidate(
          1,
          card,
          `ci-fail:${card.id}:${pr.number}`,
          `${card.id} PR #${pr.number} CI 失敗`,
          `檢查 ${card.id} 的 PR #${pr.number} CI 失敗原因並提出修正計畫`,
          pr.number,
        );
        continue;
      }
      if (
        sig.latestReviewVerdict === "changes_requested" ||
        sig.latestReviewVerdict === "inconclusive"
      ) {
        pushCandidate(
          2,
          card,
          `review:${card.id}:${pr.number}`,
          `${card.id} review 待修`,
          `檢視 ${card.id} 的 review 意見並整理待修項目`,
          pr.number,
        );
        continue;
      }
      if (sig.latestCiConclusion === "success") {
        pushCandidate(
          4,
          card,
          `pr-green:${card.id}:${pr.number}`,
          `${card.id} PR #${pr.number} CI 通過`,
          `確認 ${card.id} 的 PR #${pr.number} 是否可合併與剩餘驗收項`,
          pr.number,
        );
        continue;
      }
      pushCandidate(
        5,
        card,
        `pr-open:${card.id}:${pr.number}`,
        `${card.id} PR #${pr.number} OPEN`,
        `確認 ${card.id} 的 PR #${pr.number} 目前 CI 與 review 進度`,
        pr.number,
      );
      continue;
    }

    if (card.status === "done" || card.status === "cancelled" || card.status === "archived") {
      continue;
    }

    if (
      sig.latestReviewVerdict === "changes_requested" ||
      sig.latestReviewVerdict === "inconclusive"
    ) {
      pushCandidate(
        2,
        card,
        `review:${card.id}`,
        `${card.id} review 待修`,
        `檢視 ${card.id} 的 review 意見並整理待修項目`,
      );
    } else if (card.status === "blocked" || isStopped) {
      pushCandidate(
        3,
        card,
        `stopped:${card.id}`,
        `${card.id} 已停住`,
        `檢查 ${card.id} 停住的原因並建議下一步處理`,
      );
    } else if (card.status === "in_progress") {
      pushCandidate(
        6,
        card,
        `in-progress:${card.id}`,
        `${card.id} 進行中`,
        `查看 ${card.id} 目前進度與卡點`,
      );
    } else if (card.status === "ready") {
      pushCandidate(
        7,
        card,
        `ready:${card.id}`,
        `${card.id} ready`,
        `確認 ${card.id} 的狀態與執行條件是否就緒`,
      );
    } else if (
      card.status === "draft" ||
      card.status === "discussing" ||
      card.status === "refined"
    ) {
      pushCandidate(
        8,
        card,
        `draft:${card.id}`,
        `${card.id} ${card.status}`,
        `檢視 ${card.id} 需求與驗收條件，確認是否可設為 ready`,
      );
    }
  }

  candidates.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.cwdMatch !== b.cwdMatch) return a.cwdMatch - b.cwdMatch;
    if (a.updatedOrder !== b.updatedOrder) return b.updatedOrder.localeCompare(a.updatedOrder);
    return a.item.id.localeCompare(b.item.id);
  });

  const picked: SuggestionItem[] = [];
  const seenText = new Set<string>();
  for (const c of candidates) {
    if (seenText.has(c.item.text)) continue;
    seenText.add(c.item.text);
    picked.push(c.item);
    if (picked.length >= maxItems) break;
  }

  if (picked.length === 0) {
    picked.push({
      id: "fallback:workspace-status",
      label: "工作區總覽",
      text: "整理目前工作樹、未完成卡片與待驗收項目",
    });
  }
  return picked;
}

const PROMPT_LINE_RE = /^\s*[›❯]\s+\S/;
const CHROME_OR_ERROR_RE =
  /^(?:■\s|✻\s|※\s*recap:|Update available\b|Tip:|ctrl\+|←\s+for agents)/i;
const NEXT_STEP_HEADING_RE =
  /^(?:#{1,4}\s*|\*{1,2})?(?:下一步建議|建議下一步|後續建議|Suggested next steps?|Next steps?)(?:\*{1,2})?(?:[：:]\s*(?:\*{1,2})?\s*(.*))?$/i;
const INLINE_NEXT_STEP_RE = /(?:下一步建議|建議下一步|後續建議)[：:]?\s*(.+)/;
const ACTION_CUE_RE =
  /(?:要不要|你可以|可以選擇|選項|下一步|建議|would you like|options?[：:])/i;
const LIST_ITEM_RE = /^\s*(?:[-*•]|\d+[.)、])\s+(.+)$/;
const TRAILING_CONFIRM_RE =
  /[？?]?\s*(?:要我開嗎|要開嗎|要繼續嗎|需要嗎|可以嗎|要執行嗎)[？?]?$/;

function stripBottomInputChrome(lines: string[]): string[] {
  const tailStart = Math.max(0, lines.length - 20);
  let bottomIdx = -1;
  let topIdx = -1;
  for (let i = lines.length - 1; i >= tailStart; i -= 1) {
    const trimmed = lines[i]!.trim();
    if (BORDER_LINE_RE.test(trimmed)) {
      if (bottomIdx < 0) {
        bottomIdx = i;
      } else {
        const innerCount = bottomIdx - i - 1;
        if (innerCount >= 1 && innerCount <= 10) {
          topIdx = i;
          break;
        }
        bottomIdx = i;
      }
    }
  }
  if (topIdx >= 0) {
    const inner = lines.slice(topIdx + 1, bottomIdx).join("\n");
    if (/[›❯]/.test(inner)) {
      return lines.slice(0, topIdx);
    }
  }
  return lines;
}

function isolateLatestAssistantReply(lines: string[]): string[] {
  let lastPromptIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (PROMPT_LINE_RE.test(lines[i]!)) {
      lastPromptIdx = i;
      break;
    }
  }
  const afterPrompt =
    lastPromptIdx >= 0 ? lines.slice(lastPromptIdx + 1) : lines;

  // 若最後一個使用者輸入是多行折行，跳過緊接在 prompt 底下、尚未出現空白行或回覆符號的連續行
  let start = 0;
  if (lastPromptIdx >= 0) {
    while (start < afterPrompt.length) {
      const line = afterPrompt[start]!;
      const trimmed = line.trim();
      if (!trimmed) {
        start += 1;
        break;
      }
      if (/^[•●◆▸]/.test(trimmed) || CHROME_OR_ERROR_RE.test(trimmed)) {
        break;
      }
      if (/^\s{2}\S/.test(line)) {
        start += 1;
        continue;
      }
      break;
    }
  }

  return afterPrompt
    .slice(start)
    .filter((line) => !CHROME_OR_ERROR_RE.test(line.trim()));
}

function cleanActionText(raw: string): string {
  const withoutConfirm = raw.trim().replace(TRAILING_CONFIRM_RE, "").trim();
  const stripped = withoutConfirm.replace(/[。；;，,]+$/, "").trim();
  return sanitizeSuggestionText(stripped);
}

/**
 * 從目標 agent 最近畫面中擷取「最後一則回覆」的 1–3 條下一步建議（不呼叫模型、
 * 也不讀取 Claude 輸入欄的灰字自動完成提示）。若最後一則回覆沒有可辨識的建議，回傳空陣列。
 */
export function extractAgentNextSteps(
  _agent: string,
  recentUnwrappedText: string,
  maxItems = 3,
): SuggestionItem[] {
  const cap = Math.max(1, Math.min(3, maxItems));
  const normalized = stripAnsi(recentUnwrappedText.replace(/\r\n?/g, "\n"));
  const withoutInput = stripBottomInputChrome(normalized.split("\n"));
  const replyLines = isolateLatestAssistantReply(withoutInput);
  if (replyLines.every((line) => !line.trim())) return [];

  const collected: string[] = [];
  const pushText = (raw: string) => {
    const cleaned = cleanActionText(raw);
    if (!isSafeSingleLineSuggestion(cleaned)) return;
    if (collected.includes(cleaned)) return;
    collected.push(cleaned);
  };

  // 模式 1：獨立標題／開頭「下一步建議：...」或後接條列
  let headingIdx = -1;
  let headingInline = "";
  for (let i = replyLines.length - 1; i >= 0; i -= 1) {
    const trimmed = replyLines[i]!.trim();
    const m = trimmed.match(NEXT_STEP_HEADING_RE);
    if (m) {
      headingIdx = i;
      headingInline = (m[1] ?? "").trim();
      break;
    }
  }

  if (headingIdx >= 0) {
    const cleanHeadingInline = headingInline.replace(/^\*+|\*+$/g, "").trim();
    if (cleanHeadingInline) {
      let combined = cleanHeadingInline;
      for (let j = headingIdx + 1; j < replyLines.length; j += 1) {
        const t = replyLines[j]!.trim();
        if (!t || LIST_ITEM_RE.test(replyLines[j]!)) break;
        combined += t.startsWith("-") ? ` ${t}` : t;
      }
      const firstSentence = combined.split(/[？?]/)[0] ?? combined;
      pushText(firstSentence);
    }
    let currentItem = "";
    for (let j = headingIdx + 1; j < replyLines.length; j += 1) {
      const line = replyLines[j]!;
      const trimmed = line.trim();
      if (!trimmed) {
        if (currentItem) {
          pushText(currentItem);
          currentItem = "";
        }
        if (collected.length >= cap) break;
        continue;
      }
      const listMatch = line.match(LIST_ITEM_RE);
      if (listMatch) {
        if (currentItem) pushText(currentItem);
        currentItem = listMatch[1]!.trim();
      } else if (currentItem) {
        currentItem = `${currentItem} ${trimmed}`;
      }
      if (collected.length >= cap) break;
    }
    if (currentItem && collected.length < cap) pushText(currentItem);
  }

  // 模式 2：段落內嵌「...。下一步建議...」
  if (collected.length === 0) {
    for (let i = replyLines.length - 1; i >= 0; i -= 1) {
      const line = replyLines[i]!.trim();
      const m = line.match(INLINE_NEXT_STEP_RE);
      if (m) {
        let combined = m[1]!.trim();
        for (let j = i + 1; j < replyLines.length; j += 1) {
          const t = replyLines[j]!.trim();
          if (!t || LIST_ITEM_RE.test(replyLines[j]!)) break;
          combined += t;
        }
        const firstSentence = combined.split(/[？?]/)[0] ?? combined;
        pushText(firstSentence);
        break;
      }
    }
  }

  // 模式 3：回覆尾段出現動作提示句後接編號／項目符號選項
  if (collected.length === 0) {
    let cueIdx = -1;
    const scanStart = Math.max(0, replyLines.length - 16);
    for (let i = replyLines.length - 1; i >= scanStart; i -= 1) {
      if (ACTION_CUE_RE.test(replyLines[i]!.trim()) && !LIST_ITEM_RE.test(replyLines[i]!)) {
        cueIdx = i;
        break;
      }
    }
    if (cueIdx >= 0) {
      let currentItem = "";
      for (let j = cueIdx + 1; j < replyLines.length; j += 1) {
        const line = replyLines[j]!;
        const trimmed = line.trim();
        if (!trimmed) {
          if (currentItem) {
            pushText(currentItem);
            currentItem = "";
          }
          continue;
        }
        const listMatch = line.match(LIST_ITEM_RE);
        if (listMatch) {
          if (currentItem) pushText(currentItem);
          currentItem = listMatch[1]!.trim();
        } else if (currentItem) {
          currentItem = `${currentItem} ${trimmed}`;
        }
        if (collected.length >= cap) break;
      }
      if (currentItem && collected.length < cap) pushText(currentItem);
    }
  }

  return collected.slice(0, cap).map((text, idx) => ({
    id: `agent-reply:${idx + 1}`,
    label: `agent 建議 ${idx + 1}`,
    text,
  }));
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

interface StyledChar {
  ch: string;
  dim: boolean;
  inverse: boolean;
}

function parseSgrStyledChars(ansiLine: string): StyledChar[] {
  const out: StyledChar[] = [];
  let dim = false;
  let inverse = false;
  let i = 0;
  while (i < ansiLine.length) {
    if (ansiLine[i] === "\x1b" && ansiLine[i + 1] === "[") {
      const end = ansiLine.indexOf("m", i + 2);
      if (end >= 0 && /^[\d;]*$/.test(ansiLine.slice(i + 2, end))) {
        const codesRaw = ansiLine.slice(i + 2, end);
        const codes = codesRaw === "" ? [0] : codesRaw.split(";").map((n) => Number.parseInt(n, 10));
        for (const code of codes) {
          if (code === 0 || Number.isNaN(code)) {
            dim = false;
            inverse = false;
          } else if (code === 2) {
            dim = true;
          } else if (code === 22) {
            dim = false;
          } else if (code === 7) {
            inverse = true;
          } else if (code === 27) {
            inverse = false;
          }
        }
        i = end + 1;
        continue;
      }
    }
    if (ansiLine[i] === "\x1b") {
      const m = ansiLine.slice(i).match(/^\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)/);
      if (m) {
        i += m[0].length;
        continue;
      }
    }
    out.push({ ch: ansiLine[i]!, dim, inverse });
    i += 1;
  }
  return out;
}

function lineHasNonDimDraft(ansiLine: string, skipPromptGlyph?: string): boolean {
  const chars = parseSgrStyledChars(ansiLine);
  let idx = 0;
  if (skipPromptGlyph) {
    while (idx < chars.length && /\s/.test(chars[idx]!.ch)) idx += 1;
    if (idx < chars.length && chars[idx]!.ch === skipPromptGlyph) idx += 1;
  }
  const rest = chars.slice(idx);
  const visible = rest.filter((item) => !/\s/.test(item.ch));
  if (visible.length === 0) return false;
  // 聚焦時，部分 TUI 會將反白游標畫在灰字 placeholder 的第一個字元上
  const start =
    visible.length >= 2 && visible[0]!.inverse && !visible[0]!.dim && visible[1]!.dim
      ? 1
      : 0;
  for (let k = start; k < visible.length; k += 1) {
    if (!visible[k]!.dim) return true;
  }
  return false;
}

/**
 * 檢查 Claude / Codex 目標 pane 可見畫面中的輸入欄是否確實為空白。
 * 無法辨識框線、提示符或偵測到互動確認畫面時，採取 fail-closed（回傳 `unverifiable`）。
 */
export function inspectAgentInputBox(
  agent: string,
  ansiVisibleText: string,
): InputBoxCheck {
  if (agent !== "claude" && agent !== "codex") {
    return {
      state: "unverifiable",
      reason: `尚未支援檢查 ${agent} 的輸入欄空白狀態，已保留可複製文字`,
    };
  }
  const lines = ansiVisibleText.replace(/\r\n?/g, "\n").split("\n");
  const tailOffset = Math.max(0, lines.length - 20);
  const tailLines = lines.slice(tailOffset);

  let bottomIdx = -1;
  let topIdx = -1;
  for (let i = tailLines.length - 1; i >= 0; i -= 1) {
    const stripped = stripAnsi(tailLines[i]!).trim();
    if (BORDER_LINE_RE.test(stripped)) {
      if (bottomIdx < 0) {
        bottomIdx = i;
      } else {
        const innerCount = bottomIdx - i - 1;
        if (innerCount >= 1 && innerCount <= 10) {
          topIdx = i;
          break;
        }
        bottomIdx = i;
      }
    }
  }

  if (topIdx < 0 || bottomIdx < 0) {
    return {
      state: "unverifiable",
      reason: "找不到輸入框邊界，無法確認輸入欄是否空白",
    };
  }

  const belowText = tailLines
    .slice(bottomIdx + 1)
    .map((line) => stripAnsi(line))
    .join("\n");
  for (const pattern of INTERACTIVE_PROMPT_PATTERNS) {
    if (pattern.test(belowText)) {
      return {
        state: "unverifiable",
        reason: "偵測到互動確認畫面，不注入文字",
      };
    }
  }

  const innerLines = tailLines.slice(topIdx + 1, bottomIdx);
  const expectedGlyph = agent === "claude" ? "❯" : "›";
  const firstStripped = stripAnsi(innerLines[0]!).replace(/^\s+/, "");
  if (
    !firstStripped.startsWith(expectedGlyph) ||
    (firstStripped.length > 1 && !/\s/.test(firstStripped[1]!))
  ) {
    return {
      state: "unverifiable",
      reason: `未偵測到 ${agent} 的輸入提示符，無法確認輸入欄是否空白`,
    };
  }

  if (lineHasNonDimDraft(innerLines[0]!, expectedGlyph)) {
    return {
      state: "draft",
      reason: "目標輸入欄已有既有草稿，已保留可複製文字",
    };
  }

  if (innerLines.length > 1) {
    for (let i = 1; i < innerLines.length; i += 1) {
      if (lineHasNonDimDraft(innerLines[i]!)) {
        return {
          state: "draft",
          reason: "目標輸入欄已有既有草稿，已保留可複製文字",
        };
      }
    }
    return {
      state: "unverifiable",
      reason: "輸入框為多行狀態，無法確認是否空白",
    };
  }

  return { state: "empty" };
}

/**
 * 注入前最終核對閘門：確認建議文字安全、資料未過期、目標 pane/session 仍一致、
 * agent 處於閒置且輸入欄確實為空白。
 */
export function verifyInjection(input: {
  text: string;
  snapshot: SuggestionSnapshot;
  bound: BoundTarget | undefined;
  panes: readonly AgentPaneSnapshot[];
  selfPaneId?: string;
  liveAnsiText: string;
  nowMs: number;
  maxAgeMs?: number;
}): InjectionDecision {
  const copyText = sanitizeSuggestionText(input.text);
  if (!isSafeSingleLineSuggestion(input.text)) {
    return {
      ok: false,
      reason: "建議文字含換行或控制字元，已拒絕注入",
      copyText,
    };
  }

  const freshness = checkSnapshotFreshness(
    input.snapshot,
    input.nowMs,
    input.maxAgeMs,
  );
  if (!freshness.fresh) {
    return {
      ok: false,
      reason: freshness.reason,
      copyText,
    };
  }

  if (!input.bound) {
    return {
      ok: false,
      reason: "尚未綁定目標 agent pane，請先點一下要輸入的 Claude 或 Codex pane",
      copyText,
    };
  }

  if (input.selfPaneId && input.bound.paneId === input.selfPaneId) {
    return {
      ok: false,
      reason: "目標不能是建議側欄本身",
      copyText,
    };
  }

  const live = input.panes.find((pane) => pane.paneId === input.bound!.paneId);
  if (!live) {
    return {
      ok: false,
      reason: `目標 pane ${input.bound.paneId} 已消失`,
      copyText,
    };
  }

  if (live.label === PROMPT_SUGGESTIONS_LABEL) {
    return {
      ok: false,
      reason: "目標 pane 是建議側欄，拒絕寫入",
      copyText,
    };
  }

  if (live.terminalId !== input.bound.terminalId || live.agent !== input.bound.agent) {
    return {
      ok: false,
      reason: `目標 pane ${input.bound.paneId} 的程序或 agent 已改變`,
      copyText,
    };
  }

  if (!live.sessionKey || live.sessionKey !== input.bound.sessionKey) {
    return {
      ok: false,
      reason: `目標 pane ${input.bound.paneId} 的 session 已改變或無法識別`,
      copyText,
    };
  }

  if (live.agentStatus === "working") {
    return {
      ok: false,
      reason: `目標 ${live.agent}（${live.paneId}）正在執行中，已保留可複製文字`,
      copyText,
    };
  }

  if (live.agentStatus === "blocked") {
    return {
      ok: false,
      reason: `目標 ${live.agent}（${live.paneId}）目前被阻擋等待確認，已保留可複製文字`,
      copyText,
    };
  }

  if (live.agentStatus !== "idle" && live.agentStatus !== "done") {
    return {
      ok: false,
      reason: `目標 ${live.agent}（${live.paneId}）狀態不明（${live.agentStatus ?? "unknown"}），已保留可複製文字`,
      copyText,
    };
  }

  const box = inspectAgentInputBox(live.agent, input.liveAnsiText);
  if (box.state !== "empty") {
    return {
      ok: false,
      reason: box.reason,
      copyText,
    };
  }

  return {
    ok: true,
    target: input.bound,
    text: input.text,
  };
}
