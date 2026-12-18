import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createAutopicker,
  MACHINE_WAIT_TIMEOUT_MS,
  machineWaitExpiredEvent,
  leadRejection,
  loopStopReason,
  NOT_STARTED,
  pickNext,
  runAutopick,
  type AutopickJob,
  type AutopickReport,
  type AutopickSteps,
} from "../src/autopick.js";
import type { Card } from "../src/card.js";
import { CardStore } from "../src/card-store.js";
import { notificationReason } from "../src/card-notify.js";
import { preflightLead } from "../src/card-lead.js";
import type { RoleContext } from "../src/card-role-assignment.js";
import {
  parsePolicy,
  type LoadedPolicy,
  type Policy,
  type PolicyLevel,
} from "../src/policy.js";

const REPO = "/Users/example/git_wk/Herdr_Discord_Bridge";

function policyFor(level: PolicyLevel, lead = "claude"): Policy {
  const parsed = parsePolicy(
    [
      "version: 1",
      `autopick_lead: ${lead}`,
      "projects:",
      `  local:Herdr_Discord_Bridge: ${level}`,
      "  local:NotPicked: L2",
      "autopick:",
      `  local:Herdr_Discord_Bridge: ${REPO}`,
      "",
    ].join("\n"),
  );
  assert.ok(parsed.ok);
  return parsed.policy;
}

const card = (id: string, over: Partial<Card> = {}): Card =>
  ({
    id,
    type: "requirement",
    status: "ready",
    title: id,
    version: 1,
    created: "2026-11-05",
    updated: "2026-11-05",
    projects: ["local:Herdr_Discord_Bridge"],
    body: "",
    ...over,
  }) as Card;

test("the oldest ready card of an opted-in project is picked; others are ignored", () => {
  const policy = policyFor("L1");
  const cards = [
    card("REQ-20261105-b"),
    card("REQ-20261104-z", { created: "2026-11-04" }),
    card("REQ-20261103-draft", { status: "draft", created: "2026-11-03" }),
    card("REQ-20261103-other", {
      created: "2026-11-03",
      projects: ["local:NotPicked"],
    }),
    card("REQ-20261103-none", { created: "2026-11-03", projects: undefined }),
  ];
  const job = pickNext(policy, cards);
  assert.equal(job?.card.id, "REQ-20261104-z");
  assert.equal(job?.repoPath, REPO);
  assert.equal(job?.level, "L1");
  assert.equal(job?.lead, "claude");
});

test("the legacy project field counts, and cards already tried by this process are skipped", () => {
  const policy = policyFor("L0");
  const legacy = card("REQ-20261105-legacy", {
    projects: undefined,
    project: "local:Herdr_Discord_Bridge",
  });
  assert.equal(pickNext(policy, [legacy])?.card.id, "REQ-20261105-legacy");
  assert.equal(
    pickNext(policy, [legacy], new Set(["REQ-20261105-legacy"])),
    undefined,
  );
});

test("nothing is picked when no project is opted in", () => {
  const parsed = parsePolicy(
    "version: 1\nprojects:\n  local:Herdr_Discord_Bridge: L2\n",
  );
  assert.ok(parsed.ok);
  assert.equal(pickNext(parsed.policy, [card("REQ-20261105-a")]), undefined);
});

test("roleGate preflight permits readonly remote Lead cards and rejects non-readonly cards", () => {
  const policy = policyFor("L0", "agy");
  const remote = card("REQ-remote-lead", {
    lead: "agy",
    leadSpec: { machine: "m1", agent: "agy" },
    mode: "readonly",
  });
  const roleContext: RoleContext = {
    machineIds: ["m1"],
    profiles: [],
    remoteMachines: [{ id: "m1", kinds: ["agy"], lead: true, hook: true }],
  };
  const roleGate = (current: Card, spec?: { machine?: string; agent: string }) => {
    try {
      if (spec) preflightLead(spec as { machine?: string; agent: "agy" }, roleContext, { mode: current.mode });
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  assert.equal(pickNext(policy, [remote], new Set(), undefined, roleGate)?.card.id, remote.id);
  const coding = { ...remote, id: "REQ-remote-coding", mode: undefined };
  assert.equal(pickNext(policy, [coding], new Set(), undefined, roleGate), undefined);
});

function fakeSteps(over: Partial<AutopickSteps> = {}) {
  const calls: string[] = [];
  let closed = 0;
  const steps: AutopickSteps = {
    startLead: async () => {
      calls.push("startLead");
      return {
        close: async () => {
          closed += 1;
        },
      };
    },
    command: async (text) => {
      calls.push(text);
      return "ok";
    },
    waitTask: async () => ({ completed: true, detail: "" }),
    waitCardDone: async () => true,
    loop: async (id, reviewer) => {
      calls.push(`loop ${id} ${reviewer}`);
      return { merged: true, text: "merged" };
    },
    ...over,
  };
  return { steps, calls, closed: () => closed };
}

function job(
  level: PolicyLevel,
  lead: "claude" | "codex" | "agy" | "pi" = "claude",
): AutopickJob {
  return {
    card: card("REQ-20261105-x"),
    project: "local:Herdr_Discord_Bridge",
    repoPath: REPO,
    level,
    lead,
  };
}

test("L2 runs the whole chain in order and closes its Lead workspace at the end", async () => {
  const { steps, calls, closed } = fakeSteps();
  const report = await runAutopick(job("L2"), steps);
  assert.deepEqual(calls, [
    "startLead",
    "card assign REQ-20261105-x --worktree --coding",
    "card commit REQ-20261105-x",
    "card pr REQ-20261105-x",
    "loop REQ-20261105-x ",
  ]);
  assert.equal(report.outcome, "reached");
  assert.equal(report.lastStep, "loop");
  assert.equal(closed(), 1);
});

test("a readonly card uses a plain assign and ends at card_done at every level (ISSUE-162)", async () => {
  for (const level of ["L0", "L1", "L2"] as const) {
    const { steps, calls, closed } = fakeSteps();
    const readonly: AutopickJob = {
      ...job(level),
      card: card("REQ-20261105-x", { mode: "readonly" }),
    };
    const report = await runAutopick(readonly, steps);
    assert.deepEqual(calls, ["startLead", "card assign REQ-20261105-x"], level);
    assert.equal(report.outcome, "reached", level);
    assert.equal(report.lastStep, "card_done", level);
    assert.equal(closed(), 1, level);
  }
});

test("a readonly card whose task does not complete stops at task and keeps the Lead", async () => {
  const { steps, closed } = fakeSteps({
    waitTask: async () => ({ completed: false, detail: "failed：x" }),
  });
  const report = await runAutopick(
    { ...job("L2"), card: card("REQ-20261105-x", { mode: "readonly" }) },
    steps,
  );
  assert.equal(report.outcome, "stopped");
  assert.equal(report.lastStep, "task");
  assert.equal(closed(), 0);
});

test("the Lead's kind does not choose the reviewer: no --agent is passed (s3a1)", async () => {
  for (const lead of ["codex", "claude"] as const) {
    const { steps, calls } = fakeSteps();
    await runAutopick(job("L2", lead), steps);
    assert.ok(calls.includes("loop REQ-20261105-x "), lead);
    assert.equal(calls.some((c) => /^loop \S+ \S/.test(c)), false, lead);
  }
});

test("an explicit reviewer on the job reaches card loop (s3a1)", async () => {
  const explicit = fakeSteps();
  await runAutopick({ ...job("L2", "claude"), reviewerAgent: "codex" }, explicit.steps);
  assert.ok(explicit.calls.includes("loop REQ-20261105-x codex"));
});

test("L1 stops after the pull request, and L0 stops after the commit; neither merges", async () => {
  const l1 = fakeSteps();
  const r1 = await runAutopick(job("L1"), l1.steps);
  assert.equal(r1.lastStep, "pr");
  assert.equal(r1.outcome, "reached");
  assert.equal(
    l1.calls.some((c) => c.startsWith("loop")),
    false,
  );

  const l0 = fakeSteps();
  const r0 = await runAutopick(job("L0"), l0.steps);
  assert.equal(r0.lastStep, "commit");
  assert.equal(r0.outcome, "reached");
  assert.equal(
    l0.calls.some((c) => c.includes("card pr")),
    false,
  );
});

test("a failing step stops everything after it and keeps the Lead workspace for inspection", async () => {
  const { steps, calls, closed } = fakeSteps({
    command: async (text) => {
      calls.push(text);
      if (text.startsWith("card commit"))
        throw new Error("worktree 的內容和通過驗證的版本不同");
      return "ok";
    },
  });
  const report = await runAutopick(job("L2"), steps);
  assert.equal(report.outcome, "failed");
  assert.equal(report.lastStep, "commit");
  assert.match(report.reason ?? "", /驗證的版本不同/);
  assert.equal(
    calls.some((c) => c.includes("card pr")),
    false,
  );
  assert.equal(closed(), 0);
});

test("an unfinished task, a card that never becomes done, or a loop that did not merge stops for a human", async () => {
  const notDone = await runAutopick(
    job("L2"),
    fakeSteps({
      waitTask: async () => ({
        completed: false,
        detail: "failed: no successful verification",
      }),
    }).steps,
  );
  assert.equal(notDone.outcome, "stopped");
  assert.equal(notDone.lastStep, "task");
  assert.match(notDone.reason ?? "", /no successful verification/);

  const stale = fakeSteps({ waitCardDone: async () => false });
  const staleReport = await runAutopick(job("L2"), stale.steps);
  assert.equal(staleReport.lastStep, "card_done");
  assert.equal(
    stale.calls.some((c) => c.includes("card commit")),
    false,
  );

  const noMerge = fakeSteps({
    loop: async () => ({
      merged: false,
      text: "loop 停下來了：CI 沒有全部通過",
    }),
  });
  const loopReport = await runAutopick(job("L2"), noMerge.steps);
  assert.equal(loopReport.outcome, "stopped");
  assert.equal(loopReport.lastStep, "loop");
  assert.match(loopReport.reason ?? "", /CI/);
  assert.equal(noMerge.closed(), 0);
});

test("remote Lead cleanup runs on readonly completion and failure; local cleanup behavior stays unchanged", async () => {
  let reason = "";
  const steps = fakeSteps({ startLead: async () => ({ cleanupOnExit: true, close: async (r) => { reason = r ?? "completed"; } }) });
  const complete = await runAutopick(job("L0"), steps.steps);
  assert.equal(complete.outcome, "reached");
  assert.equal(reason, "completed");
  reason = "";
  const failed = fakeSteps({ startLead: async () => ({ cleanupOnExit: true, close: async (r) => { reason = r ?? "completed"; } }), waitTask: async () => ({ completed: false, detail: "timeout" }) });
  await runAutopick(job("L0"), failed.steps);
  assert.equal(reason, "timeout");
  const local = fakeSteps();
  await runAutopick(job("L0"), local.steps);
  assert.equal(local.closed(), 1);
});

test("loop stop reason uses the final cause, retaining inconclusive detail and tail fallback", async () => {
  const sensitive = `review 完成：REQ-20261109-multi-lead-card-lead · PR #189（head e1a3174b2a24）· 第 1 輪\n判定：changes_requested\n${"舊摘要 ".repeat(30)}\nreview 完成：PR #189 · 第 2 輪\n判定：pass\nloop 停下來了：（共 4 個步驟，停在 merge）。\n原因：card merge 拒絕或失敗：不 merge PR #189（1 項條件不成立）：\n- 這個 PR 動到敏感路徑：src/policy.ts。這類 PR 一律由人 merge，不自動 merge\n卡片的狀態維持在這一步之後：merge`;
  const detail = "reviewer 的回覆不是單一 JSON 物件";
  const inconclusive = `review 完成：PR #191 · 第 1 輪\n判定：inconclusive\ninconclusive 的原因：${detail}\nreview 完成：PR #191 · 第 2 輪\n判定：inconclusive\nloop 停下來了：（共 2 個步驟，停在 inconclusive）。\n原因：同一個 head 的 review 連續 2 次 inconclusive（沒有可修的結論），退回人工處理\n卡片的狀態維持在這一步之後：inconclusive`;
  const longStructured = `${"第 1 輪 review 判定：changes_requested 舊摘要。".repeat(12)}\nloop 停下來了：（共 2 個步驟，停在 inconclusive）。\ninconclusive 的原因：${detail}\n卡片的狀態維持在這一步之後：inconclusive`;
  const longUnstructured = `${"第 1 輪 review 判定：changes_requested 舊摘要。".repeat(12)}${"早期輸出內容。".repeat(30)}最末停止原因`;
  assert.match(loopStopReason(sensitive), /敏感路徑：src\/policy\.ts/);
  const inconclusiveReason = loopStopReason(inconclusive);
  assert.match(inconclusiveReason, /同一個 head 的 review 連續 2 次 inconclusive/);
  assert.ok(inconclusiveReason.includes(detail));
  assert.ok(!inconclusiveReason.includes("第 1 輪"));
  assert.ok(!inconclusiveReason.endsWith("inconclusive 的原因：rev"));
  const structuredReason = loopStopReason(longStructured);
  assert.ok(Array.from(structuredReason).length <= 194);
  assert.ok(structuredReason.startsWith("loop 停下來了："));
  assert.ok(structuredReason.includes(detail));
  assert.ok(!structuredReason.includes("第 1 輪"));
  const unstructuredReason = loopStopReason(longUnstructured);
  assert.ok(Array.from(unstructuredReason).length <= 194);
  assert.ok(unstructuredReason.endsWith("最末停止原因"));
  assert.ok(!unstructuredReason.includes("第 1 輪"));

  const { steps } = fakeSteps({ loop: async () => ({ merged: false, text: sensitive }) });
  const report = await runAutopick(job("L2"), steps);
  assert.equal(report.outcome, "stopped");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autopick-stop-"));
  try {
    const store = new CardStore(dir);
    const created = store.create(card("REQ-20261105-autopick-stop"));
    assert.ok(created.ok, JSON.stringify(created));
    assert.ok(store.recordEvent("REQ-20261105-autopick-stop", { event: "failed", code: "autopick_stopped", reason: `loop：${report.reason}`, time: "2026-11-09T00:00:00Z", eventId: "loop-stop-test" }).ok);
    const inconclusiveReport = await runAutopick(
      job("L2"),
      fakeSteps({ loop: async () => ({ merged: false, text: inconclusive }) }).steps,
    );
    assert.ok(inconclusiveReport.reason?.includes(detail));
    assert.ok(store.recordEvent("REQ-20261105-autopick-stop", { event: "failed", code: "autopick_stopped", reason: `loop：${inconclusiveReport.reason}`, time: "2026-11-09T00:00:01Z", eventId: "loop-inconclusive-test" }).ok);
    const structuredReport = await runAutopick(
      job("L2"),
      fakeSteps({ loop: async () => ({ merged: false, text: longStructured }) }).steps,
    );
    assert.ok(store.recordEvent("REQ-20261105-autopick-stop", { event: "failed", code: "autopick_stopped", reason: `loop：${structuredReport.reason}`, time: "2026-11-09T00:00:02Z", eventId: "loop-structured-test" }).ok);
    const recorded = store.readLog("REQ-20261105-autopick-stop");
    assert.ok(recorded.ok);
    const entry = recorded.entries.find((e) => e.eventId === "loop-stop-test");
    assert.ok(entry);
    assert.ok(entry.text.length <= 200);
    assert.match(entry.text, /敏感路徑/);
    assert.equal(notificationReason(entry), "敏感路徑未滿足");
    const inconclusiveEntry = recorded.entries.find((e) => e.eventId === "loop-inconclusive-test");
    assert.ok(inconclusiveEntry);
    assert.ok(inconclusiveEntry.text.length <= 200);
    assert.match(inconclusiveEntry.text, /同一個 head 的 review 連續 2 次 inconclusive/);
    assert.ok(inconclusiveEntry.text.includes(detail));
    assert.ok(!inconclusiveEntry.text.includes("第 1 輪"));
    const structuredEntry = recorded.entries.find((e) => e.eventId === "loop-structured-test");
    assert.ok(structuredEntry);
    assert.ok(structuredEntry.text.length <= 200);
    assert.ok(structuredEntry.text.includes("loop 停下來了："));
    assert.ok(structuredEntry.text.includes(detail));
    assert.ok(!structuredEntry.text.includes("第 1 輪"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("if the Lead cannot be started nothing else runs", async () => {
  const { steps, calls } = fakeSteps({
    startLead: async () => {
      throw new Error("repo 不存在");
    },
  });
  const report = await runAutopick(job("L2"), steps);
  assert.equal(report.outcome, "failed");
  assert.equal(report.lastStep, "lead");
  assert.deepEqual(calls, []);
});

const loaded = (
  policy: Policy,
  status: LoadedPolicy["status"] = "loaded",
): LoadedPolicy => ({
  status,
  policy,
  file: "/x/policy.yml",
});

test("the picker works one card at a time and does not retry a card it already tried", async () => {
  const reports: AutopickReport[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const picker = createAutopicker({
    policy: () => loaded(policyFor("L0")),
    readyCards: () => [card("REQ-20261105-a"), card("REQ-20261105-b")],
    steps: fakeSteps({
      waitTask: async () => (await gate, { completed: true, detail: "" }),
    }).steps,
    onReport: (report) => {
      reports.push(report);
    },
  });
  const first = picker.tick();
  assert.ok(first);
  assert.equal(picker.busy, true);
  assert.equal(
    picker.tick(),
    undefined,
    "a second card must not start while one is running",
  );
  release();
  await first;
  assert.equal(picker.busy, false);
  assert.deepEqual(
    reports.map((r) => r.cardId),
    ["REQ-20261105-a"],
  );
  await picker.tick();
  assert.deepEqual(
    reports.map((r) => r.cardId),
    ["REQ-20261105-a", "REQ-20261105-b"],
  );
  assert.equal(picker.tick(), undefined, "both cards were already tried");
});

test("a policy that is missing, invalid or unsafe picks nothing", () => {
  for (const status of ["missing", "invalid", "unsafe"] as const) {
    const picker = createAutopicker({
      policy: () => loaded(policyFor("L2"), status),
      readyCards: () => [card("REQ-20261105-a")],
      steps: fakeSteps().steps,
      onReport: () => {},
    });
    assert.equal(picker.tick(), undefined, status);
  }
});

test("a failed picked notification never prevents autopick execution", async () => {
  let commands = 0,
    picked = 0;
  const reports: AutopickReport[] = [];
  const picker = createAutopicker({
    policy: () => ({
      status: "loaded",
      policy: policyFor("L0"),
      file: "/policy",
    }),
    readyCards: () => [card("REQ-20261107-notify")],
    onPicked: async () => {
      picked++;
      throw Error("notification unavailable");
    },
    steps: {
      startLead: async () => ({ close: async () => {} }),
      command: async () => {
        commands++;
        return "";
      },
      waitTask: async () => ({ completed: true, detail: "" }),
      waitCardDone: async () => true,
      loop: async () => ({ merged: true, text: "" }),
    },
    onReport: (r) => {
      reports.push(r);
    },
  });
  await picker.tick();
  assert.equal(picked, 1);
  assert.equal(commands, 2);
  assert.equal(reports[0].outcome, "reached");
});

for (const kind of ["claude", "codex", "agy", "pi"] as const) {
  test(`${kind} Lead leaves the reviewer kind to the writer and closes on L2 success`, async () => {
    const h = fakeSteps();
    const report = await runAutopick(job("L2", kind), h.steps);
    assert.equal(report.outcome, "reached");
    assert.ok(h.calls.includes("loop REQ-20261105-x "));
    assert.equal(h.closed(), 1);
  });
}

// agy、pi 的開放條件（REQ-20261109-autopick-four-leads）：沒達到不撿、不改用別的 Lead、每張卡只通報一次。
test("a Lead that is not open is neither picked nor replaced, and the reason is reported once per card", () => {
  const parsed = parsePolicy(
    [
      "version: 1",
      "autopick_lead: agy",
      "projects:",
      "  local:Herdr_Discord_Bridge: L1",
      "autopick:",
      `  local:Herdr_Discord_Bridge: ${REPO}`,
      "",
    ].join("\n"),
  );
  assert.ok(parsed.ok);
  const ready = card("REQ-20261105-g1");
  const closed = (kind: string) => (kind === "agy" ? "未宣告" : undefined);
  assert.equal(pickNext(parsed.policy, [ready], new Set(), closed), undefined);
  assert.match(
    leadRejection(parsed.policy, ready, closed) ?? "",
    /agy.*未宣告/,
  );
  assert.equal(
    leadRejection(
      parsed.policy,
      card("REQ-20261105-g2", { status: "draft" }),
      closed,
    ),
    undefined,
  );
  assert.equal(
    leadRejection(
      parsed.policy,
      card("REQ-20261105-g3", { projects: ["local:NotPicked"] }),
      closed,
    ),
    undefined,
  );
  assert.equal(
    pickNext(parsed.policy, [ready])?.lead,
    "agy",
    "no gate, no check",
  );
  const open = pickNext(parsed.policy, [ready], new Set(), () => undefined);
  assert.equal(open?.lead, "agy");
  const rejected: string[] = [];
  const picker = createAutopicker({
    policy: () => loaded(parsed.policy),
    readyCards: () => [ready],
    steps: fakeSteps().steps,
    onReport: () => undefined,
    leadGate: closed,
    onRejected: (c) => rejected.push(c.id),
  });
  assert.equal(picker.tick(), undefined);
  assert.equal(picker.tick(), undefined);
  assert.deepEqual(rejected, ["REQ-20261105-g1"]);
});

test("a rejection is reported again when the reason changes, because the policy is reloaded every tick", () => {
  const make = (lead: string) => {
    const parsed = parsePolicy(
      [
        "version: 1",
        `autopick_lead: ${lead}`,
        "projects:",
        "  local:Herdr_Discord_Bridge: L1",
        "autopick:",
        `  local:Herdr_Discord_Bridge: ${REPO}`,
        "",
      ].join("\n"),
    );
    assert.ok(parsed.ok);
    return parsed.policy;
  };
  let current = make("agy");
  const rejected: string[] = [];
  const ready = card("REQ-20261105-r1");
  const picker = createAutopicker({
    policy: () => loaded(current),
    readyCards: () => [ready],
    steps: fakeSteps().steps,
    onReport: () => undefined,
    leadGate: (kind) => `${kind} 未宣告`,
    onRejected: (_card, reason) => rejected.push(reason),
  });
  picker.tick();
  picker.tick();
  current = make("pi");
  picker.tick();
  assert.equal(rejected.length, 2);
  assert.match(rejected[0], /agy/);
  assert.match(rejected[1], /pi/);
});

test("ordered candidates select card override or first policy entry at every project level", () => {
  for (const level of ["L0", "L1", "L2"] as const) {
    const policy = policyFor(level, "codex, claude, agy, pi");
    assert.equal(pickNext(policy, [card("REQ-x")])?.lead, "codex");
    assert.equal(pickNext(policy, [card("REQ-x")])?.leadSelection, "policy");
    const selected = pickNext(policy, [card("REQ-x", { lead: "claude" })]);
    assert.equal(selected?.lead, "claude");
    assert.equal(selected?.leadSelection, "card");
    assert.equal(selected?.level, level);
    assert.equal(
      pickNext(policy, [
        card("REQ-x", { lead: "claude", projects: ["local:NotPicked"] }),
      ]),
      undefined,
    );
    delete policy.projects["local:Herdr_Discord_Bridge"];
    assert.equal(
      pickNext(policy, [card("REQ-x", { lead: "claude" })]),
      undefined,
    );
  }
});

test("card Lead outside candidates or closed agy/pi is visibly rejected without fallback", async () => {
  for (const lead of ["codex", "agy", "pi"] as const) {
    const policy = policyFor(
      "L1",
      lead === "codex" ? "claude" : `claude, ${lead}`,
    );
    const ready = card("REQ-x", { lead });
    const reasons: string[] = [];
    const { steps, calls } = fakeSteps();
    const picker = createAutopicker({
      policy: () => ({ status: "loaded", policy, file: "/policy" }),
      readyCards: () => [ready],
      steps,
      onReport: () => {},
      leadGate: (kind) =>
        ["agy", "pi"].includes(kind) ? "implementation required" : undefined,
      onRejected: (_card, reason) => {
        reasons.push(reason);
      },
    });
    await picker.tick();
    await picker.tick();
    assert.equal(reasons.length, 1);
    assert.match(
      reasons[0]!,
      lead === "codex" ? /候選清單/ : /implementation required/,
    );
    assert.deepEqual(calls, []);
  }
});

test("failed selected Lead starts exactly once and never tries the next candidate", async () => {
  const selected = pickNext(policyFor("L1", "codex, claude"), [card("REQ-x")])!;
  const starts: string[] = [];
  const { steps, calls } = fakeSteps({
    startLead: async (job) => {
      starts.push(job.lead);
      throw new Error("startup failed");
    },
  });
  const result = await runAutopick(selected, steps);
  assert.equal(result.outcome, "failed");
  assert.equal(result.lastStep, "lead");
  assert.deepEqual(starts, ["codex"]);
  assert.deepEqual(calls, []);
});

test("rejection template persists a visible failed event in the card ledger", async () => {
  const { leadRejectionEvent } = await import("../src/autopick.js");
  const { CardStore } = await import("../src/card-store.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "lead-rejected-"));
  try {
    const store = new CardStore(root);
    const ready = card("REQ-20261109-rejection", { lead: "pi" });
    assert.ok(store.create(ready).ok);
    const reason = leadRejection(policyFor("L1", "claude"), ready)!;
    assert.ok(store.recordEvent(ready.id, leadRejectionEvent(reason, "2026-11-09T00:00:00Z", "lead-rejected-test")).ok);
    const read = store.read(ready.id);
    assert.ok(read.ok);
    assert.match(read.card.body, /autopick_stopped/);
    assert.match(read.card.body, /候選清單/);
    assert.equal(read.card.status, "ready");
    assert.equal(read.card.lead, "pi");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("assign without a started task stops at assign", async () => {
  const reply = "已建立 worktree /Users/x/card-req-x，pane w9:p1 是 blocked。\n任務沒有啟動，卡片仍是 ready。";
  const { steps, calls, closed } = fakeSteps({
    command: async (text) => (calls.push(text), reply),
    waitTask: async () => assert.fail("waitTask"),
  });
  const report = await runAutopick(job("L2", "codex"), steps);
  assert.deepEqual([report.outcome, report.lastStep, report.reason, calls.length, closed()], ["stopped", "assign", NOT_STARTED, 2, 0]);
  assert.ok(!/\/Users|w9:p1|找不到/.test(JSON.stringify(report)));
});

test("a task that fails to start is reported at assign", async () => {
  const failing = fakeSteps({
    command: async () => { throw new Error("worktree 已建立但任務沒有啟動：Team 忙碌"); },
    waitTask: async () => assert.fail("waitTask"),
  });
  const report = await runAutopick(job("L2"), failing.steps);
  assert.deepEqual([report.outcome, report.lastStep], ["failed", "assign"]);
  assert.doesNotMatch(report.reason ?? "", /找不到這張卡的 task/);
  const ok = await runAutopick(job("L1"), fakeSteps({ command: async (text) => `已指派 ${text}` }).steps);
  assert.deepEqual([ok.outcome, ok.log], ["reached", ["lead", "assign", "task", "card_done", "commit", "pr"]]);
});

test("a ready card waits for its remote Lead while another card runs", async () => {
  const remote = card("REQ-remote", {
    mode: "readonly", lead: "codex", leadSpec: { agent: "codex", machine: "pod" },
  });
  const local = card("REQ-local");
  let now = 0;
  let disconnected = true;
  let cards = [remote];
  let finish!: () => void;
  const runningTask = new Promise<void>((resolve) => { finish = resolve; });
  const waits: string[] = [];
  const starts: string[][] = [];
  const fixture = fakeSteps({
    startLead: async (job) => {
      starts.push([job.card.id, job.lead, job.leadSpec?.machine ?? "local"]);
      return { close: async () => {} };
    },
    waitTask: async (id) => {
      if (id === local.id) await runningTask;
      return { completed: true, detail: "" };
    },
  });
  const picker = createAutopicker({
    policy: () => loaded(policyFor("L0", "codex, claude")),
    now: () => now,
    readyCards: () => cards,
    isMachineDisconnected: () => disconnected,
    roleGate: (_card, lead) => lead?.machine === "pod" && disconnected ? "machine 已斷線（pod）" : undefined,
    steps: fixture.steps,
    onMachineWait: (_card, info) => waits.push(info.machine),
    onMachineWaitExpired: () => assert.fail("reconnect must be checked before expiry"),
    onRejected: () => assert.fail("disconnect uses the wait queue"),
    onReport: () => {},
  });
  assert.equal(picker.tick(), undefined);
  assert.equal(picker.tick(), undefined);
  cards = [remote, local];
  const first = picker.tick();
  assert.ok(first);
  disconnected = false;
  now = MACHINE_WAIT_TIMEOUT_MS;
  assert.equal(picker.tick(), undefined);
  await Promise.resolve();
  assert.deepEqual(starts, [[local.id, "codex", "local"]]);
  finish();
  await first;
  await picker.tick();
  assert.deepEqual(starts, [[local.id, "codex", "local"], [remote.id, "codex", "pod"]]);
  assert.deepEqual(waits, ["pod"]);
  assert.equal(picker.tick(), undefined);
});

test("a late assign rejection keeps the first wait deadline across machines", async () => {
  const ready = card("REQ-remote");
  let machine = "pod";
  let now = 0;
  const offline = new Set(["pod", "m1"]);
  const waits: string[] = [];
  const expired: ReturnType<typeof machineWaitExpiredEvent>[] = [];
  let assigns = 0;
  const fixture = fakeSteps({
    command: async () => {
      assigns++;
      machine = "m1";
      throw new Error("machine 已斷線（m1）");
    },
  });
  const picker = createAutopicker({
    policy: () => loaded(policyFor("L0")),
    readyCards: () => [ready],
    now: () => now,
    isMachineDisconnected: (id) => offline.has(id),
    roleGate: () => offline.has(machine) ? `machine 已斷線（${machine}）` : undefined,
    steps: fixture.steps,
    onMachineWait: (_card, info) => waits.push(info.machine),
    onMachineWaitExpired: (_card, info) => expired.push(machineWaitExpiredEvent(info.machine, info.waitedMs, "2026-12-18T00:00:00Z", "expired")),
    onReport: () => {},
  });
  picker.tick();
  now = MACHINE_WAIT_TIMEOUT_MS - 60_000;
  offline.delete("pod");
  await picker.tick();
  now = MACHINE_WAIT_TIMEOUT_MS;
  picker.tick();
  offline.clear();
  assert.equal(picker.tick(), undefined);
  assert.equal(assigns, 1);
  assert.deepEqual(waits, ["pod"]);
  assert.deepEqual(expired, [{
    event: "failed", code: "machine_wait_expired",
    reason: "等待遠端 machine m1 重新連線逾時（已等 30 分鐘）",
    time: "2026-12-18T00:00:00Z", eventId: "expired",
  }]);
});
