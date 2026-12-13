/** `npm test` 的平行數決定邏輯（純函式，供 scripts/run-tests.mjs 與單元測試使用）。 */

export const TEST_CONCURRENCY_ENV = "HDB_TEST_CONCURRENCY";

/** 預設平行數：max(2, 可用核心數 - 1)。1–2 核為 2，4 核為 3。 */
export function defaultTestConcurrency(cpuCount: number): number {
  const cpus = Number.isFinite(cpuCount) ? Math.floor(cpuCount) : 1;
  return Math.max(2, cpus - 1);
}

/** 解析平行數：環境變數有設定（含空字串）就必須是正整數，否則丟錯，不默默退回。 */
export function resolveTestConcurrency(
  cpuCount: number,
  override: string | undefined,
): number {
  if (override === undefined) return defaultTestConcurrency(cpuCount);
  const text = override.trim();
  if (
    !/^[0-9]+$/.test(text) ||
    !Number.isSafeInteger(Number(text)) ||
    Number(text) < 1
  ) {
    throw new Error(
      `${TEST_CONCURRENCY_ENV} 必須是正整數，收到 ${JSON.stringify(override)}`,
    );
  }
  return Number(text);
}
