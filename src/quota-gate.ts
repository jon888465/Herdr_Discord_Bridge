import { isProfileAllowedOnMachine } from "./agent-pool.js";
import {
  quotaWindowsPossiblyShared,
  type QuotaReport,
  type QuotaWindow,
} from "./agent-quota.js";
import {
  CARD_ROLES,
  preflightRoles,
  type CardRole,
  type CardRoles,
  type RoleConstraint,
  type RoleContext,
} from "./card-role-assignment.js";
import { sameAgentSession } from "./response-stream.js";

export const QUOTA_THRESHOLD_PERCENT = 20;

type QuotaRole = CardRole | "lead";
export interface QuotaAgent extends RoleConstraint {
  machine: string;
  agent: string;
  session?: unknown;
}

type PercentageWindow = QuotaWindow & { remainingPercent: number };

export function quotaOf(
  report: QuotaReport,
  agent: QuotaAgent,
): PercentageWindow[] {
  const entry = report.entries.find(
    (e) => e.machine === agent.machine && e.kind === agent.agent,
  );
  if (entry?.status !== "ok") return [];
  return entry.windows.filter(
    (window): window is PercentageWindow =>
      !window.stale &&
      window.remainingPercent !== null &&
      (window.windowMinutes === 300 || window.windowMinutes === 10080),
  );
}

function sufficient(windows: PercentageWindow[]): boolean {
  return (
    [300, 10080].every((minutes) =>
      windows.some((w) => w.windowMinutes === minutes),
    ) && windows.every((w) => w.remainingPercent >= QUOTA_THRESHOLD_PERCENT)
  );
}

export function pickQuotaReplacement(input: {
  report: QuotaReport;
  role: QuotaRole;
  original: QuotaAgent;
  candidates: readonly QuotaAgent[];
  eligible: (agent: QuotaAgent) => boolean;
  authorSessions?: readonly unknown[];
}): QuotaAgent | undefined {
  return input.candidates.find(
    (candidate) =>
      input.eligible(candidate) &&
      !(
        (input.role === "reviewer" || input.role === "review") &&
        input.authorSessions?.some((session) =>
          sameAgentSession(session, candidate.session),
        )
      ) &&
      sufficient(quotaOf(input.report, candidate)) &&
      !sharesBudget(input.report, input.original, candidate),
  );
}

function sharesBudget(
  report: QuotaReport,
  original: QuotaAgent,
  candidate: QuotaAgent,
): boolean {
  if (original.agent !== candidate.agent) return false;
  if (original.machine === candidate.machine) return true;
  const windows = quotaOf(report, candidate);
  return quotaOf(report, original).some((a) =>
    windows.some((b) => quotaWindowsPossiblyShared(a, b)),
  );
}

function lowestWindow(
  windows: PercentageWindow[],
): PercentageWindow | undefined {
  return windows
    .filter((window) => window.remainingPercent < QUOTA_THRESHOLD_PERCENT)
    .sort((a, b) => a.remainingPercent - b.remainingPercent)[0];
}

function constraint(agent: QuotaAgent): RoleConstraint {
  const { machine, agent: kind, model, level } = agent;
  return {
    machine,
    agent: kind,
    ...(model ? { model } : {}),
    ...(level ? { level } : {}),
  };
}

function roleCandidates(context: RoleContext): QuotaAgent[] {
  return ["local", ...context.machineIds].flatMap((machine) => [
    ...context.profiles
      .filter((p) => isProfileAllowedOnMachine(p, machine))
      .map((p) => ({
        machine,
        agent: p.kind,
        model: p.model,
        level: p.level,
      })),
    ...(context.remoteMachines?.find((r) => r.id === machine)?.kinds ?? [])
      .filter(
        (kind) =>
          !context.profiles.some((p) => p.kind === kind || p.id === kind),
      )
      .map((agent) => ({ machine, agent })),
  ]);
}

interface QuotaDecision {
  role: QuotaRole;
  original: QuotaAgent;
  window: PercentageWindow;
}
export type QuotaAction =
  | (QuotaDecision & { event: "quota_override" })
  | (QuotaDecision & {
      event: "quota_swap";
      replacement: QuotaAgent;
      remaining: number;
    });
export interface QuotaPlan {
  roles?: CardRoles;
  lead?: QuotaAgent;
  actions: QuotaAction[];
  blocked?: QuotaDecision;
}

export function evaluateQuotaGate(input: {
  roles?: CardRoles;
  context: RoleContext;
  report: QuotaReport;
  lead?: QuotaAgent;
  leadCandidates?: readonly QuotaAgent[];
  eligibleLead?: (agent: QuotaAgent) => boolean;
  authorSessions?: readonly unknown[];
  ignore?: boolean;
}): QuotaPlan {
  const { context, report } = input;
  const plan: QuotaPlan = { roles: input.roles, lead: input.lead, actions: [] };
  const decide = (
    role: QuotaRole,
    original: QuotaAgent,
    windows: PercentageWindow[],
    candidates: readonly QuotaAgent[],
    eligible: (agent: QuotaAgent) => boolean,
  ) => {
    const window = lowestWindow(windows);
    if (!window) return;
    const decision = { role, original, window };
    if (input.ignore) {
      plan.actions.push({ ...decision, event: "quota_override" });
      return;
    }
    const replacement = pickQuotaReplacement({
      report,
      role,
      original,
      candidates,
      eligible,
      authorSessions: input.authorSessions,
    });
    if (!replacement) {
      plan.blocked = decision;
      plan.actions = [];
      plan.roles = input.roles;
      plan.lead = input.lead;
      return;
    }
    plan.actions.push({
      ...decision,
      event: "quota_swap",
      replacement,
      remaining: Math.min(
        ...quotaOf(report, replacement).map((w) => w.remainingPercent),
      ),
    });
    return replacement;
  };

  if (input.lead) {
    plan.lead =
      decide(
        "lead",
        input.lead,
        quotaOf(report, input.lead),
        input.leadCandidates ?? [],
        input.eligibleLead ?? (() => false),
      ) ?? input.lead;
    if (plan.blocked) return plan;
  }

  const candidates = roleCandidates(context);
  for (const role of CARD_ROLES) {
    const declared = input.roles?.[role];
    if (!declared) continue;
    const machine = declared.machine ?? "local";
    const originals: QuotaAgent[] = (
      preflightRoles({ [role]: declared }, context).candidates[role] ?? []
    ).map((p) => ({ machine, agent: p.kind, model: p.model, level: p.level }));
    // An open kind can resolve to multiple matching profiles. Treat each low budget as
    // a possible dispatch, and pin a healthy replacement before freezing the roles.
    const byKind = new Map(originals.map((agent) => [agent.agent, agent]));
    const low = [...byKind.values()]
      .map((agent) => ({ agent, window: lowestWindow(quotaOf(report, agent)) }))
      .filter(
        (entry): entry is { agent: QuotaAgent; window: PercentageWindow } =>
          entry.window !== undefined,
      );
    if (!low.length) continue;
    if (input.ignore) {
      for (const { agent, window } of low)
        plan.actions.push({
          role,
          original: agent,
          window,
          event: "quota_override",
        });
      continue;
    }
    const { agent: original } = low[0]!;
    const replacement = decide(
      role,
      original,
      quotaOf(report, original),
      candidates,
      (candidate) => {
        if (low.some(({ agent }) => sharesBudget(report, agent, candidate)))
          return false;
        try {
          preflightRoles({ [role]: constraint(candidate) }, context);
          return true;
        } catch {
          return false;
        }
      },
    );
    if (plan.blocked) return plan;
    if (replacement)
      plan.roles = { ...plan.roles, [role]: constraint(replacement) };
  }
  return plan;
}

export class QuotaBlockedError extends Error {}

export function quotaBlockedReason(blocked: QuotaDecision): string {
  const { role, original, window } = blocked;
  const name = window.windowMinutes === 300 ? "5h" : "weekly";
  return `額度不足：${role} ${original.machine}/${original.agent} ${name} 剩 ${window.remainingPercent}%，重置 ${window.resetsAt ?? "未知"}；無合格替代者。放行：card assign <id> --coding --ignore-quota 或 quota: ignore`;
}

export function quotaBlockNotification(text: string): string | undefined {
  return /^失敗：quota_blocked；原因：(額度不足：(lead|implement|diagnose|review|verify|reviewer|fixer) [A-Za-z][\w-]{0,31}\/(?:claude|codex|agy|pi) (?:5h|weekly) 剩 \d{1,2}(?:\.\d{1,4})?%，重置 (?:未知|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)；無合格替代者。放行：card assign <id> --coding --ignore-quota 或 quota: ignore)$/.exec(
    text,
  )?.[1];
}
