import { isProfileAllowedOnMachine } from "./agent-pool.js";
import {
  preflightRoles,
  resolveFlowRole,
  validateRoleSnapshot,
  type RoleContext,
  type RoleSnapshot,
} from "./card-role-assignment.js";
import { chooseReviewerKind } from "./review-pane.js";
import type { CardAuthorResult } from "./card-author.js";
import type { CardFixer } from "./card-fixers.js";
import { withWorkspace, type LocalWorkspacePort } from "./card-workspace.js";
import { reviewerAgentName } from "./card-review-flow.js";
// `card review` 的前提檢查與組裝（追蹤清單 F5 階段 3d）：把卡片、worktree 索引、PR 索引、任務紀錄、政策、
// GitHub 與 Herdr 接成一次 `runCardReview`。所有外部東西都由呼叫端注入，所以前提檢查可以單獨測試。
// 前提不符合就丟出說明原因的錯誤（卡片不動、不開任何 pane）。

import path from "node:path";
import type { Card } from "./card.js";
import { projectName } from "./card-projects.js";
import type { CardPullRequest } from "./card-prs.js";
import type { ReviewRun } from "./card-review-command.js";
import type { ReviewMaterial } from "./card-review-fetch.js";
import { runCardReview, type ReviewFlowDeps } from "./card-review-flow.js";
import type { CardWorktree } from "./card-worktrees.js";
import { levelFor, type LoadedPolicy } from "./policy.js";
import { reviewOnRemote, type RemoteReviewDeps } from "./remote-checkout.js";
import { remoteRoleWork, trackRemoteWork } from "./machine-busy.js";

/** 啟動遠端 reviewer 前用即時狀態確認 machine 沒被手動斷線；`isDisconnected` 是即時查詢，不是建立 context 時的快照。 */
export function assertRemoteNotDisconnected(
  roleContext: { isDisconnected?: (id: string) => boolean } | undefined,
  machine: string,
): void {
  if (roleContext?.isDisconnected?.(machine))
    throw new Error("遠端 review 失敗：machine 已手動斷線");
}

export interface ReviewWiringDeps {
  roleContext?: RoleContext;
  remote?: RemoteReviewDeps;
  /** 任務建立時凍結的角色快照（優先於磁碟卡片，防止任務中改寫卡片竄改約束）。 */
  taskRoleSnapshot?(taskId: string): RoleSnapshot | undefined;
  worktrees: { active(cardId: string): CardWorktree | undefined };
  prs: { forCard(cardId: string): CardPullRequest[] };
  assignments: { forCard(cardId: string): Array<{ taskId: string }> };
  /** task 內 implement 的 writer（`resolveCardAuthor`）。 */
  taskWriter(taskId: string): CardAuthorResult | undefined;
  /** 每輪 `card fix` 成功後記下的 fixer；有的話下一輪 review 的作者改用最後一個 fixer。 */
  fixers: { forTask(cardId: string, taskId: string): CardFixer[] };
  workspace: LocalWorkspacePort;
  policy(): LoadedPolicy;
  fetchMaterial(
    repo: { owner: string; repo: string },
    number: number,
    expectedHead?: string,
  ): Promise<ReviewMaterial>;
  flow: ReviewFlowDeps;
}

export async function reviewCardPullRequest(
  deps: ReviewWiringDeps,
  card: Card,
  options: { agent?: string; round: number; expectedHead?: string },
): Promise<ReviewRun> {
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
      `卡片 ${card.id} 沒有作用中的 worktree（reviewer 要在那裡啟動；用 \`card assign ${card.id} --worktree\` 建立）`,
    );

  const project = projectName("local", path.basename(entry.repoPath));
  if (!project) throw new Error("無法由 repo 目錄名組出專案名稱");
  const loaded = deps.policy();
  if (levelFor(loaded.policy, project) === "L0")
    throw new Error(
      `專案 ${project} 的政策等級是 L0；review 要讀 GitHub，請在政策檔把它設成 L1 以上，可用 \`card policy ${project}\` 查看`,
    );

  const pr = deps.prs
    .forCard(card.id)
    .filter((item) => item.state === "OPEN")
    .at(-1);
  if (!pr)
    throw new Error(
      `卡片 ${card.id} 沒有開著的 PR；請先 \`card pr ${card.id}\`（review 的材料來自 PR）`,
    );

  const taskId = deps.assignments.forCard(card.id).at(-1)?.taskId;
  const written = taskId ? deps.taskWriter(taskId) : undefined;
  if (!written)
    throw new Error(`找不到卡片 ${card.id} 的作者（最後一個任務的 implement writer 記錄）`);
  if (!written.ok) throw new Error(written.reason);
  // 修正之後的作者是最後一個 fixer（同一個 task 內）；reviewer 要與 writer 和所有 fixer 都不同 session。
  const fixers = deps.fixers.forTask(card.id, taskId!);
  const unknown = fixers.find((fixer) => !fixer.session);
  if (unknown) throw new Error(`fixer（第 ${unknown.round} 輪）的 session 不明，無法確認 reviewer 與作者是不同 session，不放行`);
  const lastFixer = fixers.at(-1);
  const writer = lastFixer ? { kind: lastFixer.kind, session: lastFixer.session! } : written.author;
  const authorSessions = [...written.sessions, ...fixers.map((fixer) => fixer.session!)];

  const [owner, repo] = pr.repo.split("/");
  // 卡片 reviewer 在 remote：執行中的 config 也必須仍開放這台機器（REQ-20261111-remote-agy-role）。
  const remote = snapshot?.roles.reviewer?.machine?.replace(/^local$/, "");
  if (remote && deps.roleContext?.isDisconnected?.(remote))
    throw new Error("遠端 review 失敗：machine 已斷線，不會 fallback 到本機，連線後再重試");
  if (remote && !deps.roleContext?.remoteMachines?.some((m) => m.id === remote))
    throw new Error("遠端 review 失敗：machine 未開放卡片 review");
  if (remote && !deps.remote) throw new Error("remote reviewer 介面不存在，不開始 review");
  const material = await deps.fetchMaterial(
    { owner, repo },
    pr.number,
    options.expectedHead,
  );
  const flowInput: Parameters<typeof runCardReview>[1] = {
    card: effectiveCard,
    round: options.round,
    scope: "whole",
    pr: { number: pr.number, headSha: material.headSha },
    material: { files: material.files, diff: material.diff },
    author: {
      agent: writer.kind,
      paneId: "", // 新 workspace 建好後補上
      workspaceId: "",
      session: writer.session,
      sessions: authorSessions,
    },
    worktreePath: entry.path,
    ...(snapshot?.roles.reviewer
      ? {
          launch: resolveFlowRole(
            snapshot,
            "reviewer",
            chooseReviewerKind({ authorKind: writer.kind }).ok
              ? (
                  chooseReviewerKind({ authorKind: writer.kind }) as {
                    kind: string;
                  }
                ).kind
              : undefined,
            options.agent,
          ),
        }
      : {}),
    ...(options.agent !== undefined ? { requestedKind: options.agent } : {}),
  };
  // 舊快照允許的 kind，目前配置可能已不開放：啟動前重驗。
  if (remote && !deps.roleContext?.remoteMachines?.find((m) => m.id === remote)?.kinds.includes(flowInput.launch?.kind ?? ""))
    throw new Error("遠端 review 失敗：machine 目前未開放這個 agent 種類");
  const launch = flowInput.launch;
  if (remote && launch) {
    const current = deps.roleContext?.profiles.find((p) => p.id === launch.id);
    if (!isProfileAllowedOnMachine(launch, remote) || (current && !isProfileAllowedOnMachine(current, remote)))
      throw new Error("遠端 review 失敗：profile 不可在這個 machine 使用");
  }
  const result = remote
    ? await trackRemoteWork(remoteRoleWork, `card-review:${pr.repo}#${pr.number}`, remote, () => {
        // 先登記再用即時狀態重驗：fetchMaterial 期間 machine 可能已被斷線（review F9）。
        assertRemoteNotDisconnected(deps.roleContext, remote);
        return reviewOnRemote(deps.remote!, deps.flow, remote, { ...flowInput, prRepo: pr.repo, localWorktree: entry.path });
      })
    : await runInNewWorkspace(deps, flowInput, entry.path, card.id, options.round);
  return {
    pr: { number: pr.number, url: pr.url, headSha: material.headSha },
    result,
  };
}

function runInNewWorkspace(deps: ReviewWiringDeps, flowInput: Parameters<typeof runCardReview>[1], worktreePath: string, cardId: string, round: number): ReturnType<typeof runCardReview> {
  return withWorkspace(
    deps.workspace,
    worktreePath,
    reviewerAgentName(cardId, round),
    (created) => runCardReview(deps.flow, { ...flowInput, author: { ...flowInput.author, paneId: created.paneId, workspaceId: created.workspaceId } }),
    (result) => result.ok && result.paneKept === true,
  );
}
