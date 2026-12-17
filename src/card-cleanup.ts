// 把 worktree 清理的結果記到卡片（`card cleanup` 與 PR merge 後的自動清理共用）：
// 流程紀錄 `cleanup_done`／`cleanup_pending`，以及 `## 異動專案` 的 `worktree 狀態`。

import { AUTOPICK_LEADS, autopickLeadLabel } from "./policy.js";
import type { CardStore } from "./card-store.js";
import type { CleanupResult } from "./card-worktree-flow.js";

export interface CleanupRecording {
  /** 卡片檔是否存在；不存在時什麼都不寫。 */
  exists: boolean;
  logError?: string;
  projectError?: string;
}

export function recordCleanupOnCard(
  store: CardStore | undefined,
  id: string,
  result: CleanupResult,
  now: () => string,
): CleanupRecording {
  if (!store || store.read(id).ok !== true) return { exists: false };
  const safeWorkspace = result.workspaceId.replace(/[^A-Za-z0-9_-]/g, "-");
  const logged = store.recordEvent(
    id,
    result.removed
      ? {
          event: "cleanup_done",
          result: "removed",
          time: now(),
          eventId: `${safeWorkspace}-cleanup-removed`,
        }
      : {
          event: "cleanup_pending",
          reason: result.reason,
          time: now(),
          eventId: `${safeWorkspace}-cleanup-pending`,
        },
  );
  // 卡片上的 `## 異動專案` 同步顯示 worktree 目前的狀況，讓人從卡片就看得到（保留中或已清理）。
  const project = store.recordProject(
    id,
    {
      machine: "local",
      repoPath: result.repoPath,
      branch: result.branch,
      worktreePath: result.path,
      worktreeState: result.removed ? "removed" : "kept_dirty",
    },
    now().slice(0, 10),
  );
  return {
    exists: true,
    ...(logged.ok ? {} : { logError: logged.error }),
    ...(project.ok ? {} : { projectError: project.error }),
  };
}

/** 成功收尾的第一段說明（`card cleanup` 與 merge 後的自動清理共用）。 */
export function describeRemoval(
  result: Extract<CleanupResult, { removed: true }>,
): string[] {
  if (result.via !== "missing")
    return [
      `已移除 worktree ${result.path}（workspace ${result.workspaceId}${result.via === "git" ? "；workspace 不存在或無法確認，改用 git 移除" : ""}）。`,
    ];
  const lines = [
    `worktree ${result.path} 的目錄已不存在，只更新紀錄（沒有移除任何檔案）。`,
  ];
  if (result.workspace === "closed")
    lines.push(`已關閉只剩空 shell 的 workspace ${result.workspaceId}。`);
  else if (result.workspace === "kept")
    lines.push(
      `workspace ${result.workspaceId} 沒有關閉（有 Agent、使用中的 pane 或無法確認）：${result.panes?.join("、") || "pane 清單讀取失敗"}。`,
    );
  else if (result.workspace === "unverified")
    lines.push(`無法確認 workspace ${result.workspaceId} 的現況，沒有關閉。`);
  return lines;
}

/** Only a persisted Lead identity and a current matching label authorize closing. */
export async function closeAutopickLead(
  store: CardStore | undefined,
  id: string,
  port: {
    listWorkspaces(): Promise<import("./types.js").WorkspaceRecord[]>;
    request(
      method: string,
      params?: Record<string, unknown>,
      options?: { retries?: number },
    ): Promise<unknown>;
  },
  cleanupCompleted = false,
  log?: (message: string) => void,
  info?: (message: string) => void,
): Promise<void> {
  const warnLog = log ?? console.warn;
  const infoLog = info ?? log ?? console.info;
  if (!store) return;
  try {
    const read = store.read(id);
    if (!read.ok) return;
    const card = read.card;
    if (card.status === "in_progress") return;
    if (!cleanupCompleted && !["done", "cancelled"].includes(card.status))
      return;
    const workspaceId = card.autopick_workspace_id;
    const label = card.autopick_workspace_label;
    if (!workspaceId || !label) return;
    if (!AUTOPICK_LEADS.some((kind) => label === autopickLeadLabel(kind, id))) {
      warnLog(`autopick Lead cleanup ${id}: invalid recorded label`);
      return;
    }
    const workspace = (await port.listWorkspaces()).find(
      (w) => w.workspace_id === workspaceId,
    );
    // workspace 已不存在是清理完成後的正常終態（每分鐘掃描都會遇到），不記警告（ISSUE-158）。
    if (!workspace) return;
    if (workspace.label !== label) {
      const mismatch = `autopick Lead cleanup ${id}: workspace ${workspaceId} label mismatch`;
      try {
        const cleared = store.clearAutopickWorkspace(id, {
          workspaceId,
          label,
        });
        if (!cleared.ok) {
          warnLog(
            `${mismatch}; failed to clear stale record: ${cleared.error}`,
          );
          return;
        }
        if (
          cleared.card.autopick_workspace_id === undefined &&
          cleared.card.autopick_workspace_label === undefined
        )
          infoLog(
            `${mismatch} (id reused); cleared stale autopick workspace record`,
          );
      } catch {
        warnLog(`${mismatch}; failed to clear stale record`);
      }
      return;
    }
    await port.request(
      "workspace.close",
      { workspace_id: workspaceId },
      { retries: 0 },
    );
  } catch {
    warnLog(`autopick Lead cleanup ${id}: lookup or close failed`);
  }
}
