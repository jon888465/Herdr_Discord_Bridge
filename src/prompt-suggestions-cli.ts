#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEDGER_MAX_FILE_BYTES } from "./card.js";
import { ensureCardsDirectory } from "./card-directory.js";
import { CardPullRequestStore } from "./card-prs.js";
import { CardStore } from "./card-store.js";
import { stateDirectory } from "./config.js";
import { HerdrClient } from "./herdr.js";
import {
  buildSuggestions,
  extractAgentNextSteps,
  type AgentPaneSnapshot,
  type BoundTarget,
  type SuggestionItem,
  type SuggestionSnapshot,
  updateBoundTarget,
  verifyInjection,
} from "./prompt-suggestions.js";
import {
  normalizeHerdrPane,
  openPromptSuggestionsPane,
  parseOpenPlacementArgs,
  type PromptSuggestionsPlacement,
  type RawHerdrPane,
} from "./prompt-suggestions-open.js";
import {
  DISABLE_MOUSE,
  ENABLE_MOUSE,
  ENTER_ALT_SCREEN,
  hitTestSuggestion,
  LEAVE_ALT_SCREEN,
  parseTuiInputChunk,
  renderSidebar,
  type SuggestionHitBox,
} from "./prompt-suggestions-tui.js";

export interface SelectionExecutionDeps {
  item: SuggestionItem;
  snapshot: SuggestionSnapshot;
  boundSnapshot: BoundTarget | undefined;
  selfPaneId?: string;
  fetchPanes: () => Promise<AgentPaneSnapshot[]>;
  readAnsi: (paneId: string) => Promise<string>;
  sendText: (paneId: string, text: string) => Promise<void>;
  focusPane: (paneId: string) => Promise<void>;
  now?: () => number;
}

export interface SelectionExecutionResult {
  panes?: AgentPaneSnapshot[];
  feedback: { kind: "ok" | "error"; text: string; copyText?: string };
}

/**
 * 執行單次建議注入：在函式入口即固定 `boundSnapshot`，讀完輸入欄後於送出前再次重查
 * `pane.list`，避免輪詢改寫 `bound` 或狀態在讀寫之間改變而誤貼到別的 pane。
 */
export async function executeSelection(
  deps: SelectionExecutionDeps,
): Promise<SelectionExecutionResult> {
  const now = deps.now ?? Date.now;
  const target = deps.boundSnapshot;
  const firstPanes = await deps.fetchPanes();
  const liveAnsiText = target ? await deps.readAnsi(target.paneId) : "";

  const firstDecision = verifyInjection({
    text: deps.item.text,
    snapshot: deps.snapshot,
    bound: target,
    panes: firstPanes,
    selfPaneId: deps.selfPaneId,
    liveAnsiText,
    nowMs: now(),
  });
  if (!firstDecision.ok) {
    return {
      panes: firstPanes,
      feedback: {
        kind: "error",
        text: firstDecision.reason,
        copyText: firstDecision.copyText,
      },
    };
  }

  // 送出前再重查一次 pane 清單，縮短 read 到 send_text 之間的狀態競態視窗
  const finalPanes = await deps.fetchPanes();
  const finalDecision = verifyInjection({
    text: deps.item.text,
    snapshot: deps.snapshot,
    bound: target,
    panes: finalPanes,
    selfPaneId: deps.selfPaneId,
    liveAnsiText,
    nowMs: now(),
  });
  if (!finalDecision.ok) {
    return {
      panes: finalPanes,
      feedback: {
        kind: "error",
        text: finalDecision.reason,
        copyText: finalDecision.copyText,
      },
    };
  }

  await deps.sendText(finalDecision.target.paneId, finalDecision.text);
  await deps.focusPane(finalDecision.target.paneId).catch(() => undefined);

  return {
    panes: finalPanes,
    feedback: {
      kind: "ok",
      text: `已帶入 ${finalDecision.target.agent}（${finalDecision.target.paneId}），請確認後自行送出`,
    },
  };
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  if (process.argv.includes("--open")) {
    const placement = parseOpenPlacementArgs(process.argv.slice(2));
    openPromptSuggestionsPane({ placement })
      .then((msg) => {
        console.log(msg);
        process.exit(0);
      })
      .catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      });
  } else {
    runPanel();
  }
}

function runPanel(): void {
  const stateDir = stateDirectory();
  const cardsDir = path.join(stateDir, "cards");
  const prsFile = path.join(stateDir, "card-prs.json");
  const mode: PromptSuggestionsPlacement =
    process.env.HERDR_SUGGESTION_MODE === "split" ? "split" : "popup";
  const selfPaneId = process.env.HERDR_PANE_ID || undefined;
  const selfWorkspaceId = process.env.HERDR_WORKSPACE_ID || undefined;
  const initialTarget = process.env.HERDR_SUGGESTION_TARGET_PANE
    ? {
        paneId: process.env.HERDR_SUGGESTION_TARGET_PANE,
        sessionKey: process.env.HERDR_SUGGESTION_TARGET_SESSION || undefined,
      }
    : undefined;

  const client = new HerdrClient();
  let panes: AgentPaneSnapshot[] = [];
  let bound: BoundTarget | undefined;
  let snapshot: SuggestionSnapshot = { loadedAtMs: 0, suggestions: [] };
  let cursor = 0;
  let feedback:
    | { kind: "ok" | "error"; text: string; copyText?: string }
    | undefined;
  let hitBoxes: SuggestionHitBox[] = [];
  let inFlight = false;
  let cleanedUp = false;
  let pendingInput = "";
  let escTimer: ReturnType<typeof setTimeout> | undefined;
  let reloading = false;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (escTimer) clearTimeout(escTimer);
    process.stdout.write(`${DISABLE_MOUSE}${LEAVE_ALT_SCREEN}`);
  };

  const render = () => {
    const liveTarget = bound
      ? panes.find((pane) => pane.paneId === bound!.paneId)
      : undefined;
    const out = renderSidebar(
      {
        bound,
        liveTarget,
        snapshot,
        cursor,
        mode,
        feedback,
        nowMs: Date.now(),
      },
      process.stdout.columns || 48,
      process.stdout.rows || 18,
    );
    hitBoxes = out.hitBoxes;
    process.stdout.write(out.text);
  };

  const reloadData = async () => {
    if (reloading) return;
    reloading = true;
    const targetSnapshot = bound;
    try {
      let agentItems: SuggestionItem[] = [];
      if (targetSnapshot) {
        const recentRes = await client
          .request<{ text?: string; read?: { text?: string } }>(
            "pane.read",
            {
              pane_id: targetSnapshot.paneId,
              source: "recent_unwrapped",
              format: "text",
              strip_ansi: true,
              lines: 80,
            },
            { retries: 0 },
          )
          .catch(() => undefined);
        const recentText = recentRes?.read?.text ?? recentRes?.text ?? "";
        if (recentText) {
          agentItems = extractAgentNextSteps(targetSnapshot.agent, recentText, 3);
        }
      }

      if (agentItems.length > 0) {
        snapshot = {
          loadedAtMs: Date.now(),
          suggestions: agentItems,
          source: "agent_reply",
        };
        if (cursor >= agentItems.length) cursor = Math.max(0, agentItems.length - 1);
        return;
      }

      const check = ensureCardsDirectory(cardsDir, { create: false });
      if (!check.ok) {
        snapshot = {
          loadedAtMs: 0,
          suggestions: [],
          source: "cards",
          loadError: check.error,
        };
        return;
      }
      const cards = new CardStore(cardsDir, { maxFileBytes: LEDGER_MAX_FILE_BYTES }).list().cards;
      const pullRequests = new CardPullRequestStore(prsFile).list();
      const suggestions = buildSuggestions({
        cards,
        pullRequests,
        targetCwd: targetSnapshot?.cwd,
        maxItems: 3,
      });
      snapshot = {
        loadedAtMs: Date.now(),
        suggestions,
        source: "cards",
      };
      if (cursor >= suggestions.length) cursor = Math.max(0, suggestions.length - 1);
    } catch (error) {
      snapshot = {
        loadedAtMs: 0,
        suggestions: [],
        loadError: error instanceof Error ? error.message : "讀取失敗",
      };
    } finally {
      reloading = false;
      render();
    }
  };

  const fetchPanes = async (): Promise<AgentPaneSnapshot[]> => {
    const res = await client.request<{ panes?: RawHerdrPane[] }>("pane.list", {});
    const list: AgentPaneSnapshot[] = [];
    for (const raw of res.panes ?? []) {
      const norm = normalizeHerdrPane(raw);
      if (norm) list.push(norm);
    }
    return list;
  };

  const refreshPanes = async () => {
    try {
      panes = await fetchPanes();
      const prevPaneId = bound?.paneId;
      const prevCwd = bound?.cwd;
      bound = updateBoundTarget(
        bound,
        panes,
        selfPaneId,
        selfWorkspaceId,
        initialTarget,
      );
      if (bound?.paneId !== prevPaneId || bound?.cwd !== prevCwd) {
        void reloadData();
      }
      render();
    } catch {
      // 保留最後已知清單，注入前仍會強制重查
    }
  };

  const closePanel = async (returnFocus: boolean) => {
    clearInterval(paneTimer);
    clearInterval(dataTimer);
    if (returnFocus && bound) {
      await client
        .request("pane.focus", { pane_id: bound.paneId }, { retries: 0 })
        .catch(() => undefined);
    }
    cleanup();
    process.exit(0);
  };

  const triggerSelection = async (index: number) => {
    if (inFlight) return;
    const item = snapshot.suggestions[index];
    if (!item) return;
    inFlight = true;
    const boundSnapshot = bound;
    try {
      cursor = index;
      const result = await executeSelection({
        item,
        snapshot,
        boundSnapshot,
        selfPaneId,
        fetchPanes,
        readAnsi: async (paneId) => {
          const readRes = await client.request<{ text?: string; read?: { text?: string } }>(
            "pane.read",
            {
              pane_id: paneId,
              source: "visible",
              format: "ansi",
              strip_ansi: false,
              lines: 20,
            },
            { retries: 0 },
          );
          return readRes.read?.text ?? readRes.text ?? "";
        },
        sendText: (paneId, text) =>
          client.request("pane.send_text", { pane_id: paneId, text }, { retries: 0 }).then(() => undefined),
        focusPane: (paneId) =>
          client.request("pane.focus", { pane_id: paneId }, { retries: 0 }).then(() => undefined),
      });
      if (result.panes) panes = result.panes;
      feedback = result.feedback;
      if (result.feedback.kind === "ok" && mode === "popup") {
        await closePanel(false);
        return;
      }
      render();
    } catch (error) {
      feedback = {
        kind: "error",
        text: `寫入前檢查失敗：${error instanceof Error ? error.message : String(error)}`,
        copyText: item.text,
      };
      render();
    } finally {
      inFlight = false;
    }
  };

  process.stdout.write(`${ENTER_ALT_SCREEN}${ENABLE_MOUSE}`);
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
  process.stdout.on("resize", render);

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.setEncoding("utf8");

  void refreshPanes().then(() => reloadData());

  const paneTimer = setInterval(() => {
    void refreshPanes();
  }, 350);
  const dataTimer = setInterval(() => {
    void reloadData();
  }, 3000);

  process.stdin.on("data", (chunk: string) => {
    if (escTimer) {
      clearTimeout(escTimer);
      escTimer = undefined;
    }
    const parsed = parseTuiInputChunk(chunk, pendingInput);
    pendingInput = parsed.rest;
    if (pendingInput === "\x1b" && mode === "popup") {
      escTimer = setTimeout(() => {
        if (pendingInput === "\x1b") {
          pendingInput = "";
          void closePanel(true);
        }
      }, 40);
    }
    for (const ev of parsed.events) {
      if (ev.type === "quit") {
        void closePanel(mode === "popup");
        return;
      }
      if (ev.type === "move") {
        const count = snapshot.suggestions.length;
        if (count > 0) {
          cursor = Math.max(0, Math.min(count - 1, cursor + ev.delta));
          render();
        }
        continue;
      }
      if (ev.type === "refresh") {
        feedback = undefined;
        void reloadData();
        void refreshPanes();
        continue;
      }
      if (ev.type === "clear_feedback") {
        feedback = undefined;
        render();
        continue;
      }
      if (ev.type === "select_index") {
        void triggerSelection(ev.index);
        continue;
      }
      if (ev.type === "activate") {
        void triggerSelection(cursor);
        continue;
      }
      if (ev.type === "click") {
        const idx = hitTestSuggestion(hitBoxes, ev.row);
        if (idx >= 0) void triggerSelection(idx);
      }
    }
  });
}
