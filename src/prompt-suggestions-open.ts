import { HerdrClient } from "./herdr.js";
import {
  isEligibleAgentPane,
  PROMPT_SUGGESTIONS_LABEL,
  sessionKeyOf,
  type AgentPaneSnapshot,
  type AgentSessionRef,
} from "./prompt-suggestions.js";

const PLUGIN_ID = "herdr-discord-bridge";
const ENTRYPOINT = "prompt-suggestions";

export type PromptSuggestionsPlacement = "popup" | "split";

export type HerdrRpc = <T = unknown>(
  method: string,
  params?: Record<string, unknown>,
) => Promise<T>;

export interface RawHerdrPane {
  pane_id?: string;
  workspace_id?: string;
  tab_id?: string;
  terminal_id?: string;
  agent?: string | null;
  agent_status?: string;
  agent_session?: AgentSessionRef | null;
  focused?: boolean;
  label?: string | null;
  cwd?: string | null;
}

export function normalizeHerdrPane(raw: RawHerdrPane): AgentPaneSnapshot | undefined {
  if (typeof raw.pane_id !== "string" || !raw.pane_id) return undefined;
  if (typeof raw.workspace_id !== "string" || !raw.workspace_id) return undefined;
  const sessionKey = sessionKeyOf({ agent_session: raw.agent_session });
  return {
    paneId: raw.pane_id,
    workspaceId: raw.workspace_id,
    ...(typeof raw.tab_id === "string" && raw.tab_id ? { tabId: raw.tab_id } : {}),
    ...(typeof raw.terminal_id === "string" && raw.terminal_id
      ? { terminalId: raw.terminal_id }
      : {}),
    ...(typeof raw.agent === "string" && raw.agent ? { agent: raw.agent } : {}),
    ...(typeof raw.agent_status === "string" && raw.agent_status
      ? { agentStatus: raw.agent_status }
      : {}),
    ...(sessionKey ? { sessionKey } : {}),
    focused: raw.focused === true,
    ...(typeof raw.label === "string" && raw.label ? { label: raw.label } : {}),
    ...(typeof raw.cwd === "string" && raw.cwd ? { cwd: raw.cwd } : {}),
  };
}

export function parseOpenPlacementArgs(argv: readonly string[]): PromptSuggestionsPlacement {
  if (argv.includes("--split")) return "split";
  const idx = argv.indexOf("--placement");
  if (idx >= 0 && argv[idx + 1] === "split") return "split";
  return "popup";
}

function defaultHerdrRpc(): HerdrRpc {
  const client = new HerdrClient();
  return <T = unknown>(method: string, params: Record<string, unknown> = {}) =>
    client.request<T>(method, params);
}

/**
 * 開啟「Prompt suggestions」面板（預設為置中浮動 popup，亦支援 `--placement split` 右側窄欄），
 * 事先鎖定目標 agent pane 與 session，並先關閉同 workspace 既有的建議面板。
 */
export async function openPromptSuggestionsPane(options: {
  rpc?: HerdrRpc;
  env?: NodeJS.ProcessEnv;
  placement?: PromptSuggestionsPlacement;
} = {}): Promise<string> {
  const rpc = options.rpc ?? defaultHerdrRpc();
  const env = options.env ?? process.env;
  const placement: PromptSuggestionsPlacement = options.placement ?? "popup";

  const listRes = await rpc<{ panes?: RawHerdrPane[] }>("pane.list", {});
  const panes = (listRes.panes ?? [])
    .map(normalizeHerdrPane)
    .filter((pane): pane is AgentPaneSnapshot => pane !== undefined);

  const focusedPane = panes.find((pane) => pane.focused);
  const envPane = env.HERDR_PANE_ID
    ? panes.find((pane) => pane.paneId === env.HERDR_PANE_ID)
    : undefined;

  const scopeWorkspaceId = focusedPane?.workspaceId ?? envPane?.workspaceId;
  const candidate =
    focusedPane && focusedPane.label !== PROMPT_SUGGESTIONS_LABEL
      ? focusedPane
      : envPane &&
          envPane.label !== PROMPT_SUGGESTIONS_LABEL &&
          (!scopeWorkspaceId || envPane.workspaceId === scopeWorkspaceId)
        ? envPane
        : panes.find(
            (pane) =>
              isEligibleAgentPane(pane) &&
              (!scopeWorkspaceId || pane.workspaceId === scopeWorkspaceId),
          );

  if (!candidate) {
    throw new Error("找不到可用的目標 pane，請先切到 Claude 或 Codex pane");
  }

  const existingPanels = panes.filter(
    (pane) =>
      pane.workspaceId === candidate.workspaceId &&
      pane.label === PROMPT_SUGGESTIONS_LABEL,
  );
  for (const panel of existingPanels) {
    await rpc("pane.close", { pane_id: panel.paneId }).catch(() => undefined);
  }

  const launchEnv: Record<string, string> = {
    HERDR_SUGGESTION_MODE: placement,
  };
  if (isEligibleAgentPane(candidate)) {
    launchEnv.HERDR_SUGGESTION_TARGET_PANE = candidate.paneId;
    if (candidate.sessionKey) {
      launchEnv.HERDR_SUGGESTION_TARGET_SESSION = candidate.sessionKey;
    }
  }

  if (placement === "popup" && !candidate.focused) {
    await rpc("pane.focus", { pane_id: candidate.paneId }).catch(() => undefined);
  }

  const openParams: Record<string, unknown> =
    placement === "popup"
      ? {
          plugin_id: PLUGIN_ID,
          entrypoint: ENTRYPOINT,
          placement: "popup",
          width: "65%",
          height: "45%",
          focus: true,
          env: launchEnv,
        }
      : {
          plugin_id: PLUGIN_ID,
          entrypoint: ENTRYPOINT,
          placement: "split",
          direction: "right",
          workspace_id: candidate.workspaceId,
          target_pane_id: candidate.paneId,
          focus: false,
          env: launchEnv,
        };

  const openRes = await rpc<{
    pane_id?: string;
    pane?: { pane_id?: string };
    plugin_pane?: { pane?: { pane_id?: string } };
  }>("plugin.pane.open", openParams);

  const newPaneId =
    openRes.plugin_pane?.pane?.pane_id ||
    openRes.pane_id ||
    openRes.pane?.pane_id ||
    undefined;

  if (placement === "split" && newPaneId) {
    await rpc("pane.resize", {
      pane_id: newPaneId,
      direction: "right",
      amount: 0.25,
    }).catch(() => undefined);
  }

  const placeLabel = placement === "popup" ? "popup" : "右側";
  return isEligibleAgentPane(candidate)
    ? `已在 ${candidate.paneId}（${candidate.agent}）開啟${placeLabel}建議面板${newPaneId ? ` ${newPaneId}` : ""}`
    : `已在 ${candidate.paneId} 開啟${placeLabel}建議面板${newPaneId ? ` ${newPaneId}` : ""}`;
}
