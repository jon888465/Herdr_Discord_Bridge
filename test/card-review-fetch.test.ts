import test from "node:test";
import assert from "node:assert/strict";
import { GithubError, type Exec } from "../src/github.js";
import {
  EXPECTED_HEAD_POLL_MS,
  EXPECTED_HEAD_WAIT_MS,
  MAX_REVIEW_READ_ATTEMPTS,
  fetchReviewMaterial,
  reviewMaterialFetcher,
} from "../src/card-review-fetch.js";
import { MAX_REVIEW_DIFF_CHARS, MAX_REVIEW_FILES } from "../src/card-review.js";

const repo = { owner: "jon888465", repo: "Herdr_Discord_Bridge" };
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";

const diffOf = (...paths: string[]): string =>
  paths
    .map(
      (file) =>
        `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n`,
    )
    .join("");

interface Plan {
  state?: string;
  heads?: string[];
  files?: string;
  diff?: string | Error;
  filesError?: Error;
}

function fake(plan: Plan = {}) {
  const calls: string[] = [];
  const heads = [...(plan.heads ?? [HEAD, HEAD])];
  const exec: Exec = async (file, args) => {
    const joined = `${file} ${args.join(" ")}`;
    calls.push(joined);
    if (joined.startsWith("gh pr view"))
      return {
        stdout: JSON.stringify({
          state: plan.state ?? "OPEN",
          headRefOid: heads.shift() ?? HEAD,
        }),
      };
    if (joined.includes("/files")) {
      if (plan.filesError) throw plan.filesError;
      return { stdout: plan.files ?? "src/a.ts\ntest/a.test.ts\n" };
    }
    if (joined.startsWith("gh pr diff")) {
      if (plan.diff instanceof Error) throw plan.diff;
      return { stdout: plan.diff ?? diffOf("src/a.ts", "test/a.test.ts") };
    }
    throw new Error(`unexpected ${joined}`);
  };
  return { exec, calls };
}

async function refused(plan: Plan, reason: RegExp, label = "") {
  const { exec } = fake(plan);
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42),
    (error: unknown) =>
      error instanceof GithubError &&
      error.code === "invalid" &&
      reason.test(error.message),
    label,
  );
}

test("it returns the head sha, the changed files and the diff of an open PR, reading the head before and after", async () => {
  const { exec, calls } = fake();
  const material = await fetchReviewMaterial(exec, repo, 42);
  assert.equal(material.headSha, HEAD);
  assert.deepEqual(material.files, ["src/a.ts", "test/a.test.ts"]);
  assert.match(material.diff, /^diff --git a\/src\/a\.ts b\/src\/a\.ts/);
  const order = calls.map((call) =>
    call.startsWith("gh pr view")
      ? "view"
      : call.includes("/files")
        ? "files"
        : "diff",
  );
  assert.deepEqual(order, ["view", "files", "diff", "view"]);
});

test("every call is read-only and targets the one PR", async () => {
  const { exec, calls } = fake();
  await fetchReviewMaterial(exec, repo, 42);
  for (const call of calls) {
    assert.match(call, /^gh (pr view|pr diff|api --paginate) /, call);
    assert.ok(call.includes("jon888465/Herdr_Discord_Bridge"), call);
    assert.equal(/ (-X|--method|--input|-f|-F|--field)\b/.test(call), false, call);
  }
});

test("a PR that is not open is refused", async () => {
  await refused({ state: "MERGED" }, /已 merge|已關閉|不是開著/);
  await refused({ state: "CLOSED" }, /已 merge|已關閉|不是開著/);
});

test("too many files are refused before the diff is fetched, and the reason says to split the work", async () => {
  const files = Array.from({ length: MAX_REVIEW_FILES + 1 }, (_, i) => `src/f${i}.ts`);
  const { exec, calls } = fake({ files: `${files.join("\n")}\n` });
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42),
    (error: unknown) => error instanceof GithubError && /切分/.test(error.message),
  );
  assert.equal(calls.some((call) => call.startsWith("gh pr diff")), false);
});

test("a diff over the size limit or over gh's output buffer is refused as too large", async () => {
  await refused({ diff: `${diffOf("src/a.ts", "test/a.test.ts")}${"+x\n".repeat(MAX_REVIEW_DIFF_CHARS)}` }, /切分/, "over the limit");
  await refused(
    { diff: Object.assign(new Error("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }) },
    /切分/,
    "maxBuffer",
  );
});

test("an empty diff or no files is refused", async () => {
  await refused({ diff: "" }, /diff/, "empty diff");
  await refused({ files: "", diff: "" }, /檔案|diff/, "no files");
});

test("a diff that does not list exactly the PR's files is refused, naming the difference", async () => {
  await refused({ diff: diffOf("src/a.ts") }, /test\/a\.test\.ts/, "diff is missing a file");
  await refused({ diff: diffOf("src/a.ts", "test/a.test.ts", "src/extra.ts") }, /src\/extra\.ts/, "diff has an extra file");
});

test("a renamed file counts under both its old and new path", async () => {
  const diff =
    "diff --git a/src/old.ts b/src/new.ts\nsimilarity index 90%\nrename from src/old.ts\nrename to src/new.ts\nindex 1..2 100644\n--- a/src/old.ts\n+++ b/src/new.ts\n@@ -1 +1 @@\n-a\n+b\n" +
    diffOf("test/a.test.ts");
  const { exec } = fake({ files: "src/new.ts\nsrc/old.ts\ntest/a.test.ts\n", diff });
  const material = await fetchReviewMaterial(exec, repo, 42);
  assert.deepEqual(material.files, ["src/new.ts", "src/old.ts", "test/a.test.ts"]);
});

test("a diff header that cannot be read is refused instead of guessed", async () => {
  await refused(
    { diff: 'diff --git "a/src/a b.ts" "b/src/a b.ts"\n--- a\n+++ b\n' },
    /標頭|無法解析/,
  );
});

test("a failing gh call is passed through as a GithubError", async () => {
  const { exec } = fake({ filesError: Object.assign(new Error("boom"), { stderr: "HTTP 404" }) });
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42),
    (error: unknown) => error instanceof GithubError && error.code === "gh_failed",
  );
});

test("the PR number is validated", async () => {
  const { exec } = fake();
  await assert.rejects(fetchReviewMaterial(exec, repo, 0), GithubError);
});

// ---- ISSUE-239：預期 head 與讀取期間改變的重讀 ----

const THIRD = "a".repeat(40);

/** 不真的等待：sleep 只把假時鐘往前推。 */
function fakeClock() {
  let time = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
  };
}

const views = (calls: string[]) =>
  calls.filter((call) => call.startsWith("gh pr view")).length;
const diffs = (calls: string[]) =>
  calls.filter((call) => call.startsWith("gh pr diff")).length;

test("with an expected head it waits while the PR still shows the old head, then reads that head", async () => {
  const { exec, calls } = fake({ heads: [OTHER, OTHER, HEAD, HEAD, HEAD] });
  const clock = fakeClock();
  const material = await fetchReviewMaterial(exec, repo, 42, {
    expectedHead: HEAD,
    ...clock,
  });
  assert.equal(material.headSha, HEAD);
  assert.deepEqual(clock.sleeps, [EXPECTED_HEAD_POLL_MS, EXPECTED_HEAD_POLL_MS]);
  assert.equal(diffs(calls), 1, "no material is read before the head matches");
});

test("waiting for the expected head times out with its own message and reads no material", async () => {
  const { exec, calls } = fake({ heads: Array(100).fill(OTHER) });
  const clock = fakeClock();
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42, { expectedHead: HEAD, ...clock }),
    (error: unknown) =>
      error instanceof GithubError &&
      error.code === "invalid" &&
      error.message.includes("PR 尚未反映剛推送的 commit"),
  );
  assert.equal(clock.now(), EXPECTED_HEAD_WAIT_MS);
  assert.equal(calls.length, views(calls), "only the head was read");
});

test("a closed or merged PR is refused at once, without waiting for the expected head", async () => {
  for (const state of ["CLOSED", "MERGED"]) {
    const { exec, calls } = fake({ state, heads: [OTHER] });
    const clock = fakeClock();
    await assert.rejects(
      fetchReviewMaterial(exec, repo, 42, { expectedHead: HEAD, ...clock }),
      /不是開著的 PR/,
    );
    assert.deepEqual(clock.sleeps, []);
    assert.equal(calls.length, 1);
  }
});

test("a head that changes once during a read makes it redo the whole set, using only the last attempt", async () => {
  const heads = [HEAD, OTHER, OTHER, OTHER];
  let diffReads = 0;
  const base = fake({ heads });
  const exec: Exec = async (file, args, options) => {
    const result = await base.exec(file, args, options);
    if (args[0] === "pr" && args[1] === "diff")
      return { stdout: `${result.stdout}+attempt ${++diffReads}\n` };
    return result;
  };
  const material = await fetchReviewMaterial(exec, repo, 42);
  assert.equal(material.headSha, OTHER);
  assert.match(material.diff, /\+attempt 2\n$/);
  assert.equal(material.diff.includes("attempt 1"), false);
  assert.equal(views(base.calls), 4);
  assert.equal(base.calls.filter((c) => c.includes("/files")).length, 2);
});

test("a head that keeps changing is refused after the attempt limit with the original message", async () => {
  const { exec, calls } = fake({
    heads: [HEAD, OTHER, THIRD, HEAD, OTHER, THIRD, HEAD, OTHER],
  });
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42),
    /讀取期間 PR 有新的 commit，這次取得的內容對不上單一 head；請重新執行/,
  );
  assert.equal(diffs(calls), MAX_REVIEW_READ_ATTEMPTS);
  assert.equal(views(calls), MAX_REVIEW_READ_ATTEMPTS * 2);
});

test("a head other than the expected one is never returned", async () => {
  // 等到預期 head 之後，有人另外推了 commit：之後整組讀到的是別的 head。
  const moved = fake({ heads: [HEAD, OTHER, OTHER] });
  await assert.rejects(
    fetchReviewMaterial(moved.exec, repo, 42, { expectedHead: HEAD, ...fakeClock() }),
    /不是剛推送的 commit/,
  );
  // 讀取途中改變：重讀後仍不是預期 head。
  const during = fake({ heads: [HEAD, HEAD, OTHER, OTHER, OTHER] });
  await assert.rejects(
    fetchReviewMaterial(during.exec, repo, 42, { expectedHead: HEAD, ...fakeClock() }),
    /不是剛推送的 commit/,
  );
  assert.equal(diffs(during.calls), 2);
});

test("other refusals are not retried", async () => {
  const many = Array.from({ length: MAX_REVIEW_FILES + 1 }, (_, i) => `src/f${i}.ts`);
  const plans: Array<[Plan, RegExp]> = [
    [{ state: "MERGED" }, /不是開著/],
    [{ state: "CLOSED" }, /不是開著/],
    [{ files: "" }, /沒有動到任何檔案/],
    [{ files: `${many.join("\n")}\n` }, /切分/],
    [{ diff: "" }, /空的/],
    [{ diff: diffOf("src/a.ts") }, /對不上/],
    [{ diff: 'diff --git "a/x y" "b/x y"\n' }, /無法解析/],
    [{ filesError: Object.assign(new Error("boom"), { stderr: "HTTP 404" }) }, /./],
  ];
  // 清單不完整：GitHub 的檔案 API 最多回 3000 筆。
  plans.push([
    { files: Array.from({ length: 3000 }, (_, i) => `f${i}`).join("\n") },
    /完整清單/,
  ]);
  for (const [plan, reason] of plans) {
    const { exec, calls } = fake(plan);
    const clock = fakeClock();
    await assert.rejects(
      fetchReviewMaterial(exec, repo, 42, { expectedHead: HEAD, ...clock }),
      reason,
    );
    assert.deepEqual(clock.sleeps, []);
    assert.ok(calls.filter((c) => c.includes("/files")).length <= 1, String(reason));
    assert.ok(diffs(calls) <= 1, String(reason));
  }
});

test("the fetcher used by main.ts forwards the expected head", async () => {
  const waited = fake({ heads: [OTHER, OTHER, HEAD, HEAD, HEAD] });
  const clock = fakeClock();
  const material = await reviewMaterialFetcher(waited.exec, clock)(repo, 42, HEAD);
  assert.equal(material.headSha, HEAD);
  assert.deepEqual(clock.sleeps, [EXPECTED_HEAD_POLL_MS, EXPECTED_HEAD_POLL_MS]);

  const other = fake({ heads: [HEAD, OTHER, OTHER] });
  await assert.rejects(
    reviewMaterialFetcher(other.exec, fakeClock())(repo, 42, HEAD),
    /不是剛推送的 commit/,
  );
});
