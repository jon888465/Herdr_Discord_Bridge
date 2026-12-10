// GitHub／git 轉接層（追蹤清單 F3）：push 卡片分支、開 PR、查 PR 與 CI。
//
// 這是 bridge 第一次對外 push，所以刻意很窄：
// - 只能 push `card/<…>` 分支到 `origin`，用明確的 refspec，**永不強制、不帶任何旗標**；
// - 唯一的 fetch 是 `fetchRemoteBaseBranch`（預檢缺 base 時），只更新 `origin/<base>`，不強制；
// - 只做 gh 的 pr list／create／checks／view／diff、repo view，以及讀取 PR 檔案清單的 `gh api`（GET）；
//   **唯一的寫入例外是 `mergePullRequest`（L2 的 `card merge`）**：只合併呼叫端指定的 head（`--match-head-commit`），
//   永不帶 `--admin`／`--auto`／`--delete-branch`，不改任何設定；
// - 所有輸入送出前驗證；外部程式一律用參數陣列（不經 shell）；
// - 錯誤訊息先遮蔽機敏資料再截斷。
// 憑證用使用者現有的 `gh`／ssh 登入（使用者 2026-11-03 決定：L1 與 L2 都用現有登入）。

import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { redactSecrets } from "./redact.js";
import { screenSensitive } from "./redact-secrets.js";

export type Exec = (
  file: "git" | "gh",
  args: string[],
  options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal },
) => Promise<{ stdout: string }>;

export type GithubErrorCode =
  | "invalid"
  | "not_github"
  | "git_failed"
  | "push_failed"
  | "gh_failed"
  | "unexpected";

export class GithubError extends Error {
  constructor(
    public readonly code: GithubErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GithubError";
  }
}

const execFileAsync = promisify(execFile);
const EXEC_TIMEOUT_MS = 60_000;

/** 真正執行外部程式：不經 shell、不互動、逾時 60 秒。 */
export const defaultExec: Exec = async (file, args, options) => {
  const { stdout } = await execFileAsync(file, args, {
    cwd: options?.cwd,
    timeout: options?.timeoutMs ?? EXEC_TIMEOUT_MS,
    signal: options?.signal,
    ...(options?.timeoutMs !== undefined || options?.signal
      ? { killSignal: "SIGKILL" }
      : {}),
    maxBuffer: 2 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GH_PROMPT_DISABLED: "1",
      NO_COLOR: "1",
    },
  });
  return { stdout: String(stdout) };
};

const CONTROL = /[\u0000-\u001F\u007F]/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const CARD_BRANCH = /^card\/[A-Za-z0-9][A-Za-z0-9._-]{0,69}$/;
const BASE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const SHA = /^[0-9a-f]{7,40}$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const MAX_TITLE = 256;
const MAX_BODY = 10_000;

export interface GithubRepo {
  owner: string;
  repo: string;
}

const slug = (repo: GithubRepo): string => `${repo.owner}/${repo.repo}`;

function failureText(error: unknown): string {
  const record = (error ?? {}) as { stderr?: unknown; message?: unknown };
  const raw =
    typeof record.stderr === "string" && record.stderr.trim()
      ? record.stderr
      : typeof record.message === "string"
        ? record.message
        : "unknown error";
  return redactSecrets(raw.trim()).slice(0, 300);
}

async function run(
  exec: Exec,
  file: "git" | "gh",
  args: string[],
  code: GithubErrorCode,
): Promise<string> {
  try {
    return (await exec(file, args)).stdout;
  } catch (error) {
    throw new GithubError(
      code,
      `${file} ${args[0] === "-C" ? args[2] : args[0]} failed: ${failureText(error)}`,
    );
  }
}

function assertCardBranch(branch: string): void {
  if (
    !CARD_BRANCH.test(branch) ||
    branch.includes("..") ||
    branch.endsWith(".") ||
    branch.endsWith(".lock")
  )
    throw new GithubError(
      "invalid",
      `only card/<id> branches are allowed, got "${branch}"`,
    );
}

function assertAbsolute(value: string, label: string): void {
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    CONTROL.test(value) ||
    value.length > 1024
  )
    throw new GithubError("invalid", `${label} must be an absolute path`);
}

function assertNumber(value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > 9_999_999)
    throw new GithubError("invalid", "invalid pull request number");
}

/** `git@github.com:o/r.git`、`ssh://git@github.com/o/r.git`、`https://github.com/o/r(.git)`；其他一律 undefined。 */
export function parseGithubRemote(url: string): GithubRepo | undefined {
  const patterns = [
    /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/,
    /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?$/,
    /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(url.trim());
    if (match && OWNER.test(match[1]) && REPO_NAME.test(match[2]))
      return { owner: match[1], repo: match[2] };
  }
  return undefined;
}

export async function getRemoteRepo(
  exec: Exec,
  repoPath: string,
): Promise<GithubRepo> {
  assertAbsolute(repoPath, "repository path");
  const url = (
    await run(
      exec,
      "git",
      ["-C", repoPath, "remote", "get-url", "origin"],
      "git_failed",
    )
  ).trim();
  const parsed = parseGithubRemote(url);
  if (!parsed)
    throw new GithubError("not_github", "origin is not a github.com remote");
  return parsed;
}

export async function getDefaultBranch(
  exec: Exec,
  repo: GithubRepo,
): Promise<string> {
  const out = (
    await run(
      exec,
      "gh",
      [
        "repo",
        "view",
        slug(repo),
        "--json",
        "defaultBranchRef",
        "-q",
        ".defaultBranchRef.name",
      ],
      "gh_failed",
    )
  ).trim();
  if (!BASE_BRANCH.test(out) || out.includes(".."))
    throw new GithubError(
      "unexpected",
      "could not determine the default branch",
    );
  return out;
}

/** Resolve the live base used by card pr without fetching or modifying local refs. */
export async function cardPullRequestBase(
  exec: Exec,
  repo: GithubRepo,
  branch: string,
): Promise<{ base: string; sha: string }> {
  const open = (await findPullRequests(exec, repo, branch)).find(
    (pr) => pr.state === "OPEN",
  );
  const base = open
    ? (await pullRequestMergeState(exec, repo, open.number)).base
    : await getDefaultBranch(exec, repo);
  if (!BASE_BRANCH.test(base) || base.includes(".."))
    throw new GithubError("unexpected", "could not determine the PR base branch");
  const sha = (await run(
    exec, "gh",
    ["api", `repos/${slug(repo)}/git/ref/heads/${base}`, "--jq", ".object.sha"],
    "gh_failed",
  )).trim();
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new GithubError("unexpected", "could not determine the PR base commit");
  return { base, sha };
}

export async function cardPullRequestBaseHead(
  exec: Exec,
  repo: GithubRepo,
  branch: string,
): Promise<string> {
  return (await cardPullRequestBase(exec, repo, branch)).sha;
}

/**
 * 只更新 `origin/<base>` 追蹤分支以取得缺少的物件（ISSUE-240）：
 * 保留工作樹、本機分支與 FETCH_HEAD，停用子模組抓取及維護。
 */
export async function fetchRemoteBaseBranch(
  exec: Exec,
  repoPath: string,
  base: string,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<void> {
  assertAbsolute(repoPath, "repository path");
  if (!BASE_BRANCH.test(base) || base.includes(".."))
    throw new GithubError("invalid", "invalid base branch");
  await exec(
    "git",
    [
      "-C",
      repoPath,
      "fetch",
      "--no-tags",
      "--refmap=",
      "--no-prune",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "--no-auto-maintenance",
      "--no-write-commit-graph",
      "origin",
      `refs/heads/${base}:refs/remotes/origin/${base}`,
    ],
    { timeoutMs, signal },
  );
}

export interface BranchFacts {
  headSha: string;
  /** 比基準多幾個 commit。 */
  ahead: number;
  /** worktree 有未提交的修改（含未追蹤檔）。沒有 worktree 路徑時一律 false。 */
  dirty: boolean;
}

export async function branchFacts(
  exec: Exec,
  input: {
    repoPath: string;
    worktreePath?: string;
    branch: string;
    baseSha: string;
  },
): Promise<BranchFacts> {
  assertAbsolute(input.repoPath, "repository path");
  if (input.worktreePath !== undefined)
    assertAbsolute(input.worktreePath, "worktree path");
  assertCardBranch(input.branch);
  if (!SHA.test(input.baseSha))
    throw new GithubError("invalid", "invalid base sha");
  const ref = `refs/heads/${input.branch}`;
  const headSha = (
    await run(
      exec,
      "git",
      ["-C", input.repoPath, "rev-parse", ref],
      "git_failed",
    )
  ).trim();
  if (!FULL_SHA.test(headSha))
    throw new GithubError("unexpected", "unexpected rev-parse output");
  const countText = (
    await run(
      exec,
      "git",
      ["-C", input.repoPath, "rev-list", "--count", `${input.baseSha}..${headSha}`],
      "git_failed",
    )
  ).trim();
  const ahead = Number(countText);
  if (!Number.isInteger(ahead) || ahead < 0)
    throw new GithubError("unexpected", "unexpected rev-list output");
  const dirty = input.worktreePath
    ? (
        await run(
          exec,
          "git",
          ["-C", input.worktreePath, "status", "--porcelain"],
          "git_failed",
        )
      ).trim() !== ""
    : false;
  return { headSha, ahead, dirty };
}

/** push 已驗證的 commit 到 origin 的 `card/<…>` 分支，不帶任何旗標。 */
export async function pushBranch(
  exec: Exec,
  input: { repoPath: string; branch: string; headSha: string },
): Promise<void> {
  assertAbsolute(input.repoPath, "repository path");
  assertCardBranch(input.branch);
  if (!FULL_SHA.test(input.headSha))
    throw new GithubError("invalid", "invalid push commit sha");
  const refspec = `${input.headSha}:refs/heads/${input.branch}`;
  await run(
    exec,
    "git",
    ["-C", input.repoPath, "push", "origin", refspec],
    "push_failed",
  );
}

export interface PullRequestInfo {
  number: number;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  headSha: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new GithubError("unexpected", "unexpected non-JSON output from gh");
  }
}

const isState = (value: unknown): value is PullRequestInfo["state"] =>
  value === "OPEN" || value === "MERGED" || value === "CLOSED";

export async function findPullRequests(
  exec: Exec,
  repo: GithubRepo,
  branch: string,
): Promise<PullRequestInfo[]> {
  assertCardBranch(branch);
  const data = parseJson(
    await run(
      exec,
      "gh",
      [
        "pr",
        "list",
        "--repo",
        slug(repo),
        "--head",
        branch,
        "--state",
        "all",
        "--json",
        "number,url,state,headRefOid",
        "--limit",
        "10",
      ],
      "gh_failed",
    ),
  );
  if (!Array.isArray(data))
    throw new GithubError("unexpected", "unexpected gh pr list output");
  const found: PullRequestInfo[] = [];
  for (const item of data as Array<Record<string, unknown>>) {
    if (
      typeof item.number !== "number" ||
      typeof item.url !== "string" ||
      !isState(item.state) ||
      typeof item.headRefOid !== "string"
    )
      throw new GithubError("unexpected", "unexpected gh pr list entry");
    found.push({
      number: item.number,
      url: item.url,
      state: item.state,
      headSha: item.headRefOid,
    });
  }
  return found;
}

export async function createPullRequest(
  exec: Exec,
  repo: GithubRepo,
  input: { base: string; head: string; title: string; body: string },
): Promise<{ number: number; url: string }> {
  assertCardBranch(input.head);
  if (!BASE_BRANCH.test(input.base) || input.base.includes(".."))
    throw new GithubError("invalid", "invalid base branch");
  if (
    !input.title ||
    Array.from(input.title).length > MAX_TITLE ||
    CONTROL.test(input.title)
  )
    throw new GithubError(
      "invalid",
      `the title must be a single line of 1 to ${MAX_TITLE} characters`,
    );
  if (
    !input.body ||
    input.body.length > MAX_BODY ||
    input.body.includes("\u0000")
  )
    throw new GithubError(
      "invalid",
      `the body must be 1 to ${MAX_BODY} characters`,
    );
  // 公開 repo 的 PR 無法刪除：標題或內文含 token 就拒絕，不送出，也不把原值放進錯誤訊息。
  if (
    screenSensitive(input.title, "pull-request", "rejected") ||
    screenSensitive(input.body, "pull-request", "rejected")
  ) {
    throw new GithubError(
      "invalid",
      "the title or body appears to contain a credential",
    );
  }
  const out = await run(
    exec,
    "gh",
    [
      "pr",
      "create",
      "--repo",
      slug(repo),
      "--base",
      input.base,
      "--head",
      input.head,
      "--title",
      input.title,
      "--body",
      input.body,
    ],
    "gh_failed",
  );
  const match = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/.exec(
    out,
  );
  if (!match)
    throw new GithubError("unexpected", "gh did not return a pull request URL");
  return { number: Number(match[1]), url: match[0] };
}

export type ChecksConclusion =
  "pending" | "success" | "failure" | "cancelled" | "skipped" | "none";

export interface ChecksSummary {
  conclusion: ChecksConclusion;
  /** 失敗（或第一個）檢查的連結，沒有檢查時沒有。 */
  url?: string;
}

interface CheckRow {
  name?: unknown;
  bucket?: unknown;
  link?: unknown;
}

/** 彙整 PR 的 checks：有進行中 → pending；失敗 → failure；取消 → cancelled；全部略過 → skipped；沒有 → none。 */
export async function pullRequestChecks(
  exec: Exec,
  repo: GithubRepo,
  number: number,
): Promise<ChecksSummary> {
  assertNumber(number);
  let text: string;
  try {
    text = (
      await exec("gh", [
        "pr",
        "checks",
        String(number),
        "--repo",
        slug(repo),
        "--json",
        "name,state,bucket,link",
      ])
    ).stdout;
  } catch (error) {
    const record = error as { stdout?: unknown };
    // gh 在檢查失敗或進行中時以非 0 結束，但 stdout 仍有完整的 JSON。
    if (
      typeof record.stdout === "string" &&
      record.stdout.trim().startsWith("[")
    )
      text = record.stdout;
    else if (/no checks reported/i.test(failureText(error)))
      return { conclusion: "none" };
    else
      throw new GithubError(
        "gh_failed",
        `gh pr checks failed: ${failureText(error)}`,
      );
  }
  const rows = parseJson(text);
  if (!Array.isArray(rows))
    throw new GithubError("unexpected", "unexpected gh pr checks output");
  if (rows.length === 0) return { conclusion: "none" };
  const checks = rows as CheckRow[];
  const linkOf = (row: CheckRow | undefined): string | undefined =>
    typeof row?.link === "string" && row.link.startsWith("https://")
      ? row.link
      : undefined;
  const find = (bucket: string) => checks.find((row) => row.bucket === bucket);
  const failed = find("fail");
  if (find("pending")) return { conclusion: "pending" };
  if (failed) return { conclusion: "failure", url: linkOf(failed) };
  const cancelled = find("cancel");
  if (cancelled) return { conclusion: "cancelled", url: linkOf(cancelled) };
  if (checks.every((row) => row.bucket === "skipping"))
    return { conclusion: "skipped", url: linkOf(checks[0]) };
  return { conclusion: "success", url: linkOf(checks[0]) };
}

export interface PullRequestState {
  state: PullRequestInfo["state"];
  headSha: string;
  mergeSha?: string;
  baseSha?: string;
}

export async function pullRequestState(
  exec: Exec,
  repo: GithubRepo,
  number: number,
): Promise<PullRequestState> {
  assertNumber(number);
  const data = parseJson(
    await run(
      exec,
      "gh",
      [
        "pr",
        "view",
        String(number),
        "--repo",
        slug(repo),
        "--json",
        "state,headRefOid,baseRefOid,mergedAt,mergeCommit",
      ],
      "gh_failed",
    ),
  ) as Record<string, unknown>;
  if (!data || !isState(data.state) || typeof data.headRefOid !== "string")
    throw new GithubError("unexpected", "unexpected gh pr view output");
  const merge = data.mergeCommit as { oid?: unknown } | null | undefined;
  return {
    state: data.state,
    headSha: data.headRefOid,
    ...(typeof data.baseRefOid === "string" ? { baseSha: data.baseRefOid } : {}),
    ...(typeof merge?.oid === "string" ? { mergeSha: merge.oid } : {}),
  };
}

export interface PullRequestAttachFacts {
  number: number;
  url: string;
  state: PullRequestInfo["state"];
  headSha: string;
  headBranch: string;
  base: string;
  /** 來源是別的 repo（fork）。 */
  isCrossRepository: boolean;
}

/** 唯讀：`card attach-pr` 檢查既有 PR 能不能登記。 */
export async function pullRequestAttachFacts(
  exec: Exec,
  repo: GithubRepo,
  number: number,
): Promise<PullRequestAttachFacts> {
  assertNumber(number);
  const data = parseJson(
    await run(
      exec,
      "gh",
      [
        "pr",
        "view",
        String(number),
        "--repo",
        slug(repo),
        "--json",
        "number,url,state,headRefOid,headRefName,baseRefName,isCrossRepository",
      ],
      "gh_failed",
    ),
  ) as Record<string, unknown>;
  if (
    !data ||
    data.number !== number ||
    typeof data.url !== "string" ||
    !isState(data.state) ||
    typeof data.headRefOid !== "string" ||
    !/^[0-9a-f]{40}$/.test(data.headRefOid) ||
    typeof data.headRefName !== "string" ||
    typeof data.baseRefName !== "string" ||
    typeof data.isCrossRepository !== "boolean"
  )
    throw new GithubError("unexpected", "unexpected gh pr view output");
  return {
    number,
    url: data.url,
    state: data.state,
    headSha: data.headRefOid,
    headBranch: data.headRefName,
    base: data.baseRefName,
    isCrossRepository: data.isCrossRepository,
  };
}

export type MergeMethod = "merge" | "squash" | "rebase";

/**
 * PR 是用哪種方式 merge 的（GitHub 不直接告訴我們，這裡由 merge commit 推斷）：
 * 兩個 parent → merge commit；一個 parent 且標題以 ` (#<PR 編號>)` 結尾 → squash；其餘 → rebase。
 * 這是推斷，不是 GitHub 回報的事實（自訂過 squash 標題的 repo 可能被誤判成 rebase）。
 */
export async function mergeMethod(
  exec: Exec,
  repo: GithubRepo,
  input: { number: number; mergeSha: string },
): Promise<MergeMethod> {
  assertNumber(input.number);
  if (!/^[0-9a-f]{40}$/.test(input.mergeSha))
    throw new GithubError("invalid", "invalid merge commit sha");
  const data = parseJson(
    await run(
      exec,
      "gh",
      [
        "api",
        `repos/${slug(repo)}/commits/${input.mergeSha}`,
        "--jq",
        '{parents: (.parents|length), subject: (.commit.message|split("\\n")[0])}',
      ],
      "gh_failed",
    ),
  ) as { parents?: unknown; subject?: unknown };
  if (
    !data ||
    typeof data.parents !== "number" ||
    data.parents < 1 ||
    typeof data.subject !== "string"
  )
    throw new GithubError("unexpected", "unexpected gh api commit output");
  if (data.parents >= 2) return "merge";
  return data.subject.trimEnd().endsWith(` (#${input.number})`)
    ? "squash"
    : "rebase";
}

/** GitHub 的 PR 檔案清單最多 3000 筆，到頂就視為不完整。 */
const PULL_FILES_CAP = 3000;

/**
 * PR 動到的所有路徑（F6 敏感路徑檢查用）。改名的檔案連「原本的路徑」一起列，
 * 否則把敏感檔搬走不會被發現。清單到達 GitHub 的上限時 `complete` 為 false，呼叫端要當作無法確認。
 */
export async function pullRequestFiles(
  exec: Exec,
  repo: GithubRepo,
  number: number,
): Promise<{ files: string[]; complete: boolean }> {
  assertNumber(number);
  const output = await run(
    exec,
    "gh",
    [
      "api",
      "--paginate",
      `repos/${slug(repo)}/pulls/${number}/files`,
      "--jq",
      ".[] | .filename, (.previous_filename // empty)",
    ],
    "gh_failed",
  );
  const files = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return { files, complete: files.length < PULL_FILES_CAP };
}

interface ComparisonRefs {
  baseSha?: string;
  headSha: string;
}

function comparisonEndpoint(repo: GithubRepo, refs: ComparisonRefs): string {
  if (
    !refs.baseSha ||
    !FULL_SHA.test(refs.baseSha) ||
    !FULL_SHA.test(refs.headSha)
  )
    throw new GithubError("unexpected", "invalid PR comparison commit sha");
  return `repos/${slug(repo)}/compare/${refs.baseSha}...${refs.headSha}`;
}

/** Compare 的檔案清單最多 300 筆，只在第一頁回傳。 */
export async function comparisonFiles(
  exec: Exec,
  repo: GithubRepo,
  refs: ComparisonRefs,
): Promise<{ files: string[]; complete: boolean }> {
  const output = await run(
    exec,
    "gh",
    [
      "api",
      comparisonEndpoint(repo, refs),
      "--jq",
      ".files[] | .filename, (.previous_filename // empty)",
    ],
    "gh_failed",
  );
  const files = output.split("\n").filter(Boolean);
  return { files, complete: files.length < 300 };
}

export async function comparisonDiff(
  exec: Exec,
  repo: GithubRepo,
  refs: ComparisonRefs,
): Promise<string> {
  return run(
    exec,
    "gh",
    [
      "api",
      comparisonEndpoint(repo, refs),
      "-H",
      "Accept: application/vnd.github.diff",
    ],
    "gh_failed",
  );
}

/** 一個 PR 的 unified diff（唯讀，不帶顏色）。輸出超過 exec 的緩衝上限時 gh 會失敗，由呼叫端當成「太大」。 */
export async function pullRequestDiff(
  exec: Exec,
  repo: GithubRepo,
  number: number,
): Promise<string> {
  assertNumber(number);
  return run(
    exec,
    "gh",
    ["pr", "diff", String(number), "--repo", slug(repo), "--color=never"],
    "gh_failed",
  );
}

export interface PullRequestMergeState {
  state: PullRequestInfo["state"];
  headSha: string;
  isDraft: boolean;
  /** GitHub 對能否合併的判斷（`MERGEABLE`、`CONFLICTING`、`UNKNOWN`）。 */
  mergeable: string;
  /** `CLEAN`、`BEHIND`、`BLOCKED`、`DIRTY`、`UNSTABLE`… */
  mergeStateStatus: string;
  base: string;
}

/** 合併前要用的事實（唯讀）：PR 的狀態、head、是否草稿、GitHub 認為能不能合併。 */
export async function pullRequestMergeState(
  exec: Exec,
  repo: GithubRepo,
  number: number,
): Promise<PullRequestMergeState> {
  assertNumber(number);
  const data = parseJson(
    await run(
      exec,
      "gh",
      [
        "pr",
        "view",
        String(number),
        "--repo",
        slug(repo),
        "--json",
        "state,headRefOid,isDraft,mergeable,mergeStateStatus,baseRefName",
      ],
      "gh_failed",
    ),
  ) as Record<string, unknown>;
  if (
    !data ||
    !isState(data.state) ||
    typeof data.headRefOid !== "string" ||
    !/^[0-9a-f]{40}$/.test(data.headRefOid) ||
    typeof data.isDraft !== "boolean" ||
    typeof data.mergeable !== "string" ||
    typeof data.mergeStateStatus !== "string" ||
    typeof data.baseRefName !== "string"
  )
    throw new GithubError("unexpected", "unexpected gh pr view output");
  return {
    state: data.state,
    headSha: data.headRefOid,
    isDraft: data.isDraft,
    mergeable: data.mergeable,
    mergeStateStatus: data.mergeStateStatus,
    base: data.baseRefName,
  };
}

/** repo 允許的合併方式（唯讀）。 */
export async function allowedMergeMethods(
  exec: Exec,
  repo: GithubRepo,
): Promise<MergeMethod[]> {
  const data = parseJson(
    await run(
      exec,
      "gh",
      [
        "repo",
        "view",
        slug(repo),
        "--json",
        "mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed",
      ],
      "gh_failed",
    ),
  ) as Record<string, unknown>;
  if (
    !data ||
    typeof data.mergeCommitAllowed !== "boolean" ||
    typeof data.squashMergeAllowed !== "boolean" ||
    typeof data.rebaseMergeAllowed !== "boolean"
  )
    throw new GithubError("unexpected", "unexpected gh repo view output");
  const methods: MergeMethod[] = [];
  if (data.mergeCommitAllowed) methods.push("merge");
  if (data.squashMergeAllowed) methods.push("squash");
  if (data.rebaseMergeAllowed) methods.push("rebase");
  return methods;
}

const MERGE_FLAG: Record<MergeMethod, string> = {
  merge: "--merge",
  squash: "--squash",
  rebase: "--rebase",
};

/**
 * 合併一個 PR（L2，使用者 2026-11-03 選現有登入）。**只合併 `headSha` 那個 head**（`--match-head-commit`：
 * head 在檢查之後變了，GitHub 會拒絕）；永不帶 `--admin`（不繞過 branch protection）、`--auto`、`--delete-branch`。
 */
export async function mergePullRequest(
  exec: Exec,
  repo: GithubRepo,
  input: { number: number; method: MergeMethod; headSha: string },
): Promise<void> {
  assertNumber(input.number);
  if (!/^[0-9a-f]{40}$/.test(input.headSha))
    throw new GithubError("invalid", "invalid head sha (need 40 hex characters)");
  const flag = MERGE_FLAG[input.method];
  if (!flag) throw new GithubError("invalid", "invalid merge method");
  await run(
    exec,
    "gh",
    [
      "pr",
      "merge",
      String(input.number),
      "--repo",
      slug(repo),
      flag,
      "--match-head-commit",
      input.headSha,
    ],
    "gh_failed",
  );
}
