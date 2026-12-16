// H2 自動撿卡的接線層（ISSUE-096 第二部分）：把 `src/autopick.ts` 的 `AutopickSteps` 接到真的 Herdr 與
// 本機 console 指令。所有外部依賴都經 `AutopickWiringDeps` 注入，所以可以單元測試。
//
// 為什麼用 console 指令：`card assign／commit／pr／loop` 的每個守門都在指令裡，自動流程走同一條路，
// 不另開後門。為了不動到使用者自己的 console 路由，自動流程用另一個使用者 id（`autopick`）。

import { autopickLeadLabel } from "./policy.js";
import { doneAsReady, waitUntilReady } from "./agent-ready.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { startAgentInPane, type AgentStartPort } from "./agent-start.js";
import type { AutopickJob, AutopickSteps } from "./autopick.js";
import type { RoleCleanupReason } from "./card-role-session.js";
import { remoteCleanupPendingItems } from "./remote-snapshot.js";
import type { AgentRecord } from "./types.js";

export const AUTOPICK_USER = "autopick";

/**
 * worktree 卡（非 readonly）的來源：autopick 不再為它開 workspace、也不啟動 agent。
 * `card assign --worktree` 只需要來源的工作目錄與 agent 種類，真正的 Lead 是它在 worktree workspace 啟動的那一個。
 * 不開來源 workspace 的原因：Herdr 對同一個 repo 的 workspace 分組，第一個（主要）workspace 在還有 linked
 * worktree workspace 時不能單獨關閉（`workspace_group_close_required`），來源 workspace 一旦變成主要的就關不掉。
 */
export interface WorktreeSource {
  repoPath: string;
  kind: string;
  /** 本機 Lead 的額外啟動參數（modelFlag／model／level args，ISSUE-231）。 */
  args?: string[];
}

/** 給 `prepareCardWorktree` 用的來源紀錄：它只讀工作目錄與種類，不需要真的有一個執行中的 agent。 */
export function sourceLeadRecord(source: WorktreeSource): AgentRecord {
  return {
    pane_id: "",
    terminal_id: "",
    workspace_id: "",
    tab_id: "",
    agent: source.kind,
    agent_status: "idle",
    cwd: source.repoPath,
    foreground_cwd: source.repoPath,
  };
}

export interface AutopickWiringDeps {
  startRemoteLead?: (job: AutopickJob) => Promise<{ agent: AgentRecord; cleanup(reason?: RoleCleanupReason): Promise<unknown>; afterTurn(): Promise<void> }>;
  registerRemoteLead?: (cardId: string, lead: { agent: AgentRecord; afterTurn(): Promise<void> }) => void;
  clearRemoteLead?: (cardId: string) => void;
  /** ISSUE-235：遠端 Lead 收尾後仍有項目沒清成（workspace／trust／directory）時，把固定標籤記到卡片；不提供就只留 console。 */
  recordRemoteCleanupPending?: (cardId: string, machine: string, pending: string[]) => void;
  validateJob?: (job: AutopickJob) => void | Promise<void>;
  /** 依有效 Lead 解析啟動參數（model／level）；未提供或空陣列時不加參數。 */
  leadArgs?: (job: AutopickJob) => string[] | undefined;
  /** 有提供時，worktree 卡的來源 workspace 不啟動 agent，改把來源登記起來（readonly 卡仍照舊啟動 Lead）。 */
  registerWorktreeSource?: (cardId: string, source: WorktreeSource) => void;
  port: AgentStartPort;
  /** 以自動撿卡的身分執行一個 console 指令（例如 `card commit <id>`），回傳印出的文字；失敗丟錯誤。 */
  command(text: string): Promise<string>;
  recordLeadWorkspace(cardId: string, workspaceId: string, label: string): void;
  taskIdForCard(cardId: string): string | undefined;
  taskState(taskId: string): { state: string; detail?: string } | undefined;
  cardStatus(cardId: string): string | undefined;
  /** 非空的 workspace 白名單：新開的 workspace 不在名單內，第一版不支援。 */
  allowedWorkspaceIds: string[];
  sleep(ms: number): Promise<void>;
  now(): number;
  readyTimeoutMs?: number;
  readyPollMs?: number;
  taskTimeoutMs?: number;
  cardDoneTimeoutMs?: number;
  pollMs?: number;
}

const TERMINAL = ["completed", "failed", "cancelled"];

export function createAutopickSteps(deps: AutopickWiringDeps): AutopickSteps {
  // 共用的等待只認 idle；Lead 啟動後 working → done 也算就緒（見 doneAsReady）。
  const readyPort = doneAsReady(deps.port);
  const pollMs = deps.pollMs ?? 3000;
  const taskTimeoutMs = deps.taskTimeoutMs ?? 45 * 60 * 1000;
  // ISSUE-095：卡片檔每 60 秒才同步一次，所以要等得比一個掃描週期久。
  const cardDoneTimeoutMs = deps.cardDoneTimeoutMs ?? 150 * 1000;

  async function waitFor<T>(
    timeoutMs: number,
    check: () => T | undefined,
  ): Promise<T | undefined> {
    const deadline = deps.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value !== undefined) return value;
      if (deps.now() >= deadline) return undefined;
      await deps.sleep(pollMs);
    }
  }

  return {
    async startLead(job: AutopickJob) {
      await deps.validateJob?.(job);
      if (job.leadSpec?.machine && job.leadSpec.machine !== "local") {
        if (job.card.mode !== "readonly") throw new Error("遠端 Lead 目前僅支援 mode: readonly");
        if (!deps.startRemoteLead) throw new Error("遠端 Lead 尚未實作，未 fallback 到本機");
        const remote = await deps.startRemoteLead(job);
        // ISSUE-235：清理回傳的「（cleanup_pending：…）」原本被丟掉；有沒清成的項目就記到卡片，不影響後續流程。
        const cleanup = async (reason: RoleCleanupReason) => {
          const note = await remote.cleanup(reason);
          const pending = remoteCleanupPendingItems(note);
          const machine = typeof remote.agent.machine === "string" ? remote.agent.machine : undefined;
          if (pending.length && machine)
            try {
              deps.recordRemoteCleanupPending?.(job.card.id, machine, pending);
            } catch (error) {
              console.error(`自動撿卡：遠端清理待處理記錄失敗（${job.card.id}）：${error instanceof Error ? error.message : String(error)}`);
            }
        };
        try {
          deps.registerRemoteLead?.(job.card.id, remote);
          await deps.command(`wk use ${remote.agent.workspace_id}`);
          await deps.command(`agent use ${remote.agent.pane_id}`);
        } catch (error) {
          deps.clearRemoteLead?.(job.card.id);
          await cleanup("before_dispatch_failure").catch(() => undefined);
          throw error;
        }
        return { cleanupOnExit: true, close: async (reason?: RoleCleanupReason) => {
          deps.clearRemoteLead?.(job.card.id);
          await cleanup(reason ?? "completed");
        } };
      }
      if (deps.allowedWorkspaceIds.length)
        throw new Error(
          "workspace 白名單（allowedWorkspaceIds）非空時，自動撿卡新開的 workspace 不在名單內，第一版不支援",
        );
      let stat: fs.Stats;
      try {
        stat = fs.statSync(job.repoPath);
      } catch {
        throw new Error(`repo 路徑不存在：${job.repoPath}`);
      }
      if (!stat.isDirectory())
        throw new Error(`repo 路徑不是資料夾：${job.repoPath}`);

      const launchArgs = deps.leadArgs?.(job) ?? [];
      if (job.card.mode !== "readonly" && deps.registerWorktreeSource) {
        // 有 worktree 的卡：不開來源 workspace、不啟動 agent；真正的 Lead 由 `card assign --worktree` 在 worktree workspace 啟動。
        deps.registerWorktreeSource(job.card.id, {
          repoPath: job.repoPath,
          kind: job.lead,
          ...(launchArgs.length ? { args: launchArgs } : {}),
        });
        return { close: async () => {} };
      }
      const label = autopickLeadLabel(job.lead, job.card.id);
      const created = (await deps.port.request("workspace.create", {
        cwd: job.repoPath,
        label,
        focus: false,
      })) as {
        workspace?: { workspace_id?: string };
        root_pane?: { pane_id?: string };
      };
      const workspaceId = created.workspace?.workspace_id;
      const paneId = created.root_pane?.pane_id;
      if (!workspaceId || !paneId)
        throw new Error("workspace.create 的回應缺少 workspace 或 pane id");
      const close = async () => {
        try {
          await deps.port.request("workspace.close", {
            workspace_id: workspaceId,
          });
        } catch (error) {
          // Merge cleanup may already have closed this Lead before loop returns.
          // Only confirmed absence is success; query failures and other close errors retain the original failure.
          const current = (await deps.port
            .request("workspace.list")
            .catch(() => undefined)) as
            { workspaces?: { workspace_id: string }[] } | undefined;
          if (
            Array.isArray(current?.workspaces) &&
            current.workspaces.every(
              (w) => typeof w?.workspace_id === "string",
            ) &&
            !current.workspaces.some((w) => w.workspace_id === workspaceId)
          ) {
            console.warn(
              `autopick Lead ${job.card.id}: workspace already closed`,
            );
            return;
          }
          throw error;
        }
      };
      try {
        deps.recordLeadWorkspace(job.card.id, workspaceId, label);
        const lead = await startAgentInPane(deps.port, {
          paneId,
          kind: job.lead,
          name: `hdb-autopick-${randomUUID().slice(0, 8)}`,
          ...(launchArgs.length ? { args: launchArgs } : {}),
          cwd: job.repoPath,
        });
        const ready = await waitUntilReady(
          {
            panePort: readyPort,
            role: "Lead",
            readyTimeoutMs: deps.readyTimeoutMs,
            readyPollMs: deps.readyPollMs,
          },
          { paneId, terminalId: lead.terminal_id },
          lead.agent_status === "done"
            ? { ...lead, agent_status: "idle" }
            : lead,
        );
        if (!ready.ok)
          throw new Error(`Lead（${job.lead}）沒有就緒：${ready.reason}`);
        await deps.command(`wk use ${workspaceId}`);
        await deps.command(`agent use ${paneId}`);
      } catch (error) {
        // 還沒開始任何工作：不留下空的 workspace。
        await close().catch(() => undefined);
        throw error;
      }
      return { close };
    },

    command: (text) => deps.command(text),

    async waitTask(cardId) {
      const taskId = deps.taskIdForCard(cardId);
      if (!taskId) return { completed: false, detail: "找不到這張卡的 task" };
      let last = "unknown";
      const done = await waitFor(taskTimeoutMs, () => {
        const task = deps.taskState(taskId);
        if (!task) return undefined;
        last = task.state;
        // blocked 需要人回答，不等。
        if (TERMINAL.includes(task.state) || task.state === "blocked")
          return task;
        return undefined;
      });
      if (!done) return { completed: false, detail: `逾時，task 狀態 ${last}` };
      return {
        completed: done.state === "completed",
        detail: `${done.state}${done.detail ? `：${done.detail}` : ""}`,
      };
    },

    async waitCardDone(cardId) {
      const found = await waitFor(cardDoneTimeoutMs, () =>
        deps.cardStatus(cardId) === "done" ? true : undefined,
      );
      return found === true;
    },

    async loop(cardId, reviewer) {
      const text = await deps.command(
        `card loop ${cardId}${reviewer ? ` --agent ${reviewer}` : ""} --merge`,
      );
      // ISSUE-101：收到的是 `card loop` 印出的全部輸出（進度行在前、最後才是「loop 結束」），
      // 所以要找「以『loop 結束：』開頭、同一行含『已 merge』」的那一行，不能假設它在整段文字開頭。
      return {
        merged: /^loop 結束：.*已 merge/m.test(text),
        text,
      };
    },
  };
}
