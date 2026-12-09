// Agent 剛啟動後等它就緒（ISSUE-079）。`card review` 與 `card fix` 共用：兩者都是在新開的 pane 啟動一個全新的 Agent，
// `agent.start` 回來時 Agent 常常還在初始化（實測：codex 啟動後先是 working），不能一看到不是 idle 就放棄。

import type { AgentStartPort } from "./agent-start.js";
import type { AgentRecord } from "./types.js";
import { hasAgentSession, sameAgentSession } from "./response-stream.js";
import { matchUpdatePrompt } from "./update-prompts.js";

export interface ReadyDeps {
  panePort: AgentStartPort;
  /** 啟動後等 Agent 變成 idle 的上限（預設 30 秒）與輪詢間隔（預設 1 秒）。 */
  readyTimeoutMs?: number;
  readyPollMs?: number;
  /** 送出更新選單的跳過鍵後，等畫面不再是選單的上限（預設 3 秒）與重讀間隔（預設 100 毫秒）。 */
  skipConfirmMs?: number;
  skipConfirmPollMs?: number;
  /** Optional clock and delay used only to confirm the update menu dismissal. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 訊息裡稱呼被等的 Agent（預設 reviewer；autopick 的 Lead 用 Lead）。 */
  role?: string;
  /** Startup must observe this kind before reporting ready (profile detection can lag). */
  expectedKind?: string;
}

// Shared across calls on the same bridge port, including concurrent waits.
export interface UpdateSkip {
  kind: string;
  paneId: string;
  key: string;
}

export type ReadyResult =
  | { ok: true; agent: AgentRecord; updateSkip?: UpdateSkip }
  | { ok: false; reason: string; updateSkip?: UpdateSkip };

const skippedPanes = new WeakMap<AgentStartPort, Set<string>>();

// 跳過後「確認選單已消失」的時間。Herdr 的 agent_status 翻回 idle 會落後一小段（ISSUE-184，實測約 0.25 秒），
// 這段期間下一輪輪詢看到 blocked 不能當成又卡住；只在寬限期內放行，之後的 blocked（例如接著跳出的信任提示）照舊失敗。
const dismissedPanes = new WeakMap<AgentStartPort, Map<string, number>>();
const SKIP_STATUS_GRACE_MS = 5_000;
const SKIP_CONFIRM_MS = 3_000;
const SKIP_CONFIRM_POLL_MS = 100;

const sourcePorts = new WeakMap<AgentStartPort, AgentStartPort>();

const settledPorts = new WeakMap<AgentStartPort, AgentStartPort>();

/**
 * 讓 `waitUntilReady`（只認 idle）把 `done` 也當成就緒：Lead 啟動後可能先 working、再直接變 done。
 * 每個底層 port 只建一個轉接，這樣 `skippedPanes`（依 port 去重）在重複等待之間仍然有效。
 */
export function doneAsReady(port: AgentStartPort): AgentStartPort {
  let adapted = settledPorts.get(port);
  if (!adapted) {
    adapted = {
      request: (method, params, options) =>
        port.request(method, params, options),
      listAgentsWithWorkspaceNames: async () =>
        (await port.listAgentsWithWorkspaceNames()).map((agent) =>
          agent.agent_status === "done"
            ? { ...agent, agent_status: "idle" }
            : agent,
        ),
    };
    settledPorts.set(port, adapted);
    sourcePorts.set(adapted, port);
  }
  return adapted;
}

const READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 1_000;

function blockedAtStart(role: string): string {
  return `${role} 卡在啟動提示（blocked）。常見原因：Agent 自己的更新提示或新資料夾的信任提示；bridge 不會替人確認，請先在要用的種類上處理一次`;
}

export const BLOCKED_AT_START = blockedAtStart("reviewer");

async function skipKnownUpdate(
  deps: ReadyDeps,
  expected: AgentRecord,
): Promise<{ proceed: boolean; skip?: UpdateSkip }> {
  const paneId = expected.pane_id;
  const kind = expected.agent;
  const sourcePort = sourcePorts.get(deps.panePort) ?? deps.panePort;
  let sent = skippedPanes.get(sourcePort);
  if (sent?.has(paneId)) {
    const dismissedAt = dismissedPanes.get(sourcePort)?.get(paneId);
    return {
      proceed:
        dismissedAt !== undefined &&
        Date.now() - dismissedAt < SKIP_STATUS_GRACE_MS,
    };
  }
  const readScreen = async (): Promise<string | undefined> => {
    const result = await deps.panePort.request("agent.read", {
      target: paneId,
      source: "visible",
      lines: 80,
    });
    if (!result || typeof result !== "object") return undefined;
    const record = result as { read?: { text?: unknown }; text?: unknown };
    const text = record.read?.text ?? record.text;
    return typeof text === "string" ? text : undefined;
  };
  let skip: UpdateSkip | undefined;
  try {
    const screen = await readScreen();
    const entry =
      screen === undefined ? undefined : matchUpdatePrompt(kind, screen);
    if (!entry) return { proceed: false };
    const live = (await deps.panePort.listAgentsWithWorkspaceNames()).find(
      (agent) => agent.pane_id === paneId,
    );
    if (
      !live ||
      live.terminal_id !== expected.terminal_id ||
      live.workspace_id !== expected.workspace_id ||
      live.agent !== kind ||
      live.agent_status !== "blocked" ||
      (hasAgentSession(expected.agent_session) &&
        !sameAgentSession(expected.agent_session, live.agent_session))
    )
      return { proceed: false };
    // Recheck after the read: another wait may have sent while we awaited it.
    if (!sent) {
      sent = skippedPanes.get(sourcePort) ?? new Set<string>();
      skippedPanes.set(sourcePort, sent);
    }
    if (sent.has(paneId)) return { proceed: false };
    sent.add(paneId); // Uncertain delivery must never be retried.
    await deps.panePort.request(
      "pane.send_keys",
      {
        pane_id: paneId,
        keys: [entry.skipKey],
      },
      { retries: 0 },
    );
    console.log(
      `已自動跳過 ${entry.kind} 的更新提示（pane ${paneId}、按鍵 ${entry.skipKey}）`,
    );
    skip = { kind: entry.kind, paneId, key: entry.skipKey };
    // 送鍵後立即重讀可能還是舊畫面：多個 codex 同時啟動時，重畫要幾百毫秒（ISSUE-184，2026-11-20 實測 6 個同時啟動有 5 個
    // 立即重讀仍是選單）。在確認窗口內持續重讀，選單消失就繼續；窗口結束仍在才算沒跳過。讀取失敗照舊直接失敗。
    const now = deps.now ?? Date.now;
    const sleep =
      deps.sleep ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const confirmDeadline = now() + (deps.skipConfirmMs ?? SKIP_CONFIRM_MS);
    const confirmPollMs = deps.skipConfirmPollMs ?? SKIP_CONFIRM_POLL_MS;
    let after = await readScreen();
    while (
      after !== undefined &&
      entry.match.every((text) => after!.includes(text)) &&
      now() < confirmDeadline
    ) {
      await sleep(confirmPollMs);
      after = await readScreen();
    }
    // 選單要「整組字樣都還在」才算沒消失：跳過後 codex 會在頂端留下「Update available!」橫幅，
    // 只比對其中一句會把已經就緒的 Agent 誤判成還卡在選單（ISSUE-181）。
    const proceed =
      after !== undefined && !entry.match.every((text) => after.includes(text));
    if (proceed) {
      let dismissed = dismissedPanes.get(sourcePort);
      if (!dismissed) {
        dismissed = new Map<string, number>();
        dismissedPanes.set(sourcePort, dismissed);
      }
      dismissed.set(paneId, Date.now());
    }
    return { proceed, skip };
  } catch {
    return { proceed: false, ...(skip ? { skip } : {}) };
  }
}

/**
 * ISSUE-079：`agent.start` 回來時 Agent 常常還在初始化（實測：codex 啟動後先是 working），不能一看到不是 idle
 * 就放棄。已經 idle 就直接用；blocked 只嘗試跳過已知更新提示，其餘保持原失敗；其他狀態輪詢到 idle、blocked、
 * pane 消失或逾時為止。
 */
export async function waitUntilReady(
  deps: ReadyDeps,
  pane: { paneId: string; terminalId: string },
  started: AgentRecord,
): Promise<ReadyResult> {
  const role = deps.role ?? "reviewer";
  let agent = started;
  let updateSkip: UpdateSkip | undefined;
  const withSkip = <T extends object>(result: T) =>
    updateSkip ? { ...result, updateSkip } : result;
  const identityMatches = (current: AgentRecord) =>
    current.pane_id === pane.paneId &&
    current.terminal_id === pane.terminalId &&
    current.workspace_id === started.workspace_id &&
    (!current.agent || current.agent === (deps.expectedKind ?? started.agent));
  const isReady = (current: AgentRecord) =>
    current.agent_status === "idle" &&
    (!deps.expectedKind || current.agent === deps.expectedKind);
  if (!identityMatches(agent))
    return { ok: false, reason: `${role} 啟動身分與要求不符` };
  if (isReady(agent)) return { ok: true, agent };
  if (agent.agent_status === "blocked") {
    const handled = await skipKnownUpdate(deps, agent);
    updateSkip = handled.skip ?? updateSkip;
    if (!handled.proceed)
      return withSkip({ ok: false as const, reason: blockedAtStart(role) });
  }
  const timeout = deps.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const poll = deps.readyPollMs ?? READY_POLL_MS;
  const deadline = Date.now() + timeout;
  for (;;) {
    if (Date.now() >= deadline)
      return withSkip({
        ok: false as const,
        reason: `${role} 在 ${Math.round(timeout / 1000)} 秒內沒有就緒（狀態 ${agent.agent_status}）`,
      });
    await new Promise((resolve) => setTimeout(resolve, poll));
    let listed: AgentRecord[];
    try {
      listed = await deps.panePort.listAgentsWithWorkspaceNames();
    } catch (error) {
      return withSkip({
        ok: false as const,
        reason: `等待 ${role} 就緒時讀取 Agent 清單失敗：${error instanceof Error ? error.message : "unknown error"}`,
      });
    }
    const current = listed.find(
      (item) =>
        item.pane_id === pane.paneId && item.terminal_id === pane.terminalId,
    );
    if (!current)
      return withSkip({
        ok: false as const,
        reason: `等待 ${role} 就緒時，它的 pane 不見了（消失或被換掉）`,
      });
    if (!identityMatches(current))
      return withSkip({ ok: false as const, reason: `${role} 啟動身分已改變` });
    agent = current;
    if (isReady(agent)) return withSkip({ ok: true as const, agent });
    if (agent.agent_status === "blocked") {
      const handled = await skipKnownUpdate(deps, agent);
      updateSkip = handled.skip ?? updateSkip;
      if (!handled.proceed)
        return withSkip({ ok: false as const, reason: blockedAtStart(role) });
    }
  }
}
