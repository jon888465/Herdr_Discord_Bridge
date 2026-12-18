// H2 自動撿卡（追蹤清單 H2，使用者 2026-11-05 決定）：政策檔明確選用的專案裡，`status: ready` 的卡片由 bridge
// 自己開始，並依該專案的政策等級一路自動走：
//   L0：assign（worktree＋coding）→ 等 task 完成 → commit            （不 push）
//   L1：…→ pr                                                        （由人 review 與 merge）
//   L2：…→ loop --merge（獨立 review → 等 CI → 全綠才 merge）           （仍受 card merge 的全部守門）
// 卡片 `mode: readonly`（ISSUE-162）：不建 worktree、不走 coding，任務完成、卡片 done 就結束，不 commit／PR／merge（不分等級）。
// 一次只做一張卡；任何一步失敗或需要人就停下，不重試、不繞過；失敗時保留 Lead 的 workspace 與 worktree 供檢查。
//
// 這個模組只放邏輯（選卡、依序執行、停止條件），所有外部動作都經注入的 `AutopickSteps`，
// 由接線層（main.ts）決定怎麼開 Lead、怎麼下指令。

import type { AgentProfile } from "./agent-pool.js";
import type { Card } from "./card.js";
import type { AutoResumeJob } from "./card-resume.js";
import { effectiveCardLead } from "./card-defaults.js";
import type { CardEvent } from "./card-events.js";
import type { LeadSpec } from "./card-lead.js";
import { QuotaBlockedError } from "./quota-gate.js";
import type { RoleCleanupReason } from "./card-role-session.js";
import {
  autopickFor,
  type AutopickLead,
  type LoadedPolicy,
  type Policy,
  type PolicyLevel,
} from "./policy.js";

export const MACHINE_WAIT_TIMEOUT_MS = 30 * 60 * 1000;
export const MACHINE_WAIT_EXPIRED_CODE = "machine_wait_expired";

export function disconnectedMachineFromReason(reason: unknown): string | undefined {
  const message = reason instanceof Error ? reason.message : reason;
  return typeof message === "string"
    ? /machine 已斷線（([A-Za-z][A-Za-z0-9_-]{0,31})）/.exec(message)?.[1]
    : undefined;
}

export function machineWaitExpiredEvent(machine: string, waitedMs: number, time: string, eventId: string): CardEvent {
  return {
    event: "failed",
    code: MACHINE_WAIT_EXPIRED_CODE,
    reason: `等待遠端 machine ${machine} 重新連線逾時（已等 ${Math.max(1, Math.round(waitedMs / 60_000))} 分鐘）`,
    time,
    eventId,
  };
}

export interface AutopickJob {
  card: Card;
  project: string;
  repoPath: string;
  level: PolicyLevel;
  lead: AutopickLead;
  leadSelection?: "card" | "policy";
  /** 有效 Lead 的完整指定（含 machine／model／effort）；未指定 model／effort 的本機 Lead 為 undefined。 */
  leadSpec?: LeadSpec;
  /** 本卡是否有有效的角色預設（卡片 roles 或 config.json cardDefaults.roles）。 */
  hasEffectiveRoles?: boolean;
  /** 明示的 reviewer 種類（`card loop --agent`）；沒指定由 `card review` 依 writer 決定。 */
  reviewerAgent?: string;
}

export interface AutopickDefaults {
  defaultLead?: LeadSpec;
  hasDefaultRoles?: boolean;
  profiles?: readonly AgentProfile[];
}

/** 卡片宣告的專案：`projects`（bridge 寫入）優先，其次舊的 `project` 欄位。 */
function declaredProjects(card: Card): string[] {
  return [...(card.projects ?? []), ...(card.project ? [card.project] : [])];
}

/**
 * 選下一張要自動做的卡：狀態是 ready、宣告的專案被政策選用；先建立的先做（`created`，再依 id），
 * 這樣結果可預測。`skip` 是這個 bridge 程序已經試過的卡（不重試，避免失敗後無限迴圈）。
 */
export function pickNext(
  policy: Policy,
  cards: Card[],
  skip: ReadonlySet<string> = new Set(),
  leadGate?: LeadGate,
  roleGate?: (card: Card, leadSpec?: LeadSpec) => string | undefined,
  defaults?: AutopickDefaults,
): AutopickJob | undefined {
  const ordered = [...cards]
    .filter(
      (card) => eligibleAutopickProject(policy, card) && !skip.has(card.id),
    )
    .sort((a, b) =>
      a.created === b.created
        ? a.id.localeCompare(b.id)
        : a.created.localeCompare(b.created),
    );
  const cardDefaults = defaults?.defaultLead
    ? { leadKind: defaults.defaultLead.agent, lead: defaults.defaultLead }
    : undefined;
  for (const card of ordered)
    for (const project of declaredProjects(card)) {
      const enabled = autopickFor(policy, project);
      if (!enabled) continue;
      const effective = effectiveCardLead(
        card,
        enabled.lead,
        cardDefaults,
        defaults?.profiles ?? [],
      );
      if (
        !leadRejection(policy, card, leadGate, defaults?.defaultLead?.agent) &&
        !roleGate?.(card, effective.spec)
      )
        return {
          card,
          project,
          ...enabled,
          lead: effective.kind,
          leadSelection: effective.selection,
          ...(effective.spec ? { leadSpec: effective.spec } : {}),
          ...(card.roles || (card.mode !== "readonly" && defaults?.hasDefaultRoles)
            ? { hasEffectiveRoles: true }
            : {}),
        };
    }
  return undefined;
}

/** Only ready cards in an explicitly selected autopick project may be rejected. */
export function eligibleAutopickProject(policy: Policy, card: Card) {
  if (card.status !== "ready") return undefined;
  return declaredProjects(card)
    .map((project) => {
      const enabled = autopickFor(policy, project);
      return enabled ? { project, ...enabled } : undefined;
    })
    .find((enabled) => enabled !== undefined);
}

/** Lead 種類的開放條件：沒達到回傳原因，通過回傳 undefined（見 `leadGateFor`）。 */
export type LeadGate = (kind: string) => string | undefined;

/** 這張卡的 Lead 尚未開放（agy、pi 沒宣告）：回傳原因（只有被政策選用的專案才算），否則 undefined。 */
export function leadRejection(
  policy: Policy,
  card: Card,
  leadGate?: LeadGate,
  defaultLeadKind?: AutopickLead,
): string | undefined {
  const picked = eligibleAutopickProject(policy, card);
  if (!picked) return undefined;
  const selected = card.lead ?? defaultLeadKind ?? picked.lead;
  if (!(policy.autopickLead ?? ["claude"]).includes(selected))
    return `Lead「${selected}」不在政策候選清單內，不撿這張卡`;
  const closed = leadGate?.(selected);
  return closed === undefined
    ? undefined
    : `Lead「${selected}」尚未開放，不撿這張卡：${closed}；改完 config.json 後重啟 bridge`;
}

export type AutopickStep =
  "lead" | "assign" | "task" | "card_done" | "commit" | "pr" | "loop";

export interface LeadHandle {
  /** 關閉 bridge 自己為這張卡開的 Lead workspace（只在成功收尾時呼叫）。 */
  close(reason?: RoleCleanupReason): Promise<void>;
  cleanupOnExit?: boolean;
}

export interface AutopickSteps {
  /** 在 `job.repoPath` 開 workspace 與 Lead，並把本機 console 的路由指過去。 */
  startLead(job: AutopickJob): Promise<LeadHandle>;
  /** 執行一個 `card …` 指令，回傳回覆文字；失敗丟出說明原因的錯誤。 */
  command(text: string): Promise<string>;
  /** 等這張卡最新的 task 結束；`completed` 才算可以繼續。 */
  waitTask(cardId: string): Promise<{ completed: boolean; detail: string }>;
  /** 等卡片狀態同步成 done（ISSUE-095：同步最多晚 60 秒）；逾時回傳 false。 */
  waitCardDone(cardId: string): Promise<boolean>;
  /** `card loop --merge` 的結果：有沒有真的 merge，以及給人看的文字。 */
  loop(
    cardId: string,
    reviewer: string,
  ): Promise<{ merged: boolean; text: string }>;
}

export interface AutopickReport {
  cardId: string;
  project: string;
  level: PolicyLevel;
  /** reached＝走到該等級該到的最後一步；stopped＝需要人（review 沒過、CI 紅…）；failed＝某一步出錯。 */
  outcome: "reached" | "stopped" | "failed";
  lastStep: AutopickStep;
  reason?: string;
  disconnectedMachine?: string;
  quotaBlocked?: true;
  log: string[];
}

/** Extract the actionable stop reason from `card loop` output. */
export function loopStopReason(text: string, maxChars = 194): string {
  const starts = [...text.matchAll(/^原因：/gm)];
  const normalize = (value: string) =>
    value.replace(/[\u0000-\u001F\u007F\s]+/g, " ").trim();
  const chars = (value: string, keepTail: boolean) => {
    const points = Array.from(value);
    return (
      keepTail ? points.slice(-maxChars) : points.slice(0, maxChars)
    ).join("");
  };
  if (starts.length) {
    const start = (starts.at(-1)?.index ?? 0) + "原因：".length;
    const tail = text.slice(start);
    const end = tail.indexOf("\n卡片的狀態維持在這一步之後：");
    let reason = normalize(end < 0 ? tail : tail.slice(0, end));
    if (/inconclusive/i.test(reason)) {
      const details = [...text.matchAll(/^inconclusive 的原因：(.+)$/gm)];
      const detail = normalize(details.at(-1)?.[1] ?? "");
      if (detail && !reason.includes(detail))
        reason += `（inconclusive 的原因：${detail}）`;
    }
    return chars(reason, false);
  }
  const stopMarkers = [...text.matchAll(/^loop (?:停下來了|結束)：/gm)];
  if (stopMarkers.length) {
    const start = stopMarkers.at(-1)?.index ?? 0;
    const section = text
      .slice(start)
      .replace(/\n卡片的狀態維持在這一步之後：[\s\S]*$/, "");
    let reason = normalize(section);
    if (/inconclusive/i.test(reason)) {
      const details = [...text.matchAll(/^inconclusive 的原因：(.+)$/gm)];
      const detail = normalize(details.at(-1)?.[1] ?? "");
      if (detail && !reason.includes(detail))
        reason += `（inconclusive 的原因：${detail}）`;
    }
    return chars(reason, false);
  }
  const inconclusiveDetails = [
    ...text.matchAll(/^inconclusive 的原因：(.+)$/gm),
  ];
  if (inconclusiveDetails.length) {
    const detail = normalize(inconclusiveDetails.at(-1)?.[1] ?? "");
    return chars(`inconclusive 的原因：${detail}`, false);
  }
  return chars(normalize(text), true);
}

export const NOT_STARTED =
  "Lead 尚未就緒，任務沒有啟動，卡片仍是 ready（請到新 workspace 的 pane 處理後重試）";

/** 續跑只需要的欄位：`runAutopick` 與 `card resume`（card-resume.ts）共用。 */
export type ContinuationJob = Pick<AutopickJob, "card" | "project" | "level"> &
  Partial<Pick<AutopickJob, "reviewerAgent">>;

const mappedReason = (detail: string): RoleCleanupReason =>
  /blocked|需要人|卡住/i.test(detail)
    ? "blocked"
    : /逾時|timeout/i.test(detail)
      ? "timeout"
      : /cancel|取消/i.test(detail)
        ? "cancelled"
        : "failed";

export async function runAutopick(
  job: AutopickJob,
  steps: AutopickSteps,
): Promise<AutopickReport> {
  const id = job.card.id;
  const log: string[] = [];
  const report = (
    outcome: AutopickReport["outcome"],
    lastStep: AutopickStep,
    reason?: string,
  ): AutopickReport => ({
    cardId: id,
    project: job.project,
    level: job.level,
    outcome,
    lastStep,
    ...(reason ? { reason } : {}),
    log,
  });
  const fail = (step: "lead" | "assign", error: unknown): AutopickReport => {
    const disconnectedMachine = disconnectedMachineFromReason(error);
    return {
      ...report("failed", step, error instanceof Error ? error.message : String(error)),
      ...(error instanceof QuotaBlockedError ? { quotaBlocked: true as const } : {}),
      ...(disconnectedMachine ? { disconnectedMachine } : {}),
    };
  };

  let lead: LeadHandle;
  let leadStarted = false;
  try {
    lead = await steps.startLead(job);
    leadStarted = true;
  } catch (error) {
    return fail("lead", error);
  }
  log.push("lead");
  const cleanup = async (reason: RoleCleanupReason) => {
    if (leadStarted && lead.cleanupOnExit) await lead.close(reason).catch(() => undefined);
  };
  const run = async (step: AutopickStep, text: string): Promise<string> => {
    const reply = await steps.command(text);
    log.push(step);
    return reply;
  };

  try {
    // ISSUE-142：回覆含本機路徑，只回報固定摘要。
    const readonly = job.card.mode === "readonly";
    const assigned = await run(
      "assign",
      readonly ? `card assign ${id}` : `card assign ${id} --worktree --coding`,
    );
    if (/任務沒有啟動/.test(assigned)) {
      await cleanup("failed");
      return report("stopped", "assign", NOT_STARTED);
    }
  } catch (error) {
    await cleanup(mappedReason(error instanceof Error ? error.message : String(error)));
    return fail("assign", error);
  }
  return continueAfterCodingTask(job, steps, lead, log);
}

/**
 * coding task 已啟動之後的共同進度（`runAutopick` 與 `card resume` 共用，REQ-20261216）：
 * waitTask → waitCardDone →［readonly 結束］→ commit［L0 結束］→ pr［L1 結束］→ loop --merge［L2］。
 * 沒有 `lead`（接續的卡）就沒有 Lead 要收尾。
 */
export async function continueAfterCodingTask(
  job: ContinuationJob,
  steps: AutopickSteps,
  lead: LeadHandle = { close: async () => undefined },
  log: string[] = [],
): Promise<AutopickReport> {
  const id = job.card.id;
  const report = (
    outcome: AutopickReport["outcome"],
    lastStep: AutopickStep,
    reason?: string,
  ): AutopickReport => ({
    cardId: id,
    project: job.project,
    level: job.level,
    outcome,
    lastStep,
    ...(reason ? { reason } : {}),
    log,
  });
  const cleanup = async (reason: RoleCleanupReason) => {
    if (lead.cleanupOnExit) await lead.close(reason).catch(() => undefined);
  };
  const run = async (step: AutopickStep, text: string): Promise<string> => {
    const reply = await steps.command(text);
    log.push(step);
    return reply;
  };
  const readonly = job.card.mode === "readonly";
  let step: AutopickStep = "task";
  try {
    const task = await steps.waitTask(id);
    log.push("task");
    if (!task.completed) {
      await cleanup(mappedReason(task.detail));
      return report("stopped", "task", `task 沒有完成：${task.detail}`);
    }

    step = "card_done";
    if (!(await steps.waitCardDone(id))) {
      await cleanup("timeout");
      return report("stopped", "card_done", "卡片狀態沒有在時限內同步成 done");
    }
    log.push("card_done");
    if (readonly) {
      if (lead.cleanupOnExit) await lead.close("completed"); else await lead.close();
      return report("reached", "card_done");
    }

    step = "commit";
    await run("commit", `card commit ${id}`);
    if (job.level === "L0") {
      await lead.close();
      return report("reached", "commit");
    }

    step = "pr";
    await run("pr", `card pr ${id}`);
    if (job.level === "L1") {
      await lead.close();
      return report("reached", "pr");
    }

    step = "loop";
    const loop = await steps.loop(id, job.reviewerAgent ?? "");
    log.push("loop");
    if (!loop.merged)
      {
        await cleanup(mappedReason(loop.text));
        return report("stopped", "loop", loopStopReason(loop.text));
      }
    await lead.close();
    return report("reached", "loop");
  } catch (error) {
    await cleanup(mappedReason(error instanceof Error ? error.message : String(error)));
    return report("failed", step, error instanceof Error ? error.message : String(error));
  }
}

type MachineWait = { card: Card; mode: "pick" | "resume"; machine: string; since: number; notified: boolean };

export interface AutopickerDeps {
  now?: () => number;
  machineWaitTimeoutMs?: number;
  isMachineDisconnected?: (machineId: string) => boolean;
  onMachineWait?: (card: Card, info: { machine: string; mode: MachineWait["mode"]; timeoutMinutes: number }) => unknown;
  onMachineWaitExpired?: (card: Card, info: { machine: string; mode: MachineWait["mode"]; waitedMs: number }) => unknown;
  onPicked?(job: AutopickJob): void | Promise<void>;
  policy(): LoadedPolicy;
  readyCards(): Card[];
  steps: AutopickSteps;
  /** 每張卡做完（不論結果）呼叫一次，接線層用來通知與記錄。 */
  onReport(report: AutopickReport): void | Promise<void>;
  onError?(error: unknown): void;
  /** Lead 種類的開放條件（agy、pi 要先在 config.json 宣告）；沒提供就不檢查。 */
  leadGate?: LeadGate;
  /** Lead 尚未開放時，每張卡只通知一次。 */
  roleGate?: (card: Card, leadSpec?: LeadSpec) => string | undefined;
  /** config.json 的 cardDefaults 與 agentProfiles，供解析有效 Lead 與角色預設。 */
  defaults?: AutopickDefaults;
  onRejected?(card: Card, reason: string): unknown;
  /** 重啟後自動接續中斷的 autopick 卡；與撿卡共用同一個單卡佇列。 */
  autoResume?: {
    roleGate?: (card: Card) => string | undefined;
    canWait?: (policy: Policy, cardId: string) => boolean;
    pick(policy: Policy, skip: ReadonlySet<string>): AutoResumeJob | undefined;
    run(job: AutoResumeJob): Promise<AutopickReport>;
  };
}

/**
 * 排程器：`tick()` 每次最多啟動一張卡，上一張還沒結束就不啟動新的；這個程序已經試過的卡不重試
 * （要重試請重啟 bridge 或把卡片重新設成 ready 並重啟）。政策檔有問題時不撿任何卡。
 */
export function createAutopicker(deps: AutopickerDeps) {
  const attempted = new Set<string>();
  const quotaBlocked = new Set<string>();
  const rejected = new Set<string>();
  const resumeAttempted = new Set<string>();
  const machineBlocked = new Map<string, MachineWait>();
  const waitStartedAt = new Map<string, number>();
  const waitNotified = new Set<string>();
  const machineWaitExpired = new Set<string>();
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.machineWaitTimeoutMs ?? MACHINE_WAIT_TIMEOUT_MS;
  let running: Promise<void> | undefined;

  const clearWait = (id: string) => {
    machineBlocked.delete(id);
    waitStartedAt.delete(id);
    waitNotified.delete(id);
  };
  const expire = ({ card, machine, mode }: MachineWait, waitedMs: number) => {
    clearWait(card.id);
    machineWaitExpired.add(card.id);
    (mode === "pick" ? attempted : resumeAttempted).add(card.id);
    deps.onMachineWaitExpired?.(card, { machine, mode, waitedMs });
  };
  const enqueue = (card: Card, machine: string, mode: MachineWait["mode"], notify = true) => {
    const time = now();
    const since = waitStartedAt.get(card.id) ?? time;
    const entry = { card, machine, mode, since, notified: waitNotified.has(card.id) };
    if (time - since >= timeoutMs && deps.isMachineDisconnected?.(machine) !== false) {
      expire(entry, time - since);
      return false;
    }
    waitStartedAt.set(card.id, since);
    machineBlocked.set(card.id, entry);
    if (notify && !entry.notified && deps.onMachineWait?.(card, {
      machine, mode, timeoutMinutes: Math.max(1, Math.round(timeoutMs / 60_000)),
    }) !== false) {
      entry.notified = true;
      waitNotified.add(card.id);
    }
    return true;
  };
  const skipWaiting = (tried: Set<string>, mode: MachineWait["mode"]) => new Set([
    ...tried, ...machineWaitExpired,
    ...[...machineBlocked.values()].filter((entry) => entry.mode === mode).map((entry) => entry.card.id),
  ]);
  return {
    get busy(): boolean {
      return running !== undefined;
    },
    waitForMachineResume(card: Card, machine: string, options?: { notify?: boolean }): boolean {
      if (machineWaitExpired.has(card.id) || resumeAttempted.has(card.id)) return false;
      return enqueue(card, machine, "resume", options?.notify);
    },
    tick(): Promise<void> | undefined {
      if (running) return undefined;
      const loaded = deps.policy();
      if (loaded.status !== "loaded") return undefined;
      const cards = deps.readyCards();
      const cardDefaults = deps.defaults?.defaultLead
        ? { leadKind: deps.defaults.defaultLead.agent, lead: deps.defaults.defaultLead }
        : undefined;
      const ready = new Map(cards.filter((card) => eligibleAutopickProject(loaded.policy, card)).map((card) => [card.id, card]));
      const rejection = (card: Card) => {
        const picked = eligibleAutopickProject(loaded.policy, card)!;
        const effective = effectiveCardLead(card, picked.lead, cardDefaults, deps.defaults?.profiles ?? []);
        return leadRejection(loaded.policy, card, deps.leadGate, deps.defaults?.defaultLead?.agent)
          ?? deps.roleGate?.(card, effective.spec);
      };
      for (const [id, entry] of machineBlocked) {
        const card = entry.mode === "pick" ? ready.get(id) : entry.card;
        if (!card || (entry.mode === "resume" && deps.autoResume?.canWait?.(loaded.policy, id) === false)) {
          clearWait(id);
          continue;
        }
        const reason = entry.mode === "pick" ? rejection(card) : deps.autoResume?.roleGate?.(card);
        const disconnected = deps.isMachineDisconnected?.(entry.machine)
          ?? (reason ? disconnectedMachineFromReason(reason) === entry.machine
            : entry.mode === "pick" ? !deps.roleGate : !deps.autoResume?.roleGate);
        if (!disconnected || (reason && disconnectedMachineFromReason(reason) !== entry.machine)) {
          machineBlocked.delete(id);
          continue;
        }
        const waitedMs = now() - entry.since;
        if (waitedMs >= timeoutMs) expire(entry, waitedMs);
        else if (!entry.notified) enqueue(card, entry.machine, entry.mode);
      }
      for (const card of cards) {
        if (card.quota === "ignore" && quotaBlocked.delete(card.id)) attempted.delete(card.id);
      }
      for (const card of ready.values()) {
        if (machineWaitExpired.has(card.id)) continue;
        const reason = rejection(card);
        const machine = disconnectedMachineFromReason(reason);
        if (machine) {
          if (!attempted.has(card.id) && !machineBlocked.has(card.id)) enqueue(card, machine, "pick");
          continue;
        }
        if (!reason) continue;
        clearWait(card.id);
        const key = `${card.id}\n${reason}`;
        if (!rejected.has(key) && deps.onRejected?.(card, reason) !== false) rejected.add(key);
      }
      const autoResume = deps.autoResume;
      if (autoResume) {
        const skip = skipWaiting(resumeAttempted, "resume");
        for (let resume = autoResume.pick(loaded.policy, skip); resume; resume = autoResume.pick(loaded.policy, skip)) {
          const candidate = resume;
          const { card } = candidate;
          const machine = disconnectedMachineFromReason(autoResume.roleGate?.(card));
          if (machine) {
            enqueue(card, machine, "resume");
            skip.add(card.id);
            continue;
          }
          resumeAttempted.add(card.id);
          running = (async () => {
            try {
              const report = await autoResume.run(candidate);
              if (report.disconnectedMachine) {
                resumeAttempted.delete(card.id);
                enqueue(card, report.disconnectedMachine, "resume");
              } else clearWait(card.id);
              await deps.onReport(report);
            } catch (error) {
              deps.onError?.(error);
            } finally {
              running = undefined;
            }
          })();
          return running;
        }
      }
      const job = pickNext(
        loaded.policy,
        cards,
        skipWaiting(attempted, "pick"),
        deps.leadGate,
        deps.roleGate,
        deps.defaults,
      );
      if (!job) return undefined;
      attempted.add(job.card.id);
      running = (async () => {
        try {
          try {
            await deps.onPicked?.(job);
          } catch {
            /* notification failure cannot stop work */
          }
          const report = await runAutopick(job, deps.steps);
          if (report.disconnectedMachine) {
            attempted.delete(job.card.id);
            enqueue(job.card, report.disconnectedMachine, "pick");
          } else clearWait(job.card.id);
          if (report.quotaBlocked) quotaBlocked.add(job.card.id);
          await deps.onReport(report);
        } catch (error) {
          deps.onError?.(error);
        } finally {
          running = undefined;
        }
      })();
      return running;
    },
  };
}

/** Shared visible rejection template; feeds card show and existing failed-event notifications. */
export function leadRejectionEvent(
  reason: string,
  time: string,
  eventId: string,
): CardEvent {
  return {
    event: "failed",
    code: "autopick_stopped",
    reason: reason.slice(0, 200),
    time,
    eventId,
  };
}
