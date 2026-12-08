import type { HookEventStore } from "./hook-events.js";
import { hookModeFor, type HookTransportMode } from "./hook-status.js";
import type { TurnHookFinal } from "./team-turn.js";
import type { AgentRecord } from "./types.js";

/** Shared Stop lookup for Team tasks and card review/fix turns. */
export function createTurnHookFinal(
  transport: Partial<Record<string, HookTransportMode>> | undefined,
  events: Pick<HookEventStore, "stopSince" | "stopForPane">,
): TurnHookFinal {
  const session = (agent: AgentRecord) =>
    (agent.agent_session as { kind?: string; value?: string } | undefined)
      ?.value;
  const enabled = (agent: AgentRecord) =>
    hookModeFor(transport, agent.agent) === "auto";
  const hookFinal: TurnHookFinal = (agent, since) => {
    if (!enabled(agent)) return;
    const id = session(agent);
    const event = id
      ? events.stopSince(id, since) ?? events.stopForPane(agent.pane_id, since)
      : events.stopForPane(agent.pane_id, since);
    return event?.message;
  };
  // 只有 pi 擴充會送停止原因；種類要完全相符，名稱含 "pi" 的其他 Agent 不算（PR #451 review F7）。
  hookFinal.expectsStopReason = (agent) =>
    enabled(agent) && agent.agent?.toLowerCase() === "pi";
  // ISSUE-242：停止原因會讓回合失敗，所以已知 session 時只認同一個 session 的事件，不退回 pane 比對。
  hookFinal.stopReason = (agent, since) => {
    if (!enabled(agent)) return;
    const id = session(agent);
    return (
      id
        ? events.stopSince(id, since)
        : events.stopForPane(agent.pane_id, since)
    )?.stopReason;
  };
  return hookFinal;
}
