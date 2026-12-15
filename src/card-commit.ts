// `card commit <id>`（追蹤清單 H4 的缺口，使用者 2026-11-05 決定）：`--coding` 任務走到 ready-to-integrate 後，
// 驗證過的版本只是 worktree 裡的未提交修改，而 Worker 與 bridge 都不 commit，`card pr` 卻要求分支上有 commit
// 且 worktree 乾淨。這個模組讓 bridge 在嚴格條件下替卡片的分支做一次 commit，**不 push、不 merge**。
//
// 條件（全部成立才 commit）：最新 coding 任務已完成且階段是 ready-to-integrate；任務的 repository 就是這張
// 卡的 worktree；目前分支是卡片的分支；工作樹的版本指紋與驗證通過的指紋完全相同（驗證之後沒有被改動）；
// 版本是「全部未提交」（已經有 commit 就不重複做）；暫存區原本是空的。只 stage 已驗證版本裡的檔案。
// 「已驗證版本」是整個 worktree：同一張卡分多個 task 接續時，task 開始時已有的未提交修改（基準）也在
// review 與 verify 看到的工作樹裡，所以一併 stage，並在結果裡另外列出（ISSUE-257）。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type { Card } from "./card.js";
import {
  captureCodingTree,
  versionFromBaseline,
  type CodingTreeSnapshot,
  type CodingVersion,
} from "./coding-version.js";
import type { CodingTaskState } from "./coding-workflow.js";
import { screenSensitive } from "./redact-secrets.js";

export interface CommitTaskView {
  taskId: string;
  state: string;
  coding?: Pick<
    CodingTaskState,
    "stage" | "versionFingerprint" | "baseline" | "repository"
  >;
}

export interface CommitDeps {
  /** 在 `cwd` 執行 git，回傳 stdout；失敗丟錯。可注入以便測試。 */
  git(cwd: string, args: string[]): string;
  /** 目前工作樹相對於基準的版本。可注入以便測試。 */
  currentVersion(
    baseline: CodingTreeSnapshot,
    repository: string,
  ): CodingVersion;
}

export interface CommitOutcome {
  sha: string;
  branch: string;
  files: string[];
  /** 其中屬於 task 開始前就已存在的未提交修改（前一個 task 留下的），ISSUE-257。 */
  preexistingFiles?: string[];
  fingerprint: string;
  taskId: string;
  alreadyCommitted?: true;
}

/** `git status -z --no-renames` 的路徑：已修改、已刪除、已暫存與未追蹤（不含 ignored）。 */
function dirtyPaths(deps: CommitDeps, worktreePath: string): Set<string> {
  const out = deps.git(worktreePath, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
  ]);
  return new Set(
    out
      .split("\0")
      .filter((entry) => entry.length > 3)
      .map((entry) => entry.slice(3)),
  );
}

export const deliveryAddArgs = (files: readonly string[]): string[] => [
  "add",
  "--",
  ...files,
];

export const defaultCommitDeps: CommitDeps = {
  git(cwd, args) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    // 路徑一律當字面值，不展開萬用字元或 pathspec magic。
    env.GIT_LITERAL_PATHSPECS = "1";
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      env,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  },
  currentVersion(baseline, repository) {
    return versionFromBaseline(baseline, captureCodingTree(repository));
  },
};

function realpath(value: string): string {
  try {
    return fs.realpathSync(value);
  } catch {
    return value;
  }
}

function commitMessage(card: Card, task: CommitTaskView, fingerprint: string) {
  const title = card.title.replace(/\s+/g, " ").trim();
  if (screenSensitive(title, "card-commit", "rejected"))
    throw new Error(
      "卡片標題疑似含機敏資料，不會放進 commit 訊息；請先修改卡片標題",
    );
  return [
    title,
    [
      `卡片：${card.id}`,
      `task：${task.taskId}`,
      `驗證版本：${fingerprint.slice(0, 12)}`,
      "",
      "由 Herdr Discord Bridge 在 coding 任務通過獨立 review 與驗證後提交（card commit）。",
    ].join("\n"),
  ];
}

export function commitVerifiedVersion(
  input: {
    card: Card;
    branch: string;
    worktreePath: string;
    task: CommitTaskView | undefined;
  },
  deps: CommitDeps = defaultCommitDeps,
): CommitOutcome {
  const { card, branch, worktreePath, task } = input;
  if (!task)
    throw new Error(
      `卡片 ${card.id} 沒有 task（用 \`card assign ${card.id} --worktree --coding\` 指派）`,
    );
  const coding = task.coding;
  if (!coding)
    throw new Error(
      `task ${task.taskId} 不是 --coding 任務，沒有驗證過的版本可以 commit`,
    );
  if (task.state !== "completed" || coding.stage !== "ready-to-integrate")
    throw new Error(
      `task ${task.taskId} 還沒通過 review 與驗證（狀態 ${task.state}，階段 ${coding.stage}）；只有 ready-to-integrate 的任務可以 commit`,
    );
  if (realpath(coding.repository) !== realpath(worktreePath))
    throw new Error(
      `task ${task.taskId} 的工作目錄（${coding.repository}）不是這張卡的 worktree（${worktreePath}）`,
    );

  const head = deps
    .git(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"])
    .trim();
  if (head !== branch)
    throw new Error(`worktree 目前的分支是 ${head}，不是卡片的分支 ${branch}`);

  const version = deps.currentVersion(coding.baseline, worktreePath);
  if (version.overflow)
    throw new Error("版本太大，指紋不完整，不能自動 commit");
  if (version.fingerprint !== coding.versionFingerprint)
    throw new Error(
      "worktree 的內容和通過驗證的版本不同（驗證之後被改動過）；請重新跑 review 與驗證，或自行處理",
    );
  if (version.mode === "committed") {
    const committedPaths = deps
      .git(worktreePath, [
        "diff",
        "--name-only",
        "-z",
        coding.baseline.headSha,
        version.headSha,
      ])
      .split("\0")
      .filter(Boolean)
      .sort();
    const expectedPaths = [...version.deliveryPaths].sort();
    const staged = deps
      .git(worktreePath, ["diff", "--cached", "--name-only", "-z"])
      .split("\0")
      .filter(Boolean);
    if (
      committedPaths.join("\0") !== expectedPaths.join("\0") ||
      staged.length ||
      version.untracked.length ||
      version.stagedDiffSha256 !== coding.baseline.stagedDiffSha256 ||
      version.unstagedDiffSha256 !== coding.baseline.unstagedDiffSha256
    )
      throw new Error(
        "HEAD 已包含驗證版本，但提交範圍或工作樹另有變更，無法安全完成整合",
      );
    return {
      sha: version.headSha,
      branch,
      files: expectedPaths,
      fingerprint: version.fingerprint,
      taskId: task.taskId,
      alreadyCommitted: true,
    };
  }
  if (version.mode === "mixed")
    throw new Error(
      "worktree 同時有已 commit 與未提交的修改，無法只 commit 驗證過的部分；請自行處理",
    );
  // 基準裡已經有改動、到現在仍有改動的路徑，不在 deliveryPaths（只算 task 開始後的變化）裡，
  // 但它們是 review 與 verify 看到的工作樹的一部分；指紋相符已保證它們在驗證後沒有再被改動。
  // 標題疑似機敏就在讀工作樹與任何 git 寫入之前拒絕。
  const [subject, body] = commitMessage(card, task, version.fingerprint);
  const delivery = new Set(version.deliveryPaths);
  const dirty = dirtyPaths(deps, worktreePath);
  const preexisting = [
    ...new Set((coding.baseline.files ?? []).map((file) => file.path)),
  ]
    .filter((path) => !delivery.has(path) && dirty.has(path))
    .sort();
  // 改回與 HEAD 相同的路徑（或建立後又刪掉的未追蹤檔）沒有東西可提交，stage 了也不會出現在暫存區。
  const files = [...version.deliveryPaths, ...preexisting].filter((path) =>
    dirty.has(path),
  );
  if (!files.length) throw new Error("驗證過的版本沒有任何要提交的檔案");
  if (
    files.some((file) => !file || file.startsWith("-") || file.includes("\0"))
  )
    throw new Error("檔案路徑不安全，不能自動 commit");

  const alreadyStaged = deps
    .git(worktreePath, ["diff", "--cached", "--name-only", "-z"])
    .split("\0")
    .filter(Boolean);
  if (alreadyStaged.length)
    throw new Error(
      `暫存區原本就有東西（${alreadyStaged.slice(0, 3).join("、")}…），不會混進 commit；請先處理`,
    );

  deps.git(worktreePath, deliveryAddArgs(files));
  // Match deliveryPaths: a rename stages both a deletion and an addition.
  const staged = deps
    .git(worktreePath, [
      "diff",
      "--cached",
      "--no-renames",
      "--name-only",
      "-z",
    ])
    .split("\0")
    .filter(Boolean)
    .sort();
  const expected = [...files].sort();
  if (staged.join("\0") !== expected.join("\0")) {
    deps.git(worktreePath, ["restore", "--staged", "--", ...staged]);
    throw new Error(
      "暫存的檔案和驗證過的版本不一致，已取消 commit 並還原暫存區",
    );
  }
  deps.git(worktreePath, ["commit", "-q", "-m", subject, "-m", body]);
  const sha = deps.git(worktreePath, ["rev-parse", "HEAD"]).trim();
  return {
    sha,
    branch,
    files: expected,
    ...(preexisting.length ? { preexistingFiles: preexisting } : {}),
    fingerprint: version.fingerprint,
    taskId: task.taskId,
  };
}
