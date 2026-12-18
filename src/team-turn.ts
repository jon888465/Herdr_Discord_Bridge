import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeTerminalResponse } from "./cli-adapter.js";
import { AGENT_ONLY_SHELL, readAgyInput } from "./agent-ready.js";
import type { Clock } from "./agent-start.js";
import { HerdrError } from "./herdr.js";
import { stripAnsi } from "./format.js";
import { hookEvents, type HookEvent } from "./hook-events.js";
import {
  CodexTranscript,
  findCodexRolloutByNonce,
  hasAgentSession,
  sameAgentSession,
} from "./response-stream.js";
import type { AgentRecord, ReadSource } from "./types.js";
import type { OrchestrationPort } from "./team-orchestration.js";

/** A dispatch rejected before sending text. */
export class AgentNotRunningError extends Error {
  constructor(reason = AGENT_ONLY_SHELL) {
    super(reason);
    this.name = "AgentNotRunningError";
  }
}

export function isAgentNotRunningError(
  error: unknown,
): error is AgentNotRunningError {
  return error instanceof AgentNotRunningError;
}

export class AgentNotReadyError extends Error {
  constructor() {
    super("Agent 狀態不可接收提示（需要 idle 或 done）");
    this.name = "AgentNotReadyError";
  }
}

export function isAgentNotReadyError(
  error: unknown,
): error is AgentNotReadyError {
  return error instanceof AgentNotReadyError;
}

export async function verifyAgentBeforePrompt(
  herdr: Pick<OrchestrationPort, "liveAgent">,
  agent: AgentRecord,
  expectedSession = agent.agent_session,
): Promise<void> {
  if (!agent.agent?.trim()) throw new AgentNotRunningError();
  if (!herdr.liveAgent) return;
  let live: AgentRecord | undefined;
  try {
    live = await herdr.liveAgent(agent.pane_id);
  } catch {
    throw new AgentNotRunningError("無法讀取即時 Agent 身分，已停止派送");
  }
  if (!live)
    throw new AgentNotRunningError("Agent 未啟動或已結束（pane 已不存在）");
  if (!live.agent?.trim()) throw new AgentNotRunningError();
  if (live.pane_id !== agent.pane_id)
    throw new AgentNotRunningError("Agent 身分已改變（pane 不符）");
  if (live.terminal_id !== agent.terminal_id)
    throw new AgentNotRunningError("Agent 身分已改變（terminal 不符）");
  if (live.workspace_id !== agent.workspace_id)
    throw new AgentNotRunningError("Agent 身分已改變（workspace 不符）");
  if (live.agent !== agent.agent)
    throw new AgentNotRunningError("Agent 身分已改變（kind 不符）");
  if (
    hasAgentSession(expectedSession) &&
    !sameAgentSession(live.agent_session, expectedSession)
  )
    throw new AgentNotRunningError("Agent 身分已改變（session 不符）");
  if (live.agent_status !== "idle" && live.agent_status !== "done")
    throw new AgentNotReadyError();
}

const defaultClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => delay(ms),
};

export async function waitForAgentBeforePrompt(
  herdr: Pick<OrchestrationPort, "liveAgent">,
  agent: AgentRecord,
  {
    timeoutMs = 15_000,
    intervalMs = 500,
    expectedSession = agent.agent_session,
    clock = defaultClock,
    signal,
    beforeAttempt,
  }: {
    timeoutMs?: number;
    intervalMs?: number;
    expectedSession?: AgentRecord["agent_session"];
    clock?: Clock;
    signal?: AbortSignal;
    beforeAttempt?: () => void | Promise<void>;
  } = {},
): Promise<void> {
  const deadline = clock.now() + Math.max(0, timeoutMs);
  let lastNotReady: AgentNotReadyError | undefined;
  const exhausted = () =>
    new Error(
      `Agent ${agent.pane_id} prompt was not delivered: ${lastNotReady!.message}`,
    );
  for (;;) {
    signal?.throwIfAborted();
    if (lastNotReady && clock.now() >= deadline) throw exhausted();
    try {
      const attempt = beforeAttempt?.();
      if (attempt) await abortable(attempt, signal);
      signal?.throwIfAborted();
      await abortable(
        verifyAgentBeforePrompt(herdr, agent, expectedSession),
        signal,
      );
      signal?.throwIfAborted();
      if (lastNotReady && clock.now() >= deadline) throw exhausted();
      return;
    } catch (error) {
      signal?.throwIfAborted();
      if (!isAgentNotReadyError(error)) throw error;
      lastNotReady = error;
      const remaining = deadline - clock.now();
      if (remaining <= 0) throw exhausted();
      await abortable(
        clock.sleep(Math.min(Math.max(1, intervalMs), remaining)),
        signal,
      );
    }
  }
}

export interface TurnHookFinal {
  (agent: AgentRecord, since: number): string | undefined;
  /** ISSUE-242：此 Agent 可用 hook 回報停止原因，畫面空框時先等待事件。 */
  expectsStopReason?: (agent: AgentRecord) => boolean;
  /** 同一範圍內 Stop 事件帶的停止原因；沒有就是 undefined。 */
  stopReason?: (agent: AgentRecord, since: number) => string | undefined;
}

/** ISSUE-242：CLI 以非 `stop` 結束回合且沒有可用的報告框。不是回合期限逾時。 */
export class TurnStoppedError extends Error {
  constructor(
    paneId: string,
    readonly stopReason: string,
    note = "",
  ) {
    super(
      `Agent ${paneId} completed without a report (stop reason: ${stopReason})${note}`,
    );
  }
}

export function isTurnStoppedError(error: unknown): error is TurnStoppedError {
  return error instanceof TurnStoppedError;
}

export const REMOTE_DISCONNECT_RETRY_MS = 3 * 60_000;
export const REMOTE_DISCONNECT_INITIAL_INTERVAL_MS = 2_000;
export const REMOTE_DISCONNECT_MAX_INTERVAL_MS = 15_000;
export const REMOTE_DISCONNECT_PROBE_TIMEOUT_MS = 10_000;

export class RemoteTurnDisconnectError extends Error {
  constructor(
    readonly paneId: string,
    readonly retries: number,
    readonly causeMessage: string,
  ) {
    super(`遠端連線中斷，已重試 ${retries} 次（${causeMessage}）`);
    this.name = "RemoteTurnDisconnectError";
  }
}

export function isRemoteTurnDisconnectError(error: unknown): error is RemoteTurnDisconnectError {
  return error instanceof RemoteTurnDisconnectError;
}

const remoteSocketCodes = new Set([
  "ECONNREFUSED", "ENOENT", "EPIPE", "ECONNRESET", "ETIMEDOUT",
  "EHOSTUNREACH", "ENOTFOUND", "ECONNABORTED", "ENETUNREACH", "ENETDOWN", "EAI_AGAIN",
]);

export function isRemoteDisconnectError(error: unknown): error is Error {
  if (
    !(error instanceof Error) ||
    error instanceof HerdrError ||
    error.name === "AbortError" ||
    error.message.includes("machine 已斷線")
  ) return false;

  const code = (error as NodeJS.ErrnoException).code;
  return (
    (typeof code === "string" && remoteSocketCodes.has(code)) ||
    /^herdr [a-z0-9._-]+ socket closed before response$/i.test(error.message) ||
    /\bsocket (?:closed|hang up)\b/i.test(error.message)
  );
}

export interface TeamTurnContext {
  promptRetry?: {
    timeoutMs?: number;
    intervalMs?: number;
    clock?: Clock;
    stallFailMs?: number;
  };
  remoteDisconnect?: {
    timeoutMs?: number;
    initialIntervalMs?: number;
    maxIntervalMs?: number;
    probeTimeoutMs?: number;
  };
  taskId?: string;
  phase?: "planning" | "assignment" | "synthesis";
  assignmentId?: string;
  signal?: AbortSignal;
  beforeDispatch?: () => void | Promise<void>;
  /** Revalidate before every actual RPC attempt, including agent_not_ready retries. */
  beforePromptAttempt?: () => void | Promise<void>;
  beforeComplete?: () => Promise<void>;
  /** ISSUE-238：已要求 Agent 重送報告（每回合最多一次），供呼叫端記錄。 */
  onReportResend?: () => void | Promise<void>;
  /**
   * 該 Agent 在 `since`（毫秒時間戳）之後由 CLI hook 回報的完整最終訊息；沒有（或 hook 未啟用）
   * 回 undefined。hook 訊息不受 pane 寬度影響（ISSUE-086：Claude Code 依寬度硬換行會切斷 JSON）。
   */
  hookFinal?: TurnHookFinal;
  /**
   * ISSUE-088：codex 的 `agent_session` 不可信，要求回合結束時用本回合 nonce 從 rollout 找出
   * 實際 session（只有 coding 的獨立 review 需要）。
   */
  observeSession?: boolean;
  /**
   * ISSUE-175：用 nonce 找 codex session 的方式。沒有就找本機的 rollout；遠端 codex 的 rollout 在遠端機器上，
   * 由呼叫端提供查遠端的版本。找不到或不唯一都回傳 undefined（呼叫端 fail closed）。
   */
  findCodexSession?: (
    nonce: string,
    since: number,
  ) => Promise<{ kind: "id"; value: string } | undefined>;
}

/** 終端畫面已看到框、但 hook 事件可能還在路上時，最多再等多久。 */
const HOOK_GRACE_MS = 1500;
const PROMPT_STALL_FAIL_MS = 60_000;

const sources: ReadSource[] = [
  "recent_unwrapped",
  "recent",
  "visible",
  "detection",
];

type TeamTurnResult = {
  state: "done" | "blocked";
  text: string;
  terminal: boolean;
  /**
   * 只在 `context.observeSession` 時填入。codex：用 nonce 從 rollout 找出的實際 session（找不到或不唯一則
   * undefined）。其他 CLI（ISSUE-107，如 agy 處理完第一個 prompt 才被登記 session）：回合內經過核對
   * （pane／terminal／workspace／種類沒變、session 全程一致）的 Herdr session；沒有則 undefined。
   */
  session?: { kind: string; value: string };
};

/** ISSUE-238：回合已完成、標記成對，但中間是空的。 */
const EMPTY_FRAME: unique symbol = Symbol("empty report frame");
const RESEND_NOTE = "report resend was already requested";
const RESEND_INSTRUCTION =
  "Your previous reply had nothing between its report markers, so no report was received. Reply once more with the FULL report between the new pair of markers below, not before or after them. Do not redo work that is already finished.";

/**
 * A request owns a fresh response envelope, never a pane's old idle/output.
 * ISSUE-238：空的回覆框只要求同一個 Agent 重送一次，沿用同一個截止時間與身分核對。
 */
export async function runTeamTurn(
  agent: AgentRecord,
  instruction: string,
  herdr: OrchestrationPort,
  timeoutMs: number,
  lines: number,
  context?: TeamTurnContext,
  onBlocked?: (agent: AgentRecord) => void | Promise<void>,
): Promise<TeamTurnResult> {
  const clock = context?.promptRetry?.clock ?? defaultClock;
  // One budget covers setup, rejected dispatches, atomic wait and observation.
  const deadline = clock.now() + timeoutMs;
  const signal = context?.signal;
  const check = () => signal?.throwIfAborted();
  const turn: TurnState = {
    clock,
    deadline,
    // ISSUE-066：剛啟動的 Agent 派工時還沒有 session，處理完第一個 prompt 後才被 Herdr 登記。
    // 允許 session「第一次出現」（其餘身份欄位都沒變時），並記住它；之後換成別的值或消失仍是身份改變。
    // 重送回合沿用同一個值。
    expectedSession: agent.agent_session,
    resendRequested: false,
  };
  const attempt = (resend: boolean) =>
    runAttempt(
      agent,
      instruction,
      herdr,
      timeoutMs,
      lines,
      context,
      onBlocked,
      turn,
      resend,
    );
  try {
    const first = await attempt(false);
    if (first !== EMPTY_FRAME) return first;
    const second = await attempt(true);
    // 重送回合遇到空框會直接丟錯，不會再回傳 EMPTY_FRAME。
    if (second !== EMPTY_FRAME) return second;
    throw new Error(`Agent ${agent.pane_id} completed without a report`);
  } catch (error) {
    // 只在訊息尾端補註記：錯誤型別與開頭不變，isTurnDeadlineError 等比對照舊。
    if (turn.resendRequested && !signal?.aborted && isTurnDeadlineError(error))
      (error as Error).message += ` (${RESEND_NOTE})`;
    throw error;
  }
}

interface TurnState {
  clock: Clock;
  deadline: number;
  expectedSession: AgentRecord["agent_session"];
  resendRequested: boolean;
  checkOriginalStopBeforeResend?: (
    record: AgentRecord,
  ) => Promise<TeamTurnResult | undefined> | undefined;
  /**
   * Herdr 沒有回報 session 時，空框那一回合的 Stop hook 事件帶的 session（review F12）。
   * 有值時，重送回合要看到同一個 session 的**另一個**（較新的）Stop 事件才採用報告；不同就是身分改變。
   */
  hookStop?: HookEvent;
}

/** 一次「送出提示、等本次回覆框」；每次呼叫都有自己的 nonce、baseline、transcript 與 hook 起點。 */
async function runAttempt(
  agent: AgentRecord,
  instruction: string,
  herdr: OrchestrationPort,
  timeoutMs: number,
  lines: number,
  context: TeamTurnContext | undefined,
  onBlocked: ((agent: AgentRecord) => void | Promise<void>) | undefined,
  turn: TurnState,
  resend: boolean,
): Promise<TeamTurnResult | typeof EMPTY_FRAME> {
  if (!agent.agent?.trim()) throw new AgentNotRunningError();
  const { clock, deadline } = turn;
  const isRemote = typeof agent.machine === "string" && agent.machine.length > 0 && agent.machine !== "local";
  let promptDelivered = false;
  const signal = context?.signal;
  const check = () => signal?.throwIfAborted();
  check();
  const noReport = () =>
    new Error(
      `Agent ${agent.pane_id} completed without a report${resend ? ` (${RESEND_NOTE})` : ""}`,
    );
  const identityChanged = () =>
    new Error(`Agent identity changed while waiting for ${agent.pane_id}`);
  const validateIdentity = (
    current: AgentRecord | undefined,
    allowFirstSession: boolean,
  ): AgentRecord => {
    if (
      !current ||
      current.pane_id !== agent.pane_id ||
      current.terminal_id !== agent.terminal_id ||
      current.workspace_id !== agent.workspace_id ||
      current.agent !== agent.agent
    )
      throw identityChanged();
    if (!sameAgentSession(current.agent_session, turn.expectedSession)) {
      if (
        !allowFirstSession ||
        hasAgentSession(turn.expectedSession) ||
        !hasAgentSession(current.agent_session)
      )
        throw identityChanged();
      turn.expectedSession = current.agent_session;
    }
    return current;
  };
  const checkReportBudget = () => {
    check();
    if (resend && clock.now() >= deadline)
      throw new Error(
        `Timed out waiting for current response from ${agent.pane_id}; no verified completion`,
      );
  };
  const emptyFrame = (): typeof EMPTY_FRAME => {
    if (resend) throw noReport();
    // review F12：Herdr 沒有 session 時，記住空框這一回合 Stop hook 的 session，重送時拿來核對。
    if (!hasAgentSession(turn.expectedSession)) {
      const stop = hookEvents.stopForPane(agent.pane_id, since);
      if (stop?.sessionId) turn.hookStop = stop;
    }
    return EMPTY_FRAME;
  };
  const nonce = randomBytes(16).toString("hex");
  const begin = `BRIDGE_BEGIN_${nonce}`;
  const end = `BRIDGE_END_${nonce}`;
  // Deliberately describe END before BEGIN: an echoed prompt cannot form a frame.
  const prompt = [
    resend ? RESEND_INSTRUCTION : instruction,
    "Response transport: put your final answer inside the markers below. Do not emit these markers in commentary or tool output. Only emit the closing marker after all work and the final report are complete.",
    `Closing marker (last line): ${end}`,
    `Opening marker (first line): ${begin}`,
    "Between them put only the requested result. Do not repeat these instructions.",
    context
      ? [
          "Debug context:",
          ...(context.taskId ? [`taskId=${context.taskId}`] : []),
          ...(context.phase ? [`phase=${context.phase}`] : []),
          `assignmentId=${context.assignmentId || "-"}`,
          `paneId=${agent.pane_id}`,
          `agent=${agent.agent || "unknown"}`,
          `session=${sessionKey(agent)}`,
        ].join(" ")
      : "Debug context: paneId=" +
        agent.pane_id +
        " agent=" +
        (agent.agent || "unknown"),
  ].join("\n");
  const baseline = new Map<ReadSource, string>();
  for (const source of sources) {
    try {
      baseline.set(source, await herdr.readAgent(agent.pane_id, source, lines));
    } catch {
      /* One unsupported read source must not disable the others. */
    }
  }
  check();
  let since: number;
  const isCodex = Boolean(agent.agent?.toLowerCase().includes("codex"));
  const observedSession = async (): Promise<
    { kind: string; value: string } | undefined
  > => {
    if (!context?.observeSession) return undefined;
    if (!isCodex) {
      // ISSUE-154：遠端 machine 的 Herdr 版本較舊時 pane 沒有 agent_session，但 pod 的 session hook 仍會回報
      // Stop 事件（帶 session id 與 `<machine>:` 前綴的 pane ID）。只在遠端 pane、Herdr 沒有 session、
      // 且是本回合開始後到達的 Stop 事件時採用，其他情況維持原行為。
      if (!hasAgentSession(turn.expectedSession)) {
        if (!agent.machine) return undefined;
        const stop = hookEvents.stopForPane(agent.pane_id, since);
        return stop?.sessionId
          ? { kind: "id" as const, value: stop.sessionId }
          : undefined;
      }
      // ISSUE-107：turn.expectedSession 每次等待後都核對過，所以是回合內一致的 session。
      const { kind, value } = turn.expectedSession as {
        kind: string;
        value: string;
      };
      return { kind, value };
    }
    if (context.findCodexSession) return context.findCodexSession(nonce, since);
    const match = await findCodexRolloutByNonce(nonce, since);
    return match ? { kind: "id" as const, value: match.value } : undefined;
  };
  // 呼叫前，報告已在期限內讀到（每次讀取後都有 checkReportBudget）；之後的收尾不再用期限
  // 推翻已取得的報告（review F9）。回傳 undefined 表示還不能採用，繼續等。
  const complete = async (
    text: string,
    terminal: boolean,
  ): Promise<TeamTurnResult | undefined> => {
    if (resend && turn.hookStop) {
      const stop = hookEvents.stopForPane(agent.pane_id, since);
      // 同一毫秒內的舊事件也會通過 `since`；必須是空框之後的另一個 Stop 事件。
      if (!stop?.sessionId || stop === turn.hookStop) return undefined;
      if (stop.sessionId !== turn.hookStop.sessionId) throw identityChanged();
    }
    await context?.beforeComplete?.();
    check();
    const session = await observedSession();
    check();
    return { state: "done", text, terminal, session };
  };
  // ISSUE-089：codex 的回覆比 pane 可視高度長時，Herdr 的終端讀取只剩最後幾列，框會遺失；
  // rollout 檔有完整、未換行的最終訊息。沒有已知 session 時用 nonce 找到 rollout。
  let rolloutTriedAt = 0;
  let rolloutSession: { kind: "id"; value: string } | undefined;
  const blockedResult: TeamTurnResult = {
    state: "blocked",
    text: "Agent is blocked; no completed report for this request",
    terminal: false,
  };
  // `paired`：兩個標記都在（只有這種空框會要求重送）。重送回合只認新標記之間的內容。
  const stallFailMs = context?.promptRetry?.stallFailMs ?? PROMPT_STALL_FAIL_MS;
  let stallFailAt: number | undefined;
  const hookFrame = (
    current: AgentRecord,
  ): { text: string; paired: boolean } | undefined => {
    const message = context?.hookFinal?.(current, since);
    if (message === undefined) return;
    if (isRemote) promptDelivered = true;
    stallFailAt = undefined;
    const paired = extractFrame(message, begin, end);
    if (paired !== undefined) return { text: paired, paired: true };
    if (resend) return;
    const unopened = extractUnopenedFrame(message, begin, end);
    return unopened === undefined
      ? undefined
      : { text: unopened, paired: false };
  };
  const stopReason = (record: AgentRecord): string | undefined => {
    if (!["idle", "done"].includes(record.agent_status)) return;
    const reason = context?.hookFinal?.stopReason?.(record, since);
    return reason === "stop" ? undefined : reason;
  };
  const stoppedError = (reason: string) =>
    new TurnStoppedError(
      agent.pane_id,
      reason,
      resend ? ` (${RESEND_NOTE})` : "",
    );
  const screenReads = new Map<ReadSource, string>();
  const readScreenFrame = async (
    source: ReadSource,
  ): Promise<string | undefined> => {
    let output: string;
    try {
      output = await herdr.readAgent(agent.pane_id, source, lines);
    } catch {
      return;
    }
    checkReportBudget();
    if (stallFailAt !== undefined || (isRemote && !promptDelivered)) {
      const screen = stripAnsi(output);
      if (source === "visible") screenReads.set(source, screen);
      // prompt 本身在標籤後列出標記，原始 PTY 的這類回顯不算報告證據。
      const withoutPromptMarkers = screen
        .replace(/\s/g, "")
        .replaceAll(`Closingmarker(lastline):${end}`, "")
        .replaceAll(`Openingmarker(firstline):${begin}`, "");
      if (
        withoutPromptMarkers.includes(begin) ||
        withoutPromptMarkers.includes(end)
      ) {
        if (isRemote) promptDelivered = true;
        stallFailAt = undefined;
      }
    }
    if (output === baseline.get(source)) return;
    return extractFrame(
      normalizeTerminalResponse(agent.agent, output),
      begin,
      end,
    );
  };
  const completePairedHook = (record: AgentRecord) => {
    const report = hookFrame(record);
    if (report?.paired && report.text) return complete(report.text, false);
  };
  let transcript = await CodexTranscript.connect(agent, prompt);
  check();
  const dispatchCheck = resend ? undefined : context?.beforeDispatch?.();
  if (dispatchCheck) await dispatchCheck;
  check();
  // 本機優先用 atomic agent.prompt(wait=...) 將發送與首次 settled 綁在同一個 request。
  // 遠端先用 send-only 確認送達，再單獨觀察回合。
  let promptSettled: AgentRecord | undefined;
  let promptStalled = false;
  const retryStarted = clock.now();
  const retryBudget = Math.min(
    Math.max(0, deadline - clock.now()),
    Math.max(0, context?.promptRetry?.timeoutMs ?? 15_000),
  );
  const retryDeadline = retryStarted + retryBudget;
  const interval = Math.max(1, context?.promptRetry?.intervalMs ?? 500);
  let lastNotReady: Error | undefined;
  const exhausted = () =>
    new Error(
      resend
        ? `Agent ${agent.pane_id} completed without a report; report resend prompt was not delivered after ${(clock.now() - retryStarted) / 1000} seconds: ${lastNotReady!.message}`
        : `Waited ${(clock.now() - retryStarted) / 1000} seconds for Agent ${agent.pane_id}; first prompt was not delivered: ${lastNotReady!.message}`,
    );
  const waitToRetry = async (error: Error) => {
    check();
    lastNotReady = error;
    const remaining = Math.min(
      retryDeadline - clock.now(),
      deadline - clock.now(),
    );
    if (remaining <= 0) throw exhausted();
    await abortable(clock.sleep(Math.min(interval, remaining)), signal);
  };
  const checkPrompt = async (guard: () => void | Promise<void>) => {
    try {
      const pending = guard();
      if (pending) await abortable(pending, signal);
      return true;
    } catch (error) {
      check();
      if (!isAgentNotReadyError(error)) throw error;
      await waitToRetry(error);
      return false;
    }
  };
  const expiredBeforeDispatch = () =>
    new Error(
      resend
        ? `Timed out waiting for current response from ${agent.pane_id}; no verified completion (empty report frame, no time left to resend)`
        : `Turn budget for Agent ${agent.pane_id} was used up before the first prompt was dispatched; nothing was sent`,
    );
  for (;;) {
    check();
    if (lastNotReady && clock.now() >= retryDeadline) throw exhausted();
    if (clock.now() >= deadline) throw expiredBeforeDispatch();
    if (
      context?.beforePromptAttempt &&
      !(await checkPrompt(() => context.beforePromptAttempt?.()))
    )
      continue;
    check();
    if (lastNotReady && clock.now() >= retryDeadline) throw exhausted();
    if (clock.now() >= deadline) throw expiredBeforeDispatch();
    if (resend) {
      // Check before the resend lifecycle read as well as immediately before send.
      // A busy or missing Agent must go through the same guard as the first prompt.
      if (
        herdr.liveAgent &&
        !(await checkPrompt(() =>
          verifyAgentBeforePrompt(herdr, agent, turn.expectedSession),
        ))
      )
        continue;
      check();
      if (lastNotReady && clock.now() >= retryDeadline) throw exhausted();
      const remaining = deadline - clock.now();
      if (remaining <= 0) throw expiredBeforeDispatch();
      // Wait for a settled lifecycle and recheck identity before dispatch.
      const live = await abortable(
        herdr.waitAgent(
          agent.pane_id,
          herdr.liveAgent
            ? ["idle", "done", "blocked", "unknown", "working"]
            : ["idle", "done", "blocked", "unknown"],
          remaining,
        ),
        signal,
      );
      check();
      if (live && !live.agent?.trim()) throw new AgentNotRunningError();
      const current = validateIdentity(live, false);
      if (deadline - clock.now() <= 0) throw expiredBeforeDispatch();
      if (current.agent_status === "unknown")
        throw new Error(`Agent ${agent.pane_id} ended in unknown`);
      if (current.agent_status === "blocked") {
        if (!onBlocked) return blockedResult;
        await onBlocked(current);
        check();
        await abortable(
          clock.sleep(Math.min(100, Math.max(0, deadline - clock.now()))),
          signal,
        );
        continue;
      }
      if (turn.checkOriginalStopBeforeResend) {
        const original = turn.checkOriginalStopBeforeResend(current);
        if (original) {
          const report = await original;
          if (report) return report;
        }
      }
    }
    if (
      herdr.liveAgent &&
      !(await checkPrompt(() =>
        verifyAgentBeforePrompt(herdr, agent, turn.expectedSession),
      ))
    )
      continue;
    check();
    if (lastNotReady && clock.now() >= retryDeadline) throw exhausted();
    if (clock.now() >= deadline) throw expiredBeforeDispatch();
    const dispatchTimeout = lastNotReady
      ? Math.max(1, deadline - clock.now())
      : timeoutMs;
    // 派送前的檢查可能收到上一回合的 Stop，等到送出 RPC 前才建立起點。
    since = Date.now();
    try {
      // 重送只用「送出」RPC，不用 atomic 送出＋等待（review F10／F11）：送達後立刻記錄重送，
      // 之後的等待走下面可中斷（abortable）的觀察迴圈。新 nonce 讓舊的 idle 與畫面不會被誤認。
      promptSettled =
        herdr.promptAgentAndWait && !resend && !isRemote
          ? await herdr.promptAgentAndWait(
              agent.pane_id,
              prompt,
              // ISSUE-124：沒有重試過就維持回合上限 timeoutMs（契約是「等待上限＝timeoutMs」，不因為
              // 算出 deadline 之後過了幾毫秒而變成 timeoutMs-1）；重試之後才改用共享預算的剩餘時間。
              dispatchTimeout,
            )
          : (await herdr.promptAgent(agent.pane_id, prompt), undefined);
      promptDelivered = true;
      break;
    } catch (error) {
      if (isPromptStalled(error)) {
        // Delivery may have succeeded; observe this nonce without resending.
        promptStalled = true;
        if (agent.agent === "agy" && !resend && !transcript)
          stallFailAt = clock.now() + stallFailMs;
        break;
      }
      if (!(error instanceof HerdrError) || error.code !== "agent_not_ready")
        throw error;
      await waitToRetry(error);
    }
  }
  if (resend) {
    turn.resendRequested = true;
    await context?.onReportResend?.();
  }
  check();
  if (!resend && !onBlocked && promptSettled?.agent_status === "blocked")
    return blockedResult;
  // 這是本次 Lead／Worker turn 的 report 等待期限；逾時不得以舊 terminal 輸出結案。
  let lastStatus = promptStalled ? "prompt_stalled" : "pending";
  // agent.prompt(wait=...) already waited for this request. Reusing its
  // settled record avoids spending a second timeout on agent.wait.
  let current = promptSettled;
  let lastRecord: AgentRecord | undefined = promptSettled;
  do {
    check();
    if (clock.now() >= deadline) break;
    // atomic prompt 已回傳 settled record 時不再重複消耗另一個完整 wait timeout。
    if (!current) {
      try {
        current = await abortable(
          herdr.waitAgent(
            agent.pane_id,
            stallFailAt !== undefined || (isRemote && !promptDelivered)
              ? ["idle", "done", "blocked", "unknown", "working"]
              : ["idle", "done", "blocked", "unknown"],
            Math.max(1, deadline - clock.now()),
          ),
          signal,
        );
      } catch (error) {
        if (!isRemote || !promptDelivered || signal?.aborted || !isRemoteDisconnectError(error))
          throw error;
        current = await reconnectRemoteTurn(herdr, agent.pane_id, turn, context, error);
        check();
        current = validateIdentity(current, true);
        if (current.agent_status === "working") {
          current = undefined;
          continue;
        }
      }
    }
    checkReportBudget();
    current = validateIdentity(current, true);
    lastStatus = current.agent_status;
    lastRecord = current;
    if (isRemote && (lastStatus === "working" || lastStatus === "blocked"))
      promptDelivered = true;
    if (lastStatus !== "idle" && lastStatus !== "done") stallFailAt = undefined;
    screenReads.clear();
    if (lastStatus === "blocked" && onBlocked) {
      await onBlocked(current);
      check();
      current = undefined;
      await abortable(
        clock.sleep(Math.min(100, Math.max(0, deadline - clock.now()))),
        signal,
      );
      continue;
    }
    if (lastStatus === "blocked") return blockedResult;
    if (lastStatus === "unknown")
      throw new Error(`Agent ${agent.pane_id} ended in unknown`);

    check();
    // ISSUE-242：非 `stop` 的停止原因。有值時只有非空的成對框算報告，也不要求重送。
    const record = current;
    // 採用或重送之前重取，事件在讀取途中到達也算數。
    let stopped = stopReason(record);
    // 已完成的結構化回合是否為準；有停止原因且沒有成對框時不算，改看 hook 與畫面。
    let transcriptSettles = false;
    if (
      !transcript &&
      isCodex &&
      ["idle", "done"].includes(lastStatus) &&
      Date.now() - rolloutTriedAt >= 1000
    ) {
      rolloutTriedAt = Date.now();
      try {
        const match = await findCodexRolloutByNonce(nonce, since);
        if (match) {
          transcript = CodexTranscript.fromRollout(match, prompt);
          if (isRemote) promptDelivered = true;
          rolloutSession = { kind: "id", value: match.value };
        }
      } catch {
        /* 找不到就維持原本的終端讀取 */
      }
    }
    if (transcript) {
      stallFailAt = undefined;
      try {
        await transcript.poll();
      } catch {
        transcript = undefined;
      }
      checkReportBudget();
      if (isRemote && (transcript?.turn.completed || transcript?.turn.preview))
        promptDelivered = true;
      const framed = transcript?.turn.completed
        ? extractFrame(transcript.turn.final, begin, end)
        : undefined;
      transcriptSettles = Boolean(
        transcript?.turn.completed && (framed || !stopReason(record)),
      );
      if (transcript && transcriptSettles) {
        if (framed === "") {
          // The nonce identifies the completed session even if Herdr has yet
          // to register it. Require the live record to confirm it before sending.
          if (
            !resend &&
            !hasAgentSession(turn.expectedSession) &&
            rolloutSession
          )
            turn.expectedSession = rolloutSession;
          return emptyFrame();
        }
        const text = framed ?? (resend ? "" : transcript.turn.final.trim());
        if (!text) throw noReport();
        const done = await complete(text, false);
        if (done) return done;
      }
    }
    if (["idle", "done"].includes(lastStatus) && !transcriptSettles) {
      const fromHook = hookFrame(current);
      checkReportBudget();
      // 有停止原因時，空框與缺開頭標記的框都不算報告：繼續看畫面。
      if (
        fromHook !== undefined &&
        ((fromHook.paired && fromHook.text) || !stopReason(record))
      ) {
        if (!fromHook.text) {
          if (fromHook.paired) return emptyFrame();
          throw noReport();
        }
        const done = await complete(fromHook.text, false);
        if (done) return done;
      }
    }
    // An available structured turn that is still pending is authoritative.
    // In particular, do not fall back to its prompt echo during an early idle.
    if (["idle", "done"].includes(lastStatus) && !transcriptSettles) {
      for (const source of sources) {
        const text = await readScreenFrame(source);
        if (text !== undefined) {
          if (!text.trim()) {
            stopped = stopReason(record);
            if (stopped) continue;
            if (!context?.hookFinal?.expectsStopReason?.(record))
              return emptyFrame();

            // pi 畫面可能先於 agent_settled 的 Stop。沿用 hook 寬限與回合預算。
            const graceEnd = Math.min(deadline, clock.now() + HOOK_GRACE_MS);
            let fromHook = hookFrame(record);
            while (!fromHook && !stopped && clock.now() < graceEnd) {
              await abortable(
                clock.sleep(Math.min(50, graceEnd - clock.now())),
                signal,
              );
              check();
              stopped = stopReason(record);
              fromHook = hookFrame(record);
            }
            if (fromHook?.text && (fromHook.paired || !stopped)) {
              const done = await complete(fromHook.text, false);
              if (done) return done;
            }
            if (stopped) continue;
            if (!resend) {
              turn.checkOriginalStopBeforeResend = (live) => {
                const reason = stopReason(live);
                if (!reason) return;
                return (async () => {
                  const fromHook = await completePairedHook(live);
                  if (fromHook) return fromHook;
                  for (const candidate of sources) {
                    const report = await readScreenFrame(candidate);
                    check();
                    if (report?.trim()) {
                      const latestHook = await completePairedHook(live);
                      if (latestHook) return latestHook;
                      return complete(report, true);
                    }
                  }
                  const latestHook = await completePairedHook(live);
                  if (latestHook) return latestHook;
                  throw stoppedError(reason);
                })();
              };
            }
            return emptyFrame();
          }
          // 畫面框可能被硬換行切斷；hook 事件通常稍後才到，寬限一下以優先使用它。
          if (context?.hookFinal) {
            const graceEnd = Math.min(deadline, clock.now() + HOOK_GRACE_MS);
            let fromHook = hookFrame(current);
            while (fromHook === undefined && clock.now() < graceEnd) {
              await abortable(
                clock.sleep(Math.min(50, graceEnd - clock.now())),
                signal,
              );
              check();
              fromHook = hookFrame(current);
            }
            // 寬限上限就是截止時間；終端框已在期限內讀到，寬限用完不算逾時（review F9）。
            check();
            if (
              fromHook?.text.trim() &&
              (fromHook.paired || !stopReason(record))
            ) {
              const done = await complete(fromHook.text, false);
              if (done) return done;
              continue;
            }
          }
          const done = await complete(text, true);
          if (done) return done;
        }
      }
    }
    stopped = stopReason(record) ?? stopped;
    if (stopped && !transcriptSettles) {
      check();
      const report = await completePairedHook(record);
      if (report) return report;
      throw stoppedError(stopped);
    }
    if (stallFailAt !== undefined || (isRemote && !promptDelivered)) {
      const visible = screenReads.get("visible");
      if (
        hookEvents.stopForPane(agent.pane_id, since) ||
        (hasAgentSession(record.agent_session) &&
          hookEvents.stopSince(sessionKey(record), since)) ||
        context?.hookFinal?.(record, since) !== undefined ||
        context?.hookFinal?.stopReason?.(record, since) !== undefined
      ) {
        if (isRemote) promptDelivered = true;
        stallFailAt = undefined;
      } else if (
        stallFailAt !== undefined &&
        clock.now() >= stallFailAt &&
        clock.now() < deadline &&
        visible !== undefined
      ) {
        const input = agent.agent === "agy" ? readAgyInput(visible) : undefined;
        const baselineInput = readAgyInput(baseline.get("visible") ?? "");
        if (
          !visible.replace(/\s/g, "").includes(nonce) ||
          (input !== undefined && (input === "" || input === baselineInput))
        )
          throw new Error(
            `Agent ${agent.pane_id} 的 prompt 沒有進入輸入框：agent_prompt_stalled 後 ${Math.round(stallFailMs / 1000)} 秒內畫面沒有本次 prompt、狀態一直是 idle、沒有 hook 事件與報告 marker；已送出的 prompt 不會重送`,
          );
      }
    }
    current = undefined;
    const now = clock.now();
    const remaining = deadline - now;
    const stallRemaining = stallFailAt === undefined ? 0 : stallFailAt - now;
    if (remaining > 0)
      await abortable(
        clock.sleep(
          Math.min(
            100,
            remaining,
            stallRemaining > 0 ? stallRemaining : Infinity,
          ),
        ),
        signal,
      );
  } while (clock.now() < deadline);
  // ISSUE-186：agy 偶爾回覆完整（pane 有成對標記、Stop hook 也到了）卻被判 no verified completion，
  // 原因未確認。逾時前把兩條取框路徑各自「看到什麼」記成一行（只有數字，沒有內容），之後才有證據判斷。
  try {
    const hookMessage = lastRecord
      ? context?.hookFinal?.(lastRecord, since)
      : undefined;
    const reads = [];
    for (const source of sources) {
      try {
        const output = await herdr.readAgent(agent.pane_id, source, lines);
        reads.push({
          source,
          equalsBaseline: output === baseline.get(source),
          raw: frameStats(output, begin, end),
          normalized: frameStats(
            normalizeTerminalResponse(agent.agent, output),
            begin,
            end,
          ),
        });
      } catch {
        reads.push({ source, readFailed: true });
      }
    }
    console.warn(
      `[turn-timeout-diag] ${JSON.stringify({
        pane: agent.pane_id,
        agent: agent.agent,
        lastStatus,
        hookMode: context?.hookFinal ? "wired" : "absent",
        hook: frameStats(hookMessage, begin, end),
        transcript: transcript
          ? { completed: transcript.turn.completed }
          : "none",
        reads,
      })}`,
    );
  } catch {
    /* 診斷失敗不能改變原本的逾時錯誤 */
  }
  throw new Error(
    `Timed out waiting for current response from ${agent.pane_id} (last state: ${lastStatus}); no verified completion`,
  );
}

/**
 * 只認 `runTeamTurn` 自己的「回合期限」錯誤（review F7）：
 * - Herdr 端 agent.prompt／agent.wait 等待 Agent 狀態逾時（HerdrError，訊息 `herdr <method>: timeout …`）；
 * - `runTeamTurn` 等不到本次回應的期限（`Timed out waiting for current response …`）。
 * 回合裡面其他短 RPC（agent.read、agent.list…）的逾時不是回合期限，不能套用回合上限與 worktree 提示。
 */
export function isTurnDeadlineError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message;
  // bridge 端 request 逾時（`herdr agent.prompt timed out`）刻意不收：舊版 Herdr 沒有原子 prompt 時，
  // 送出 prompt 的 promptAgent 只有預設約 5 秒，訊息與它相同，分不出來（review F9）。
  return (
    /^herdr agent\.(prompt|wait): timeout\b/.test(message) ||
    /^Timed out waiting for current response from /.test(message)
  );
}

function isPromptStalled(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "agent_prompt_stalled"
  );
}

function sessionKey(agent: AgentRecord): string {
  const session = agent.agent_session;
  if (!session || typeof session !== "object") return "none";
  const value = (session as { value?: unknown }).value;
  return typeof value === "string" ? value : "unknown";
}

// Markers may themselves wrap in a narrow terminal; body whitespace is untouched.
const markerPattern = (marker: string) =>
  new RegExp(marker.split("").join("\\s*"), "g");

function extractFrame(
  output: string,
  begin: string,
  end: string,
): string | undefined {
  const text = stripAnsi(output);
  const starts = [...text.matchAll(markerPattern(begin))];
  const start = starts.at(-1);
  if (!start) return;
  const offset = start.index! + start[0].length;
  const finish = markerPattern(end).exec(text.slice(offset));
  if (!finish) return;
  return text.slice(offset, offset + finish.index).trim();
}

/**
 * ISSUE-186：claude 偶爾漏寫開頭標記，只留結尾標記（回覆本身完整）。hook 的訊息就是該 session 這一回合的最後一則回覆，
 * 不會有提示回顯，所以只在 hook 路徑容許：訊息完全沒有開頭標記、且結尾標記是訊息最後的內容，才取結尾標記之前的全文。
 * 畫面讀取不放寬（畫面會含提示回顯，缺開頭標記時無法分辨哪些是回覆）。
 */
function extractUnopenedFrame(
  message: string,
  begin: string,
  end: string,
): string | undefined {
  const text = stripAnsi(message);
  if (markerPattern(begin).test(text)) return;
  const closing = [...text.matchAll(markerPattern(end))].at(-1);
  if (!closing) return;
  if (text.slice(closing.index! + closing[0].length).trim()) return;
  return text.slice(0, closing.index).trim();
}

/** ISSUE-186：逾時診斷只記數字與布林（長度、標記出現次數、是否取得到框），不記任何回覆內容。 */
function frameStats(text: string | undefined, begin: string, end: string) {
  if (text === undefined) return { present: false };
  const plain = stripAnsi(text);
  return {
    present: true,
    chars: plain.length,
    begins: [...plain.matchAll(markerPattern(begin))].length,
    ends: [...plain.matchAll(markerPattern(end))].length,
    frame: extractFrame(plain, begin, end) !== undefined,
  };
}

/** Only observational waits are raced. Dispatch must settle before cancellation cleans up. */
async function reconnectRemoteTurn(
  herdr: OrchestrationPort,
  paneId: string,
  { clock, deadline }: TurnState,
  context: TeamTurnContext | undefined,
  lastDisconnectError: Error,
): Promise<AgentRecord | undefined> {
  const options = context?.remoteDisconnect;
  const signal = context?.signal;
  const disconnectDeadline = Math.min(
    deadline,
    clock.now() + (options?.timeoutMs ?? REMOTE_DISCONNECT_RETRY_MS),
  );
  const maxInterval = Math.max(1, options?.maxIntervalMs ?? REMOTE_DISCONNECT_MAX_INTERVAL_MS);
  let backoff = Math.min(maxInterval, Math.max(1, options?.initialIntervalMs ?? REMOTE_DISCONNECT_INITIAL_INTERVAL_MS));
  const probeTimeout = options?.probeTimeoutMs ?? REMOTE_DISCONNECT_PROBE_TIMEOUT_MS;
  let retries = 0;
  while (clock.now() < disconnectDeadline) {
    signal?.throwIfAborted();
    await abortable(clock.sleep(Math.min(backoff, disconnectDeadline - clock.now())), signal);
    signal?.throwIfAborted();
    if (clock.now() >= disconnectDeadline) break;
    retries++;
    try {
      const live = await abortable(
        herdr.waitAgent(
          paneId,
          ["idle", "done", "blocked", "unknown", "working"],
          Math.max(1, Math.min(probeTimeout, disconnectDeadline - clock.now())),
        ),
        signal,
      );
      return live;
    } catch (error) {
      const probeSocketTimedOut =
        error instanceof Error &&
        !(error instanceof HerdrError) &&
        error.name !== "AbortError" &&
        error.message === "herdr agent.wait timed out";
      if (signal?.aborted || (!probeSocketTimedOut && !isRemoteDisconnectError(error))) throw error;
      lastDisconnectError = error;
    }
    backoff = Math.min(maxInterval, backoff * 2);
  }
  throw new RemoteTurnDisconnectError(paneId, retries, lastDisconnectError.message);
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}
