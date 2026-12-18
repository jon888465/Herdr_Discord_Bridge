import type { MachinePoolSnapshot, MachineWork } from "./machine-busy.js";
import { levelArgsFor } from "./cli-adapter.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { doneAsReady, waitUntilReady } from "./agent-ready.js";
import type { AgentStartPort } from "./agent-start.js";
import type { AgentRecord } from "./types.js";
import type { HerdrClient } from "./herdr.js";
import { hasAgentSession, sameAgentSession } from "./response-stream.js";

export interface AgentProfile {
  id: string;
  kind: string;
  model?: string;
  modelFlag?: string;
  /** 推理強度（ISSUE-229）：驗證時換成該 CLI 的啟動參數併入 `args`；卡片 `roles` 的第四段與它比對。 */
  level?: string;
  /** 該 kind 的預設 profile（ISSUE-231）：卡片或角色只指定 agent、省略 model／level 時自動套用；每個 kind 至多一個。 */
  default?: boolean;
  args?: string[];
  capabilities?: string[];
  machines?: string[];
}
interface Binding {
  paneId?: string;
  agent?: AgentRecord;
  fingerprint: string;
  uncertain?: boolean;
}
interface PoolState {
  teams: Record<string, string[]>;
  sessions: Record<string, Binding>;
}
type Port = Pick<HerdrClient, "listAgentsWithWorkspaceNames" | "startProfile"> &
  Partial<Pick<AgentStartPort, "request">>;
export interface Acquisition {
  agent: AgentRecord;
  continuity: "same-session" | "new-session" | "unknown";
}

export function isProfileAllowedOnMachine(
  profile: { readonly machines?: readonly string[] },
  machine: string = "local",
): boolean {
  return !profile.machines || profile.machines.includes(machine);
}

export function validateProfiles(
  value: unknown,
  options?: { knownMachineIds?: readonly string[] },
): AgentProfile[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64)
    throw new Error("agentProfiles must be an array of at most 64 profiles");
  const ids = new Set<string>();
  const defaultKinds = new Set<string>();
  const knownMachineIds =
    options?.knownMachineIds && new Set(["local", ...options.knownMachineIds]);
  return value.map((raw) => {
    if (!raw || typeof raw !== "object")
      throw new Error("invalid Agent profile");
    const p = raw as AgentProfile;
    if (
      typeof p.id !== "string" ||
      !/^[a-z][a-z0-9_-]{0,31}$/.test(p.id) ||
      ids.has(p.id)
    )
      throw new Error("Agent profile IDs must be unique lowercase names");
    if (typeof p.kind !== "string" || !/^[a-z][a-z0-9_-]*$/.test(p.kind))
      throw new Error(`invalid kind for profile ${p.id}`);
    if (p.default !== undefined && typeof p.default !== "boolean")
      throw new Error(`invalid default flag for profile ${p.id}`);
    if (p.default) {
      if (defaultKinds.has(p.kind))
        throw new Error(`duplicate default Agent profile for kind ${p.kind}`);
      defaultKinds.add(p.kind);
    }
    let machines: string[] | undefined;
    if (p.machines !== undefined) {
      if (!Array.isArray(p.machines) || p.machines.length < 1 || p.machines.length > 32)
        throw new Error(`invalid machines for profile ${p.id}: expected an array of 1 to 32 machine ids`);
      for (const m of p.machines) {
        if (typeof m !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{1,31}$/.test(m))
          throw new Error(`invalid machines for profile ${p.id}: invalid machine id format`);
        if (knownMachineIds && !knownMachineIds.has(m))
          throw new Error(`invalid machines for profile ${p.id}: unknown machine id "${m}"`);
      }
      machines = [...new Set(p.machines)];
    }
    for (const list of [p.args, p.capabilities])
      if (
        list !== undefined &&
        (!Array.isArray(list) ||
          list.length > 32 ||
          list.some(
            (v) => typeof v !== "string" || v.includes("\0") || v.length > 1000,
          ))
      )
        throw new Error(`invalid args/capabilities for profile ${p.id}`);
    if (
      p.model !== undefined &&
      (typeof p.model !== "string" ||
        !p.model ||
        p.model.length > 200 ||
        /[\r\n\0]/.test(p.model))
    )
      throw new Error(`invalid model for profile ${p.id}`);
    const modelFlag =
      p.modelFlag ??
      (p.kind === "codex"
        ? "-m"
        : p.kind === "claude" || p.kind === "agy" || p.kind === "pi"
          ? "--model"
          : undefined);
    if (
      (p.model && !modelFlag) ||
      (modelFlag && !/^--?[a-z][a-z-]*$/.test(modelFlag))
    )
      throw new Error(
        `profile ${p.id} requires a valid modelFlag for this CLI`,
      );
    let args = p.args ?? [];
    if (p.level !== undefined) {
      if (typeof p.level !== "string")
        throw new Error(`invalid level for profile ${p.id}: level must be a string`);
      const mapped = levelArgsFor(p.kind, p.level);
      if (!mapped.ok) throw new Error(`invalid level for profile ${p.id}: ${mapped.reason}`);
      if (p.kind === "pi") {
        for (let i = 0; i < args.length; i++) {
          const arg = args[i]!;
          if (arg === "--thinking") {
            const existing = args[i + 1];
            if (existing !== p.level) {
              throw new Error(
                `invalid level for profile ${p.id}: --thinking (${existing ?? "missing"}) conflicts with level (${p.level})`,
              );
            }
          } else if (arg.startsWith("--thinking=")) {
            const existing = arg.slice("--thinking=".length);
            if (existing !== p.level) {
              throw new Error(
                `invalid level for profile ${p.id}: --thinking=${existing} conflicts with level (${p.level})`,
              );
            }
          }
        }
      }
      // 已經帶過（重複驗證）就不再加，避免 args 越疊越長。
      const has =
        args.some((_, i) => mapped.args.every((a, j) => args[i + j] === a)) ||
        (p.kind === "pi" && args.includes(`--thinking=${p.level}`));
      if (!has) args = [...args, ...mapped.args];
      if (args.length > 32)
        throw new Error(`invalid args/capabilities for profile ${p.id}`);
    }
    ids.add(p.id);
    return {
      id: p.id,
      kind: p.kind,
      model: p.model,
      modelFlag,
      ...(p.level !== undefined ? { level: p.level } : {}),
      ...(p.default ? { default: true } : {}),
      args,
      capabilities: p.capabilities ?? [],
      ...(machines ? { machines } : {}),
    };
  });
}

/** 取得某個 kind 在 agentProfiles 裡標記 `default: true` 的預設 profile（沒有回傳 undefined）。 */
export function defaultProfileFor(
  profiles: readonly AgentProfile[],
  kind: string,
  machine?: string,
): AgentProfile | undefined {
  return profiles.find(
    (p) =>
      p.kind === kind &&
      p.default &&
      (machine === undefined || isProfileAllowedOnMachine(p, machine)),
  );
}

/** Persisted team permissions and session identities; release preserves CLI context. */
export class AgentPool {
  private state: PoolState = { teams: {}, sessions: {} };
  private launchQueue: Promise<void> = Promise.resolve();
  private pending = new Set<string>();
  private leases = new Map<string, string>();
  readonly profiles: AgentProfile[];
  constructor(
    private readonly file: string,
    profiles: AgentProfile[],
    private readonly herdr: Port,
    private readonly allowed: string[],
    /** ISSUE-091：`agent.start` 回傳後 Agent 還要幾秒才被偵測到並就緒，最多等多久。 */
    private readonly readyTimeoutMs = 30000,
  ) {
    this.profiles = validateProfiles(profiles);
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, "utf8")) as PoolState;
      if (!data.teams || !data.sessions)
        throw new Error(
          "invalid Agent pool state; refusing to discard session ownership",
        );
      this.state = data;
    }
  }
  private authorize(workspace: string): void {
    if (this.allowed.length && !this.allowed.includes(workspace))
      throw new Error("workspace is not authorized");
  }
  private profile(id: string): AgentProfile {
    const profile = this.profiles.find((p) => p.id === id);
    if (!profile) throw new Error(`unknown Agent profile: ${id}`);
    return profile;
  }
  /** Detached read-only snapshot, including profiles still starting before a lease exists. */
  busySnapshot(): MachinePoolSnapshot {
    const entry = (key: string): MachineWork => {
      const binding = this.state.sessions[key];
      return {
        key,
        workspace: key.slice(0, key.lastIndexOf("/")),
        paneId: binding?.paneId,
        terminalId: binding?.agent?.terminal_id,
        machine:
          typeof binding?.agent?.machine === "string"
            ? binding.agent.machine
            : undefined,
      };
    };
    return {
      leases: [...this.leases.keys()].map(entry),
      pending: [...this.pending].map(entry),
    };
  }

  members(workspace: string): string[] {
    this.authorize(workspace);
    return [...(this.state.teams[workspace] ?? [])];
  }
  select(workspace: string, id: string, enabled: boolean): void {
    this.authorize(workspace);
    this.profile(id);
    if (
      this.leases.has(`${workspace}/${id}`) ||
      this.pending.has(`${workspace}/${id}`)
    )
      throw new Error("profile is in use by a task");
    const ids = new Set(this.members(workspace));
    if (enabled) ids.add(id);
    else ids.delete(id);
    this.state.teams[workspace] = [...ids];
    this.save();
  }
  selectAll(workspace: string, ids: string[]): void {
    this.authorize(workspace);
    for (const id of ids) this.profile(id);
    const old = new Set(this.members(workspace));
    const next = new Set(ids);
    for (const id of new Set([...old, ...next])) {
      if (old.has(id) === next.has(id)) continue;
      const key = `${workspace}/${id}`;
      if (this.leases.has(key) || this.pending.has(key))
        throw new Error("profile is in use by a task");
    }
    this.state.teams[workspace] = [...next];
    this.save();
  }
  roster(workspace: string): AgentRecord[] {
    // ISSUE-217：Herdr 會重用 workspace id，狀態檔裡舊 team 可能列了現在 config 已沒有的 profile；
    // 這些 id 略過並記錄，不讓整個任務因 `unknown Agent profile` 啟動失敗。
    return this.members(workspace).flatMap((id) => {
      const p = this.profiles.find((profile) => profile.id === id);
      if (!p) {
        console.error(`agent pool: workspace ${workspace} 的 team 含已不存在的 profile ${id}，略過`);
        return [];
      }
      if (!isProfileAllowedOnMachine(p, "local")) return [];
      return [
        {
          pane_id: `profile:${id}`,
          terminal_id: `profile:${id}`,
          workspace_id: workspace,
          tab_id: "",
          agent: p.kind,
          agent_name: id,
          agent_status: "idle",
          profile: p,
        },
      ];
    });
  }
  /** Read-only profile lookup; uncertain/stale identities must not supply usage. */
  passiveProfilePane(
    workspace: string,
    id: string,
    live: AgentRecord[],
  ): AgentRecord | undefined {
    if (this.allowed.length && !this.allowed.includes(workspace)) return;
    const profile = this.profiles.find((p) => p.id === id);
    const binding = this.state.sessions[`${workspace}/${id}`];
    if (
      !profile ||
      !binding?.agent ||
      !hasAgentSession(binding.agent.agent_session) ||
      binding.uncertain ||
      binding.fingerprint !== JSON.stringify(profile)
    )
      return;
    return live.find(
      (a) =>
        a.workspace_id === workspace &&
        a.pane_id === binding.paneId &&
        a.terminal_id === binding.agent!.terminal_id &&
        a.agent === profile.kind &&
        sameAgentSession(a.agent_session, binding.agent!.agent_session),
    );
  }

  async describe(workspace: string): Promise<string> {
    const selected = this.members(workspace);
    const live = await this.herdr.listAgentsWithWorkspaceNames();
    return (
      this.profiles
        .map((p) => {
          const b = this.state.sessions[`${workspace}/${p.id}`];
          const a = live.find(
            (v) => v.pane_id === b?.paneId && v.workspace_id === workspace,
          );
          const state = b?.uncertain
            ? "startup uncertain; bind after inspection"
            : a
              ? `${a.agent_status} · ${a.pane_id} · session ${knownSession(a) ? "identified" : "unknown"}`
              : b
                ? "stale session"
                : "not started";
          return `[${selected.includes(p.id) ? "x" : " "}] ${p.id} · ${p.kind}${p.model ? ` / ${p.model}` : ""} · ${state}`;
        })
        .join("\n") ||
      "No profiles configured. Add agentProfiles to config.json."
    );
  }
  bind(workspace: string, id: string, agent: AgentRecord): void {
    this.authorize(workspace);
    const p = this.profile(id);
    const key = `${workspace}/${id}`;
    if (!this.members(workspace).includes(id))
      throw new Error("profile is not enabled for this Team");
    if (this.pending.has(key) || this.leases.has(key))
      throw new Error("profile is in use by a task");
    if (agent.workspace_id !== workspace || agent.agent !== p.kind)
      throw new Error("profile kind/workspace does not match Agent");
    if (!["idle", "done"].includes(agent.agent_status))
      throw new Error("Agent is busy or blocked");
    if (
      Object.entries(this.state.sessions).some(
        ([k, b]) => k !== key && b.paneId === agent.pane_id,
      )
    )
      throw new Error("pane already belongs to another profile");
    this.state.sessions[key] = {
      paneId: agent.pane_id,
      agent: structuredClone(agent),
      fingerprint: JSON.stringify(p),
    };
    this.save();
  }
  async acquire(
    workspace: string,
    id: string,
    lead: AgentRecord,
    owner: string,
  ): Promise<Acquisition> {
    this.authorize(workspace);
    const p = this.profile(id);
    if (!isProfileAllowedOnMachine(p, "local"))
      throw new Error(`profile ${id} is not allowed on machine local`);
    const key = `${workspace}/${id}`;
    if (!this.members(workspace).includes(id))
      throw new Error("profile is not enabled for this Team");
    if (lead.workspace_id !== workspace)
      throw new Error("Lead workspace mismatch");
    if (
      this.pending.has(key) ||
      (this.leases.has(key) && this.leases.get(key) !== owner)
    )
      throw new Error("profile is leased by another task");
    this.pending.add(key);
    try {
      const binding = this.state.sessions[key];
      if (binding?.uncertain)
        throw new Error(
          "previous startup delivery is uncertain; inspect and explicitly bind a live Agent before retrying",
        );
      const live = await this.herdr.listAgentsWithWorkspaceNames();
      const prior = live.find((a) => a.pane_id === binding?.paneId);
      // ISSUE-207：設定變更只在綁定的 pane 還活著時才需要明確重新綁定（有 session 可能被誤用）。
      // pane 已不在（例如 workspace ID 被重複使用、留著舊 workspace 的綁定）就沒有 session 可重用，
      // 往下照新設定啟動新 session，綁定會被新的指紋與 pane 取代。
      if (prior && binding && binding.fingerprint !== JSON.stringify(p))
        throw new Error(
          "profile configuration changed; explicitly bind the desired session",
        );
      if (prior) {
        // codex 的 Herdr session 不可信（見 refreshSession），登記時沒有 session 的 codex pane，之後 Herdr 才回報
        // 一個 session id，不能因此被當成「身分變了」而拒絕：不比對、也不採用這個 session，continuity 維持 unknown，
        // 行為等同 Herdr 一直沒回報。登記時已有 session 的 codex、以及其他種類（agy 等）仍照常比對（ISSUE-165）。
        const unboundCodex =
          p.kind.toLowerCase().includes("codex") &&
          !hasAgentSession(binding?.agent?.agent_session);
        if (
          prior.workspace_id !== workspace ||
          prior.agent !== p.kind ||
          prior.pane_id === lead.pane_id ||
          prior.terminal_id !== binding?.agent?.terminal_id ||
          (!unboundCodex &&
            !sameAgentSession(prior.agent_session, binding.agent.agent_session))
        )
          throw new Error(
            "bound session identity changed; explicitly bind after inspection",
          );
        if (!["idle", "done"].includes(prior.agent_status))
          throw new Error(`profile Agent is ${prior.agent_status}`);
        this.leases.set(key, owner);
        return {
          agent: prior,
          continuity:
            !unboundCodex && knownSession(prior) ? "same-session" : "unknown",
        };
      }
      // Serialize layout changes and persist uncertainty immediately before mutation.
      const markStarting = () => {
        this.state.sessions[key] = {
          fingerprint: JSON.stringify(p),
          uncertain: true,
        };
        this.save();
      };
      const launch = this.launchQueue.then(() =>
        this.herdr.startProfile(
          lead,
          p,
          `hdb-${randomUUID().slice(0, 16)}`,
          (paneId) => {
            this.state.sessions[key] = {
              fingerprint: JSON.stringify(p),
              uncertain: true,
              paneId,
            };
            this.save();
          },
          markStarting,
        ),
      );
      this.launchQueue = launch.then(
        () => undefined,
        () => undefined,
      );
      const agent = await this.waitUntilReady(await launch, p.kind);
      if (
        agent.workspace_id !== workspace ||
        agent.agent !== p.kind ||
        agent.pane_id === lead.pane_id ||
        !["idle", "done"].includes(agent.agent_status)
      )
        throw new Error(
          "started Agent does not match requested profile/workspace or is not ready",
        );
      this.state.sessions[key] = {
        paneId: agent.pane_id,
        agent: structuredClone(agent),
        fingerprint: JSON.stringify(p),
      };
      this.save();
      this.leases.set(key, owner);
      return { agent, continuity: "new-session" };
    } finally {
      this.pending.delete(key);
    }
  }
  /**
   * ISSUE-091：Herdr 的 `agent.start` 在約 1 秒內就回傳，這時新 pane 還沒被偵測成這個 CLI
   * （沒有 agent 欄位、狀態 unknown），要約 2 到 8 秒後才變成 idle。在這段期間內持續重讀同一個 pane，
   * 直到偵測到預期的 CLI 且 idle／done；逾時就回傳最後一次看到的狀態，讓原本的檢查丟出錯誤。
   * 偵測成別的 CLI 時不再等（身分不符是真正的錯誤）。
   */
  private async waitUntilReady(
    started: AgentRecord,
    kind: string,
  ): Promise<AgentRecord> {
    // Keep one port per pool so uncertain Skip delivery cannot be retried.
    const ready = await waitUntilReady(
      {
        panePort: doneAsReady(this.readyPort),
        role: "Worker",
        expectedKind: kind,
        readyTimeoutMs: this.readyTimeoutMs,
        readyPollMs: 300,
      },
      { paneId: started.pane_id, terminalId: started.terminal_id },
      started.agent_status === "done"
        ? { ...started, agent_status: "idle" }
        : started,
    );
    if (!ready.ok)
      throw new Error(
        `started Agent does not match requested profile/workspace or is not ready: ${ready.reason}`,
      );
    return ready.agent;
  }
  private readonly readyPort: AgentStartPort = {
    listAgentsWithWorkspaceNames: () =>
      this.herdr.listAgentsWithWorkspaceNames(),
    request: (method, params, options) => {
      if (!this.herdr.request)
        throw new Error("startup screen access unavailable");
      return this.herdr.request(method, params, options);
    },
  };

  /**
   * ISSUE-107：agy 啟動時沒有 session，處理完第一個回合後才被 Herdr 登記。回合結果已經核對過 session 全程一致
   * （`runTeamTurn`），這裡再確認：呼叫者持有這個 profile 的保留、綁定仍是同一個 pane／terminal／workspace／
   * 種類／設定、綁定原本沒有 session，而且目前活著的 pane 回報的正是這個 session，才把它寫進綁定。
   * 已有 session 的綁定不會被取代（回傳 false）；codex 的 Herdr session 不可信，
   * 不採用。任何一項不符都回傳 false 且不改狀態；unknown → known 不會在任意 acquire 時被接受。
   */
  async refreshSession(
    workspace: string,
    id: string,
    owner: string,
    worker: AgentRecord,
    session: { kind: string; value: string },
  ): Promise<boolean> {
    if (this.allowed.length && !this.allowed.includes(workspace)) return false;
    const p = this.profiles.find((profile) => profile.id === id);
    if (!p) return false;
    const key = `${workspace}/${id}`;
    if (p.kind.toLowerCase().includes("codex")) return false;
    if (this.leases.get(key) !== owner) return false;
    const binding = this.state.sessions[key];
    if (
      !binding?.agent ||
      binding.uncertain ||
      hasAgentSession(binding.agent.agent_session) ||
      binding.fingerprint !== JSON.stringify(p) ||
      binding.paneId !== worker.pane_id ||
      binding.agent.terminal_id !== worker.terminal_id ||
      binding.agent.workspace_id !== workspace ||
      binding.agent.agent !== p.kind ||
      worker.workspace_id !== workspace ||
      binding.agent.pane_id !== worker.pane_id ||
      worker.agent !== p.kind ||
      !hasAgentSession(session)
    )
      return false;
    const snapshot = JSON.stringify(binding);
    const live = (await this.herdr.listAgentsWithWorkspaceNames()).find(
      (a) => a.pane_id === binding.paneId,
    );
    if (
      this.leases.get(key) !== owner ||
      this.state.sessions[key] !== binding ||
      JSON.stringify(binding) !== snapshot ||
      JSON.stringify(p) !== binding.fingerprint ||
      !live ||
      live.workspace_id !== workspace ||
      live.terminal_id !== binding.agent.terminal_id ||
      live.agent !== p.kind ||
      !sameAgentSession(live.agent_session, session)
    )
      return false;
    binding.agent = { ...binding.agent, agent_session: live.agent_session };
    this.save();
    return true;
  }
  /** Card strict-ledger failure releases only this acquisition, never other workers. */
  releaseProfile(workspace: string, id: string, owner: string): void {
    const key = `${workspace}/${id}`;
    if (this.leases.get(key) === owner) this.leases.delete(key);
  }
  release(owner: string): void {
    for (const [key, lease] of this.leases)
      if (lease === owner) this.leases.delete(key);
  }
  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2) + "\n", {
      mode: 0o600,
    });
    fs.renameSync(tmp, this.file);
  }
}
function knownSession(agent: AgentRecord): boolean {
  const s = agent.agent_session as
    { kind?: unknown; value?: unknown } | undefined;
  return (
    !!s &&
    typeof s.kind === "string" &&
    typeof s.value === "string" &&
    !!s.value
  );
}
