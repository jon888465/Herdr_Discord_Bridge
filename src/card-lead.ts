// ISSUE-225：卡片 `lead` 的解析、格式化與撿卡前檢查（docs/remote-lead.md）。
//
// 寫法：
//   lead: agy                      只寫種類（舊寫法，本機，行為不變）
//   lead: machine:agent            指定 machine（`local` 或留空代表本機）
//   lead: machine:agent:model      再加 model
//   lead: machine:agent:model:effort  再加 effort；model 不可含冒號（與 `roles` 不同，見設計文件 §3 B）

import { isProfileAllowedOnMachine, validateProfiles, type AgentProfile } from "./agent-pool.js";
import { assertFreshProfile, CARD_MODEL, isRoleEffort, ROLE_EFFORTS, roleError, type RoleContext } from "./card-role-assignment.js";

export const LEAD_KINDS = ["claude", "codex", "agy", "pi"] as const;
export type LeadKind = (typeof LEAD_KINDS)[number];
export const LEAD_EFFORTS = ROLE_EFFORTS;
const MACHINE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

export interface LeadSpec {
  /** 沒寫或 `local` 都是本機。 */
  machine?: string;
  agent: LeadKind;
  model?: string;
  effort?: string;
}

export type LeadParse = { ok: true; kind: LeadKind; spec?: LeadSpec } | { ok: false; error: string };

/** 只有種類（沒有冒號）時回傳 kind、沒有 spec，與舊行為完全相同。 */
export function parseLead(value: string): LeadParse {
  if (!value.includes(":")) {
    if (!(LEAD_KINDS as readonly string[]).includes(value))
      return { ok: false, error: "invalid lead; use claude, codex, agy or pi" };
    return { ok: true, kind: value as LeadKind };
  }
  const parts = value.split(":");
  if (parts.length < 2 || parts.length > 4)
    return { ok: false, error: "invalid lead; use agent or machine:agent[:model[:effort]]" };
  const [machine = "", agent = "", model = "", effort = ""] = parts;
  if (machine && !MACHINE.test(machine)) return { ok: false, error: "invalid lead machine" };
  if (!(LEAD_KINDS as readonly string[]).includes(agent)) return { ok: false, error: "invalid lead agent; use claude, codex, agy or pi" };
  if (model && !CARD_MODEL.test(model)) return { ok: false, error: "invalid lead model" };
  if (effort && !isRoleEffort(agent, effort))
    return { ok: false, error: `invalid lead effort; use ${LEAD_EFFORTS.join(", ")}${agent === "pi" ? ", off" : ""}` };
  return {
    ok: true,
    kind: agent as LeadKind,
    spec: {
      ...(machine ? { machine } : {}),
      agent: agent as LeadKind,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    },
  };
}

/** 與 `parseLead` 互逆（尾端空白段省略，所以原樣寫回）。 */
export function formatLead(spec: LeadSpec): string {
  const tail = spec.effort ? `:${spec.model ?? ""}:${spec.effort}` : spec.model ? `:${spec.model}` : "";
  return `${spec.machine ?? ""}:${spec.agent}${tail}`;
}

/**
 * 撿卡前檢查。順序重要：實際的 `cardRoleContext` 在 machine 斷線時會把它從 `remoteMachines` 排除（ISSUE-223），
 * 所以斷線要先於「有沒有開放」判斷。拒絕訊息不帶 machine 名稱的分類由 `card-notify` 處理。
 * 本機（沒寫或 `local`）：只有種類時可不帶 profile 啟動，但已配置的 profile 至少須有一個允許本機。
 * 指定 model／effort 時依 `agentProfiles` 允許清單驗證並回傳對應的 profile（ISSUE-231）。
 * 遠端：只允許 readonly，且目前不支援 model／effort；其他 mode fail-closed、不 fallback 本機。
 */
export function preflightLead(spec: LeadSpec, context: RoleContext, options?: { mode?: string }): AgentProfile | undefined {
  const machine = spec.machine ?? "local";
  const kindProfiles = context.profiles.filter((p) => p.kind === spec.agent);
  const allowed = kindProfiles.filter((p) => isProfileAllowedOnMachine(p, machine));
  const rejectExcluded = (profiles: AgentProfile[], selection: string): void => {
    if (profiles.length)
      roleError("lead", `${selection}（machine ${machine} 排除 profile ${profiles.map((p) => p.id).join(", ")}，不會切換 machine）`);
  };
  if (machine === "local") {
    if (!spec.model && !spec.effort) {
      if (!allowed.length) rejectExcluded(kindProfiles, "沒有可用的 profile");
      return undefined;
    }
    if (!kindProfiles.length)
      roleError("lead", `agent ${spec.agent} 沒有已配置的 profile（指定 model／level 須在 agentProfiles 允許清單）`);
    const rawModelMatches = kindProfiles.filter((p) => !spec.model || p.model === spec.model);
    const modelMatches = rawModelMatches.filter((p) => isProfileAllowedOnMachine(p, machine));
    const matches = modelMatches.filter((p) => !spec.effort || p.level === spec.effort);
    if (!matches.length) {
      rejectExcluded(
        rawModelMatches.filter((p) => (!spec.effort || p.level === spec.effort) && !isProfileAllowedOnMachine(p, machine)),
        [spec.model && `model ${spec.model}`, spec.effort && `level ${spec.effort}`].filter(Boolean).join("／"),
      );
      if (!rawModelMatches.length)
        roleError("lead", `不合法 model ${spec.model}（須在同 kind 已配置 profile 的允許清單）`);
      roleError("lead", `不合法 level ${spec.effort}（須有同 kind、model 相符且設了 level: ${spec.effort} 的 profile；agentProfiles 要加 level 欄位）`);
    }
    let chosen = matches.find((p) => p.default);
    if (!chosen) {
      const levels = new Set(matches.map((p) => p.level ?? ""));
      if (!spec.effort && matches.length > 1 && levels.size > 1)
        roleError(
          "lead",
          `model ${spec.model ?? spec.agent} 有多個不同 level 的 profile，請明確指定 level 或在其中一個設 default: true`,
        );
      chosen = matches[0]!;
    }
    const [validated] = validateProfiles([chosen]);
    assertFreshProfile(validated!);
    if (validated!.model && (!CARD_MODEL.test(validated!.model) || !validated!.modelFlag))
      roleError("lead", `profile ${validated!.id} 的 model／modelFlag 不合法`);
    return structuredClone(validated!);
  }
  if (!context.machineIds.includes(machine)) roleError("lead", `不存在 machine ${machine}`);
  if (context.isDisconnected?.(machine)) roleError("lead", `machine 已斷線（${machine}），不會 fallback 到本機，連線後再重試`);
  const remote = context.remoteMachines?.find((m) => m.id === machine);
  if (!remote || !remote.lead || !remote.kinds.includes(spec.agent)) roleError("lead", `machine 未開放遠端 Lead（${machine}）`);
  if (!remote.hook) roleError("lead", `machine 沒有設定 hookSocket，不能當 Lead（${machine}）`);
  if (options?.mode !== "readonly") roleError("lead", "遠端 Lead 目前僅支援 mode: readonly（ISSUE-225 第 3 階段）");
  if (spec.model || spec.effort) roleError("lead", "model／effort 指定尚未支援（ISSUE-225 第 4 階段）");
  if (!allowed.length) rejectExcluded(kindProfiles, "沒有可用的 profile");
  return undefined;
}

/** 依本機 LeadSpec 產生 CLI 啟動參數（modelFlag＋model 與含 level 的 profile args）；無 model／effort 回傳空陣列。 */
export function leadLaunchArgs(spec: LeadSpec | undefined, context: RoleContext, options?: { mode?: string }): string[] {
  if (!spec) return [];
  if (spec.machine && spec.machine !== "local") return [];
  const profile = preflightLead(spec, context, options);
  if (!profile) return [];
  return [
    ...(profile.model && profile.modelFlag ? [profile.modelFlag, profile.model] : []),
    ...(profile.args ?? []),
  ];
}
