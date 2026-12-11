import { agyReady } from "./helpers/agy-screen.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentPool, validateProfiles } from "../src/agent-pool.js";
import { parseLaunchSpec, resolveLaunch } from "../src/agent-launch-spec.js";
import { preflightRoles, resolveFlowRole } from "../src/card-role-assignment.js";
import { leadLaunchArgs, preflightLead } from "../src/card-lead.js";
import type { AgentRecord } from "../src/types.js";

const lead: AgentRecord = {
  pane_id: "w1:p1",
  workspace_id: "w1",
  terminal_id: "lead",
  tab_id: "w1:t1",
  agent: "codex",
  agent_status: "idle",
  cwd: "/repo",
};
const profile = { id: "helper", kind: "codex", model: "configured-model" };
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "bridge-pool-"));
  const file = join(dir, "pool.json");
  let agents: AgentRecord[] = [lead];
  let starts = 0;
  const port = {
    listAgentsWithWorkspaceNames: async () => agents,
    startProfile: async (
      _lead: AgentRecord,
      _profile: unknown,
      _name: string,
      onPane: (id: string) => void,
    ) => {
      starts++;
      const a: AgentRecord = {
        ...lead,
        pane_id: `w1:p${starts + 1}`,
        terminal_id: `worker-${starts}`,
        agent_session: { kind: "id", value: `s${starts}` },
      };
      onPane(a.pane_id);
      agents.push(a);
      return a;
    },
  };
  const pool = new AgentPool(file, [profile], port, ["w1"]);
  return {
    pool,
    port,
    file,
    get starts() {
      return starts;
    },
    agents: () => agents,
    set: (a: AgentRecord[]) => {
      agents = a;
    },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("pool selection persists without starting a CLI; unselected/unauthorized acquire rejects", async () => {
  const f = fixture();
  try {
    await assert.rejects(
      f.pool.acquire("w1", "helper", lead, "task"),
      /not enabled/,
    );
    assert.throws(() => f.pool.select("w2", "helper", true), /authorized/);
    f.pool.select("w1", "helper", true);
    assert.equal(f.starts, 0);
    assert.match(await f.pool.describe("w1"), /\[x\].*not started/);
    const reloaded = new AgentPool(f.file, [profile], f.port, ["w1"]);
    assert.deepEqual(reloaded.members("w1"), ["helper"]);
  } finally {
    f.close();
  }
});

test("ISSUE-217: 舊 team 含 config 已移除的 profile 時，roster 略過它而不是丟 unknown Agent profile", () => {
  const f = fixture();
  try {
    const stale = new AgentPool(f.file, [profile, { id: "old", kind: "claude" }], f.port, ["w1"]);
    stale.select("w1", "old", true);
    stale.select("w1", "helper", true);
    const current = new AgentPool(f.file, [profile], f.port, ["w1"]);
    assert.deepEqual(current.members("w1"), ["old", "helper"]);
    assert.deepEqual(current.roster("w1").map((r) => r.agent_name), ["helper"]);
  } finally {
    f.close();
  }
});

test("acquire starts once, release preserves context, restart reuses the identified session", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const first = await f.pool.acquire("w1", "helper", lead, "a");
    assert.equal(first.continuity, "new-session");
    await assert.rejects(f.pool.acquire("w1", "helper", lead, "b"), /leased/);
    assert.throws(() => f.pool.selectAll("w1", []), /in use/);
    f.pool.release("a");
    const pool = new AgentPool(f.file, [profile], f.port, ["w1"]);
    const next = await pool.acquire("w1", "helper", lead, "b");
    assert.equal(next.continuity, "same-session");
    assert.equal(next.agent.pane_id, first.agent.pane_id);
    assert.equal(f.starts, 1);
  } finally {
    f.close();
  }
});

/**
 * ISSUE-207：workspace ID 被重複使用時，pool 裡留著舊 workspace 的綁定（pane 早已不存在、設定指紋是舊格式）。
 * 指紋檢查排在「綁定的 pane 是否還活著」之前，舊綁定一旦指紋對不上就永遠啟動不了，任務的 Worker 取用直接失敗
 * （`profile configuration changed; explicitly bind the desired session`）。pane 已不在就沒有 session 可重用，
 * 設定變更與它無關，應該照新設定啟動新 session；pane 還活著時才需要明確重新綁定。
 */
test("a stale binding whose pane is gone starts a fresh session under the new configuration instead of failing (ISSUE-207)", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    await f.pool.acquire("w1", "helper", lead, "a");
    f.pool.release("a");
    assert.equal(f.starts, 1);
    // 舊 workspace 的 pane 已經不在了；設定也已經改過（例如後來才固定了 model）。
    f.set([lead]);
    const pool = new AgentPool(
      f.file,
      [{ ...profile, model: "different" }],
      f.port,
      ["w1"],
    );
    const acquired = await pool.acquire("w1", "helper", lead, "b");
    assert.equal(acquired.continuity, "new-session");
    assert.equal(f.starts, 2);
    // 綁定已換成新設定的指紋與新 pane，下一次取用不會再被當成設定變更。
    const saved = JSON.parse(readFileSync(f.file, "utf8")).sessions["w1/helper"];
    assert.equal(saved.paneId, acquired.agent.pane_id);
    assert.match(saved.fingerprint, /"model":"different"/);
  } finally {
    f.close();
  }
});

test("a changed configuration with the bound pane still alive keeps requiring an explicit rebind and never starts another pane (ISSUE-207)", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const first = (await f.pool.acquire("w1", "helper", lead, "a")).agent;
    f.pool.release("a");
    f.set([lead, first]);
    const pool = new AgentPool(
      f.file,
      [{ ...profile, model: "different" }],
      f.port,
      ["w1"],
    );
    await assert.rejects(
      pool.acquire("w1", "helper", lead, "b"),
      /configuration changed/,
    );
    assert.equal(f.starts, 1);
    const saved = JSON.parse(readFileSync(f.file, "utf8")).sessions["w1/helper"];
    assert.equal(saved.paneId, first.pane_id, "綁定沒有被改動");
    assert.doesNotMatch(saved.fingerprint, /different/);
  } finally {
    f.close();
  }
});

test("an uncertain binding is still refused even when its pane is gone (ISSUE-207 keeps the existing guard)", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const acquired = await f.pool.acquire("w1", "helper", lead, "a");
    f.pool.release("a");
    const state = JSON.parse(readFileSync(f.file, "utf8"));
    state.sessions["w1/helper"] = {
      ...state.sessions["w1/helper"],
      uncertain: true,
      paneId: acquired.agent.pane_id,
    };
    const { writeFileSync } = await import("node:fs");
    writeFileSync(f.file, JSON.stringify(state));
    f.set([lead]);
    const pool = new AgentPool(f.file, [profile], f.port, ["w1"]);
    await assert.rejects(
      pool.acquire("w1", "helper", lead, "b"),
      /previous startup delivery is uncertain/,
    );
    assert.equal(f.starts, 1);
  } finally {
    f.close();
  }
});

test("changed or busy session fails closed; missing metadata is never same-session", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const a = (await f.pool.acquire("w1", "helper", lead, "a")).agent;
    f.pool.release("a");
    f.set([lead, { ...a, agent_status: "blocked" }]);
    await assert.rejects(f.pool.acquire("w1", "helper", lead, "b"), /blocked/);
    f.set([
      lead,
      { ...a, agent_session: { kind: "id", value: "replacement" } },
    ]);
    await assert.rejects(
      f.pool.acquire("w1", "helper", lead, "b"),
      /identity changed/,
    );
    const unknown = { ...a, agent_session: undefined };
    f.set([lead, unknown]);
    f.pool.bind("w1", "helper", unknown);
    assert.equal(
      (await f.pool.acquire("w1", "helper", lead, "c")).continuity,
      "unknown",
    );
    assert.equal(f.starts, 1);
  } finally {
    f.close();
  }
});

// ISSUE-165：codex pane 登記時沒有 session，第一個 assignment 之後 Herdr 才回報 session id。
// 同一個 task 接著取用同一個 codex helper 不能被當成「身分變了」而拒絕。
test("a codex profile bound without a session is still acquirable after Herdr starts reporting one (ISSUE-165)", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const first = (await f.pool.acquire("w1", "helper", lead, "task")).agent;
    f.pool.release("task");
    // 登記時沒有 session：模擬 Herdr 當時沒回報。
    const unbound = { ...first, agent_session: undefined };
    f.set([lead, unbound]);
    f.pool.bind("w1", "helper", unbound);
    // 之後 Herdr 才回報一個 session id。
    f.set([
      lead,
      { ...first, agent_session: { kind: "id", value: "reported-later" } },
    ]);
    const again = await f.pool.acquire("w1", "helper", lead, "task");
    assert.equal(again.continuity, "unknown", "不採用也不信任這個 session");
    assert.equal(again.agent.pane_id, first.pane_id);
    assert.equal(f.starts, 1, "沿用同一個 pane，不重開");
    // 沒有把這個 session 寫進登記：之後 Herdr 回報的 session 換掉也一樣不比對。
    f.pool.release("task");
    f.set([
      lead,
      { ...first, agent_session: { kind: "id", value: "another-one" } },
    ]);
    assert.equal(
      (await f.pool.acquire("w1", "helper", lead, "task-2")).continuity,
      "unknown",
    );
  } finally {
    f.close();
  }
});

test("an unbound codex profile is still rejected when anything else about the pane changed (ISSUE-165)", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const first = (await f.pool.acquire("w1", "helper", lead, "task")).agent;
    f.pool.release("task");
    const unbound = { ...first, agent_session: undefined };
    f.set([lead, unbound]);
    f.pool.bind("w1", "helper", unbound);
    const reported = { kind: "id", value: "reported-later" };
    // 不同 terminal（pane 被換成別的程序）。
    f.set([
      lead,
      { ...first, terminal_id: "swapped", agent_session: reported },
    ]);
    await assert.rejects(
      f.pool.acquire("w1", "helper", lead, "task"),
      /identity changed/,
    );
    // 別的種類。
    f.set([lead, { ...first, agent: "claude", agent_session: reported }]);
    await assert.rejects(
      f.pool.acquire("w1", "helper", lead, "task"),
      /identity changed/,
    );
    // 別的 workspace。
    f.set([lead, { ...first, workspace_id: "w9", agent_session: reported }]);
    await assert.rejects(
      f.pool.acquire("w1", "helper", lead, "task"),
      /identity changed/,
    );
  } finally {
    f.close();
  }
});

test("uncertain startup survives restart and prevents duplicate creation", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    let starts = 0;
    f.port.startProfile = async (_lead, _p, _name, onPane) => {
      starts++;
      onPane("w1:p9");
      throw new Error("socket closed after start");
    };
    await assert.rejects(
      f.pool.acquire("w1", "helper", lead, "a"),
      /socket closed/,
    );
    const pool = new AgentPool(f.file, [profile], f.port, ["w1"]);
    await assert.rejects(pool.acquire("w1", "helper", lead, "b"), /uncertain/);
    assert.equal(starts, 1);
    assert.match(await pool.describe("w1"), /uncertain/);
  } finally {
    f.close();
  }
});

test("parallel acquisition never starts duplicate panes", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const results = await Promise.allSettled([
      f.pool.acquire("w1", "helper", lead, "a"),
      f.pool.acquire("w1", "helper", lead, "b"),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(f.starts, 1);
  } finally {
    f.close();
  }
});

test("profile changes require explicit rebinding instead of silently reusing another model", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    await f.pool.acquire("w1", "helper", lead, "a");
    f.pool.release("a");
    const pool = new AgentPool(
      f.file,
      [{ ...profile, model: "different" }],
      f.port,
      ["w1"],
    );
    await assert.rejects(
      pool.acquire("w1", "helper", lead, "b"),
      /configuration changed/,
    );
    assert.equal(f.starts, 1);
  } finally {
    f.close();
  }
});

test("bind adopts an existing persistent session without creating a pane", async () => {
  const f = fixture();
  try {
    const worker = {
      ...lead,
      pane_id: "w1:p7",
      terminal_id: "worker",
      agent_session: { kind: "id", value: "existing" },
    };
    f.set([lead, worker]);
    f.pool.select("w1", "helper", true);
    f.pool.bind("w1", "helper", worker);
    assert.equal(
      (await f.pool.acquire("w1", "helper", lead, "a")).continuity,
      "same-session",
    );
    assert.equal(f.starts, 0);
  } finally {
    f.close();
  }
});

test("profile validation rejects ambiguous IDs and unsupported model flags", () => {
  assert.throws(() => validateProfiles([profile, profile]), /unique/);
  assert.throws(
    () => validateProfiles([{ id: "helper", kind: "custom", model: "m" }]),
    /modelFlag/,
  );
  assert.throws(
    () =>
      validateProfiles([{ id: "helper", kind: "codex", args: ["bad\0arg"] }]),
    /invalid/,
  );
  assert.equal(validateProfiles([profile])[0].modelFlag, "-m");
});

test("pi profiles default modelFlag to --model, map level to --thinking, coexist with args, and stay idempotent", () => {
  const [plain] = validateProfiles([{ id: "pi-plain", kind: "pi", model: "openai-codex/gpt-6.1-sol" }]);
  assert.equal(plain!.modelFlag, "--model");

  const [explicitFlag] = validateProfiles([
    { id: "pi-custom-flag", kind: "pi", model: "gpt-6.1-sol", modelFlag: "-m" },
  ]);
  assert.equal(explicitFlag!.modelFlag, "-m");

  const [withArgsAndLevel] = validateProfiles([
    {
      id: "pi-full",
      kind: "pi",
      model: "gpt-6.1-sol",
      level: "high",
      args: ["--provider", "openai-codex"],
    },
  ]);
  assert.equal(withArgsAndLevel!.modelFlag, "--model");
  assert.deepEqual(withArgsAndLevel!.args, ["--provider", "openai-codex", "--thinking", "high"]);

  const [revalidated] = validateProfiles([withArgsAndLevel!]);
  assert.equal(revalidated!.modelFlag, "--model");
  assert.deepEqual(revalidated!.args, withArgsAndLevel!.args);

  const [withExistingThinking] = validateProfiles([
    {
      id: "pi-manual-thinking",
      kind: "pi",
      model: "gpt-6.1-sol",
      args: ["--provider", "openai-codex", "--thinking", "medium"],
    },
  ]);
  assert.equal(withExistingThinking!.modelFlag, "--model");
  assert.deepEqual(withExistingThinking!.args, ["--provider", "openai-codex", "--thinking", "medium"]);

  for (const bad of ["-x", "high;ls", "a".repeat(33), true, 123, null]) {
    assert.throws(
      () => validateProfiles([{ id: "pi-bad", kind: "pi", level: bad as never }]),
      /invalid level/,
      JSON.stringify(bad),
    );
  }

  const [sameThinking] = validateProfiles([
    {
      id: "pi-same-thinking",
      kind: "pi",
      model: "gpt-6.1-sol",
      level: "medium",
      args: ["--provider", "openai-codex", "--thinking", "medium"],
    },
  ]);
  assert.deepEqual(sameThinking!.args, ["--provider", "openai-codex", "--thinking", "medium"]);

  const [sameThinkingEq] = validateProfiles([
    {
      id: "pi-same-thinking-eq",
      kind: "pi",
      model: "gpt-6.1-sol",
      level: "medium",
      args: ["--thinking=medium"],
    },
  ]);
  assert.deepEqual(sameThinkingEq!.args, ["--thinking=medium"]);

  assert.throws(
    () =>
      validateProfiles([
        {
          id: "pi-conflict",
          kind: "pi",
          level: "high",
          args: ["--thinking", "low"],
        },
      ]),
    /conflicts with level/,
  );
  assert.throws(
    () =>
      validateProfiles([
        {
          id: "pi-conflict-eq",
          kind: "pi",
          level: "high",
          args: ["--thinking=low"],
        },
      ]),
    /conflicts with level/,
  );

  assert.throws(
    () =>
      validateProfiles([
        {
          id: "pi-31-args",
          kind: "pi",
          level: "high",
          args: Array.from({ length: 31 }, (_, i) => `--arg-${i}`),
        },
      ]),
    /invalid args\/capabilities/,
  );
  const [thirtyArgs] = validateProfiles([
    {
      id: "pi-30-args",
      kind: "pi",
      level: "high",
      args: Array.from({ length: 30 }, (_, i) => `--arg-${i}`),
    },
  ]);
  assert.equal(thirtyArgs!.args?.length, 32);
  const [thirtyArgsAgain] = validateProfiles([thirtyArgs!]);
  assert.deepEqual(thirtyArgsAgain!.args, thirtyArgs!.args);
});

test("pi with level and model is accepted by agent start launch spec, preflightRoles, and preflightLead", () => {
  const parsed = parseLaunchSpec(":pi:openai-codex/gpt-6.1-sol:medium");
  assert.ok(parsed.ok);
  const resolved = resolveLaunch(parsed.value, { machine: "local", kind: "claude" }, []);
  assert.ok(resolved.ok);
  assert.deepEqual(resolved.value.args, ["--model", "openai-codex/gpt-6.1-sol", "--thinking", "medium"]);

  const profiles = validateProfiles([
    { id: "pi-med", kind: "pi", model: "gpt-6.1-sol", level: "medium", capabilities: ["implementation", "review"] },
  ]);
  const roleContext = { machineIds: [], profiles, remoteMachines: [] };
  const snapshot = preflightRoles(
    { reviewer: { agent: "pi", model: "gpt-6.1-sol", level: "medium" } },
    roleContext,
  );
  const picked = resolveFlowRole(snapshot, "reviewer", "pi");
  assert.equal(picked.modelFlag, "--model");
  assert.deepEqual(picked.args, ["--thinking", "medium"]);

  const leadSpec = { agent: "pi", model: "gpt-6.1-sol", effort: "medium" } as const;
  const leadProfile = preflightLead(leadSpec, roleContext);
  assert.equal(leadProfile?.id, "pi-med");
  assert.deepEqual(leadLaunchArgs(leadSpec, roleContext), ["--model", "gpt-6.1-sol", "--thinking", "medium"]);
});

// ISSUE-091：agent.start 回傳時 Agent 還沒被偵測到（沒有 agent 欄位、狀態 unknown），之後才變 idle。
test("a profile Agent that is still being detected right after start is waited for", async () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    const observed: string[] = [];
    f.port.startProfile = async (_lead, _p, _name, onPane) => {
      onPane("w1:p2");
      const starting = {
        pane_id: "w1:p2",
        terminal_id: "worker-1",
        workspace_id: "w1",
        tab_id: "w1:t1",
        agent_status: "unknown",
      } as AgentRecord;
      f.agents().push(starting);
      // 約 0.6 秒後才被偵測成 codex，再過一下才 idle
      setTimeout(() => {
        Object.assign(starting, { agent: "codex", agent_status: "working" });
        observed.push("working");
      }, 600);
      setTimeout(() => {
        Object.assign(starting, { agent_status: "idle" });
        observed.push("idle");
      }, 1200);
      return { ...starting };
    };
    const got = await f.pool.acquire("w1", "helper", lead, "a");
    assert.equal(got.agent.agent, "codex");
    assert.equal(got.agent.agent_status, "idle");
    assert.deepEqual(observed, ["working", "idle"]);
    assert.equal(got.continuity, "new-session");
  } finally {
    f.close();
  }
});

test("a profile Agent that never becomes ready still fails with the original error", async () => {
  const f = fixture();
  const pool = new AgentPool(f.file, [profile], f.port, ["w1"], 700);
  try {
    pool.select("w1", "helper", true);
    f.port.startProfile = async (_lead, _p, _name, onPane) => {
      onPane("w1:p2");
      const stuck = {
        pane_id: "w1:p2",
        terminal_id: "worker-1",
        workspace_id: "w1",
        tab_id: "w1:t1",
        agent_status: "unknown",
      } as AgentRecord;
      f.agents().push(stuck);
      return { ...stuck };
    };
    await assert.rejects(
      pool.acquire("w1", "helper", lead, "a"),
      /does not match requested profile\/workspace or is not ready/,
    );
  } finally {
    f.close();
  }
});

test("a profile started as a different CLI fails immediately instead of waiting", async () => {
  const f = fixture();
  const pool = new AgentPool(f.file, [profile], f.port, ["w1"], 20000);
  try {
    pool.select("w1", "helper", true);
    f.port.startProfile = async (_lead, _p, _name, onPane) => {
      onPane("w1:p2");
      const other = {
        pane_id: "w1:p2",
        terminal_id: "worker-1",
        workspace_id: "w1",
        tab_id: "w1:t1",
        agent: "claude",
        agent_status: "idle",
      } as AgentRecord;
      f.agents().push(other);
      return { ...other };
    };
    const startedAt = Date.now();
    await assert.rejects(
      pool.acquire("w1", "helper", lead, "a"),
      /does not match requested profile/,
    );
    assert.ok(Date.now() - startedAt < 2000);
  } finally {
    f.close();
  }
});

// ISSUE-107：agy 啟動時沒有 session，處理完第一個回合後才被 Herdr 登記；經過驗證的回合結果要能更新綁定，
// 之後同一個 profile 才能再被 acquire（否則 unknown → known 會被當成 session 改變而拒絕）。
async function readAgyReadyScreen(method: string) {
  assert.equal(method, "agent.read");
  return { read: { text: agyReady } };
}

function agyFixture() {
  const dir = mkdtempSync(join(tmpdir(), "bridge-pool-agy-"));
  const file = join(dir, "pool.json");
  const agy = { id: "agy", kind: "agy" };
  const agents: AgentRecord[] = [lead];
  const port = {
    request: readAgyReadyScreen,
    listAgentsWithWorkspaceNames: async () => agents,
    startProfile: async (
      _lead: AgentRecord,
      _profile: unknown,
      _name: string,
      onPane: (id: string) => void,
    ) => {
      const a: AgentRecord = {
        ...lead,
        pane_id: "w1:p2",
        terminal_id: "agy-term",
        agent: "agy",
      };
      onPane(a.pane_id);
      agents.push(a);
      return a;
    },
  };
  const make = () => new AgentPool(file, [agy], port, ["w1"]);
  return {
    make,
    file,
    agents,
    live: () => agents.find((a) => a.pane_id === "w1:p2")!,
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
const s1 = { kind: "id", value: "agy-s1" };

test("a session that appears after the first validated turn is persisted, so the same profile can be acquired again", async () => {
  const f = agyFixture();
  try {
    const pool = f.make();
    pool.select("w1", "agy", true);
    const first = await pool.acquire("w1", "agy", lead, "task-1");
    assert.equal(first.continuity, "new-session");
    assert.equal(first.agent.agent_session, undefined);
    f.agents[1] = { ...f.live(), agent_session: s1 };
    assert.equal(
      await pool.refreshSession("w1", "agy", "task-1", first.agent, s1),
      true,
    );
    pool.release("task-1");
    // 重新載入持久化狀態後仍然認得這個 conversation。
    const again = await f.make().acquire("w1", "agy", lead, "task-2");
    assert.equal(again.continuity, "same-session");
    assert.deepEqual(again.agent.agent_session, s1);
  } finally {
    f.close();
  }
});

test("without a refresh, an unknown session that became known is still rejected at the next acquire", async () => {
  const f = agyFixture();
  try {
    const pool = f.make();
    pool.select("w1", "agy", true);
    await pool.acquire("w1", "agy", lead, "task-1");
    f.agents[1] = { ...f.live(), agent_session: s1 };
    pool.release("task-1");
    await assert.rejects(
      pool.acquire("w1", "agy", lead, "task-2"),
      /bound session identity changed/,
    );
  } finally {
    f.close();
  }
});

// 各 guard fixture 先滿足其餘前置條件，再單獨破壞被測條件。
type PoolInternals = {
  state: {
    sessions: Record<
      string,
      {
        uncertain?: boolean;
        fingerprint: string;
        agent?: AgentRecord;
      }
    >;
  };
};

async function guardFixture(kind = "agy") {
  const dir = mkdtempSync(join(tmpdir(), "bridge-pool-guard-"));
  const file = join(dir, "pool.json");
  const profile = { id: "p", kind };
  const agents: AgentRecord[] = [lead];
  const port = {
    request: readAgyReadyScreen,
    listAgentsWithWorkspaceNames: async () => agents,
    startProfile: async (
      _lead: AgentRecord,
      _profile: unknown,
      _name: string,
      onPane: (id: string) => void,
    ) => {
      const a: AgentRecord = {
        ...lead,
        pane_id: "w1:p2",
        terminal_id: "p-term",
        agent: kind,
      };
      onPane(a.pane_id);
      agents.push(a);
      return a;
    },
  };
  const pool = new AgentPool(file, [profile], port, ["w1"]);
  pool.select("w1", "p", true);
  const first = await pool.acquire("w1", "p", lead, "task-1");
  const setLive = (patch: Partial<AgentRecord>) => {
    agents[1] = { ...agents[1], ...patch };
  };
  setLive({ agent_session: s1 });
  const binding = () =>
    (pool as unknown as PoolInternals).state.sessions["w1/p"];
  const persisted = () =>
    (JSON.parse(readFileSync(file, "utf8")) as PoolInternals["state"]).sessions[
      "w1/p"
    ]?.agent?.agent_session;
  return {
    pool,
    worker: first.agent,
    port,
    setLive,
    binding,
    persisted,
    dropLive: () => agents.splice(1, 1),
    refresh: (
      worker: AgentRecord = first.agent,
      owner = "task-1",
      session: { kind: string; value: string } = s1,
    ) => pool.refreshSession("w1", "p", owner, worker, session),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("refresh baseline: with every precondition satisfied the unknown session is persisted", async () => {
  const f = await guardFixture();
  try {
    assert.equal(await f.refresh(), true);
    assert.deepEqual(f.persisted(), s1);
  } finally {
    f.close();
  }
});

test("refresh guard: a caller without the lease is refused (released, or another owner)", async () => {
  const f = await guardFixture();
  try {
    assert.equal(await f.refresh(f.worker, "someone-else"), false);
    f.pool.release("task-1");
    assert.equal(await f.refresh(), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: an uncertain binding is refused", async () => {
  const f = await guardFixture();
  try {
    f.binding().uncertain = true;
    assert.equal(await f.refresh(), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a binding made for a different profile configuration is refused", async () => {
  const f = await guardFixture();
  try {
    f.binding().fingerprint = JSON.stringify({
      id: "p",
      kind: "agy",
      args: ["--other"],
    });
    assert.equal(await f.refresh(), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a worker on a different pane than the binding is refused", async () => {
  const f = await guardFixture();
  try {
    assert.equal(await f.refresh({ ...f.worker, pane_id: "w1:p9" }), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a worker with a different terminal than the binding is refused", async () => {
  const f = await guardFixture();
  try {
    assert.equal(await f.refresh({ ...f.worker, terminal_id: "other" }), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a worker record from another workspace is refused", async () => {
  const f = await guardFixture();
  try {
    assert.equal(await f.refresh({ ...f.worker, workspace_id: "w2" }), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a worker record of another CLI kind is refused", async () => {
  const f = await guardFixture();
  try {
    assert.equal(await f.refresh({ ...f.worker, agent: "claude" }), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a binding whose stored Agent has another terminal, workspace or kind is refused", async () => {
  for (const patch of [
    { terminal_id: "other" },
    { workspace_id: "w2" },
    { agent: "claude" },
  ]) {
    const f = await guardFixture();
    try {
      f.binding().agent = { ...f.binding().agent!, ...patch };
      assert.equal(await f.refresh(), false, JSON.stringify(patch));
      assert.equal(f.persisted(), undefined);
    } finally {
      f.close();
    }
  }
});

test("refresh guard: a session without a kind of id/path or without a value is refused", async () => {
  const f = await guardFixture();
  try {
    assert.equal(
      await f.refresh(f.worker, "task-1", { kind: "id", value: "" }),
      false,
    );
    assert.equal(
      await f.refresh(f.worker, "task-1", { kind: "other", value: "agy-s1" }),
      false,
    );
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a live pane that no longer exists is refused", async () => {
  const f = await guardFixture();
  try {
    f.dropLive();
    assert.equal(await f.refresh(), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a live pane whose terminal, workspace or kind changed is refused", async () => {
  for (const patch of [
    { terminal_id: "other" },
    { workspace_id: "w2" },
    { agent: "claude" },
  ]) {
    const f = await guardFixture();
    try {
      f.setLive(patch);
      assert.equal(await f.refresh(), false, JSON.stringify(patch));
      assert.equal(f.persisted(), undefined);
    } finally {
      f.close();
    }
  }
});

test("refresh guard: a live pane whose session vanished is refused", async () => {
  const f = await guardFixture();
  try {
    f.setLive({ agent_session: undefined });
    assert.equal(await f.refresh(), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a live pane that reports a different session than the one reported is refused", async () => {
  const f = await guardFixture();
  try {
    f.setLive({ agent_session: { kind: "id", value: "agy-other" } });
    assert.equal(await f.refresh(), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh guard: a binding that already has a known session is never replaced, including s1 to s2", async () => {
  const f = await guardFixture();
  try {
    f.binding().agent = { ...f.binding().agent!, agent_session: s1 };
    const s2 = { kind: "id", value: "agy-s2" };
    f.setLive({ agent_session: s2 });
    assert.equal(await f.refresh(f.worker, "task-1", s2), false);
    assert.deepEqual(f.binding().agent?.agent_session, s1);
    // 已有 session，即使相同也拒絕，且不會改動
    f.setLive({ agent_session: s1 });
    assert.equal(await f.refresh(), false);
    assert.deepEqual(f.binding().agent?.agent_session, s1);
  } finally {
    f.close();
  }
});

test("refresh guard: a codex profile is refused even when every other precondition holds", async () => {
  const f = await guardFixture("codex");
  try {
    assert.equal(await f.refresh(), false);
    assert.equal(f.persisted(), undefined);
  } finally {
    f.close();
  }
});

test("refresh rechecks reservation and binding after the live lookup", async () => {
  for (const change of ["release", "binding"] as const) {
    const f = await guardFixture();
    try {
      const list = f.port.listAgentsWithWorkspaceNames;
      f.port.listAgentsWithWorkspaceNames = async () => {
        if (change === "release") f.pool.release("task-1");
        else f.binding().agent = { ...f.worker, terminal_id: "replacement" };
        return list();
      };
      assert.equal(await f.refresh(), false);
      assert.equal(f.persisted(), undefined);
      assert.equal(f.binding().agent?.agent_session, undefined);
    } finally {
      f.close();
    }
  }
});

test("passive usage profile lookup requires a known matching session and never starts a CLI", () => {
  const f = fixture();
  try {
    f.pool.select("w1", "helper", true);
    f.pool.bind("w1", "helper", lead);
    assert.equal(f.pool.passiveProfilePane("w1", "helper", [lead]), undefined);
    const known = { ...lead, agent_session: { kind: "id", value: "known" } };
    f.pool.bind("w1", "helper", known);
    assert.equal(f.pool.passiveProfilePane("w1", "helper", [known]), known);
    assert.equal(
      f.pool.passiveProfilePane("w1", "helper", [
        { ...known, agent_session: { kind: "id", value: "replacement" } },
      ]),
      undefined,
    );
    assert.equal(f.pool.passiveProfilePane("w2", "helper", [known]), undefined);
    assert.equal(f.starts, 0);
  } finally {
    f.close();
  }
});

test("busySnapshot exposes detached leases and pending before startup has a pane", async () => {
  const f = fixture();
  const remoteLead = { ...lead, workspace_id: "pod:w1", pane_id: "pod:w1:p1" };
  let finish!: (agents: AgentRecord[]) => void;
  const waiting = new Promise<AgentRecord[]>((resolve) => {
    finish = resolve;
  });
  const dir = mkdtempSync(join(tmpdir(), "pool-busy-"));
  const agent = { ...remoteLead, pane_id: "pod:w1:p2", terminal_id: "pod:t2" };
  const pool = new AgentPool(
    join(dir, "pool.json"),
    [profile],
    {
      listAgentsWithWorkspaceNames: () => waiting,
      startProfile: async () => agent,
    },
    [],
  );
  try {
    pool.select(remoteLead.workspace_id, profile.id, true);
    const acquiring = pool.acquire(
      remoteLead.workspace_id,
      profile.id,
      remoteLead,
      "task",
    );
    const pending = pool.busySnapshot();
    assert.equal(pending.pending[0].workspace, "pod:w1");
    assert.equal(pending.leases.length, 0);
    finish([]);
    await acquiring;
    const snapshot = pool.busySnapshot();
    assert.equal(snapshot.pending.length, 0);
    assert.equal(snapshot.leases[0].paneId, agent.pane_id);
    assert.equal(snapshot.leases[0].terminalId, agent.terminal_id);
    snapshot.leases[0].paneId = "modified";
    assert.equal(pool.busySnapshot().leases[0].paneId, agent.pane_id);
    pool.release("task");
    assert.equal(pool.busySnapshot().leases.length, 0);
  } finally {
    f.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
