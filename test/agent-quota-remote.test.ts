import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  collectAgentQuotaWithRemote,
  formatQuotaSummary,
  quotaWindowsPossiblyShared,
} from "../src/agent-quota.js";
import type { RemoteExec } from "../src/remote-checkout.js";

const now = new Date("2026-12-08T10:00:00Z");
const timestamp = "2026-12-08T09:00:00Z";
const reset = now.getTime() / 1000 + 900;
const primary = { used_percent: 83, window_minutes: 300, resets_at: reset };
const rate_limits = {
  primary,
  account: "opaque-private-field",
  secondary: null,
};
const machine = {
  id: "codex-pod",
  socket: "/tmp/herdr.sock",
  cardReview: { root: "/tmp/cards", kinds: ["codex", "claude", "agy"] },
};

function fixture(t: TestContext) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "remote-quota-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, ".codex");
  const path = join(
    root,
    "sessions",
    "2026",
    "12",
    "08",
    "rollout-example.jsonl",
  );
  return {
    home,
    root,
    env: { CODEX_HOME: root, HOME: home },
    write(limits: unknown = rate_limits, at = timestamp) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify({
          timestamp: at,
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: limits,
            token: "opaque-private-field",
          },
        }) + "\n",
      );
    },
  };
}

async function collect(t: TestContext, remoteExec?: RemoteExec) {
  const local = fixture(t);
  local.write();
  const report = await collectAgentQuotaWithRemote({
    ...local,
    now,
    machines: [machine, { id: "disabled", socket: machine.socket }],
    ...(remoteExec ? { remoteExec: () => remoteExec } : {}),
  });
  const entry = report.entries.find(
    (e) => e.machine === machine.id && e.kind === "codex",
  )!;
  return { report, entry };
}

test("remote quota parses numeric whitelist, without echoing opaque fields", async (t) => {
  const { report, entry } = await collect(t, async (argv, timeout) => {
    assert.deepEqual(argv.slice(0, 3), ["python3", "-I", "-c"]);
    assert.ok(argv.every((arg) => !/[\u0000-\u001f]/.test(arg)));
    assert.equal(timeout, 5000);
    return {
      code: 0,
      stdout: JSON.stringify({
        timestamp,
        rate_limits: { primary },
      }),
    };
  });
  assert.equal(
    report.entries.some((e) => e.machine === "disabled"),
    false,
  );
  assert.equal(entry.status, "ok");
  assert.equal(entry.windows[0]?.remainingPercent, 17);
  assert.deepEqual(entry.possiblySharedWith, ["local"]);
  assert.match(formatQuotaSummary(report), /可能共用額度/);
  assert.doesNotMatch(
    JSON.stringify(report),
    /opaque-private-field|remote reading not implemented/,
  );
  for (const other of report.entries.filter(
    (e) => e.machine === machine.id && e.kind !== "codex",
  ))
    assert.equal(other.reason, "no remote passive quota source");
});

test("remote Python command filters rollout fields before stdout and handles a missing event", async (t) => {
  const remote = fixture(t);
  const execute: RemoteExec = async (argv) => {
    const result = spawnSync(argv[0]!, argv.slice(1), {
      env: { ...process.env, ...remote.env },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /opaque-private-field/);
    assert.ok(Buffer.byteLength(result.stdout) <= 4096);
    return { code: 0, stdout: result.stdout };
  };
  remote.write();
  const { entry } = await collect(t, execute);
  assert.equal(entry.status, "ok");
  remote.write(null);
  assert.equal((await collect(t, execute)).entry.reason, "no rollout quota");
});

test("remote stays unknown for absent quota, failed SSH, nonzero exit and oversized output", async (t) => {
  const unexpectedOutputs = [
    { timestamp, rate_limits: { primary }, token: "opaque-private-field" },
    { timestamp, rate_limits },
    { timestamp, rate_limits: { primary: { ...primary, extra: 1 } } },
  ];
  const cases: [RemoteExec | undefined, string][] = [
    ...unexpectedOutputs.map((output): [RemoteExec, string] => [
      async () => ({ code: 0, stdout: JSON.stringify(output) }),
      "remote quota read failed",
    ]),
    [undefined, "remote reading not implemented"],
    [async () => ({ code: 0, stdout: "{}" }), "no rollout quota"],
    [
      async () => {
        throw new Error("opaque-private-field");
      },
      "remote quota read failed",
    ],
    [
      async () => ({
        code: 3,
        stdout: JSON.stringify({ timestamp, rate_limits }),
      }),
      "remote quota read failed",
    ],
    [
      async () => ({
        code: 0,
        stdout: JSON.stringify({ timestamp, rate_limits }).padEnd(4097),
      }),
      "remote quota read failed",
    ],
  ];
  for (const [exec, reason] of cases) {
    const { entry, report } = await collect(t, exec);
    assert.equal(entry.status, "unknown");
    assert.equal(entry.reason, reason);
    assert.equal(Object.hasOwn(entry, "possiblySharedWith"), false);
    assert.doesNotMatch(
      formatQuotaSummary(report),
      /可能共用額度|opaque-private-field/,
    );
  }
});

test("shared quota hints honor reset, usage, freshness, missing data and kind boundaries", async (t) => {
  const local = fixture(t);
  local.write();
  const cache = join(local.home, ".claude", "quota-cache.json");
  mkdirSync(dirname(cache));
  writeFileSync(
    cache,
    JSON.stringify({
      capturedAt: timestamp,
      rate_limits: { five_hour: { used_percentage: 83, resets_at: reset } },
    }),
    { mode: 0o600 },
  );
  const cases = [
    { delta: 0, used: 83, shared: true },
    { delta: 5, used: 86, shared: true },
    { delta: 6, used: 83, shared: false },
    { delta: 0, used: 87, shared: false },
    { delta: 0, used: 83, stale: true, shared: false },
    { delta: null, used: 83, shared: false },
    { delta: 0, used: null, shared: false },
  ];
  for (const { delta, used, stale, shared } of cases) {
    const report = await collectAgentQuotaWithRemote({
      ...local,
      now,
      machines: [machine],
      remoteExec: () => async () => ({
        code: 0,
        stdout: JSON.stringify({
          timestamp: stale ? "2026-12-08T04:00:00Z" : timestamp,
          rate_limits: {
            primary: {
              ...primary,
              used_percent: used,
              resets_at: delta === null ? undefined : reset + delta,
            },
          },
        }),
      }),
    });
    const remote = report.entries.find(
      (e) => e.machine === machine.id && e.kind === "codex",
    )!;
    assert.equal(Object.hasOwn(remote, "possiblySharedWith"), shared);
    assert.equal(
      Object.hasOwn(
        report.entries.find(
          (e) => e.machine === "local" && e.kind === "claude",
        )!,
        "possiblySharedWith",
      ),
      false,
    );
  }
});

test("shared quota compares agy model-family windows by name", () => {
  const window = {
    name: "3p-5h",
    windowMinutes: 300,
    usedPercent: 83,
    remainingPercent: 17,
    resetsAt: new Date(reset * 1000).toISOString(),
    stale: false,
  };
  assert.equal(quotaWindowsPossiblyShared(window, { ...window }), true);
  assert.equal(
    quotaWindowsPossiblyShared(window, { ...window, name: "gemini-5h" }),
    false,
  );
  assert.equal(
    quotaWindowsPossiblyShared(window, { ...window, usedPercent: null }),
    false,
  );
});
