import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commitVerifiedVersion,
  type CommitTaskView,
} from "../src/card-commit.js";
import type { Card } from "../src/card.js";
import {
  captureCodingBaseline,
  captureCodingTree,
  versionFromBaseline,
} from "../src/coding-version.js";

const BRANCH = "card/REQ-20261105-commit";
const card = {
  id: "REQ-20261105-commit",
  title: "驗收用：card commit",
} as Card;

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

/** 一個在卡片分支上、有一個原本就未追蹤的檔案（baseline 的一部分）、再新增一個已驗證檔案的 repo。 */
function fixture(preexisting = true) {
  const repo = mkdtempSync(join(tmpdir(), "card-commit-"));
  git(repo, ["init", "-b", BRANCH]);
  git(repo, ["config", "user.name", "Test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repo, "base.txt"), "base\n");
  git(repo, ["add", "base.txt"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  if (preexisting)
    writeFileSync(join(repo, "preexisting.txt"), "was already here\n");
  const baseline = captureCodingBaseline(repo);
  writeFileSync(join(repo, "feature.txt"), "ok\n");
  const version = versionFromBaseline(baseline, captureCodingTree(repo));
  const task: CommitTaskView = {
    taskId: "task-1",
    state: "completed",
    coding: {
      stage: "ready-to-integrate",
      versionFingerprint: version.fingerprint,
      baseline,
      repository: repo,
    },
  };
  const run = (over: Partial<CommitTaskView> = {}, branch = BRANCH) =>
    commitVerifiedVersion({
      card,
      branch,
      worktreePath: repo,
      task: { ...task, ...over },
    });
  return {
    repo,
    task,
    run,
    close: () => rmSync(repo, { recursive: true, force: true }),
  };
}

test("a verified version is committed on the card branch: the verified worktree, nothing else, no push", () => {
  const f = fixture();
  try {
    const out = f.run();
    // ISSUE-257：task 開始前就在的未追蹤檔也是 review 與驗證看到的工作樹，一併提交並另外列出
    assert.deepEqual(out.files, ["feature.txt", "preexisting.txt"]);
    assert.deepEqual(out.preexistingFiles, ["preexisting.txt"]);
    assert.equal(out.branch, BRANCH);
    assert.equal(out.sha, git(f.repo, ["rev-parse", "HEAD"]).trim());
    const message = git(f.repo, ["log", "-1", "--format=%B"]);
    assert.match(message, /驗收用：card commit/);
    assert.match(message, /REQ-20261105-commit/);
    assert.match(message, /task-1/);
    assert.deepEqual(
      git(f.repo, ["show", "--name-only", "--format=", "HEAD"])
        .trim()
        .split("\n"),
      ["feature.txt", "preexisting.txt"],
    );
    assert.equal(git(f.repo, ["status", "--porcelain"]).trim(), "");
  } finally {
    f.close();
  }
});

test("a task that has not passed review and verification is refused", () => {
  const f = fixture();
  try {
    assert.throws(() => f.run({ state: "failed" }), /還沒通過/);
    assert.throws(
      () =>
        f.run({
          coding: { ...f.task.coding!, stage: "verify" },
        }),
      /只有 ready-to-integrate/,
    );
    assert.throws(() => f.run({ coding: undefined }), /不是 --coding 任務/);
    assert.throws(
      () =>
        commitVerifiedVersion({
          card,
          branch: BRANCH,
          worktreePath: f.repo,
          task: undefined,
        }),
      /沒有 task/,
    );
    assert.equal(git(f.repo, ["rev-list", "--count", "HEAD"]).trim(), "1");
  } finally {
    f.close();
  }
});

test("content changed after verification is refused instead of committing an unverified version", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.repo, "feature.txt"), "changed after review\n");
    assert.throws(() => f.run(), /驗證之後被改動/);
    assert.equal(git(f.repo, ["rev-list", "--count", "HEAD"]).trim(), "1");
  } finally {
    f.close();
  }
});

test("the worktree must be on the card branch and the task must belong to this worktree", () => {
  const f = fixture();
  try {
    assert.throws(() => f.run({}, "card/REQ-20261105-other"), /不是卡片的分支/);
    assert.throws(
      () =>
        f.run({
          coding: { ...f.task.coding!, repository: tmpdir() },
        }),
      /不是這張卡的 worktree/,
    );
  } finally {
    f.close();
  }
});

test("something already staged is never mixed into the commit", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.repo, "unrelated.txt"), "staged by someone else\n");
    git(f.repo, ["add", "unrelated.txt"]);
    // 暫存區變了，版本指紋也不同；兩種拒絕理由擇一都可以，重點是沒有 commit。
    assert.throws(() => f.run(), /暫存區原本就有東西|驗證之後被改動/);
    assert.equal(git(f.repo, ["rev-list", "--count", "HEAD"]).trim(), "1");
  } finally {
    f.close();
  }
});

test("an already committed verified delivery completes without a duplicate commit", () => {
  const f = fixture(false);
  try {
    const first = f.run();
    const version = versionFromBaseline(
      f.task.coding!.baseline,
      captureCodingTree(f.repo),
    );
    const alreadyCommitted = commitVerifiedVersion({
      card,
      branch: BRANCH,
      worktreePath: f.repo,
      task: {
        ...f.task,
        coding: {
          ...f.task.coding!,
          versionFingerprint: version.fingerprint,
        },
      },
    });
    assert.equal(alreadyCommitted.alreadyCommitted, true);
    assert.equal(alreadyCommitted.sha, first.sha);
    assert.deepEqual(alreadyCommitted.files, ["feature.txt"]);
    assert.equal(git(f.repo, ["rev-list", "--count", "HEAD"]).trim(), "2");
  } finally {
    f.close();
  }
});

test("an already committed delivery with extra changes is rejected", () => {
  const f = fixture();
  try {
    f.run();
    writeFileSync(join(f.repo, "extra.txt"), "unverified\n");
    assert.throws(() => f.run(), /驗證之後被改動/);
  } finally {
    f.close();
  }
});

test("ISSUE-257: a card continued by several tasks commits the whole verified worktree, not only the last round's files", () => {
  const repo = mkdtempSync(join(tmpdir(), "card-commit-257-"));
  try {
    git(repo, ["init", "-b", BRANCH]);
    git(repo, ["config", "user.name", "Test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    for (const name of ["a.ts", "b.ts", "reverted.ts", "gone.ts"])
      writeFileSync(join(repo, name), `${name} v1\n`);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-q", "-m", "base"]);
    // 前一個（被取消的）task 留下的未提交修改：改一個、刪一個、新增一個、改了又會被改回的一個
    writeFileSync(join(repo, "a.ts"), "a.ts from earlier task\n");
    rmSync(join(repo, "gone.ts"));
    writeFileSync(join(repo, "helper.ts"), "new helper from earlier task\n");
    writeFileSync(join(repo, "reverted.ts"), "temporary\n");
    const baseline = captureCodingBaseline(repo);
    // 最後一個 task 只改了 b.ts，並把 reverted.ts 改回原樣
    writeFileSync(join(repo, "b.ts"), "b.ts from last task\n");
    writeFileSync(join(repo, "reverted.ts"), "reverted.ts v1\n");
    const version = versionFromBaseline(baseline, captureCodingTree(repo));
    assert.deepEqual(version.deliveryPaths, ["b.ts", "reverted.ts"]);
    const out = commitVerifiedVersion({
      card,
      branch: BRANCH,
      worktreePath: repo,
      task: {
        taskId: "task-5",
        state: "completed",
        coding: {
          stage: "ready-to-integrate",
          versionFingerprint: version.fingerprint,
          baseline,
          repository: repo,
        },
      },
    });
    // reverted.ts 改回與 HEAD 相同，沒有東西可提交
    assert.deepEqual(out.files, ["a.ts", "b.ts", "gone.ts", "helper.ts"]);
    assert.deepEqual(out.preexistingFiles, ["a.ts", "gone.ts", "helper.ts"]);
    // 分支內容等於驗證時的工作樹：沒有留下未提交的修改
    assert.equal(git(repo, ["status", "--porcelain"]).trim(), "");
    assert.equal(git(repo, ["show", "HEAD:a.ts"]), "a.ts from earlier task\n");
    assert.equal(
      git(repo, ["show", "HEAD:helper.ts"]),
      "new helper from earlier task\n",
    );
    assert.throws(() => git(repo, ["show", "HEAD:gone.ts"]));
    // 再跑一次不會產生第二個 commit：基準裡的檔案已提交，工作樹相對基準被判為混合，明確拒絕
    assert.throws(
      () =>
        commitVerifiedVersion({
          card,
          branch: BRANCH,
          worktreePath: repo,
          task: {
            taskId: "task-5",
            state: "completed",
            coding: {
              stage: "ready-to-integrate",
              versionFingerprint: version.fingerprint,
              baseline,
              repository: repo,
            },
          },
        }),
      /驗證之後被改動過|同時有已 commit 與未提交/,
    );
    assert.equal(git(repo, ["rev-list", "--count", "HEAD"]).trim(), "2");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
