import assert from "node:assert/strict";
import test from "node:test";
import {
  TEST_CONCURRENCY_ENV,
  defaultTestConcurrency,
  resolveTestConcurrency,
} from "../src/test-concurrency.js";

test("預設平行數：1、2 核為 2，4 核為 3", () => {
  assert.equal(defaultTestConcurrency(1), 2);
  assert.equal(defaultTestConcurrency(2), 2);
  assert.equal(defaultTestConcurrency(3), 2);
  assert.equal(defaultTestConcurrency(4), 3);
  assert.equal(defaultTestConcurrency(8), 7);
  assert.equal(resolveTestConcurrency(4, undefined), 3);
  assert.equal(resolveTestConcurrency(1, undefined), 2);
});

test("環境變數覆寫：合法正整數優先於預設", () => {
  assert.equal(resolveTestConcurrency(1, "5"), 5);
  assert.equal(resolveTestConcurrency(8, "1"), 1);
  assert.equal(resolveTestConcurrency(4, " 3 "), 3);
});

test("環境變數不合法時明確報錯，不默默退回", () => {
  for (const bad of [
    "0",
    "-1",
    "1.5",
    "",
    " ",
    "abc",
    "2x",
    "1e2",
    "Infinity",
  ]) {
    assert.throws(
      () => resolveTestConcurrency(4, bad),
      new RegExp(TEST_CONCURRENCY_ENV),
      `應拒絕 ${JSON.stringify(bad)}`,
    );
  }
});
