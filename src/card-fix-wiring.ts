import {
  preflightRoles,
  resolveFlowRole,
  validateRoleSnapshot,
  type RoleContext,
  type RoleSnapshot,
} from "./card-role-assignment.js";
// `card fix` 的前提檢查與組裝（追蹤清單 F5 的 loop 手動版）：把卡片、worktree 索引、任務紀錄與 Herdr 接成一圈
// `runCardFix`。所有外部東西都由呼叫端注入。前提不符合就丟出說明原因的錯誤（卡片不動、不開任何 pane）。
// 不依賴作者的 pane（遠端 Lead 第 3 階段一之二，docs/remote-lead.md §3 D）：作者角色用 `roles.fixer`；沒有指定時，
// 用已記錄的 Lead 種類在本機 worktree 的新 workspace 啟動新作者。Lead 在遠端也不影響。成功後記錄 fixer 身分，
// 下一輪 `card review` 的作者改用它。修正只動 worktree，不讀 GitHub，所以不需要專案政策 L1 以上。

import type { Card } from "./card.js";
import type { CardAuthorResult } from "./card-author.js";
import type { CardFixer } from "./card-fixers.js";
import { withWorkspace, type LocalWorkspacePort } from "./card-workspace.js";
import { fixerAgentName } from "./card-fix-flow.js";
import type { OpenFinding } from "./card-fix.js";
import {
  runCardFix,
  type FixFlowDeps,
  type FixFlowResult,
} from "./card-fix-flow.js";
import { runRemoteCardFix, type StartRemoteRole } from "./card-fix-remote.js";
import { remoteRoleWork, trackRemoteWork } from "./machine-busy.js";
import type { CardWorktree } from "./card-worktrees.js";
import type { AgentRecord } from "./types.js";

export interface FixWiringDeps {
  roleContext?: RoleContext;
  /** 任務建立時凍結的角色快照（優先於磁碟卡片，防止任務中改寫卡片竄改約束）。 */
  taskRoleSnapshot?(taskId: string): RoleSnapshot | undefined;
  worktrees: { active(cardId: string): CardWorktree | undefined };
  assignments: { forCard(cardId: string): Array<{ taskId: string }> };
  /** 任務紀錄裡的 Lead：只用它的種類；它的 pane 不必存在、也可以在遠端。找不到回傳 undefined。 */
  taskLead(taskId: string): AgentRecord | undefined;
  /** task 內 implement 的 writer（`resolveCardAuthor`）。 */
  taskWriter(taskId: string): CardAuthorResult | undefined;
  /** 本機 worktree 的新 workspace（本機 fixer 的 pane 在這裡開）。 */
  workspace: LocalWorkspacePort;
  /** fixer 身分紀錄：成功後寫入，遠端 fixer 派工前讀取先前 fixer 的 session。 */
  fixers: { record(entry: CardFixer): void; forTask(cardId: string, taskId: string): CardFixer[] };
  now(): string;
  flow: FixFlowDeps;
  /** 遠端 fixer（ISSUE-171）：卡片 `roles.fixer` 指到開放寫入的 machine 時使用；沒給就拒絕遠端 fixer。 */
  remote?: { start: StartRemoteRole };
}

export async function fixCardWorktree(
  deps: FixWiringDeps,
  card: Card,
  options: { agent?: string; round: number; findings: OpenFinding[] },
): Promise<FixFlowResult> {
  const assignedTaskId = deps.assignments.forCard(card.id).at(-1)?.taskId;
  const snapshot = deps.taskRoleSnapshot
    ? assignedTaskId
      ? deps.taskRoleSnapshot(assignedTaskId)
      : undefined
    : card.roles
      ? preflightRoles(
          card.roles,
          deps.roleContext ?? { machineIds: [], profiles: [] },
        )
      : undefined;
  if (deps.taskRoleSnapshot && snapshot) validateRoleSnapshot(snapshot);
  const effectiveCard: Card = snapshot
    ? { ...card, roles: structuredClone(snapshot.roles) }
    : (() => {
        const copy = { ...card };
        delete copy.roles;
        return copy;
      })();
  const entry = deps.worktrees.active(card.id);
  if (!entry)
    throw new Error(
      `卡片 ${card.id} 沒有作用中的 worktree（作者要在那裡修正；用 \`card assign ${card.id} --worktree\` 建立）`,
    );

  const taskId = deps.assignments.forCard(card.id).at(-1)?.taskId;
  const lead = taskId ? deps.taskLead(taskId) : undefined;
  if (!taskId || !lead)
    throw new Error(
      `找不到卡片 ${card.id} 的 Lead 紀錄（最後一個任務的 Lead），無法決定新作者的種類`,
    );
  const remote = snapshot?.roles.fixer?.machine?.replace(/^local$/, "");
  const written = deps.taskWriter(taskId);
  // 遠端 fixer 要比對 writer 與先前 fixer 的 session：writer 不明就在建立任何東西之前拒絕。
  if (remote && !written?.ok) throw new Error(written ? written.reason : `找不到卡片 ${card.id} 的作者（implement writer 記錄），不派工給遠端 fixer`);
  const priorFixers = deps.fixers.forTask(card.id, taskId);
  if (remote && priorFixers.some((fixer) => !fixer.session))
    throw new Error("先前 fixer 的 session 不明，無法確認遠端 fixer 獨立性，不派工");
  const sessions = [...(written?.ok ? written.sessions : []), ...priorFixers.map((fixer) => fixer.session).filter((session): session is NonNullable<typeof session> => session !== undefined)];
  const input: Parameters<typeof runCardFix>[1] = {
    card: effectiveCard,
    round: options.round,
    findings: options.findings,
    author: {
      ...(lead.agent !== undefined ? { agent: lead.agent } : {}),
      paneId: "", // 本機 fixer 在新 workspace 建好後補上
      workspaceId: "",
      sessions,
    },
    worktreePath: entry.path,
    ...(snapshot?.roles.fixer
      ? {
          launch: resolveFlowRole(snapshot, "fixer", lead.agent, options.agent),
        }
      : {}),
    ...(options.agent !== undefined ? { requestedKind: options.agent } : {}),
  };
  const recordFixer = (result: FixFlowResult): FixFlowResult => {
    if (!result.ok || result.outcome.kind !== "fixed") return result;
    const next = "；下一輪 card review 會因 fixer 身分不明而拒絕";
    if (!result.fixer) return { ...result, warning: `fixer 的身分沒有取得，沒有記錄${next}` };
    try {
      deps.fixers.record({ cardId: card.id, taskId, round: options.round, ...result.fixer, headSha: result.outcome.headAfter, recordedAt: deps.now() });
    } catch (error) {
      return { ...result, warning: `fixer 身分記錄失敗（${error instanceof Error ? error.message : String(error)}）${next}` };
    }
    return result.fixer.session ? result : { ...result, warning: `fixer 的 session 不明，已照實記錄${next}` };
  };
  if (!remote)
    return recordFixer(
      await withWorkspace(
        deps.workspace,
        entry.path,
        fixerAgentName(card.id, options.round),
        (workspace) =>
          runCardFix(deps.flow, {
            ...input,
            author: { ...input.author, paneId: workspace.paneId, workspaceId: workspace.workspaceId },
          }),
        (result) => result.ok && result.paneKept === true,
      ),
    );
  // 卡片 fixer 在遠端（ISSUE-171）：執行中的 config 也必須仍開放這台機器的寫入與這個 agent 種類；舊快照允許的，目前配置可能已關閉。
  const open = deps.roleContext?.remoteMachines?.find((m) => m.id === remote);
  if (!open?.write) throw new Error("遠端修正失敗：machine 目前未開放寫入");
  if (!open.kinds.includes(input.launch?.kind ?? ""))
    throw new Error("遠端修正失敗：machine 目前未開放這個 agent 種類");
  if (!deps.remote) throw new Error("remote fixer 介面不存在，不開始修正");
  const start = deps.remote.start;
  // 準備與執行期間都算進該機器的進行中工作，普通斷線才會被擋下（與遠端 reviewer 相同）。
  return trackRemoteWork(
    remoteRoleWork,
    `card-fix:${card.id}:r${options.round}`,
    remote,
    () => {
      if (deps.roleContext?.isDisconnected?.(remote))
        throw new Error("遠端修正失敗：machine 已手動斷線");
      return runRemoteCardFix({ flow: deps.flow, start }, remote, input).then(recordFixer);
    },
  );
}
