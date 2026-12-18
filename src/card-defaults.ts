// ISSUE-231（REQ-20261130-default-role-config）：設定檔（config.json）的預設 Lead 與各角色預設，
// 搭配 `agentProfiles[].default` 在卡片未指定（或只指定 agent、省略 model／level）時自動補上預設值，
// 避免 Worker 誤用高耗 token 模型搭配高 level 迅速耗盡額度。

import { defaultProfileFor, type AgentProfile } from "./agent-pool.js";
import { parseLead, type LeadKind, type LeadSpec } from "./card-lead.js";
import {
  CARD_ROLES,
  parseCardRoles,
  roleProfileEnabled,
  serializeCardRoles,
  type CardRole,
  type CardRoles,
  type RoleConstraint,
} from "./card-role-assignment.js";
import type { Card } from "./card.js";
import type { AutopickLead } from "./policy.js";

export interface CardDefaults {
  /** 預設 Lead 的種類（與 `lead.agent` 一致）。 */
  leadKind?: LeadKind;
  /** 預設 Lead 的完整指定（machine／agent／model／effort）；沿用 `machine:agent:model:level` 四段語法。 */
  lead?: LeadSpec;
  /** 六個卡片角色的預設約束；與卡片 `roles` 共用四段語法。 */
  roles?: CardRoles;
}

const ALLOWED_KEYS = new Set(["lead", "roles"]);

/** 驗證 `config.json` 的 `cardDefaults`；未設定回傳 undefined，格式不合法立刻拒絕。 */
export function validateCardDefaults(value: unknown): CardDefaults | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid cardDefaults: must be an object");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key))
      throw new Error(`invalid cardDefaults: unknown key "${key}"`);
  }
  const result: CardDefaults = {};
  if (raw.lead !== undefined) {
    if (typeof raw.lead !== "string" || !raw.lead.trim())
      throw new Error("invalid cardDefaults.lead: must be a non-empty string");
    const parsed = parseLead(raw.lead.trim());
    if (!parsed.ok)
      throw new Error(`invalid cardDefaults.lead: ${parsed.error}`);
    result.leadKind = parsed.kind;
    result.lead = parsed.spec ?? { agent: parsed.kind };
  }
  if (raw.roles !== undefined) {
    result.roles = parseCardRoles(raw.roles);
  }
  return result.lead || result.roles ? result : undefined;
}

/** 若約束只寫了 agent、省略 model 與 level，且該 kind 有已開放的 `default: true` profile，自動補上其 model／level。 */
function applyDefaultProfile(
  role: CardRole,
  constraint: RoleConstraint,
  profiles: readonly AgentProfile[],
): RoleConstraint {
  if (!constraint.agent || constraint.model || constraint.level) {
    return { ...constraint };
  }
  const def = defaultProfileFor(
    profiles,
    constraint.agent,
    constraint.machine ?? "local",
  );
  if (!def || !roleProfileEnabled(role, def) || (!def.model && !def.level))
    return { ...constraint };
  return {
    ...constraint,
    ...(def.model ? { model: def.model } : {}),
    ...(def.level ? { level: def.level } : {}),
  };
}

/**
 * 合併卡片 `roles` 與 `config.json` 的 `cardDefaults.roles`，並對只指定 agent 的角色套用
 * `agentProfiles[].default` 的 model／level。
 * 兩邊都沒有任何角色宣告時回傳 undefined（維持舊卡行為不變）。
 */
export function effectiveCardRoles(
  cardRoles: CardRoles | undefined,
  defaults: CardDefaults | undefined,
  profiles: readonly AgentProfile[],
): CardRoles | undefined {
  if (!cardRoles && !defaults?.roles) return undefined;
  const merged: CardRoles = {};
  for (const role of CARD_ROLES) {
    const base = cardRoles?.[role] ?? defaults?.roles?.[role];
    if (!base) continue;
    merged[role] = applyDefaultProfile(role, base, profiles);
  }
  return Object.keys(merged).length ? merged : undefined;
}

export interface EffectiveLead {
  kind: LeadKind;
  /** 含 machine／model／effort 的完整指定；若為本機且無 model／effort 則省略（維持舊行為）。 */
  spec?: LeadSpec;
  selection: "card" | "policy";
}

/**
 * 解析卡片的有效 Lead：
 * 1. 卡片有 `lead`／`leadSpec` → 以卡片為準（selection="card"）
 * 2. 否則若 `cardDefaults.lead` 有設定 → 使用設定檔預設 Lead（selection="policy"）
 * 3. 否則沿用 `policy.yml` 的 `autopick_lead` 第一項（selection="policy"）
 * 本機 Lead 若未指定 model 與 effort，且該 kind 在 `agentProfiles` 有 `default: true`（帶 model 或 level），自動補上。
 */
export function effectiveCardLead(
  card: Pick<Card, "lead" | "leadSpec">,
  policyLead: AutopickLead,
  defaults: CardDefaults | undefined,
  profiles: readonly AgentProfile[],
): EffectiveLead {
  let kind: LeadKind;
  let spec: LeadSpec | undefined;
  let selection: "card" | "policy";

  if (card.lead) {
    kind = card.lead;
    spec = card.leadSpec ? { ...card.leadSpec } : undefined;
    selection = "card";
  } else if (defaults?.lead && defaults.leadKind) {
    kind = defaults.leadKind;
    spec = { ...defaults.lead };
    selection = "policy";
  } else {
    kind = policyLead;
    spec = undefined;
    selection = "policy";
  }

  const machine = spec?.machine ?? "local";
  if (machine === "local" && !spec?.model && !spec?.effort) {
    const def = defaultProfileFor(profiles, kind, "local");
    if (def && (def.model || def.level)) {
      spec = {
        ...(spec?.machine ? { machine: spec.machine } : {}),
        agent: kind,
        ...(def.model ? { model: def.model } : {}),
        ...(def.level ? { effort: def.level } : {}),
      };
    }
  }

  return { kind, ...(spec ? { spec } : {}), selection };
}

/** 忽略鍵順序比對兩份 CardRoles 是否等價（避免 ISSUE-230 類誤判）。 */
export function sameCardRoles(
  a: CardRoles | undefined,
  b: CardRoles | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    JSON.stringify(serializeCardRoles(a)) ===
    JSON.stringify(serializeCardRoles(b))
  );
}
