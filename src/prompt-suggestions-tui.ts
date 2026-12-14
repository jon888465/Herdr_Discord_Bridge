import { truncateToWidth } from "./card-board.js";
import { wrapText } from "./card-board-detail.js";
import { sanitizeForTerminal } from "./card-board-machines.js";
import {
  checkSnapshotFreshness,
  type AgentPaneSnapshot,
  type BoundTarget,
  type SuggestionSnapshot,
} from "./prompt-suggestions.js";

export const ENTER_ALT_SCREEN = "\x1b[?1049h";
export const LEAVE_ALT_SCREEN = "\x1b[?1049l";
export const ENABLE_MOUSE = "\x1b[?1000h\x1b[?1006h";
export const DISABLE_MOUSE = "\x1b[?1006l\x1b[?1000l";

export type TuiInputEvent =
  | { type: "click"; row: number; col: number }
  | { type: "select_index"; index: number }
  | { type: "move"; delta: -1 | 1 }
  | { type: "activate" }
  | { type: "refresh" }
  | { type: "clear_feedback" }
  | { type: "quit" };

export interface SuggestionHitBox {
  index: number;
  startRow: number;
  endRow: number;
}

export interface SidebarRenderState {
  bound?: BoundTarget;
  liveTarget?: AgentPaneSnapshot;
  snapshot: SuggestionSnapshot;
  cursor: number;
  mode?: "popup" | "split";
  feedback?: { kind: "ok" | "error"; text: string; copyText?: string };
  nowMs: number;
  maxAgeMs?: number;
}

const SGR_MOUSE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;
const CSI_COMPLETE_RE = /^\x1b\[[0-?]*[ -/]*[@-~]/;
const CSI_PARTIAL_RE = /^\x1b\[[0-?]*[ -/]*$/;

/** 解析滑鼠點擊（SGR / X10）與鍵盤操作事件，並緩衝尚未收齊的 ESC 控制序列。 */
export function parseTuiInputChunk(
  chunk: string,
  pending = "",
): { events: TuiInputEvent[]; rest: string } {
  const buf = `${pending}${chunk}`;
  const events: TuiInputEvent[] = [];
  let i = 0;
  while (i < buf.length) {
    if (buf[i] === "\x03" || buf[i] === "q") {
      events.push({ type: "quit" });
      i += 1;
      continue;
    }
    if (buf[i] === "\x1b") {
      const tail = buf.slice(i);
      if (tail.length === 1) {
        return { events, rest: tail };
      }
      if (tail[1] === "[") {
        if (tail.startsWith("\x1b[<")) {
          const m = tail.match(SGR_MOUSE_RE);
          if (m) {
            const button = Number.parseInt(m[1]!, 10);
            const col = Number.parseInt(m[2]!, 10);
            const row = Number.parseInt(m[3]!, 10);
            const kind = m[4]!;
            if (kind === "M") {
              if ((button & 64) === 0 && (button & 3) === 0) {
                events.push({ type: "click", row, col });
              } else if (button === 64) {
                events.push({ type: "move", delta: -1 });
              } else if (button === 65) {
                events.push({ type: "move", delta: 1 });
              }
            }
            i += m[0].length;
            continue;
          }
          if (tail.length < 32 && /^\x1b\[<[\d;]*$/.test(tail)) {
            return { events, rest: tail };
          }
        }
        if (tail.startsWith("\x1b[M")) {
          if (tail.length < 6) {
            return { events, rest: tail };
          }
          const cb = tail.charCodeAt(3) - 32;
          const cx = tail.charCodeAt(4) - 32;
          const cy = tail.charCodeAt(5) - 32;
          if ((cb & 3) === 0 && (cb & 64) === 0 && cx > 0 && cy > 0) {
            events.push({ type: "click", row: cy, col: cx });
          }
          i += 6;
          continue;
        }
        const csi = tail.match(CSI_COMPLETE_RE);
        if (csi) {
          if (csi[0] === "\x1b[A") events.push({ type: "move", delta: -1 });
          else if (csi[0] === "\x1b[B") events.push({ type: "move", delta: 1 });
          i += csi[0].length;
          continue;
        }
        if (tail.length < 32 && CSI_PARTIAL_RE.test(tail)) {
          return { events, rest: tail };
        }
      } else if (tail[1] === "O") {
        if (tail.length < 3) {
          return { events, rest: tail };
        }
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    const ch = buf[i]!;
    if (ch === "k") events.push({ type: "move", delta: -1 });
    else if (ch === "j") events.push({ type: "move", delta: 1 });
    else if (ch === "1" || ch === "2" || ch === "3") {
      events.push({ type: "select_index", index: Number.parseInt(ch, 10) - 1 });
    } else if (ch === "\r" || ch === "\n") {
      events.push({ type: "activate" });
    } else if (ch === "r") {
      events.push({ type: "refresh" });
    } else if (ch === "c") {
      events.push({ type: "clear_feedback" });
    }
    i += 1;
  }
  return { events, rest: "" };
}

/** 解析滑鼠點擊（SGR / X10）與鍵盤操作事件。 */
export function parseTuiInput(chunk: string): TuiInputEvent[] {
  return parseTuiInputChunk(chunk).events;
}

export function hitTestSuggestion(
  hitBoxes: readonly SuggestionHitBox[],
  row: number,
): number {
  for (const box of hitBoxes) {
    if (row >= box.startRow && row <= box.endRow) return box.index;
  }
  return -1;
}

function targetSummaryLine(
  bound: BoundTarget | undefined,
  liveTarget: AgentPaneSnapshot | undefined,
): string {
  if (!bound) return "目標：尚未綁定（請點選 Claude/Codex pane）";
  const shortSession = bound.sessionKey.split(":").pop()?.slice(0, 8) ?? "";
  const status = !liveTarget
    ? "已消失"
    : liveTarget.terminalId !== bound.terminalId ||
        liveTarget.agent !== bound.agent ||
        liveTarget.sessionKey !== bound.sessionKey
      ? "已變更"
      : (liveTarget.agentStatus ?? "unknown");
  return `目標：${bound.agent} ${bound.paneId} [${status}] ${shortSession}`;
}

export function renderSidebar(
  state: SidebarRenderState,
  columns: number,
  rows: number,
): { text: string; hitBoxes: SuggestionHitBox[] } {
  const width = Math.max(20, columns);
  const height = Math.max(10, rows);
  const lines: string[] = [];
  const hitBoxes: SuggestionHitBox[] = [];

  const pushWrapped = (raw: string, prefixFirst = "", prefixNext = "") => {
    const safe = sanitizeForTerminal(raw);
    const bodyWidth = Math.max(8, width - Math.max(prefixFirst.length, prefixNext.length));
    const wrapped = wrapText(safe, bodyWidth);
    if (wrapped.length === 0) {
      lines.push(truncateToWidth(prefixFirst, width));
      return;
    }
    wrapped.forEach((part, idx) => {
      const prefix = idx === 0 ? prefixFirst : prefixNext;
      lines.push(truncateToWidth(`${prefix}${part}`, width));
    });
  };

  const sourceLabel =
    state.snapshot.source === "agent_reply"
      ? "來源：agent 回覆"
      : "來源：卡片／PR 狀態";
  lines.push(`\x1b[1m${truncateToWidth("下一步建議（只填不送）", width)}\x1b[0m`);
  lines.push(truncateToWidth(sanitizeForTerminal(targetSummaryLine(state.bound, state.liveTarget)), width));
  lines.push(truncateToWidth(sourceLabel, width));
  lines.push("─".repeat(Math.min(width, 60)));

  const freshness = checkSnapshotFreshness(
    state.snapshot,
    state.nowMs,
    state.maxAgeMs,
  );
  if (!freshness.fresh) {
    lines.push("");
    pushWrapped(`⚠ ${freshness.reason}`);
    lines.push(truncateToWidth("不沿用舊建議；按 r 重新載入", width));
  } else {
    state.snapshot.suggestions.forEach((item, index) => {
      const startRow = lines.length + 1;
      const selected = index === state.cursor;
      const marker = selected ? ">" : " ";
      const prefixFirst = `${marker}[${index + 1}] `;
      const prefixNext = "     ";
      const safeText = sanitizeForTerminal(item.text);
      const wrapped = wrapText(safeText, Math.max(8, width - prefixNext.length));
      wrapped.forEach((part, lineIdx) => {
        const prefix = lineIdx === 0 ? prefixFirst : prefixNext;
        const formatted = truncateToWidth(`${prefix}${part}`, width);
        lines.push(selected ? `\x1b[7m${formatted}\x1b[0m` : formatted);
      });
      const endRow = lines.length;
      hitBoxes.push({ index, startRow, endRow });
    });
  }

  if (state.feedback) {
    lines.push("─".repeat(Math.min(width, 60)));
    const badge = state.feedback.kind === "ok" ? "✓ " : "✕ ";
    pushWrapped(`${badge}${state.feedback.text}`);
    if (state.feedback.copyText) {
      lines.push(truncateToWidth("可複製文字：", width));
      pushWrapped(state.feedback.copyText, "  ", "  ");
    }
  }

  const footer = truncateToWidth(
    state.mode === "popup"
      ? "點選/1-3 帶入並關閉 · r 重整 · Esc/q 關閉"
      : "點選/1-3 帶入 · r 重整 · q 離開",
    width,
  );
  const bodyLimit = Math.max(1, height - 1);
  const body = lines.slice(0, bodyLimit);
  while (body.length < bodyLimit) body.push("");
  body.push(`\x1b[2m${footer}\x1b[0m`);

  return {
    text: `\x1b[H\x1b[2J${body.join("\n")}`,
    hitBoxes,
  };
}
