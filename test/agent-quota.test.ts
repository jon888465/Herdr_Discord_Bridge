import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { collectAgentQuota, formatQuotaSummary } from "../src/agent-quota.js";

const now = new Date("2026-12-08T10:00:00Z");
const capturedAt = "2026-12-08T09:00:00Z";
const secret = "private-value@example.invalid";
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "quota-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { CODEX_HOME: join(home, "codex-data") };
  const options = { home, env, now };
  function write(path: string, contents: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents, { mode: 0o600 });
    return path;
  }
  function rollout(date: string, contents: string) {
    return write(
      join(env.CODEX_HOME, "sessions", date, "rollout-sample.jsonl"),
      contents,
    );
  }
  return {
    home,
    options,
    write,
    rollout,
    collect: () => collectAgentQuota(options),
  };
}

function event(timestamp: string, primary: unknown, secondary: unknown = null) {
  return JSON.stringify({
    timestamp,
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        primary,
        secondary,
        plan_type: "private-plan",
        account: secret,
      },
      token: "private-token",
      cwd: "~/private-path",
    },
  });
}
const primary = {
  used_percent: 12,
  window_minutes: 300,
  resets_at: now.getTime() / 1000 + 1000,
};

test("chooses valid quota by event time across date directories, ignores null windows and unrelated lines", (t) => {
  const f = fixture(t);
  const old = f.rollout(
    "2026/12/08",
    event("2026-12-08T08:00:00Z", { ...primary, used_percent: 90 }),
  );
  utimesSync(old, now, now);
  f.rollout(
    "2026/12/01",
    [
      event(capturedAt, primary),
      event(now.toISOString(), null),
      '{"payload":{}}',
      "{",
    ].join("\n"),
  );
  const report = f.collect();
  assert.deepEqual(report.entries[0], {
    machine: "local",
    profiles: [],
    kind: "codex",
    status: "ok",
    source: "codex-rollout",
    dataAt: new Date(capturedAt).toISOString(),
    windows: [
      {
        name: "5h",
        windowMinutes: 300,
        usedPercent: 12,
        remainingPercent: 88,
        resetsAt: new Date(primary.resets_at * 1000).toISOString(),
        stale: false,
      },
    ],
  });
  assert.match(formatQuotaSummary(report), /5h 88% left.*data 2026-12-08/);
  for (const value of [
    secret,
    "private-token",
    "private-plan",
    "~/private-path",
    "plan_type",
    "account",
  ]) {
    assert.ok(
      !JSON.stringify(report).includes(value) &&
        !formatQuotaSummary(report).includes(value),
    );
  }
});

test("stale boundaries apply independently at reset and at window age", (t) => {
  const f = fixture(t);
  const at = "2026-12-08T05:00:00Z";
  const weekly = {
    used_percent: 30,
    window_minutes: 10080,
    resets_at: primary.resets_at,
  };
  f.rollout("2026/12/08", event(at, primary, weekly));
  const mixed = f.collect();
  assert.deepEqual(
    mixed.entries[0].windows.map((w) => w.stale),
    [true, false],
  );
  assert.equal(mixed.entries[0].status, "ok");
  assert.match(formatQuotaSummary(mixed), /5h stale, weekly 70% left/);
  assert.doesNotMatch(formatQuotaSummary(mixed), /88%/);
  f.rollout(
    "2026/12/08",
    event(at, primary, { ...weekly, resets_at: now.getTime() / 1000 }),
  );
  const expired = f.collect();
  assert.equal(expired.entries[0].status, "stale");
  assert.doesNotMatch(formatQuotaSummary(expired), /%/);
});

test("cache windows only expose quota fields, convert relative resets, skip disabled buckets", (t) => {
  const f = fixture(t);
  f.write(
    join(f.home, ".claude/quota-cache.json"),
    JSON.stringify({
      capturedAt,
      email: secret,
      rate_limits: {
        five_hour: { used_percentage: 0 },
        seven_day: { used_percentage: 23, resets_at: primary.resets_at },
      },
    }),
  );
  f.write(
    join(f.home, ".gemini/antigravity-cli/quota-cache.json"),
    JSON.stringify({
      capturedAt,
      quota: {
        "gemini-5h": {
          remaining_fraction: 0.875,
          reset_in_seconds: 7200,
          token: secret,
        },
        "3p-weekly": { remaining_amount: 70 },
        "off-5h": { disabled: true, remaining_fraction: 1 },
        [secret]: { remaining_fraction: 1 },
      },
    }),
  );
  const report = f.collect();
  const [, claude, agy] = report.entries;
  assert.equal(claude.source, "claude-quota-cache");
  assert.deepEqual(
    claude.windows.map((w) => w.remainingPercent),
    [100, 77],
  );
  assert.equal(agy.source, "agy-quota-cache");
  assert.deepEqual(
    agy.windows.map((w) => [w.name, w.remainingPercent]),
    [
      ["gemini-5h", 87.5],
      ["3p-weekly", null],
    ],
  );
  assert.equal(agy.windows[0].resetsAt, "2026-12-08T11:00:00.000Z");
  assert.ok(
    !(JSON.stringify(report) + formatQuotaSummary(report)).includes(secret),
  );
});

test("missing, malformed, oversized, unsafe permissions and linked sources remain unknown", (t) => {
  const f = fixture(t);
  assert.ok(f.collect().entries.every((e) => e.status === "unknown"));
  for (const dir of [".claude", ".gemini/antigravity-cli"]) {
    const file = f.write(join(f.home, dir, "quota-cache.json"), "{");
    const entry = () =>
      f
        .collect()
        .entries.find(
          (e) => e.kind === (dir === ".claude" ? "claude" : "agy"),
        )!;
    assert.equal(entry().status, "unknown");
    const json = JSON.stringify({
      capturedAt,
      rate_limits: { five_hour: { used_percentage: 8 } },
      quota: { "x-5h": { remaining_fraction: 1 } },
    });
    f.write(file, json.padEnd(65537));
    assert.equal(entry().status, "unknown");
    f.write(file, json);
    chmodSync(file, 0o644);
    assert.equal(entry().status, "unknown");
    rmSync(file);
    symlinkSync(f.write(file + ".target", json), file);
    assert.equal(entry().status, "unknown");
  }
  const target = f.write(
    join(f.home, "other/rollout-linked.jsonl"),
    event(capturedAt, primary),
  );
  const path = f.rollout("2026/12/08", '{"payload":{}}');
  symlinkSync(target, join(dirname(path), "rollout-link.jsonl"));
  symlinkSync(dirname(target), join(dirname(dirname(path)), "09"));
  assert.equal(f.collect().entries[0].status, "unknown");
});

test("local pi provider distinctions never leak into remote results", (t) => {
  const f = fixture(t);
  f.rollout("2026/12/08", event(capturedAt, primary));
  const profiles = [
    { id: "split", kind: "pi", args: ["--provider", "lmstudio"] },
    { id: "joined", kind: "pi", args: ["--provider=lmstudio"] },
    { id: "model", kind: "pi", model: "lmstudio/example" },
    { id: "other", kind: "pi", args: ["--provider", "other"] },
  ];
  const report = collectAgentQuota({
    ...f.options,
    profiles,
    machines: [
      {
        id: "remote",
        host: secret,
        socket: "~/private-path",
        cardReview: { root: "~/private-path", kinds: ["codex", "pi"] },
      },
      { id: "inactive", socket: "~/unused" },
    ],
  });
  assert.deepEqual(
    report.entries
      .filter((e) => e.machine === "local" && e.kind === "pi")
      .map((e) => e.status),
    ["not-applicable", "not-applicable", "not-applicable", "unknown"],
  );
  const remote = report.entries.filter((e) => e.machine === "remote");
  assert.equal(remote.length, 5);
  assert.ok(
    remote.every(
      (e) =>
        e.status === "unknown" &&
        e.reason === "remote reading not implemented" &&
        e.dataAt === null &&
        !e.windows.length,
    ),
  );
  const text = JSON.stringify(report) + formatQuotaSummary(report);
  for (const value of [secret, "inactive", "~/private-path"])
    assert.ok(!text.includes(value));
  const summary = formatQuotaSummary({
    ...report,
    entries: Array(100).fill(remote[0]),
  });
  assert.ok(summary.length <= 4000 && summary.split("\n").length <= 40);
  assert.match(
    summary,
    /omitted.*\nAvoid assignments.*unknown does not mean insufficient\.$/,
  );
});

test("standalone wrapper resolves plugin fallback, explicit config and broken config", (t) => {
  const f = fixture(t);
  const dir = join(f.home, ".config/herdr/plugins/config/herdr-discord-bridge");
  f.write(
    join(dir, "config.json"),
    '{"agentProfiles":[{"id":"model","kind":"pi","model":"lmstudio/example"}]}',
  );
  function run(configDir = "") {
    const result = spawnSync("scripts/herdr-agent-quota", [], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: f.home,
        ...f.options.env,
        HERDR_PLUGIN_CONFIG_DIR: configDir,
      },
    });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.ok(
      !result.stdout.includes(f.home) && !result.stdout.includes(secret),
    );
    return JSON.parse(result.stdout) as ReturnType<typeof collectAgentQuota>;
  }
  assert.equal(run().entries.at(-1)?.status, "not-applicable");
  const standalone = join(f.home, ".config/herdr-discord-bridge");
  f.write(join(standalone, "config.json"), secret);
  assert.equal(run().entries.length, 4);
  assert.equal(run().entries.at(-1)?.status, "unknown");
  assert.equal(run(dir).entries.at(-1)?.status, "not-applicable");
});

test("rollout file count and tail limits bound reads including default CODEX_HOME", (t) => {
  const f = fixture(t);
  const sessions = join(f.home, ".codex", "sessions");
  const report = () => collectAgentQuota({ ...f.options, env: {} });
  const old = f.write(
    join(sessions, "rollout-old.jsonl"),
    event(capturedAt, primary),
  );
  utimesSync(old, 1, 1);
  assert.equal(report().entries[0].status, "ok");
  for (let i = 0; i < 32; i++) {
    f.write(join(sessions, `rollout-${i}.jsonl`), "{}");
  }
  assert.equal(report().entries[0].status, "unknown");
  f.write(old, event(capturedAt, primary) + "\n" + "x".repeat(256 * 1024));
  utimesSync(old, now, new Date("2099-01-01"));
  assert.equal(report().entries[0].status, "unknown");
  f.write(old, "x".repeat(256 * 1024) + "\n" + event(capturedAt, primary));
  utimesSync(old, now, new Date("2099-01-01"));
  assert.equal(report().entries[0].status, "ok");
});
