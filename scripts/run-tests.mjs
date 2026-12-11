// `npm test` 的測試啟動器：以 --test-concurrency=N 執行 dist/test/*.test.js 並傳遞結束碼。
// N 預設 max(2, availableParallelism() - 1)，可用 HDB_TEST_CONCURRENCY 覆寫（正整數，不合法即失敗）。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  TEST_CONCURRENCY_ENV,
  resolveTestConcurrency,
} from "../dist/src/test-concurrency.js";

let concurrency;
try {
  concurrency = resolveTestConcurrency(
    os.availableParallelism(),
    process.env[TEST_CONCURRENCY_ENV],
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}

const testDir = path.join("dist", "test");
const files = fs.existsSync(testDir)
  ? fs
      .readdirSync(testDir)
      .filter((name) => name.endsWith(".test.js"))
      .sort()
      .map((name) => path.join(testDir, name))
  : [];
if (files.length === 0) {
  console.error(`找不到測試檔：${testDir}/*.test.js（請先 npm run build）`);
  process.exit(2);
}

console.error(`test concurrency = ${concurrency}`);
const result = spawnSync(
  process.execPath,
  ["--test", `--test-concurrency=${concurrency}`, ...files],
  { stdio: "inherit" },
);
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? (result.signal ? 1 : 0));
