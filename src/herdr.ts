// 只 import 型別：實作由 main 啟動時以 setAgyTrust 注入，避免 herdr.ts 與 card-store／config 循環載入。
import type { AgyWorktreeTrust } from "./agy-worktree-trust.js";
import net from "node:net";
import type { AgentProfile } from "./agent-pool.js";
import {
  CODEX_ADD_DIR_IGNORED,
  detectIgnoredAddDir,
  extraLaunchArgsFor,
} from "./cli-adapter.js";
import { createAgentPane, labelWorkerRole, nameAgentPane } from "./pane-split.js";
import os from "node:os";
import path from "node:path";
import type {
  AgentRecord,
  HerdrErrorShape,
  HerdrResponse,
  HerdrSnapshot,
  ReadSource,
  WorkspaceRecord,
} from "./types.js";

export class HerdrError extends Error {
  constructor(
    public readonly method: string,
    public readonly code: string,
    message: string,
  ) {
    super(`herdr ${method}: ${code} ${message}`);
    this.name = "HerdrError";
  }
}

/** shell 還沒就緒（`agent_pane_busy`）時最多重試這麼久，每次間隔固定（與 `agent-start.ts` 相同）。 */
const PROFILE_BUSY_RETRY_MS = 15_000;
const PROFILE_BUSY_INTERVAL_MS = 500;

export function resolveSocketPath(): string {
  if (process.env.HERDR_SOCKET_PATH) return process.env.HERDR_SOCKET_PATH;
  if (process.env.HERDR_SESSION) {
    return path.join(
      os.homedir(),
      ".config",
      "herdr",
      "sessions",
      process.env.HERDR_SESSION,
      "herdr.sock",
    );
  }
  return path.join(os.homedir(), ".config", "herdr", "herdr.sock");
}

interface RequestOptions {
  timeoutMs?: number;
  retries?: number;
}

/** Newline-delimited JSON client. Each request gets a bounded fresh connection. */
/**
 * 每次送出 `agent.prompt` 留一行 console 紀錄（ISSUE-137）。沒有它，Herdr 日誌裡的請求 id（`herdr-discord-<毫秒>`）
 * 無法對回 bridge 送出的目標 pane。只記目標 pane、字數、時間，**不記 prompt 內容**。
 */
export function tracePromptRequest(
  kind: "prompt" | "prompt+wait" | "send-fallback",
  target: string,
  text: string,
): void {
  console.log(
    `agent.prompt ${kind} target=${target} chars=${text.length} ts=${Date.now()}`,
  );
}

export class HerdrClient {
  private workspaceNameCache = new Map<string, string | undefined>();
  private workspaceNameCacheAt = 0;
  constructor(
    private readonly socketPath = resolveSocketPath(),
    private readonly defaultTimeoutMs = 5000,
    private readonly reconnectBaseMs = 250,
    private agyTrust?: Pick<
      AgyWorktreeTrust,
      "beforeLaunch" | "beforeLaunchConfigured" | "cleanup"
    >,
  ) {}

  /** ISSUE-113：agy 的卡片 worktree 預先信任（沒有注入就不做任何事）。 */
  setAgyTrust(
    manager: Pick<
      AgyWorktreeTrust,
      "beforeLaunch" | "beforeLaunchConfigured" | "cleanup"
    >,
  ): void {
    this.agyTrust = manager;
  }
  prepareWorkspaceTrust(kind: string, paneId: string, cwd?: string): void {
    this.agyTrust?.beforeLaunch(kind, paneId, cwd);
  }
  prepareConfiguredDirectoryTrust(
    kind: string,
    paneId: string,
    cwd?: string,
  ): void {
    this.agyTrust?.beforeLaunchConfigured(kind, paneId, cwd);
  }
  cleanupWorkspaceTrust(cardId: string, cwd: string): void {
    this.agyTrust?.cleanup(cardId, cwd);
  }

  request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: RequestOptions = {},
  ): Promise<T> {
    const retries = options.retries ?? 2;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    return this.requestWithRetry<T>(method, params, timeoutMs, retries);
  }

  private async requestWithRetry<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    retries: number,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await this.requestOnce<T>(method, params, timeoutMs);
      } catch (error) {
        lastError = error;
        if (!isTransientSocketError(error) || attempt >= retries) throw error;
        await delay(this.reconnectBaseMs * 2 ** attempt);
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("herdr request failed");
  }

  private requestOnce<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      let buffer = "";
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        callback();
      };
      const timer = setTimeout(
        () => finish(() => reject(new Error(`herdr ${method} timed out`))),
        timeoutMs,
      );
      socket.once("connect", () => {
        socket.write(
          `${JSON.stringify({ id: `herdr-discord-${Date.now()}`, method, params })}\n`,
        );
      });
      socket.on("data", (chunk: Buffer | string) => {
        buffer += chunk.toString();
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        let response: HerdrResponse<T>;
        try {
          response = JSON.parse(line) as HerdrResponse<T>;
        } catch {
          finish(() =>
            reject(new Error(`herdr ${method} returned invalid JSON`)),
          );
          return;
        }
        if (response.error) {
          const error = response.error as HerdrErrorShape;
          finish(() =>
            reject(
              new HerdrError(
                method,
                error.code || "unknown_error",
                error.message || "request failed",
              ),
            ),
          );
          return;
        }
        finish(() => resolve(response.result as T));
      });
      socket.once("error", (error) => finish(() => reject(error)));
      socket.once("close", () => {
        if (!settled)
          finish(() =>
            reject(new Error(`herdr ${method} socket closed before response`)),
          );
      });
    });
  }

  async ping(): Promise<boolean> {
    try {
      await this.request("ping", {}, { timeoutMs: 1500, retries: 0 });
      return true;
    } catch {
      return false;
    }
  }

  async snapshot(): Promise<HerdrSnapshot> {
    return this.request<HerdrSnapshot>("session.snapshot");
  }

  async listWorkspaces(): Promise<WorkspaceRecord[]> {
    try {
      const result = await this.request<{ workspaces?: WorkspaceRecord[] }>(
        "workspace.list",
      );
      return normalizeArray<WorkspaceRecord>(result, "workspaces");
    } catch (error) {
      if (!(error instanceof HerdrError) || !isMissingMethod(error))
        throw error;
      const result = await this.snapshot();
      return result.workspaces ?? [];
    }
  }

  async listAgents(): Promise<AgentRecord[]> {
    const result = await this.request<{ agents?: AgentRecord[] }>("agent.list");
    return normalizeArray<AgentRecord>(result, "agents");
  }

  async liveAgent(paneId: string): Promise<AgentRecord | undefined> {
    return (await this.listAgentsWithWorkspaceNames()).find(
      (agent) => agent.pane_id === paneId,
    );
  }

  async listAgentsWithWorkspaceNames(): Promise<AgentRecord[]> {
    const agents = await this.listAgents();
    const now = Date.now();
    if (now - this.workspaceNameCacheAt > 10000) {
      try {
        const workspaces = await this.listWorkspaces();
        this.workspaceNameCache = new Map(
          workspaces.map((workspace) => [
            workspace.workspace_id,
            workspace.label || workspace.name,
          ]),
        );
        this.workspaceNameCacheAt = now;
      } catch {
        return agents;
      }
    }
    return agents.map((agent) => ({
      ...agent,
      workspace_name:
        agent.workspace_name || this.workspaceNameCache.get(agent.workspace_id),
    }));
  }

  /** 這個 client 自己為 profile worker 建立的 tab（pane id → tab id），只有這些 tab 可以依角色改名。 */
  private readonly ownWorkerTabs = new Map<string, string>();

  /** 顯示用：指派開始時標出 worker 的角色；失敗只警告。 */
  labelWorkerRole(paneId: string, role: string): Promise<void> {
    return labelWorkerRole(this, paneId, role, this.ownWorkerTabs.get(paneId));
  }

  async startProfile(
    lead: AgentRecord,
    profile: AgentProfile,
    name: string,
    onPane: (paneId: string, terminalId?: string) => void,
    onStarting?: () => void,
    beforeLaunch?: () => void,
  ): Promise<AgentRecord> {
    const liveLead = (await this.listAgents()).find(
      (a) =>
        a.pane_id === lead.pane_id &&
        a.terminal_id === lead.terminal_id &&
        a.workspace_id === lead.workspace_id,
    );
    if (!liveLead) throw new Error("Lead pane is stale; cannot create Worker");
    const cwd = liveLead.cwd || liveLead.foreground_cwd;
    if (!cwd)
      throw new Error(
        "Lead cwd unavailable; refusing to start Worker in an unrelated directory",
      );
    const result = await createAgentPane(
      this,
      {
        basePaneId: liveLead.pane_id,
        workspaceId: liveLead.workspace_id,
        cwd,
      },
      onStarting,
    );
    const pane = result.pane;
    if (
      typeof pane?.pane_id !== "string" ||
      !pane.pane_id ||
      pane.workspace_id !== lead.workspace_id
    )
      throw new Error("pane creation returned unexpected workspace/identity");
    onPane(
      pane.pane_id,
      typeof pane.terminal_id === "string" ? pane.terminal_id : undefined,
    );
    // pane 名稱用 pane id（好對照指令與 log）；角色在指派開始時才知道，到時再標在 tab（或共用 tab 時標在 pane）。
    await nameAgentPane(
      this,
      pane.pane_id,
      { kind: profile.kind, role: "worker", model: profile.model },
      result.tabId,
      pane.pane_id,
    );
    if (result.tabId) this.ownWorkerTabs.set(pane.pane_id, result.tabId);
    // ISSUE-098：剛分割出來的 pane，shell 可能還沒初始化完，Herdr 會以 agent_pane_busy 拒絕
    // （「target pane … is not an available shell」，與 ISSUE-067 同一個錯誤）。這個錯誤代表什麼都還沒
    // 啟動，所以只對它短暫重試（有上限）；其他任何錯誤都立刻失敗，不重試。
    const retryDeadline = Date.now() + PROFILE_BUSY_RETRY_MS;
    beforeLaunch?.();
    this.prepareWorkspaceTrust(profile.kind, pane.pane_id, cwd);
    const extra = extraLaunchArgsFor(profile.kind, cwd);
    for (;;) {
      beforeLaunch?.();
      try {
        await this.request(
          "agent.start",
          {
            pane_id: pane.pane_id,
            name,
            kind: profile.kind,
            args: [
              ...(profile.args || []),
              ...(profile.model ? [profile.modelFlag!, profile.model] : []),
              ...extra,
            ],
            timeout_ms: 30000,
          },
          { retries: 0, timeoutMs: 35000 },
        );
        break;
      } catch (error) {
        const busy =
          error instanceof HerdrError && error.code === "agent_pane_busy";
        if (!busy || Date.now() + PROFILE_BUSY_INTERVAL_MS > retryDeadline) {
          if (
            extra.length &&
            detectIgnoredAddDir(error instanceof Error ? error.message : "")
          )
            throw new Error(CODEX_ADD_DIR_IGNORED);
          throw error;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, PROFILE_BUSY_INTERVAL_MS),
        );
      }
    }
    const agent = (await this.listAgentsWithWorkspaceNames()).find(
      (a) => a.pane_id === pane.pane_id,
    );
    if (extra.length && !agent?.agent) {
      // codex 拒絕 --add-dir 時直接結束；不退回成沒有該參數的啟動。
      const text = await this.readAgent(pane.pane_id).catch(() => "");
      if (detectIgnoredAddDir(text)) throw new Error(CODEX_ADD_DIR_IGNORED);
    }
    if (!agent)
      throw new Error(
        `started Agent not visible in ${pane.pane_id}; inspect before retrying`,
      );
    return agent;
  }

  /** 直接送按鍵（不附 Enter），用於 Codex 核准提示的 y／esc 快捷鍵。 */
  async sendKeys(target: string, keys: string[]): Promise<void> {
    await this.request(
      "pane.send_keys",
      { pane_id: target, keys },
      { retries: 0 },
    );
  }

  async sendInput(target: string, text: string): Promise<void> {
    await this.request("pane.send_input", {
      pane_id: target,
      text,
      keys: ["enter"],
    });
  }

  async readAgent(
    target: string,
    source: ReadSource = "recent_unwrapped",
    lines = 80,
  ): Promise<string> {
    const result = await this.request<Record<string, unknown>>("agent.read", {
      target,
      source,
      lines,
    });
    const read = result.read as { text?: string } | undefined;
    return read?.text ?? (typeof result.text === "string" ? result.text : "");
  }

  /** Use the documented prompt method, with compatibility for herdr-hail's agent.send. */
  async promptAgent(target: string, text: string): Promise<void> {
    tracePromptRequest("prompt", target, text);
    try {
      await this.request("agent.prompt", { target, text }, { retries: 0 });
    } catch (error) {
      if (!(error instanceof HerdrError) || !isMissingMethod(error))
        throw error;
      await this.request("agent.send", { target, text }, { retries: 0 });
    }
  }

  /** Atomically submit a normal prompt and wait for this prompt's first settled lifecycle. */
  async promptAgentAndWait(
    target: string,
    text: string,
    timeoutMs: number,
  ): Promise<AgentRecord | undefined> {
    tracePromptRequest("prompt+wait", target, text);
    try {
      const result = await this.request<{ agent?: AgentRecord }>(
        "agent.prompt",
        {
          target,
          text,
          // Herdr 在同一個 agent.prompt request 內等待本次 prompt 的 settled lifecycle。
          wait: {
            until: ["idle", "done", "blocked"],
            timeout_ms: timeoutMs,
          },
        },
        // Socket request 多保留 5 秒處理協定／傳輸開銷；不是 Agent 工作時間。
        { timeoutMs: timeoutMs + 5000, retries: 0 },
      );
      return result.agent;
    } catch (error) {
      if (!(error instanceof HerdrError) || !isMissingMethod(error))
        throw error;
      await this.promptAgent(target, text);
      // 舊版 Herdr 沒有 prompt(wait)，才拆成發送後再等待。
      return this.waitAgent(
        target,
        ["idle", "done", "blocked", "unknown"],
        timeoutMs,
      );
    }
  }

  /** Deliver an approval to older Herdr versions without bypassing Herdr's API. */
  async sendAgent(
    target: string,
    text: string,
    options: RequestOptions = {},
  ): Promise<void> {
    try {
      await this.request("agent.send", { target, text }, options);
    } catch (error) {
      if (!(error instanceof HerdrError) || !isMissingMethod(error))
        throw error;
      try {
        tracePromptRequest("send-fallback", target, text);
        await this.request("agent.prompt", { target, text }, options);
      } catch (promptError) {
        // Herdr 0.8 removed the legacy agent.send method and deliberately
        // rejects agent.prompt while blocked. Its official raw pane API is
        // the portable compatibility path for a deliberate blocked reply.
        if (
          !(promptError instanceof HerdrError) ||
          promptError.code !== "agent_blocked"
        )
          throw promptError;
        await this.request(
          "pane.send_input",
          {
            pane_id: target,
            text,
            keys: ["enter"],
          },
          options,
        );
      }
    }
  }

  async waitAgent(
    target: string,
    until: string[] = ["idle", "done", "blocked"],
    timeoutMs = 120000,
  ): Promise<AgentRecord | undefined> {
    // 直接呼叫 agent.wait 時的 Herdr lifecycle timeout；orchestration 會傳入
    // approvalTimeoutMs，而非使用此處的 120 秒預設值。
    const result = await this.request<{ agent?: AgentRecord }>(
      "agent.wait",
      {
        target,
        until,
        timeout_ms: timeoutMs,
      },
      { timeoutMs: timeoutMs + 5000, retries: 0 },
    );
    return result.agent;
  }

  /**
   * Claude Code 會把貼上的圖片路徑轉成 [Image #n] 附件，並吞掉 agent.prompt 的 Enter，
   * 文字停在輸入框。偵測到輸入框仍有附件標記且 Agent 未工作時補送一次 Enter。
   */
  async submitStuckImagePrompt(
    target: string,
    attempts = 15,
    intervalMs = 1000,
  ): Promise<boolean> {
    for (let i = 0; i < attempts; i++) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      const text = await this.readAgent(target, "visible", 60).catch(() => "");
      if (!hasPendingImageInput(text)) continue;
      const agent = await this.liveAgent(target).catch(() => undefined);
      if (
        !agent?.agent?.toLowerCase().includes("claude") ||
        agent.agent_status === "working"
      )
        return false;
      await this.request(
        "agent.send_keys",
        { target, keys: ["enter"] },
        { retries: 0 },
      );
      return true;
    }
    return false;
  }

  async cancelAgent(target: string): Promise<void> {
    // A lost acknowledgement must not repeat Ctrl-C against later work.
    await this.request(
      "agent.send_keys",
      { target, keys: ["ctrl+c"] },
      { retries: 0 },
    );
  }
}

function normalizeArray<T>(result: Record<string, unknown>, key: string): T[] {
  const value = result[key];
  return Array.isArray(value) ? (value as T[]) : [];
}

function isMissingMethod(error: HerdrError): boolean {
  // Herdr 0.9 reports a removed method as invalid_request "unknown variant".
  return (
    ["method_not_found", "unknown_method", "unsupported_method"].includes(
      error.code,
    ) ||
    (error.code === "invalid_request" && /unknown variant/.test(error.message))
  );
}

function isTransientSocketError(error: unknown): boolean {
  if (error instanceof HerdrError) return false;
  if (!(error instanceof Error)) return true;
  const code = (error as NodeJS.ErrnoException).code;
  return (
    !code ||
    [
      "ECONNREFUSED",
      "ENOENT",
      "EPIPE",
      "ECONNRESET",
      "ETIMEDOUT",
      "EHOSTUNREACH",
      "ENOTFOUND",
    ].includes(code)
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** 輸入框（最後兩條分隔線之間）仍含 Claude 的 [Image #n] 附件標記。 */
export function hasPendingImageInput(screen: string): boolean {
  const lines = screen.split("\n");
  const rules = lines
    .map((line, index) => (/^\s*─{10,}\s*$/.test(line) ? index : -1))
    .filter((index) => index >= 0);
  if (rules.length < 2) return false;
  const input = lines.slice(
    rules[rules.length - 2] + 1,
    rules[rules.length - 1],
  );
  return input.some((line) => /\[Image #\d+\]/.test(line));
}
