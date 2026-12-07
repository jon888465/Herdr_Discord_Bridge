// 取得 review 用的 PR 材料（追蹤清單 F5 階段 3b）：head sha、動到的檔案清單、diff。全部唯讀（gh pr view／api），
// 不 merge、不留言、不改任何東西。目的是讓 reviewer 看到的內容和「這個 head sha」精確對得上：
// - 只 review 開著的 PR；
// - 以讀到的 base 與 head 取得固定版本的 diff，推送後的 review 也用這組 SHA 取檔案清單；
// - 手動 review 沿用 PR 檔案端點，清單仍須與固定版本的 diff 一致，再核對 PR 狀態與版本（ISSUE-239）；
// - 呼叫端剛推送過 commit 時帶「預期 head」：先等 PR 反映它，取得的 head 不是它就拒絕；
// - diff 標頭列出的路徑必須和檔案清單完全一致，對不上就拒絕，不猜；
// - 檔案數與 diff 大小有上限，超過就拒絕並說明要請 Lead 把需求重新切分（使用者 2026-11-04：diff 太大代表規劃切太大）。

import {
  GithubError,
  comparisonDiff,
  comparisonFiles,
  pullRequestFiles,
  pullRequestState,
  type Exec,
  type GithubRepo,
  type PullRequestState,
} from "./github.js";
export const MAX_REVIEW_FILES = 20;
/** ISSUE-111 raised this limit from 60,000 to 80,000. */
export const MAX_REVIEW_DIFF_CHARS = 80_000;
/** 等 PR head 變成預期 head 的最長時間與間隔（ISSUE-239）。 */
export const EXPECTED_HEAD_WAIT_MS = 60_000;
export const EXPECTED_HEAD_POLL_MS = 3_000;
/** head 在讀取期間改變時，整組讀取最多做幾次（含第一次）。 */
export const MAX_REVIEW_READ_ATTEMPTS = 3;

export interface ReviewFetchOptions {
  /** 呼叫端剛推送的 commit；有的話只接受這個 head 的材料。 */
  expectedHead?: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function reviewLimit(kind: "files" | "diff", actual: number) {
  const limit = kind === "files" ? MAX_REVIEW_FILES : MAX_REVIEW_DIFF_CHARS;
  return actual > limit
    ? { kind, actual, limit, excess: actual - limit }
    : undefined;
}

export type ReviewLimit = NonNullable<ReturnType<typeof reviewLimit>>;

export function reviewLimitError({ kind, actual, limit }: ReviewLimit): string {
  const reason =
    kind === "files"
      ? `PR 動到 ${actual} 個檔案，超過 review 上限 ${limit} 個`
      : `PR 的 diff 有 ${actual} 字元，超過 review 上限 ${limit}`;
  return `${reason}；請 Lead 把需求重新切分成較小的部分`;
}

export function deliveryLimitMessage({
  kind,
  actual,
  limit,
  excess,
}: ReviewLimit): string {
  const name = kind === "files" ? "MAX_REVIEW_FILES" : "MAX_REVIEW_DIFF_CHARS";
  const unit = kind === "files" ? "個檔案" : "字元";
  return `PR 預檢超限 ${name}：實測 ${actual} ${unit}，上限 ${limit}，超過 ${excess}；成果已保留`;
}

/** Only forward the fixed summary and its numeric fields to the card's notify target. */
export function deliveryLimitNotification(text: string): string | undefined {
  return /PR 預檢超限 (?:MAX_REVIEW_FILES：實測 \d+ 個檔案|MAX_REVIEW_DIFF_CHARS：實測 \d+ 字元)，上限 \d+，超過 \d+；成果已保留$/.exec(
    text,
  )?.[0];
}

export interface ReviewMaterial {
  /** PR 讀取當時的 head commit（完整 sha）；review 的判定要綁在它上面。 */
  headSha: string;
  /** PR 動到的路徑，改名的檔案新舊路徑都在。 */
  files: string[];
  diff: string;
}

const HEADER = /^diff --git a\/(\S+) b\/(\S+)$/;
const SHOWN = 5;

const refuse = (message: string): GithubError =>
  new GithubError("invalid", message);

const shown = (paths: string[]): string =>
  paths.length > SHOWN
    ? `${paths.slice(0, SHOWN).join("、")} 等 ${paths.length} 個`
    : paths.join("、");

async function openPullRequest(
  exec: Exec,
  repo: GithubRepo,
  number: number,
): Promise<PullRequestState> {
  const current = await pullRequestState(exec, repo, number);
  if (current.state !== "OPEN")
    throw refuse(
      `PR #${number} 已${current.state === "MERGED" ? " merge" : "關閉"}，不是開著的 PR，不需要 review`,
    );
  return current;
}

async function waitForHead(
  exec: Exec,
  repo: GithubRepo,
  number: number,
  expected: string,
  options: ReviewFetchOptions,
): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + EXPECTED_HEAD_WAIT_MS;
  const timedOut = () =>
    refuse(
      `PR 尚未反映剛推送的 commit（等了 ${EXPECTED_HEAD_WAIT_MS / 1000} 秒；預期 head ${expected.slice(0, 12)}）；請稍後重新執行`,
    );
  const boundedExec: Exec = (file, args) => {
    const remaining = deadline - now();
    if (remaining <= 0) throw timedOut();
    return exec(file, args, { timeoutMs: Math.ceil(remaining) });
  };

  while (now() < deadline) {
    let current: PullRequestState;
    try {
      current = await openPullRequest(boundedExec, repo, number);
    } catch (error) {
      if (now() >= deadline) throw timedOut();
      throw error;
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    if (current.headSha === expected) return;
    await sleep(Math.min(EXPECTED_HEAD_POLL_MS, remaining));
  }
  throw timedOut();
}

/** 一組完整的讀取；base 或 head 在中途改變回 `undefined`。 */
async function readMaterial(
  exec: Exec,
  repo: GithubRepo,
  number: number,
  expectedHead: string | undefined,
): Promise<ReviewMaterial | undefined> {
  const before = await openPullRequest(exec, repo, number);

  const listed =
    expectedHead === undefined
      ? await pullRequestFiles(exec, repo, number)
      : await comparisonFiles(exec, repo, before);
  if (!listed.complete)
    throw refuse(
      "PR 動到的檔案多到無法取得完整清單；請 Lead 把需求重新切分成較小的部分",
    );
  const files = [...new Set(listed.files)];
  if (files.length === 0)
    throw refuse("PR 沒有動到任何檔案，沒有東西可以 review");
  const fileLimit = reviewLimit("files", files.length);
  if (fileLimit) throw refuse(reviewLimitError(fileLimit));

  let diff: string;
  try {
    diff = await comparisonDiff(exec, repo, before);
  } catch (error) {
    if (error instanceof GithubError && /maxBuffer/i.test(error.message))
      throw refuse(
        `PR 的 diff 太大（超過可讀取的上限）；請 Lead 把需求重新切分成較小的部分`,
      );
    throw error;
  }
  if (diff.trim() === "")
    throw refuse("PR 的 diff 是空的，沒有東西可以 review");
  const diffLimit = reviewLimit("diff", diff.length);
  if (diffLimit) throw refuse(reviewLimitError(diffLimit));

  const inDiff = new Set<string>();
  for (const line of diff.split("\n")) {
    if (!line.startsWith("diff --git ")) continue;
    const match = HEADER.exec(line);
    if (!match)
      throw refuse(`無法解析 diff 標頭，不猜測檔案清單：${line.slice(0, 120)}`);
    inDiff.add(match[1]);
    inDiff.add(match[2]);
  }
  const missing = files.filter((file) => !inDiff.has(file));
  const extra = [...inDiff].filter((file) => !files.includes(file));

  // review F8：先確認讀取前後是同一個版本。版本變了就整組重讀（清單可能屬於另一個 head）；
  // 版本穩定時清單仍對不上，才是真的不符，直接拒絕。
  const after = await openPullRequest(exec, repo, number);
  if (after.headSha !== before.headSha || after.baseSha !== before.baseSha)
    return undefined;
  if (missing.length > 0 || extra.length > 0)
    throw refuse(
      `PR 的 diff 與檔案清單對不上${missing.length ? `：diff 裡沒有 ${shown(missing)}` : ""}${extra.length ? `${missing.length ? "；" : "："}diff 多出 ${shown(extra)}` : ""}`,
    );
  // 手動 review 的清單來自 PR 檔案端點（不綁 SHA，review F9）。材料只在清單與固定 SHA 的 diff
  // 路徑完全一致時採用，所以 review 的內容一律來自 before 的 base／head。
  return { headSha: before.headSha, files, diff };
}

export async function fetchReviewMaterial(
  exec: Exec,
  repo: GithubRepo,
  number: number,
  options: ReviewFetchOptions = {},
): Promise<ReviewMaterial> {
  const expected = options.expectedHead;
  if (expected !== undefined)
    await waitForHead(exec, repo, number, expected, options);
  for (let attempt = 0; attempt < MAX_REVIEW_READ_ATTEMPTS; attempt++) {
    const material = await readMaterial(exec, repo, number, expected);
    if (!material) continue;
    if (expected !== undefined && material.headSha !== expected)
      throw refuse(
        `PR 的 head（${material.headSha.slice(0, 12)}）不是剛推送的 commit（${expected.slice(0, 12)}），不拿它當修正後的版本 review；請確認 PR 後重新執行`,
      );
    return material;
  }
  throw refuse(
    "讀取期間 PR 有新的 commit，這次取得的內容對不上單一 head；請重新執行",
  );
}

/** `ReviewWiringDeps.fetchMaterial` 的實作；`clock` 只給測試換掉等待。 */
export const reviewMaterialFetcher =
  (exec: Exec, clock: Pick<ReviewFetchOptions, "sleep" | "now"> = {}) =>
  (
    repo: GithubRepo,
    number: number,
    expectedHead?: string,
  ): Promise<ReviewMaterial> =>
    fetchReviewMaterial(exec, repo, number, { ...clock, expectedHead });
