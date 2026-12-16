import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluateQuotaGate,
  pickQuotaReplacement,
  quotaOf,
  type QuotaAgent,
  type QuotaPlan,
} from "../src/quota-gate.js";
import type { QuotaReport } from "../src/agent-quota.js";
import type { RoleContext } from "../src/card-role-assignment.js";
import {
  runCardCommand,
  rejectQuotaBlock,
  type CardCommandDeps,
} from "../src/card-command.js";
import { importCard } from "../src/card-import.js";
import { parseCard, type Card } from "../src/card.js";
import { serializeCard } from "../src/card-serialize.js";
import { CardStore } from "../src/card-store.js";
import { notificationReason } from "../src/card-notify.js";
import { createAutopicker, type AutopickReport } from "../src/autopick.js";
import { createAutopickSteps } from "../src/autopick-wiring.js";
import { DEFAULT_POLICY, parsePolicy } from "../src/policy.js";

type Entry = QuotaReport["entries"][number];

const at = "2026-12-16T09:00:00Z";
const resetsAt = "2026-12-16T10:00:00.000Z";
const codex = { machine: "local", agent: "codex" };
const claude = { machine: "local", agent: "claude" };
const roles = { implement: codex };
const context: RoleContext = {
  machineIds: ["codex-pod"],
  remoteMachines: [{ id: "codex-pod", kinds: ["codex"] }],
  profiles: [
    { id: "codex", kind: "codex" },
    { id: "claude", kind: "claude" },
  ],
};
function windows(five: number, week: number, family = "") {
  return [
    {
      name: family + "5h",
      windowMinutes: 300,
      remainingPercent: five,
      usedPercent: 100 - five,
      resetsAt,
      stale: false,
    },
    {
      name: family + "weekly",
      windowMinutes: 10080,
      remainingPercent: week,
      usedPercent: 100 - week,
      resetsAt,
      stale: false,
    },
  ];
}
function quota(agent: QuotaAgent, five: number, week: number): Entry {
  return {
    machine: agent.machine,
    kind: agent.agent,
    profiles: [],
    status: "ok",
    source: "codex-rollout",
    dataAt: at,
    windows: windows(five, week),
  };
}
const reportOf = (...entries: Entry[]): QuotaReport => ({
  generatedAt: at,
  entries,
});
const ready = (quota?: Card["quota"]): Card => ({
  id: "REQ-20261216-quota-fixture",
  version: 1,
  type: "requirement",
  status: "ready",
  title: "Quota gate fixture",
  created: at.slice(0, 10),
  updated: at.slice(0, 10),
  body: "# Quota gate fixture\n\n## 描述\nTest assignment.\n",
  roles,
  projects: ["local:sample"],
  ...(quota ? { quota } : {}),
});

test("checks 19.99 vs 20 independently in both windows and preserves healthy/unknown roles", () => {
  for (const [five, week, name] of [
    [19.99, 20, "5h"],
    [20, 19.99, "weekly"],
  ] as const) {
    const report = reportOf(quota(codex, five, week), quota(claude, 20, 20));
    const plan = evaluateQuotaGate({ context, roles, report });
    assert.deepEqual(plan.roles, { implement: claude });
    assert.equal(plan.actions[0]?.event, "quota_swap");
    assert.equal(plan.actions[0]?.window.name, name);
  }
  for (const report of [
    reportOf(),
    reportOf(quota(codex, 20, 20)),
    reportOf(quota(codex, 99, 99)),
  ]) {
    const plan = evaluateQuotaGate({ context, roles, report });
    assert.equal(plan.roles, roles);
    assert.deepEqual(plan.actions, []);
    assert.equal(plan.blocked, undefined);
  }
  assert.deepEqual(
    evaluateQuotaGate({
      context,
      lead: codex,
      report: reportOf(quota(codex, 0, 0)),
    }).blocked?.role,
    "lead",
  );
});

test("replacement needs eligibility, both windows, a separate budget and independent reviewer session", () => {
  const remote = { ...codex, machine: "codex-pod" };
  const authorSession = { kind: "id", value: "fixture-session" };
  const complete = quota(claude, 60, 60);
  for (const [candidate, entry, eligible] of [
    [claude, complete, false],
    [claude, undefined, true],
    [claude, { ...complete, windows: complete.windows.slice(0, 1) }, true],
    [claude, quota(claude, 19, 60), true],
    [claude, quota(claude, 60, 19), true],
    [remote, quota(remote, 19, 60), true],
    [{ ...claude, session: authorSession }, complete, true],
  ] as const) {
    const report = reportOf(quota(codex, 19, 60), ...(entry ? [entry] : []));
    assert.equal(
      pickQuotaReplacement({
        role: "reviewer",
        report,
        original: codex,
        candidates: [candidate],
        eligible: () => eligible,
        authorSessions: [authorSession],
      }),
      undefined,
    );
  }
  // This otherwise-eligible Codex shares the still-healthy weekly observation.
  const shared = reportOf(quota(codex, 19, 60), quota(remote, 60, 60));
  assert.equal(
    pickQuotaReplacement({
      role: "verify",
      report: shared,
      original: codex,
      candidates: [remote],
      eligible: () => true,
    }),
    undefined,
  );
  const different = reportOf(quota(codex, 19, 50), quota(remote, 60, 60));
  const plan = evaluateQuotaGate({ context, roles, report: different });
  assert.equal(
    plan.blocked?.role,
    "implement",
    "remote must explicitly allow writes",
  );
});

test("agy uses one quota entry and does not share with standalone Codex or Claude", () => {
  const agy = { machine: "local", agent: "agy" };
  const report = reportOf(
    {
      ...quota(agy, 0, 0),
      source: "agy-quota-cache",
      windows: [...windows(19, 60, "3p-"), ...windows(80, 90, "gemini-")],
    },
    quota(codex, 21, 60),
    quota(claude, 21, 60),
  );
  assert.deepEqual(
    quotaOf(report, agy).map((w) => w.remainingPercent),
    [19, 60, 80, 90],
  );
  for (const candidate of [codex, claude]) {
    assert.equal(
      pickQuotaReplacement({
        role: "implement",
        report,
        original: agy,
        candidates: [candidate],
        eligible: () => true,
      }),
      candidate,
    );
  }
});

test("a role with an open kind cannot dispatch to a known low budget", () => {
  const declared = { implement: { machine: "local" } };
  const low = quota(codex, 19, 50);
  assert.equal(
    evaluateQuotaGate({
      context,
      roles: declared,
      report: reportOf(low),
    }).blocked?.role,
    "implement",
  );
  const plan = evaluateQuotaGate({
    context,
    roles: declared,
    report: reportOf(low, quota(claude, 20, 20)),
  });
  assert.deepEqual(plan.roles, { implement: claude });
});

function fixture(t: TestContext, card = ready()) {
  const rootDir = mkdtempSync(join(tmpdir(), "card-quota-"));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const store = new CardStore(rootDir);
  assert.ok(store.create(card).ok);
  const entries = () => {
    const result = store.readLog(card.id);
    assert.ok(result.ok);
    return result.entries;
  };
  return { store, rootDir, entries };
}

function commands(t: TestContext, card: Card, report: QuotaReport) {
  const f = fixture(t, card);
  const calls: string[] = [];
  let started: QuotaPlan | undefined;
  const unexpected = () => {
    throw new Error("unexpected dependency");
  };
  const deps: CardCommandDeps = {
    rootDir: f.rootDir,
    source: "console",
    attachments: [],
    today: () => at.slice(0, 10),
    now: () => at,
    validateRoleCard: () => {},
    assignments: { record: () => {}, forCard: () => [] },
    taskInfo: () => undefined,
    policy: () => ({
      status: "missing",
      file: "policy.yml",
      policy: DEFAULT_POLICY,
    }),
    checkQuota: async (_card, options) => {
      calls.push("quota");
      return {
        plan: evaluateQuotaGate({
          context,
          roles,
          report,
          ignore: options.ignore,
        }),
        report,
      };
    },
    startTask: async (_prompt, options) => {
      calls.push("start");
      started = options.quota?.plan;
      return {
        taskId: "task-00000000-0000-4000-8000-000000000000",
        lead: codex,
      };
    },
    prepareWorktree: () => {
      calls.push("worktree");
      return unexpected();
    },
    readLocalFile: unexpected,
    download: unexpected,
    openPullRequest: unexpected,
    cleanupWorktree: unexpected,
    reviewPullRequest: unexpected,
    fixCard: unexpected,
    mergePullRequest: unexpected,
    waitForCi: unexpected,
  };
  return {
    ...f,
    calls,
    started: () => started,
    run: (...args: string[]) =>
      runCardCommand(["assign", card.id, "--coding", ...args], deps),
  };
}

test("blocked assignment stays ready before worktree, keeps one failure and gives actionable notification", async (t) => {
  const card = ready();
  const f = commands(t, card, reportOf(quota(codex, 19.99, 20)));
  for (let i = 0; i < 2; i++) {
    await assert.rejects(
      f.run("--worktree"),
      /implement local\/codex 5h 剩 19.99%.*--ignore-quota.*quota: ignore/,
    );
  }
  assert.deepEqual(f.calls, ["quota", "quota"]);
  const current = f.store.read(card.id);
  assert.ok(current.ok);
  assert.equal(current.card.status, "ready");
  const failures = f.entries().filter((e) => e.event === "failed");
  assert.equal(failures.length, 1);
  assert.match(
    notificationReason(failures[0]!),
    /19.99%.*2026-12-16T10:00:00.000Z.*--ignore-quota/,
  );
});

test("qualified swap starts with replacement and records the reason and percentages", async (t) => {
  const f = commands(
    t,
    ready(),
    reportOf(quota(codex, 19, 70), quota(claude, 80, 90)),
  );
  assert.match(await f.run(), /改派 implement/);
  assert.deepEqual(f.started()?.roles, { implement: claude });
  const event = f.entries().find((e) => e.event === "quota_swap");
  assert.ok(event);
  assert.match(
    notificationReason(event),
    /codex 5h 剩 19% → local\/claude（最低剩 80%）/,
  );
});

test("unknown, stale and healthy quota preserve the normal start ledger", async (t) => {
  const stale = quota(codex, 0, 0);
  stale.windows = stale.windows.map((w) => ({ ...w, stale: true }));
  for (const report of [
    reportOf(),
    reportOf(stale),
    reportOf(quota(codex, 20, 25)),
  ]) {
    const f = commands(t, ready(), report);
    await f.run();
    assert.deepEqual(f.started()?.roles, roles);
    assert.deepEqual(
      f.entries().map((e) => e.event),
      ["role_assigned", "assigned", "started"],
    );
  }
});

test("flag and persisted quota field each start without swapping and log exactly one override per role", async (t) => {
  for (const fromCard of [false, true]) {
    const card = ready(fromCard ? "ignore" : undefined);
    const f = commands(
      t,
      card,
      reportOf(quota(codex, 1, 7), quota(claude, 80, 90)),
    );
    await f.run(...(fromCard ? [] : ["--ignore-quota"]));
    assert.deepEqual(f.started()?.roles, roles);
    const overrides = f.entries().filter((e) => e.event === "quota_override");
    assert.equal(overrides.length, 1);
    assert.match(overrides[0]!.text, /implement local\/codex 5h 剩 1%/);
    assert.equal(
      f.entries().some((e) => e.event === "quota_swap"),
      false,
    );
    const current = f.store.read(card.id);
    assert.ok(current.ok);
    assert.equal(current.card.status, "in_progress");
    assert.equal(current.card.quota, card.quota);
  }
});

test("lead swaps only to a permitted candidate and override keeps the original Lead", () => {
  const report = reportOf(quota(codex, 19, 60), quota(claude, 60, 60));
  const input = {
    roles,
    context,
    report,
    lead: codex,
    leadCandidates: [claude],
  };
  assert.equal(
    evaluateQuotaGate({ ...input, eligibleLead: () => false }).blocked?.role,
    "lead",
  );
  const swapped = evaluateQuotaGate({ ...input, eligibleLead: () => true });
  assert.equal(swapped.lead, claude);
  assert.deepEqual(
    swapped.actions.map((a) => a.role),
    ["lead", "implement"],
  );
  const ignored = evaluateQuotaGate({ ...input, ignore: true });
  assert.equal(ignored.lead, codex);
  assert.deepEqual(
    ignored.actions.map((a) => a.event),
    ["quota_override", "quota_override"],
  );
});

test("card quota field rejects unsupported values and omits missing values", () => {
  const without = serializeCard(ready());
  assert.ok(without.ok);
  assert.doesNotMatch(without.text, /^quota:/m);
  const withIgnore = serializeCard(ready("ignore"));
  assert.ok(withIgnore.ok);
  assert.match(withIgnore.text, /^quota: ignore$/m);
  const imported = importCard(withIgnore.text, {
    today: at.slice(0, 10),
    existingIds: new Set(),
  });
  assert.ok(imported.ok);
  assert.equal(imported.card.quota, undefined);
  assert.equal(imported.card.status, "draft");
  for (const value of ["true", "1", "other"])
    assert.equal(
      parseCard(withIgnore.text.replace("quota: ignore", `quota: ${value}`)).ok,
      false,
    );
});

test("autopick quota block precedes Lead, stays ready across polls and retries only on override", async (t) => {
  const { store, entries, rootDir } = fixture(t);
  const card = ready();
  const policy = parsePolicy(
    `version: 1\nprojects:\n  local:sample: L0\nautopick:\n  local:sample: ${rootDir}\n`,
  );
  assert.ok(policy.ok);
  const report = reportOf(quota(codex, 10, 80));
  const reports: AutopickReport[] = [];
  let prepared = 0;
  const picker = createAutopicker({
    policy: () => ({
      status: "loaded",
      file: "policy.yml",
      policy: policy.policy,
    }),
    readyCards: () => {
      const read = store.read(card.id);
      return read.ok ? [read.card] : [];
    },
    steps: createAutopickSteps({
      validateJob: async (job) => {
        await Promise.resolve();
        const plan = evaluateQuotaGate({
          roles,
          context,
          report,
          ignore: job.card.quota === "ignore",
        });
        rejectQuotaBlock(store, card.id, plan, at);
      },
      port: {
        request: async () => {
          throw new Error("unexpected Herdr request");
        },
        listAgentsWithWorkspaceNames: async () => [],
      },
      registerWorktreeSource: () => {
        prepared++;
      },
      command: async () => "任務沒有啟動",
      recordLeadWorkspace: () => {},
      taskIdForCard: () => undefined,
      taskState: () => undefined,
      cardStatus: () => undefined,
      allowedWorkspaceIds: [],
      now: Date.now,
      sleep: async () => {},
    }),
    onReport: (result) => {
      reports.push(result);
    },
  });
  await picker.tick();
  assert.equal(picker.tick(), undefined);
  assert.equal(picker.tick(), undefined);
  assert.equal(prepared, 0);
  assert.equal(reports[0]?.quotaBlocked, true);
  assert.equal(reports.length, 1);
  assert.equal(entries().filter((e) => e.event === "failed").length, 1);
  const current = store.read(card.id);
  assert.ok(current.ok);
  assert.equal(current.card.status, "ready");
  assert.ok(
    store.update(card.id, current.hash, (c) => ({ ...c, quota: "ignore" })).ok,
  );
  await picker.tick();
  assert.equal(prepared, 1);
  assert.equal(reports.length, 2);
  assert.equal(reports[1]?.quotaBlocked, undefined);
});
