import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultProfileFor, validateProfiles } from "../src/agent-pool.js";
import {
  effectiveCardLead,
  effectiveCardRoles,
  sameCardRoles,
  validateCardDefaults,
} from "../src/card-defaults.js";
import { leadLaunchArgs, preflightLead } from "../src/card-lead.js";
import { preflightRoles, resolveFlowRole, type RoleContext } from "../src/card-role-assignment.js";
import { runCardCommand, type CardCommandDeps } from "../src/card-command.js";
import { CardStore } from "../src/card-store.js";
import { pickNext, runAutopick, type AutopickSteps } from "../src/autopick.js";
import { createAutopickSteps } from "../src/autopick-wiring.js";
import { prepareCardWorktree } from "../src/card-worktree-flow.js";
import type { Card } from "../src/card.js";
import type { Policy } from "../src/policy.js";

test("agentProfiles[].default：每個 kind 至多一個預設 profile，重複或非布林拒絕", () => {
  const profiles = validateProfiles([
    { id: "codex-low", kind: "codex", model: "gpt-6.2-astra", level: "low", default: true },
    { id: "codex-med", kind: "codex", model: "gpt-6.2-astra", level: "medium" },
    { id: "agy-med", kind: "agy", model: "gemini-4-neon-medium", level: "medium", default: true, capabilities: ["implementation"] },
  ]);
  assert.equal(defaultProfileFor(profiles, "codex")?.id, "codex-low");
  assert.equal(defaultProfileFor(profiles, "agy")?.id, "agy-med");
  assert.equal(defaultProfileFor(profiles, "claude"), undefined);

  assert.throws(
    () =>
      validateProfiles([
        { id: "c1", kind: "codex", default: true },
        { id: "c2", kind: "codex", default: true },
      ]),
    /duplicate default Agent profile for kind codex/,
  );
  assert.throws(
    () => validateProfiles([{ id: "c1", kind: "codex", default: "yes" as unknown as boolean }]),
    /invalid default flag/,
  );
});

test("validateCardDefaults：合法 lead 與 roles 通過，未知欄位與格式錯誤拒絕", () => {
  assert.equal(validateCardDefaults(undefined), undefined);
  assert.equal(validateCardDefaults({}), undefined);
  const parsed = validateCardDefaults({
    lead: "local:codex:gpt-6.2-astra:medium",
    roles: {
      implement: "wubuntu:codex:gpt-6.2-astra:low",
      reviewer: "local:claude:sonnet:medium",
    },
  });
  assert.equal(parsed?.leadKind, "codex");
  assert.deepEqual(parsed?.lead, {
    machine: "local",
    agent: "codex",
    model: "gpt-6.2-astra",
    effort: "medium",
  });
  assert.deepEqual(parsed?.roles?.implement, {
    machine: "wubuntu",
    agent: "codex",
    model: "gpt-6.2-astra",
    level: "low",
  });

  assert.throws(() => validateCardDefaults("bad"), /must be an object/);
  assert.throws(() => validateCardDefaults({ unknown: 1 }), /unknown key/);
  assert.throws(() => validateCardDefaults({ lead: "gemini" }), /invalid cardDefaults\.lead/);
  assert.throws(() => validateCardDefaults({ roles: { bogus: "local:codex" } }), /未知角色/);
});

test("effectiveCardRoles：合併卡片與 cardDefaults，只寫 agent 時補上 agentProfiles[].default 的 model 與 level", () => {
  const profiles = validateProfiles([
    { id: "codex-low", kind: "codex", model: "gpt-6.2-astra", level: "low", default: true },
    { id: "codex-high", kind: "codex", model: "gpt-6.2-astra", level: "high" },
    { id: "claude-med", kind: "claude", model: "sonnet", level: "medium", default: true },
  ]);
  const defaults = validateCardDefaults({
    roles: {
      implement: "wubuntu:codex",
      review: "local:claude",
      reviewer: "local:claude:sonnet:medium",
    },
  });

  // 兩邊都沒設定：回傳 undefined（維持舊卡行為）
  assert.equal(effectiveCardRoles(undefined, undefined, profiles), undefined);

  // 卡片沒寫 roles：套用 cardDefaults.roles，且省略 model/level 的自動補上 default profile
  const fromDefaults = effectiveCardRoles(undefined, defaults, profiles);
  assert.deepEqual(fromDefaults?.implement, {
    machine: "wubuntu",
    agent: "codex",
    model: "gpt-6.2-astra",
    level: "low",
  });
  assert.deepEqual(fromDefaults?.review, {
    machine: "local",
    agent: "claude",
    model: "sonnet",
    level: "medium",
  });

  // 卡片只覆寫 implement 為 :codex（只寫 agent）→ 仍補上 codex default 的 model:level；其餘沿用 cardDefaults
  const partialOverride = effectiveCardRoles(
    { implement: { agent: "codex" } },
    defaults,
    profiles,
  );
  assert.deepEqual(partialOverride?.implement, {
    agent: "codex",
    model: "gpt-6.2-astra",
    level: "low",
  });
  assert.deepEqual(partialOverride?.review, {
    machine: "local",
    agent: "claude",
    model: "sonnet",
    level: "medium",
  });

  // 卡片明確指定 model 與 level → 不被 default profile 蓋掉
  const explicitOverride = effectiveCardRoles(
    { implement: { agent: "codex", model: "gpt-6.2-astra", level: "high" } },
    defaults,
    profiles,
  );
  assert.deepEqual(explicitOverride?.implement, {
    agent: "codex",
    model: "gpt-6.2-astra",
    level: "high",
  });
});

test("effectiveCardLead 與 leadLaunchArgs：優先序 card > cardDefaults > policy，並套用 default profile；缺 profile 時 fail-closed", () => {
  const profiles = validateProfiles([
    { id: "codex-low", kind: "codex", model: "gpt-6.2-astra", level: "low", default: true },
    { id: "codex-med", kind: "codex", model: "gpt-6.2-astra", level: "medium" },
    { id: "agy-med", kind: "agy", model: "gemini-4-neon-medium", level: "medium", default: true, capabilities: ["implementation"] },
  ]);
  const defaults = validateCardDefaults({
    lead: "local:codex:gpt-6.2-astra:medium",
  });
  const ctx: RoleContext = { machineIds: [], profiles };

  // 無卡片 lead → 用 cardDefaults.lead
  const fromDef = effectiveCardLead({}, "claude", defaults, profiles);
  assert.equal(fromDef.kind, "codex");
  assert.equal(fromDef.selection, "policy");
  assert.deepEqual(leadLaunchArgs(fromDef.spec, ctx), [
    "-m",
    "gpt-6.2-astra",
    "-c",
    "model_reasoning_effort=medium",
  ]);

  // 卡片只寫 lead: agy → 自動套用 agy default profile（帶 --model 與 --effort）
  const fromCardKind = effectiveCardLead({ lead: "agy" }, "codex", defaults, profiles);
  assert.equal(fromCardKind.kind, "agy");
  assert.equal(fromCardKind.selection, "card");
  assert.deepEqual(leadLaunchArgs(fromCardKind.spec, ctx), [
    "--model",
    "gemini-4-neon-medium",
    "--effort",
    "medium",
  ]);

  // 無 cardDefaults 且無 default profile → spec 為 undefined，維持舊行為（空 args）
  const legacy = effectiveCardLead({}, "claude", undefined, profiles);
  assert.equal(legacy.kind, "claude");
  assert.equal(legacy.spec, undefined);
  assert.deepEqual(leadLaunchArgs(legacy.spec, ctx), []);

  // fail-closed：指定了沒有對應 profile 的 level 時拒絕，絕不靜默退回無 level 啟動
  assert.throws(
    () =>
      preflightLead(
        { machine: "local", agent: "codex", model: "gpt-6.2-astra", effort: "xhigh" },
        ctx,
      ),
    /不合法 level xhigh/,
  );
});

test("sameCardRoles 忽略鍵順序比對；preflightRoles 選用對應 level profile", () => {
  assert.equal(
    sameCardRoles(
      { verify: { agent: "codex" }, implement: { agent: "claude" } },
      { implement: { agent: "claude" }, verify: { agent: "codex" } },
    ),
    true,
  );
  assert.equal(
    sameCardRoles({ implement: { agent: "claude" } }, { implement: { agent: "codex" } }),
    false,
  );

  const profiles = validateProfiles([
    { id: "codex-low", kind: "codex", model: "gpt-6.2-astra", level: "low", default: true },
    { id: "codex-high", kind: "codex", model: "gpt-6.2-astra", level: "high" },
  ]);
  const effective = effectiveCardRoles({ implement: { agent: "codex" } }, undefined, profiles)!;
  const snapshot = preflightRoles(effective, { machineIds: [], profiles });
  assert.equal(snapshot.candidates.implement?.length, 1);
  assert.equal(snapshot.candidates.implement?.[0]?.id, "codex-low");
  assert.deepEqual(snapshot.candidates.implement?.[0]?.args, [
    "-c",
    "model_reasoning_effort=low",
  ]);
});

test("autopick：cardDefaults.lead 與 cardDefaults.roles 生效，且 loop 不傳 --agent 覆寫預設 reviewer", async () => {
  const policy: Policy = {
    default: "L0",
    projects: { "local:demo": "L2" },
    autopick: { "local:demo": "/tmp/demo" },
    autopickLead: ["claude", "codex", "agy"],
  };
  const card: Card = {
    id: "REQ-20261130-demo",
    type: "requirement",
    status: "ready",
    title: "demo",
    version: 1,
    created: "2026-11-30",
    updated: "2026-11-30",
    projects: ["local:demo"],
    body: "",
  };
  const profiles = validateProfiles([
    { id: "agy-med", kind: "agy", model: "gemini-4-neon-medium", level: "medium", default: true, capabilities: ["implementation"] },
  ]);
  const defaults = validateCardDefaults({
    lead: "local:agy:gemini-4-neon-medium:medium",
    roles: { reviewer: "local:claude" },
  });

  const job = pickNext(policy, [card], new Set(), undefined, undefined, {
    defaultLead: defaults?.lead,
    hasDefaultRoles: Boolean(defaults?.roles),
    profiles,
  });
  assert.ok(job);
  assert.equal(job.lead, "agy");
  assert.deepEqual(job.leadSpec, {
    machine: "local",
    agent: "agy",
    model: "gemini-4-neon-medium",
    effort: "medium",
  });
  assert.equal(job.hasEffectiveRoles, true);

  let loopReviewer: string | undefined;
  const steps: AutopickSteps = {
    startLead: async () => ({ close: async () => {} }),
    command: async () => "ok",
    waitTask: async () => ({ completed: true, detail: "completed" }),
    waitCardDone: async () => true,
    loop: async (_cardId, reviewer) => {
      loopReviewer = reviewer;
      return { merged: true, text: "loop 結束：已 merge" };
    },
  };
  const report = await runAutopick(job, steps);
  assert.equal(report.outcome, "reached");
  assert.equal(loopReviewer, "", "有 cardDefaults.roles 時不傳 --agent，避免覆寫預設 reviewer");
});

test("autopick-wiring 與 prepareCardWorktree 把 leadArgs 傳給 startAgent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdb-lead-args-"));
  try {
    let recordedSource: { repoPath: string; kind: string; args?: string[] } | undefined;
    const steps = createAutopickSteps({
      port: {
        request: async () => ({}),
        listAgentsWithWorkspaceNames: async () => [],
      },
      command: async () => "ok",
      recordLeadWorkspace: () => {},
      taskIdForCard: () => undefined,
      taskState: () => undefined,
      cardStatus: () => undefined,
      allowedWorkspaceIds: [],
      sleep: async () => {},
      now: () => 0,
      leadArgs: () => ["-m", "gpt-6.2-astra", "-c", "model_reasoning_effort=medium"],
      registerWorktreeSource: (_id, source) => {
        recordedSource = source;
      },
    });
    const card: Card = {
      id: "REQ-20261130-wt",
      type: "requirement",
      status: "ready",
      title: "wt",
      version: 1,
      created: "2026-11-30",
      updated: "2026-11-30",
      body: "",
    };
    await steps.startLead({
      card,
      project: "local:demo",
      repoPath: dir,
      level: "L0",
      lead: "codex",
    });
    assert.deepEqual(recordedSource?.args, [
      "-m",
      "gpt-6.2-astra",
      "-c",
      "model_reasoning_effort=medium",
    ]);

    let startedArgs: string[] | undefined;
    await prepareCardWorktree(
      {
        port: {
          request: async <T = unknown>(method: string): Promise<T> => {
            if (method === "ping") return { version: "0.9.5" } as T;
            if (method === "workspace.list") return { workspaces: [] } as T;
            if (method === "worktree.create")
              return {
                workspace: { workspace_id: "w9" },
                root_pane: { pane_id: "w9:p1" },
                worktree: { path: dir, branch: "card/req-20261130-wt" },
              } as T;
            return {} as T;
          },
        },
        lead: {
          pane_id: "",
          terminal_id: "",
          workspace_id: "",
          tab_id: "",
          agent: "codex",
          agent_status: "idle",
          cwd: dir,
          foreground_cwd: dir,
        },
        leadArgs: recordedSource?.args,
        repoRoot: async () => dir,
        headSha: async () => "abc1234",
        startAgent: async (input) => {
          startedArgs = input.args;
          return {
            pane_id: input.paneId,
            terminal_id: "t9",
            workspace_id: "w9",
            tab_id: "w9:t1",
            agent: input.kind,
            agent_status: "idle",
            cwd: input.cwd,
          };
        },
        worktrees: {
          active: () => undefined,
          record: () => {},
        },
        authorize: () => {},
        switchRoute: () => {},
        now: () => "2026-11-30T00:00:00Z",
      },
      card.id,
    );
    assert.deepEqual(startedArgs, [
      "-m",
      "gpt-6.2-astra",
      "-c",
      "model_reasoning_effort=medium",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude review 回歸：Lead 同 model 多個不同 level 且無 default 時 fail-closed", () => {
  const profiles = validateProfiles([
    { id: "codex-high", kind: "codex", model: "gpt-6.2-astra", level: "high" },
    { id: "codex-low", kind: "codex", model: "gpt-6.2-astra", level: "low" },
  ]);
  assert.throws(
    () =>
      preflightLead(
        { machine: "local", agent: "codex", model: "gpt-6.2-astra" },
        { machineIds: [], profiles },
      ),
    /多個不同 level 的 profile/,
  );

  // 其中一個標了 default: true 則選它，不會誤選 high
  const withDefault = validateProfiles([
    { id: "codex-high", kind: "codex", model: "gpt-6.2-astra", level: "high" },
    { id: "codex-low", kind: "codex", model: "gpt-6.2-astra", level: "low", default: true },
  ]);
  const picked = preflightLead(
    { machine: "local", agent: "codex", model: "gpt-6.2-astra" },
    { machineIds: [], profiles: withDefault },
  );
  assert.equal(picked?.id, "codex-low");
  assert.equal(picked?.level, "low");
});

test("Claude review 回歸：未開放給該角色的 default profile 不會誤套、cardDefaults 的 reviewer／fixer 在 roleSnapshot 生效", () => {
  const profiles = validateProfiles([
    { id: "agy-analysis", kind: "agy", model: "gemini-4-neon-high", level: "high", default: true, capabilities: ["analysis"] },
    { id: "agy-impl", kind: "agy", model: "gemini-4-neon-low", level: "low", capabilities: ["implementation"] },
    { id: "claude-med", kind: "claude", model: "sonnet", level: "medium", default: true },
  ]);
  const effective = effectiveCardRoles(
    { implement: { agent: "agy" } },
    validateCardDefaults({ roles: { reviewer: "local:claude", fixer: "local:claude" } }),
    profiles,
  )!;
  // agy-analysis 未開放 implement，所以 implement 不繼承它的 model/level，仍可選到已開放的 agy-impl
  assert.equal(effective.implement?.model, undefined);
  assert.equal(effective.implement?.level, undefined);
  const snapshot = preflightRoles(effective, { machineIds: [], profiles });
  assert.equal(snapshot.candidates.implement?.[0]?.id, "agy-impl");

  // reviewer / fixer 由 cardDefaults.roles 補齊並凍結在 roleSnapshot 中
  const reviewer = resolveFlowRole(snapshot, "reviewer", "codex");
  const fixer = resolveFlowRole(snapshot, "fixer", "codex");
  assert.equal(reviewer.id, "claude-med");
  assert.deepEqual(reviewer.args, ["--effort", "medium"]);
  assert.equal(fixer.id, "claude-med");
});

test("Claude review 回歸：無 card.roles 的卡跑 card assign --coding --worktree 也會在建 worktree 前呼叫 validateRoleCard", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdb-card-assign-precheck-"));
  try {
    const store = new CardStore(dir);
    const saved = store.create({
      id: "REQ-20261130-precheck",
      type: "requirement",
      status: "ready",
      title: "precheck",
      version: 1,
      created: "2026-11-30",
      updated: "2026-11-30",
      body: "## 描述\ntest\n",
    });
    assert.ok(saved.ok);
    let worktreeCalled = false;
    await assert.rejects(
      () =>
        runCardCommand(["assign", "REQ-20261130-precheck", "--coding", "--worktree"], {
          rootDir: dir,
          today: () => "2026-11-30",
          source: "console",
          attachments: [],
          now: () => "2026-11-30T00:00:00Z",
          validateRoleCard: () => {
            throw new Error("卡片角色指定無效：implement：不合法 level low");
          },
          prepareWorktree: async () => {
            worktreeCalled = true;
            throw new Error("should not reach prepareWorktree");
          },
          startTask: async () => {
            throw new Error("should not reach startTask");
          },
        } as unknown as CardCommandDeps),
      /不合法 level low/,
    );
    assert.equal(worktreeCalled, false, "preflight 失敗時不可建立 worktree");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
