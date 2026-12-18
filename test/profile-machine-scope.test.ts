import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  AgentPool,
  defaultProfileFor,
  isProfileAllowedOnMachine,
  validateProfiles,
  type AgentProfile,
} from "../src/agent-pool.js";
import { collectAgentQuota, type QuotaReport } from "../src/agent-quota.js";
import { effectiveCardLead, effectiveCardRoles } from "../src/card-defaults.js";
import { preflightLead } from "../src/card-lead.js";
import {
  parseCardRoles,
  preflightRoles,
  remoteReviewerCandidates,
  remoteRoleCandidates,
  remoteRoleTargets,
  resolveFlowRole,
  validateRoleSnapshot,
  type RoleContext,
} from "../src/card-role-assignment.js";
import { autoEnableCodingProfiles } from "../src/coding-roster.js";
import { loadConfig } from "../src/config.js";
import { withDefaultModel } from "../src/default-launch.js";
import { evaluateQuotaGate } from "../src/quota-gate.js";
import {
  startRemoteRole,
  type RemoteRoleDeps,
} from "../src/remote-snapshot.js";

const remote = "codex-pod";
const localPi: AgentProfile = {
  id: "pi-inkling-local",
  kind: "pi",
  model: "inkling",
  modelFlag: "--model",
  level: "medium",
  default: true,
  machines: ["local"],
  capabilities: ["implementation"],
};
const remotePi: AgentProfile = {
  ...localPi,
  id: "pi-remote",
  model: "remote-model",
  level: "low",
  default: false,
  machines: [remote],
};
const unrestricted: AgentProfile = {
  id: "pi-shared",
  kind: "pi",
  model: "shared-model",
  modelFlag: "--model",
  capabilities: ["review"],
};

function context(...profiles: AgentProfile[]): RoleContext {
  return {
    profiles: validateProfiles(profiles),
    machineIds: [remote],
    remoteMachines: [
      {
        id: remote,
        kinds: ["pi", "codex", "claude"],
        lead: true,
        hook: true,
        toolchain: true,
      },
    ],
  };
}

function temporaryDirectory(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "hdb-machine-scope-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

const remoteReviewer = parseCardRoles({ reviewer: `${remote}:pi:` });
const localReviewer = parseCardRoles({ reviewer: "local:pi:" });

test("ISSUE-289 profile validation preserves legacy fingerprints and deduplicates scope", () => {
  const [legacy] = validateProfiles([{ id: "fixture", kind: "pi" }]);
  assert.equal(Object.hasOwn(legacy!, "machines"), false);
  assert.equal(
    JSON.stringify(legacy),
    '{"id":"fixture","kind":"pi","modelFlag":"--model","args":[],"capabilities":[]}',
  );
  const profiles = validateProfiles(
    [{ ...legacy, machines: ["local", remote, "local"] }],
    { knownMachineIds: [remote] },
  );
  assert.deepEqual(profiles[0]?.machines, ["local", remote]);
  assert.deepEqual(validateProfiles(profiles), profiles);
  assert.equal(isProfileAllowedOnMachine(legacy!, remote), true);
  assert.equal(isProfileAllowedOnMachine(profiles[0]!), true);
  assert.equal(isProfileAllowedOnMachine(profiles[0]!, "other-pod"), false);
});

test("ISSUE-289 profile validation checks scope shape and optional known machine IDs", () => {
  for (const machines of [
    "local",
    null,
    [],
    [false],
    [""],
    ["p"],
    ["bad.id"],
    ["1bad"],
    ["a".repeat(33)],
    Array(33).fill("local"),
    Array(1),
  ]) {
    assert.throws(
      () => validateProfiles([{ ...localPi, machines }]),
      /invalid machines for profile pi-inkling-local/,
    );
  }
  const profiles = [{ ...localPi, machines: ["other-pod"] }];
  assert.deepEqual(validateProfiles(profiles)[0]?.machines, ["other-pod"]);
  assert.throws(
    () => validateProfiles(profiles, { knownMachineIds: [] }),
    /invalid machines for profile pi-inkling-local: unknown machine id "other-pod"/,
  );
});

test("ISSUE-289 config validates machine definitions before validating profile references", (t) => {
  const dir = temporaryDirectory(t);
  const previous = process.env.HERDR_PLUGIN_CONFIG_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.HERDR_PLUGIN_CONFIG_DIR;
    else process.env.HERDR_PLUGIN_CONFIG_DIR = previous;
  });
  process.env.HERDR_PLUGIN_CONFIG_DIR = dir;
  const load = (machines: unknown[], profiles: AgentProfile[]) => {
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ machines, agentProfiles: profiles }),
    );
    return loadConfig();
  };
  const config = load(
    [{ id: remote, ssh: remote, socket: "/tmp/herdr.sock" }],
    [remotePi],
  );
  assert.deepEqual(config.agentProfiles?.[0]?.machines, [remote]);
  assert.throws(
    () => load([], [remotePi]),
    /invalid machines for profile pi-remote: unknown machine id "codex-pod"/,
  );
  assert.throws(
    () => load([{ id: "bad.id", socket: "/tmp/herdr.sock" }], [remotePi]),
    /machines\[\].id "bad.id" is not a valid machine id/,
  );
});

test("ISSUE-289 remote and local roles skip out-of-scope profiles, including in candidate lists", () => {
  for (const next of [remotePi, unrestricted]) {
    const ctx = context(localPi, next);
    const snapshot = preflightRoles(remoteReviewer, ctx);
    assert.deepEqual(
      snapshot.candidates.reviewer?.map((p) => p.id),
      [next.id],
    );
    assert.equal(resolveFlowRole(snapshot, "reviewer", "pi").id, next.id);
    const reverse = context(remotePi, localPi);
    assert.equal(
      resolveFlowRole(preflightRoles(localReviewer, reverse), "reviewer", "pi")
        .id,
      localPi.id,
    );
    assert.deepEqual(
      remoteReviewerCandidates(ctx)
        .filter((p) => p.kind === "pi")
        .map((p) => p.profileId),
      [next.id],
    );
    assert.ok(remoteRoleCandidates(ctx).some((p) => p.profileId === next.id));
    assert.ok(
      remoteRoleTargets(ctx, "workspace").some((p) =>
        p.pane_id.endsWith(`:${next.id}`),
      ),
    );
    assert.ok(
      remoteRoleCandidates(ctx).every((p) => p.profileId !== localPi.id),
    );
    assert.ok(
      remoteRoleTargets(ctx, "workspace").every(
        (p) => !p.pane_id.endsWith(`:${localPi.id}`),
      ),
    );
  }
  assert.ok(
    !remoteReviewerCandidates(context(localPi)).some((p) => p.kind === "pi"),
  );
  assert.equal(
    resolveFlowRole(
      preflightRoles(localReviewer, context(unrestricted)),
      "reviewer",
      "pi",
    ).id,
    unrestricted.id,
  );
});

test("ISSUE-289 role rejection names the excluded profile, model or level and machine", () => {
  assert.throws(
    () => preflightRoles(remoteReviewer, context(localPi)),
    /角色指定無效.*codex-pod.*pi-inkling-local/,
  );
  assert.throws(
    () =>
      preflightRoles(
        parseCardRoles({ reviewer: `${remote}:pi:inkling` }),
        context(localPi, remotePi),
      ),
    /角色指定無效.*model inkling.*codex-pod.*pi-inkling-local.*不會切換 machine/,
  );
  assert.throws(
    () => preflightRoles(localReviewer, context(remotePi)),
    /角色指定無效.*local.*pi-remote/,
  );
  assert.throws(
    () =>
      preflightRoles(
        parseCardRoles({ reviewer: "local:pi:remote-model" }),
        context(localPi, remotePi),
      ),
    /角色指定無效.*model remote-model.*local.*pi-remote/,
  );
  const sameModel = { ...remotePi, model: localPi.model };
  assert.throws(
    () =>
      preflightRoles(
        parseCardRoles({ reviewer: `${remote}:pi:inkling:medium` }),
        context(localPi, sameModel),
      ),
    /角色指定無效.*level medium.*codex-pod.*pi-inkling-local/,
  );
  assert.throws(
    () =>
      preflightRoles(
        parseCardRoles({ reviewer: `${remote}:pi:missing` }),
        context(localPi),
      ),
    /不合法 model missing/,
  );
  assert.throws(
    () =>
      preflightRoles(
        parseCardRoles({ reviewer: `${remote}:pi:inkling:high` }),
        context(sameModel),
      ),
    /不合法 level high/,
  );
});

test("ISSUE-289 frozen role snapshots preserve scope and reject even one mismatched candidate", () => {
  const snapshot = preflightRoles(remoteReviewer, context(remotePi));
  const restored = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
  validateRoleSnapshot(restored);
  assert.deepEqual(resolveFlowRole(restored, "reviewer", "pi").machines, [
    remote,
  ]);
  restored.candidates.reviewer!.unshift(localPi);
  assert.equal(resolveFlowRole(restored, "reviewer", "pi").id, remotePi.id);
  assert.throws(
    () => validateRoleSnapshot(restored),
    /pi-inkling-local.*codex-pod/,
  );
  restored.candidates.reviewer!.pop();
  assert.throws(
    () => resolveFlowRole(restored, "reviewer", "pi"),
    /角色指定無效/,
  );
});

test("ISSUE-289 default profile injects model and level only on eligible machines", () => {
  const ctx = context(localPi, remotePi);
  const roles = effectiveCardRoles(remoteReviewer, undefined, ctx.profiles)!;
  assert.deepEqual(roles, remoteReviewer);
  assert.equal(
    resolveFlowRole(preflightRoles(roles, ctx), "reviewer", "pi").id,
    remotePi.id,
  );
  assert.deepEqual(
    effectiveCardRoles(localReviewer, undefined, ctx.profiles)?.reviewer,
    {
      machine: "local",
      agent: "pi",
      model: "inkling",
      level: "medium",
    },
  );
  assert.equal(
    effectiveCardLead({ lead: "pi" }, "codex", undefined, ctx.profiles).spec
      ?.model,
    "inkling",
  );
  assert.equal(
    effectiveCardLead({ lead: "pi" }, "codex", undefined, [
      { ...remotePi, default: true },
    ]).spec,
    undefined,
  );
  assert.equal(defaultProfileFor(ctx.profiles, "pi")?.id, localPi.id);
  assert.equal(defaultProfileFor(ctx.profiles, "pi", remote), undefined);
});

test("ISSUE-289 Lead checks scope for explicit model, effort and kind-only selections", () => {
  const ctx = context(localPi, remotePi);
  assert.throws(
    () => preflightLead({ agent: "pi", model: "remote-model" }, ctx),
    /角色指定無效.*model remote-model.*local.*pi-remote/,
  );
  assert.throws(
    () => preflightLead({ agent: "pi", effort: "low" }, ctx),
    /角色指定無效.*level low.*local.*pi-remote/,
  );
  assert.throws(
    () => preflightLead({ agent: "pi" }, context(remotePi)),
    /角色指定無效.*local.*pi-remote/,
  );
  assert.throws(
    () =>
      preflightLead({ agent: "pi", machine: remote }, context(localPi), {
        mode: "readonly",
      }),
    /角色指定無效.*codex-pod.*pi-inkling-local/,
  );
  assert.equal(preflightLead({ agent: "pi" }, context()), undefined);
  assert.equal(
    preflightLead({ agent: "pi", machine: remote }, ctx, { mode: "readonly" }),
    undefined,
  );
  assert.equal(
    preflightLead(
      { agent: "pi", model: unrestricted.model },
      context(unrestricted),
    )?.id,
    unrestricted.id,
  );
});

function quota(
  kind: string,
  remainingPercent: number,
): QuotaReport["entries"][number] {
  return {
    machine: remote,
    kind,
    profiles: [],
    status: "ok",
    source: "codex-rollout",
    dataAt: null,
    windows: [300, 10080].map((windowMinutes) => ({
      name: String(windowMinutes),
      windowMinutes,
      remainingPercent,
      usedPercent: 100 - remainingPercent,
      resetsAt: null,
      stale: false,
    })),
  };
}

test("ISSUE-289 quota skips disallowed replacements and blocks if none qualify", () => {
  const original = { id: "original", kind: "codex" };
  const excluded = { id: "excluded", kind: "claude", machines: ["local"] };
  const unrestrictedReplacement = {
    id: "replacement",
    kind: "claude",
    model: "allowed",
  };
  const report = {
    generatedAt: "",
    entries: [quota("codex", 10), quota("claude", 50)],
  };
  const roles = parseCardRoles({ verify: `${remote}:codex:` });
  for (const replacement of [
    unrestrictedReplacement,
    { ...unrestrictedReplacement, machines: [remote] },
  ]) {
    const plan = evaluateQuotaGate({
      context: context(original, excluded, replacement),
      roles,
      report,
    });
    assert.deepEqual(plan.roles?.verify, {
      machine: remote,
      agent: "claude",
      model: "allowed",
    });
    assert.equal(plan.actions[0]?.event, "quota_swap");
  }
  const blocked = evaluateQuotaGate({
    context: context(original, excluded),
    roles,
    report,
  });
  assert.equal(blocked.blocked?.role, "verify");
  assert.deepEqual(blocked.roles, roles);
});

test("ISSUE-289 remote role rejects out-of-scope profile before lookups or remote calls", async () => {
  const unexpected = () => assert.fail("remote role made a call");
  const deps: RemoteRoleDeps = {
    machine: unexpected,
    exec: unexpected,
    originUrl: unexpected,
    createWorkspace: unexpected,
    closeWorkspace: unexpected,
    closeWorkspaceLabeled: unexpected,
    panePort: unexpected,
    startAgent: unexpected,
    sleep: unexpected,
  };
  await assert.rejects(
    startRemoteRole(deps, {
      machineId: remote,
      role: "verify",
      key: "fixture",
      cwd: "/tmp/fixture",
      profile: localPi,
      name: "fixture",
    }),
    /遠端角色失敗：profile 不可在這個 machine 使用/,
  );
});

test("ISSUE-289 local pool rejects a remote-only profile before launch", async (t) => {
  const unexpected = () => assert.fail("local pool contacted Herdr");
  const pool = new AgentPool(
    join(temporaryDirectory(t), "pool.json"),
    [remotePi],
    {
      listAgentsWithWorkspaceNames: unexpected,
      startProfile: unexpected,
    },
    ["workspace"],
  );
  pool.select("workspace", remotePi.id, true);
  assert.deepEqual(pool.roster("workspace"), []);
  await assert.rejects(
    pool.acquire(
      "workspace",
      remotePi.id,
      {
        workspace_id: "workspace",
        pane_id: "lead-pane",
        terminal_id: "lead-terminal",
        tab_id: "lead-tab",
        agent_status: "idle",
      },
      "task",
    ),
    /profile pi-remote is not allowed on machine local/,
  );
});

test("ISSUE-289 default model, automatic coding roster and quota collection respect scope", (t) => {
  const profiles = [localPi, remotePi, unrestricted];
  assert.deepEqual(withDefaultModel(profiles, { kind: "pi" }), {
    kind: "pi",
    args: ["--model", "inkling"],
  });
  assert.deepEqual(withDefaultModel(profiles, { kind: "pi" }, remote), {
    kind: "pi",
    args: ["--model", "remote-model"],
  });
  assert.deepEqual(withDefaultModel([remotePi, unrestricted], { kind: "pi" }), {
    kind: "pi",
    args: ["--model", "shared-model"],
  });

  const selections: unknown[][] = [];
  assert.deepEqual(
    autoEnableCodingProfiles("workspace", {
      profiles,
      select: (...args) => selections.push(args),
    }),
    [localPi.id, unrestricted.id],
  );
  assert.deepEqual(selections, [
    ["workspace", localPi.id, true],
    ["workspace", unrestricted.id, true],
  ]);

  const report = collectAgentQuota({
    profiles,
    home: temporaryDirectory(t),
    env: {},
    machines: [
      {
        id: remote,
        socket: "/tmp/herdr.sock",
        cardReview: { root: "/tmp/fixture", kinds: ["pi"] },
      },
    ],
  });
  const quotaProfiles = (machine: string) =>
    report.entries
      .filter((e) => e.machine === machine && e.kind === "pi")
      .flatMap((e) => e.profiles);
  assert.deepEqual(quotaProfiles("local"), [localPi.id, unrestricted.id]);
  assert.deepEqual(quotaProfiles(remote), [remotePi.id, unrestricted.id]);
});
