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
const BASE = "b".repeat(40);
const NEXT_BASE = "c".repeat(40);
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
  states?: string[];
  bases?: string[];
  heads?: string[];
  files?: string;
  /** 依序回傳的檔案清單；用完後退回 `files`。 */
  fileLists?: string[];
  diff?: string | Error;
  filesError?: Error;
}

const isFiles = (call: string) => call.includes(" --jq ");
const isDiff = (call: string) =>
  call.endsWith("Accept: application/vnd.github.diff");

function fake(plan: Plan = {}) {
  const calls: string[] = [];
  const heads = [...(plan.heads ?? [HEAD, HEAD])];
  const states = [...(plan.states ?? [])];
  const bases = [...(plan.bases ?? [])];
  const fileLists = [...(plan.fileLists ?? [])];
  const exec: Exec = async (file, args) => {
    const joined = `${file} ${args.join(" ")}`;
    calls.push(joined);
    if (joined.startsWith("gh pr view"))
      return {
        stdout: JSON.stringify({
          state: states.shift() ?? plan.state ?? "OPEN",
          baseRefOid: bases.shift() ?? BASE,
          headRefOid: heads.shift() ?? HEAD,
        }),
      };
    if (isFiles(joined)) {
      if (plan.filesError) throw plan.filesError;
      return {
        stdout: fileLists.shift() ?? plan.files ?? "src/a.ts\ntest/a.test.ts\n",
      };
    }
    if (isDiff(joined)) {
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
    call.startsWith("gh pr view") ? "view" : isFiles(call) ? "files" : "diff",
  );
  assert.deepEqual(order, ["view", "files", "diff", "view"]);
});

test("every call is read-only and targets the PR or its comparison", async () => {
  const { exec, calls } = fake();
  await fetchReviewMaterial(exec, repo, 42);
  for (const call of calls) {
    assert.match(call, /^gh (pr view 42 |api (?:--paginate )?repos\/)/, call);
    assert.ok(call.includes("jon888465/Herdr_Discord_Bridge"), call);
    assert.equal(
      / (-X|--method|--input|-f|-F|--field)\b/.test(call),
      false,
      call,
    );
  }
});

test("a PR that is not open is refused", async () => {
  await refused({ state: "MERGED" }, /已 merge|已關閉|不是開著/);
  await refused({ state: "CLOSED" }, /已 merge|已關閉|不是開著/);
});

test("too many files are refused before the diff is fetched, and the reason says to split the work", async () => {
  const files = Array.from(
    { length: MAX_REVIEW_FILES + 1 },
    (_, i) => `src/f${i}.ts`,
  );
  const { exec, calls } = fake({ files: `${files.join("\n")}\n` });
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42),
    (error: unknown) =>
      error instanceof GithubError && /切分/.test(error.message),
  );
  assert.equal(calls.some(isDiff), false);
});

test("a diff over the size limit or over gh's output buffer is refused as too large", async () => {
  await refused(
    {
      diff: `${diffOf("src/a.ts", "test/a.test.ts")}${"+x\n".repeat(MAX_REVIEW_DIFF_CHARS)}`,
    },
    /切分/,
    "over the limit",
  );
  await refused(
    {
      diff: Object.assign(new Error("stdout maxBuffer length exceeded"), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      }),
    },
    /切分/,
    "maxBuffer",
  );
});

test("an empty diff or no files is refused", async () => {
  await refused({ diff: "" }, /diff/, "empty diff");
  await refused({ files: "", diff: "" }, /檔案|diff/, "no files");
});

test("a diff that does not list exactly the PR's files is refused, naming the difference", async () => {
  await refused(
    { diff: diffOf("src/a.ts") },
    /test\/a\.test\.ts/,
    "diff is missing a file",
  );
  await refused(
    { diff: diffOf("src/a.ts", "test/a.test.ts", "src/extra.ts") },
    /src\/extra\.ts/,
    "diff has an extra file",
  );
});

test("a renamed file counts under both its old and new path", async () => {
  const diff =
    "diff --git a/src/old.ts b/src/new.ts\nsimilarity index 90%\nrename from src/old.ts\nrename to src/new.ts\nindex 1..2 100644\n--- a/src/old.ts\n+++ b/src/new.ts\n@@ -1 +1 @@\n-a\n+b\n" +
    diffOf("test/a.test.ts");
  const { exec } = fake({
    files: "src/new.ts\nsrc/old.ts\ntest/a.test.ts\n",
    diff,
  });
  const material = await fetchReviewMaterial(exec, repo, 42);
  assert.deepEqual(material.files, [
    "src/new.ts",
    "src/old.ts",
    "test/a.test.ts",
  ]);
});

test("a diff header that cannot be read is refused instead of guessed", async () => {
  await refused(
    { diff: 'diff --git "a/src/a b.ts" "b/src/a b.ts"\n--- a\n+++ b\n' },
    /標頭|無法解析/,
  );
});

test("a failing gh call is passed through as a GithubError", async () => {
  const { exec } = fake({
    filesError: Object.assign(new Error("boom"), { stderr: "HTTP 404" }),
  });
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42),
    (error: unknown) =>
      error instanceof GithubError && error.code === "gh_failed",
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
const diffs = (calls: string[]) => calls.filter(isDiff).length;

test("with an expected head it waits while the PR still shows the old head, then reads that head", async () => {
  const { exec, calls } = fake({ heads: [OTHER, OTHER, HEAD, HEAD, HEAD] });
  const clock = fakeClock();
  const material = await fetchReviewMaterial(exec, repo, 42, {
    expectedHead: HEAD,
    ...clock,
  });
  assert.equal(material.headSha, HEAD);
  assert.deepEqual(clock.sleeps, [
    EXPECTED_HEAD_POLL_MS,
    EXPECTED_HEAD_POLL_MS,
  ]);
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
  assert.equal(views(calls), EXPECTED_HEAD_WAIT_MS / EXPECTED_HEAD_POLL_MS);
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
    if (isDiff(args.join(" ")))
      return { stdout: `${result.stdout}+attempt ${++diffReads}\n` };
    return result;
  };
  const material = await fetchReviewMaterial(exec, repo, 42);
  assert.equal(material.headSha, OTHER);
  assert.match(material.diff, /\+attempt 2\n$/);
  assert.equal(material.diff.includes("attempt 1"), false);
  assert.equal(views(base.calls), 4);
  assert.equal(base.calls.filter(isFiles).length, 2);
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
    fetchReviewMaterial(moved.exec, repo, 42, {
      expectedHead: HEAD,
      ...fakeClock(),
    }),
    /不是剛推送的 commit/,
  );
  // 讀取途中改變：重讀後仍不是預期 head。
  const during = fake({ heads: [HEAD, HEAD, OTHER, OTHER, OTHER] });
  await assert.rejects(
    fetchReviewMaterial(during.exec, repo, 42, {
      expectedHead: HEAD,
      ...fakeClock(),
    }),
    /不是剛推送的 commit/,
  );
  assert.equal(diffs(during.calls), 2);
});

test("other refusals are not retried", async () => {
  const many = Array.from(
    { length: MAX_REVIEW_FILES + 1 },
    (_, i) => `src/f${i}.ts`,
  );
  const plans: Array<[Plan, RegExp]> = [
    [{ state: "MERGED" }, /不是開著/],
    [{ state: "CLOSED" }, /不是開著/],
    [{ files: "" }, /沒有動到任何檔案/],
    [{ files: `${many.join("\n")}\n` }, /切分/],
    [{ diff: "" }, /空的/],
    [{ diff: diffOf("src/a.ts") }, /對不上/],
    [{ diff: 'diff --git "a/x y" "b/x y"\n' }, /無法解析/],
    [
      { filesError: Object.assign(new Error("boom"), { stderr: "HTTP 404" }) },
      /./,
    ],
  ];
  // 清單不完整：GitHub 的 compare API 最多回 300 筆。
  plans.push([
    { files: Array.from({ length: 300 }, (_, i) => `f${i}`).join("\n") },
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
    assert.ok(calls.filter(isFiles).length <= 1, String(reason));
    assert.ok(diffs(calls) <= 1, String(reason));
  }
});

test("the fetcher used by main.ts forwards the expected head", async () => {
  const waited = fake({ heads: [OTHER, OTHER, HEAD, HEAD, HEAD] });
  const clock = fakeClock();
  const material = await reviewMaterialFetcher(waited.exec, clock)(
    repo,
    42,
    HEAD,
  );
  assert.equal(material.headSha, HEAD);
  assert.deepEqual(clock.sleeps, [
    EXPECTED_HEAD_POLL_MS,
    EXPECTED_HEAD_POLL_MS,
  ]);

  const other = fake({ heads: [HEAD, OTHER, OTHER] });
  await assert.rejects(
    reviewMaterialFetcher(other.exec, fakeClock())(repo, 42, HEAD),
    /不是剛推送的 commit/,
  );
});

test("the files and diff are requested by the same fixed base and head SHAs", async () => {
  const { exec, calls } = fake();
  await fetchReviewMaterial(exec, repo, 42, {
    expectedHead: HEAD,
    ...fakeClock(),
  });
  const reads = calls.filter((call) => !call.startsWith("gh pr view"));
  assert.equal(reads.length, 2);
  for (const read of reads) {
    assert.ok(read.includes(`/compare/${BASE}...${HEAD}`), read);
  }
});

test("manual review uses the paginated PR file list and a fixed comparison diff", async () => {
  const { exec, calls } = fake();
  await fetchReviewMaterial(exec, repo, 42);
  const reads = calls.filter((call) => !call.startsWith("gh pr view"));
  assert.equal(reads.length, 2);
  assert.match(
    reads[0],
    /^gh api --paginate repos\/[^ ]+\/pulls\/42\/files --jq /,
  );
  assert.ok(reads[1].includes(`/compare/${BASE}...${HEAD}`));
});

test("manual review: a file list from another head during the read is retried, not refused as a mismatch (review F8)", async () => {
  const { exec, calls } = fake({
    // 第一組：讀清單時 head 已換成 OTHER，清單是 OTHER 的路徑；讀完再查 head 發現變了。
    heads: [HEAD, OTHER, HEAD, HEAD],
    fileLists: ["src/other.ts\n"],
  });
  const material = await fetchReviewMaterial(exec, repo, 42);
  assert.equal(material.headSha, HEAD);
  assert.deepEqual(material.files, ["src/a.ts", "test/a.test.ts"]);
  assert.equal(calls.filter(isFiles).length, 2);
});

test("manual review: a mismatch with a stable head is still refused at once (review F8)", async () => {
  const { exec, calls } = fake({ files: "src/other.ts\n" });
  await assert.rejects(
    fetchReviewMaterial(exec, repo, 42),
    /diff 與檔案清單對不上/,
  );
  assert.equal(calls.filter(isFiles).length, 1);
  assert.equal(views(calls), 2, "先確認前後版本一致，再拒絕");
});

test("a base change with a stable head discards the first comparison", async () => {
  const { exec, calls } = fake({
    bases: [BASE, BASE, NEXT_BASE, NEXT_BASE, NEXT_BASE],
  });
  const material = await fetchReviewMaterial(exec, repo, 42, {
    expectedHead: HEAD,
    ...fakeClock(),
  });
  assert.equal(material.headSha, HEAD);
  const reads = calls.filter((call) => call.includes("/compare/"));
  assert.equal(reads.length, 4);
  assert.ok(
    reads
      .slice(0, 2)
      .every((call) => call.includes(`/compare/${BASE}...${HEAD}`)),
  );
  assert.ok(
    reads
      .slice(2)
      .every((call) => call.includes(`/compare/${NEXT_BASE}...${HEAD}`)),
  );
});

test("an unchanged head is refused when the PR closes or merges during the read", async () => {
  for (const state of ["CLOSED", "MERGED"]) {
    const { exec, calls } = fake({ states: ["OPEN", state] });
    await assert.rejects(fetchReviewMaterial(exec, repo, 42), /不是開著的 PR/);
    assert.equal(views(calls), 2);
  }
});

test("a slow poll is bounded by the remaining time and cannot succeed at the deadline", async () => {
  for (const fails of [false, true]) {
    const base = fake({ heads: [OTHER, HEAD] });
    const clock = fakeClock();
    const budgets: Array<number | undefined> = [];
    const exec: Exec = async (file, args, options) => {
      budgets.push(options?.timeoutMs);
      await clock.sleep(
        budgets.length === 1
          ? EXPECTED_HEAD_WAIT_MS - EXPECTED_HEAD_POLL_MS - 10
          : 10,
      );
      if (fails && budgets.length === 2) throw new Error("query timed out");
      return base.exec(file, args, options);
    };
    await assert.rejects(
      fetchReviewMaterial(exec, repo, 42, { expectedHead: HEAD, ...clock }),
      /PR 尚未反映剛推送的 commit/,
    );
    assert.deepEqual(budgets, [EXPECTED_HEAD_WAIT_MS, 10]);
  }
});
