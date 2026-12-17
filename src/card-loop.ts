// 自動 loop（追蹤清單 F5-loop，使用者 2026-11-04 決定：`card loop <id>` 只做手動觸發、push 自動、
// 「每次審查最多 2 輪」＝同一個 head 的 review 最多試 2 次）：review → fix → push → review …，
// 直到 `pass`，或遇到任何需要人的情況就**停下來、退回人工**。這裡只有狀態機；review、fix、push、讀卡片、
// 回報都由呼叫端注入，所以可以單獨測試。
//
// 停止條件（一律退回人工，不再自動往下）：
// - review 輪次到上限（預設 3，使用者 2026-11-04 由 5 改為 3）還沒通過；
// - 同一個 head 的 review 連續 inconclusive 兩次；
// - review、fix 或 push 丟出錯誤（前提不符、Agent 啟動失敗、卡在啟動提示、PR 已關閉或 merge…）；
// - 一圈修正失敗（沒有新 commit、回覆不合格、留下未提交修改…）；
// - 修正動到敏感路徑：commit 留在 worktree、**不 push**（F6，沒有第二個身分的替代保護）；
// - 使用者要求停止（只在步驟之間生效，不會打斷進行中的步驟）。
// 每一步的結果都即時回報；回報失敗不會中斷 loop。

import { MAX_LOOP_ROUNDS } from "./card-fix.js";
import { BranchBehindError } from "./card-merge.js";

const MAX_BRANCH_SYNCS = 2;

export type LoopVerdict = "pass" | "changes_requested" | "inconclusive";

/** 卡片目前的 review 狀況（來自卡片內文的 `## Review 發現`）。 */
export interface LoopView {
  /** 最新一輪整體 review 的輪次；還沒 review 過是 0。 */
  latestRound: number;
  latestVerdict?: LoopVerdict;
  latestHeadSha?: string;
  /** 目前 open 的 finding 數。 */
  openFindings: number;
}

export interface LoopSteps {
  view(): LoopView;
  prHead?(): Promise<string | undefined>;
  /**
   * 做一次 review 並寫進卡片；前提不符等問題以丟錯誤表示。推送或同步後，
   * review 的材料必須來自 `expectedHead`（ISSUE-239、ISSUE-274）。
   */
  review(expectedHead?: string): Promise<{ text: string; verdict: LoopVerdict }>;
  /** 把 open 的 findings 交給新作者修一圈（成功時 commit 在 worktree、finding 標 fixed）；沒開始以丟錯誤表示。 */
  fix(): Promise<
    | { kind: "fixed"; text: string; sensitivePaths: string[] }
    | { kind: "failed"; text: string }
  >;
  /** 把新 commit push 到既有的 PR。 */
  push(): Promise<{ text: string; headSha?: string }>;
  stopRequested(): boolean;
  notify(text: string): Promise<void>;
  /**
   * `--merge` 才用：等這張卡 PR 的 CI 跑完（有逾時；等的過程中看到停止要求就回 `cancelled`）。
   * 只有 `success` 會繼續往 merge；`failure`、`timeout` 都退回人工。
   */
  waitCi?(): Promise<{
    state: "success" | "failure" | "timeout" | "cancelled";
    text: string;
  }>;
  /** `--merge` 才用：呼叫 `card merge`（它自己重新檢查所有條件）；不成立以丟錯誤表示，錯誤訊息列出原因。 */
  merge?(): Promise<{ text: string }>;
  /** 寫入已完成的同步事件，之後才開始新 head 的 review。 */
  recordSync?(oldHead: string, newHead: string): void;
}

export type LoopStopStep =
  | "cancel"
  | "limit"
  | "review"
  | "inconclusive"
  | "fix"
  | "sensitive"
  | "push"
  | "head"
  | "ci"
  | "merge"
  | "behind";

export type LoopResult =
  | { status: "passed"; steps: number; merged?: true }
  | { status: "stopped"; step: LoopStopStep; reason: string; steps: number };

function message(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

function headPrefix(sha: string | undefined): string | undefined {
  return sha && /^[0-9a-f]{12}/i.test(sha)
    ? sha.slice(0, 12).toLowerCase()
    : undefined;
}

export async function runLoop(
  steps: LoopSteps,
  options: {
    maxRounds?: number;
    maxAttemptsPerHead?: number;
    /** review 通過後等 CI、全綠再 merge（`card loop --merge`）。 */
    merge?: boolean;
  } = {},
): Promise<LoopResult> {
  if (options.merge && (!steps.waitCi || !steps.merge))
    throw new Error("--merge 需要 waitCi 與 merge 兩個步驟");
  const maxRounds = options.maxRounds ?? MAX_LOOP_ROUNDS;
  const maxAttempts = options.maxAttemptsPerHead ?? 2;
  let count = 0;
  let syncs = 0;
  // push 之後的新 head 一定要先 review，即使還有 open 的 finding（作者可能略過了一筆）。
  let needsReview = false;
  // 最後一次推送或同步的 head；同一個 head 的重試沿用。
  let expectedHead: string | undefined;
  let inconclusiveStreak = steps.view().latestVerdict === "inconclusive" ? 1 : 0;

  const say = async (text: string): Promise<void> => {
    try {
      await steps.notify(text);
    } catch {
      /* 回報失敗不中斷 loop。 */
    }
  };
  const stop = (step: LoopStopStep, reason: string): LoopResult => ({
    status: "stopped",
    step,
    reason,
    steps: count,
  });
  const limit = (round: number): LoopResult =>
    stop(
      "limit",
      `已經 review 到第 ${round} 輪（總上限 ${maxRounds} 次）仍未通過，退回人工處理；bridge 不會再自動 review 或修正`,
    );
  const cancelled = (note = ""): LoopResult =>
    stop("cancel", `使用者要求停止（在步驟之間生效）${note}`);
  async function checkPassHead(view: LoopView): Promise<
    | { kind: "match" }
    | { kind: "error"; reason: string }
    | { kind: "mismatch"; reviewedHead: string | undefined; prHead: string }
  > {
    if (!steps.prHead) return { kind: "match" };
    const failure = (detail: string) => ({
      kind: "error" as const,
      reason: `無法取得 PR 目前的 head：${detail}；loop 已停止，沒有 merge`,
    });
    let sha: string | undefined;
    try {
      sha = await steps.prHead();
    } catch (error) {
      return failure(message(error));
    }
    if (!sha) return failure("PR head 為空");
    if (!/^[0-9a-f]{12,40}$/i.test(sha))
      return failure("PR head 格式無效，需要 12 至 40 碼十六進位字元");
    const prHead = sha.slice(0, 12).toLowerCase();
    const reviewedHead = headPrefix(view.latestHeadSha);
    return reviewedHead === prHead
      ? { kind: "match" }
      : { kind: "mismatch", reviewedHead, prHead };
  }

  const requireReview = async (
    head: { reviewedHead: string | undefined; prHead: string },
    context = "",
  ): Promise<void> => {
    const reviewed = head.reviewedHead ?? "缺少有效的 review head";
    await say(`${context}最新 pass 的 head（${reviewed}）與目前 PR head（${head.prHead}）不符；先重新 review，沒有 merge。`);
    needsReview = true;
    expectedHead = undefined;
    inconclusiveStreak = 0;
  };

  const stopForHead = async (reason: string): Promise<LoopResult> => {
    await say(reason);
    return stop("head", reason);
  };

  // 回傳 undefined 表示回到 loop 審查新 head。
  const passed = async (): Promise<LoopResult | undefined> => {
    if (!options.merge) return { status: "passed", steps: count };
    if (steps.stopRequested()) return cancelled("；review 已通過，沒有 merge");
    let ci: Awaited<ReturnType<NonNullable<LoopSteps["waitCi"]>>>;
    try {
      ci = await steps.waitCi!();
      count++;
    } catch (error) {
      return stop("ci", `等 CI 時出錯，沒有 merge：${message(error)}`);
    }
    await say(ci.text);
    if (ci.state === "cancelled")
      return cancelled("；review 已通過，沒有 merge");
    if (ci.state !== "success")
      return stop(
        "ci",
        ci.state === "failure"
          ? "CI 沒有全部通過，沒有 merge；review 已通過，請人看 CI"
          : "等 CI 逾時，沒有 merge；review 已通過，CI 好了之後可以手動 `card merge`",
      );
    if (steps.stopRequested()) return cancelled("；CI 已通過，沒有 merge");
    if (steps.prHead) {
      const head = await checkPassHead(steps.view());
      if (head.kind === "error") return stopForHead(head.reason);
      if (head.kind === "mismatch") {
        await requireReview(head, "等待 CI 期間，");
        return undefined;
      }
      if (steps.stopRequested()) return cancelled("；CI 已通過，沒有 merge");
    }
    try {
      const merged = await steps.merge!();
      count++;
      await say(merged.text);
    } catch (error) {
      if (!(error instanceof BranchBehindError))
        return stop("merge", `card merge 拒絕或失敗：${message(error)}`);
      if (steps.stopRequested()) return cancelled();
      if (syncs >= MAX_BRANCH_SYNCS)
        return stop("behind", "main 持續前進，已達分支落後自動同步上限（2 次），退回人工處理");
      const { latestRound } = steps.view();
      if (latestRound >= maxRounds)
        return stop("behind", `分支落後，已達 review 總上限（${maxRounds} 輪），無法同步後重新 review`);
      let newHead: string;
      try {
        newHead = await error.sync();
      } catch (syncError) {
        return stop("behind", `分支落後，同步失敗：${message(syncError)}`);
      }
      count++;
      syncs++;
      expectedHead = newHead;
      needsReview = true;
      inconclusiveStreak = 0;
      try {
        steps.recordSync?.(error.oldHead, newHead);
      } catch {
        return stop("behind", `分支已同步（${error.oldHead} → ${newHead}），但無法寫入流程紀錄`);
      }
      await say(`已同步 PR 分支：${error.oldHead} → ${newHead}。`);
      return undefined;
    }
    return { status: "passed", steps: count, merged: true };
  };

  // 安全閥：即使狀態機有疏漏也不會無限執行。
  const safety = (maxRounds + 2) * 4 + maxAttempts;
  for (let turn = 0; turn < safety; turn++) {
    if (steps.stopRequested()) return cancelled();
    const view = steps.view();
    if (!needsReview && view.latestVerdict === "pass") {
      const head = await checkPassHead(view);
      if (head.kind === "error") return stopForHead(head.reason);
      if (head.kind === "match") {
        const result = await passed();
        if (result) return result;
        continue;
      }
      await requireReview(head);
      if (steps.stopRequested()) return cancelled();
    }

    const fixNext =
      !needsReview &&
      view.latestVerdict === "changes_requested" &&
      view.openFindings > 0;

    if (fixNext) {
      if (view.latestRound >= maxRounds) return limit(view.latestRound);
      let fixed: Awaited<ReturnType<LoopSteps["fix"]>>;
      try {
        fixed = await steps.fix();
        count++;
      } catch (error) {
        return stop("fix", `修正沒有進行：${message(error)}`);
      }
      await say(fixed.text);
      if (fixed.kind === "failed")
        return stop(
          "fix",
          "這一圈修正沒有被採用（原因見上方回報）；沒有 push，請人處理",
        );
      if (fixed.sensitivePaths.length > 0)
        return stop(
          "sensitive",
          `修正動到敏感路徑：${fixed.sensitivePaths.join("、")}。新 commit 留在 worktree、沒有 push，請人檢查後再 \`card pr\``,
        );
      if (steps.stopRequested())
        return cancelled("；修正已 commit 在 worktree、還沒 push");
      try {
        const pushed = await steps.push();
        expectedHead = pushed.headSha;
        count++;
        await say(pushed.text);
      } catch (error) {
        return stop(
          "push",
          `push 失敗（fix 的 commit 還在 worktree，沒有推出去）：${message(error)}`,
        );
      }
      needsReview = true;
      inconclusiveStreak = 0;
      continue;
    }

    if (view.latestRound >= maxRounds) return limit(view.latestRound);
    let reviewed: Awaited<ReturnType<LoopSteps["review"]>>;
    try {
      reviewed = await steps.review(expectedHead);
      count++;
    } catch (error) {
      return stop("review", `review 沒有進行：${message(error)}`);
    }
    await say(reviewed.text);
    needsReview = false;
    if (reviewed.verdict === "pass") {
      expectedHead = undefined;
      if (steps.prHead) {
        const head = await checkPassHead(steps.view());
        if (head.kind === "error") return stopForHead(head.reason);
        if (head.kind === "mismatch") {
          await requireReview(head, "review 期間，");
          continue;
        }
      }
      const result = await passed();
      if (result) return result;
      continue;
    }
    if (reviewed.verdict === "inconclusive") {
      inconclusiveStreak++;
      if (inconclusiveStreak >= maxAttempts)
        return stop(
          "inconclusive",
          `同一個 head 的 review 連續 ${inconclusiveStreak} 次 inconclusive（沒有可修的結論），退回人工處理`,
        );
      continue;
    }
    inconclusiveStreak = 0;
  }
  return stop("limit", "超過步驟上限，退回人工處理");
}
