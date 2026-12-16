import { DeliveryPrecheckError, type DeliveryPrecheckWarningCode } from "./card-delivery-precheck.js";
import { deliveryLimitMessage } from "./card-review-fetch.js";
import { redactSecrets } from "./redact.js";
import { randomUUID, createHash } from "node:crypto";
import path from "node:path";
import {
  acceptanceReasons,
  applyCodingResult,
  assertIndependentReview,
  deriveCodingStage,
  initialCodingState,
  parseCodingResult,
  sessionIdentity,
  settleReadonlyVersion,
  UNRECORDED_VERIFY_LIMIT,
  VERSION_CAPTURE_OVERFLOW,
  unrecordedVerifyCount,
  type AssignmentCoding,
  type CodingArtifactRecord,
} from "./coding-workflow.js";
import {
  assertArtifactsOutsideWorktree,
  captureCodingBaseline,
  captureCodingTree,
  versionFromBaseline,
  writeCodingArtifact,
} from "./coding-version.js";
import { stripAnsi } from "./format.js";
import { parseRemoteTarget, teamMember } from "./card-role-assignment.js";
import { sameAgentSession } from "./response-stream.js";
import {
  runTeamTask,
  type OrchestrationEvent,
  type OrchestrationPort,
  type TeamTaskInput,
  repairCodexCommandJson,
  unwrapCodexJson,
} from "./team-orchestration.js";
import {
  TeamTaskStore,
  terminalTask,
  type DurableTeamTask,
} from "./team-task-store.js";
import type { AgentRecord } from "./types.js";

type Port = OrchestrationPort & {
  listAgentsWithWorkspaceNames(): Promise<AgentRecord[]>;
  cancelAgent(target: string): Promise<void>;
  sendAgent?(
    target: string,
    text: string,
    options: { retries: number },
  ): Promise<void>;
};
/** ISSUE-088：codex 的 Herdr agent_session 不可信，身分改由 rollout 觀察。 */
function isCodex(agent: AgentRecord): boolean {
  return Boolean(agent.agent?.toLowerCase().includes("codex"));
}

/**
 * ISSUE-107：agy 要處理完第一個 prompt 才被 Herdr 登記 session，所以派工時可能還沒有身分。
 * 這種 reviewer 的獨立性判斷延後到回合結束；其他種類維持派工前就要有已知身分。
 */
function sessionDeferredKind(agent: AgentRecord): boolean {
  const kind = agent.agent?.toLowerCase() ?? "";
  return kind === "agy" || kind.includes("antigravity");
}

function knownSession(a: AgentRecord): boolean {
  const s = a.agent_session as { kind?: unknown; value?: unknown } | undefined;
  return (
    !!s &&
    typeof s.kind === "string" &&
    !!s.kind &&
    typeof s.value === "string" &&
    !!s.value
  );
}
export function sameTaskSession(a: AgentRecord, b: AgentRecord): boolean {
  return (
    knownSession(a) &&
    knownSession(b) &&
    a.pane_id === b.pane_id &&
    a.terminal_id === b.terminal_id &&
    a.workspace_id === b.workspace_id &&
    a.agent === b.agent &&
    sameAgentSession(a.agent_session, b.agent_session)
  );
}

/** Owns task execution and reservations; the existing scheduler remains the only planner. */
export class TeamTaskEngine {
  private executions = new Map<
    string,
    { controller: AbortController; done: Promise<unknown> }
  >();
  private reservations = new Map<string, Set<string>>();
  private replies = new Map<string, Promise<void>>();
  private cancellations = new Map<string, Promise<DurableTeamTask>>();
  constructor(
    readonly store: TeamTaskStore,
    private readonly herdr: Port,
    private readonly activeStreams: Set<string>,
    private readonly releaseProfiles: (owner: string) => void = () => {},
    private readonly allowedWorkspaces: string[] = [],
    /** ISSUE-061：取消等待派送完成期間，多久檢查一次 Agent 是否已開始工作。 */
    private readonly cancelPollMs = 1000,
    /** ISSUE-086：Agent 在某時間後由 hook 回報的最終訊息（不受 pane 寬度影響）。 */
    private readonly hookFinal?: (
      agent: AgentRecord,
      since: number,
    ) => string | undefined,
  ) {}
  private authorize(task: DurableTeamTask): void {
    if (
      this.allowedWorkspaces.length &&
      !this.allowedWorkspaces.includes(task.workspaceId)
    )
      throw new Error("task workspace is not authorized");
  }
  private reserve(id: string, agent: AgentRecord, recovering = false): void {
    const owned = this.reservations.get(id) ?? new Set<string>();
    if (owned.has(agent.terminal_id)) return;
    if (this.activeStreams.has(agent.terminal_id))
      throw new Error("Agent is reserved by another task or stream");
    if (!recovering && !["idle", "done"].includes(agent.agent_status))
      throw new Error(`Agent is ${agent.agent_status}`);
    owned.add(agent.terminal_id);
    this.reservations.set(id, owned);
    this.activeStreams.add(agent.terminal_id);
  }
  private release(id: string): void {
    for (const terminal of this.reservations.get(id) ?? [])
      this.activeStreams.delete(terminal);
    this.reservations.delete(id);
    this.releaseProfiles(id);
  }
  owns(agent: AgentRecord): boolean {
    return [...this.reservations.values()].some((r) =>
      r.has(agent.terminal_id),
    );
  }
  run(
    input: TeamTaskInput,
    notify: (event: OrchestrationEvent) => void = () => {},
  ): Promise<DurableTeamTask> {
    if (
      this.allowedWorkspaces.length &&
      !this.allowedWorkspaces.includes(input.lead.workspace_id)
    )
      throw new Error("task workspace is not authorized");
    input = {
      ...input,
      lead: structuredClone(input.lead),
      workers: structuredClone(input.workers),
      ...(input.roleSnapshot
        ? { roleSnapshot: structuredClone(input.roleSnapshot) }
        : {}),
    };
    if (input.coding) {
      const cwd = input.lead.foreground_cwd || input.lead.cwd;
      if (typeof cwd !== "string" || !path.isAbsolute(cwd))
        throw new Error("coding task Lead has no absolute local cwd");
      const baseline = captureCodingBaseline(cwd);
      assertArtifactsOutsideWorktree(
        this.store.journalDirectory(),
        baseline.repository,
      );
      input = { ...input, codingBaseline: initialCodingState(baseline) };
    }
    this.store.create(input);
    try {
      this.reserve(input.taskId, input.lead);
    } catch (error) {
      this.record({
        type: "task_failed",
        taskId: input.taskId,
        detail: error instanceof Error ? error.message : "reservation failed",
      });
      throw error;
    }
    const controller = new AbortController();
    const workerOwners = new Map<string, string>();
    const execute = async () => {
      try {
        await runTeamTask(
          {
            ...input,
            codingHooks: input.coding
              ? this.codingHooks(input.taskId, input.precheckDelivery)
              : undefined,
            signal: controller.signal,
            hookFinal: this.hookFinal,
            beforeTurnComplete: async () => {
              await Promise.allSettled(
                [...this.replies.entries()]
                  .filter(([key]) => key.startsWith(`${input.taskId}/`))
                  .map(([, value]) => value),
              );
            },
            onQuestion: this.herdr.sendAgent
              ? async (agent, phase, assignmentId) => {
                  controller.signal.throwIfAborted();
                  const snapshot = stripAnsi(
                    await this.herdr.readAgent(agent.pane_id, "visible", 40),
                  ).slice(-6000);
                  controller.signal.throwIfAborted();
                  const fingerprint = questionFingerprint(agent, snapshot);
                  const task = this.store.get(input.taskId);
                  const previous = task.questions
                    ?.filter(
                      (q) =>
                        q.agent.terminal_id === agent.terminal_id &&
                        q.phase === phase &&
                        q.assignmentId === assignmentId,
                    )
                    .at(-1);
                  if (
                    previous?.fingerprint === fingerprint ||
                    previous?.state === "sending" ||
                    previous?.state === "unknown"
                  )
                    return;
                  if ((task.questions?.length ?? 0) >= 128)
                    throw new Error(
                      "Team question limit reached; inspect/cancel task",
                    );
                  const id = `q-${randomUUID()}`;
                  this.store.update(input.taskId, "question_opened", (t) => {
                    for (const q of t.questions ?? [])
                      if (
                        q.agent.terminal_id === agent.terminal_id &&
                        q.state === "pending"
                      )
                        q.state = "stale";
                    (t.questions ??= []).push({
                      id,
                      agent: structuredClone(agent),
                      phase,
                      assignmentId,
                      snapshot,
                      fingerprint,
                      createdAt: new Date().toISOString(),
                      expiresAt: new Date(
                        Date.now() + (input.timeoutMs ?? 120000),
                      ).toISOString(),
                      state: "pending",
                    });
                    t.state = "blocked";
                    const turn = t.turns.find(
                      (v) =>
                        v.agent.terminal_id === agent.terminal_id &&
                        v.phase === phase &&
                        v.assignmentId === assignmentId,
                    );
                    if (turn) turn.state = "blocked";
                    const a = t.assignments.find(
                      (a) => a.plan.id === assignmentId,
                    );
                    if (a) {
                      a.state = "blocked";
                      a.blocker = id;
                      a.updatedAt = new Date().toISOString();
                    }
                  });
                  try {
                    notify({
                      type: "question_opened",
                      taskId: input.taskId,
                      questionId: id,
                      agent,
                      phase,
                      assignmentId,
                      paneId: agent.pane_id,
                      detail: snapshot,
                    });
                  } catch {
                    /* Queryable even if delivery fails. */
                  }
                }
              : undefined,
            acquireWorker: async (worker, assignment) => {
              controller.signal.throwIfAborted();
              const acquired = input.acquireWorker
                ? await input.acquireWorker(worker, assignment, controller.signal)
                : { agent: worker, continuity: "unknown", cleanup: undefined };
              try {
                controller.signal.throwIfAborted();
                const agent = acquired.agent;
                if (
                  (agent.workspace_id !== input.lead.workspace_id &&
                    !(parseRemoteTarget(worker.pane_id) && teamMember(agent, input.lead.workspace_id, [worker]))) ||
                  agent.pane_id === input.lead.pane_id
                )
                  throw new Error("invalid Worker identity");
                const prior = workerOwners.get(agent.terminal_id);
                if (prior && prior !== worker.pane_id)
                  throw new Error(
                    "multiple roster entries refer to the same Worker session",
                  );
                this.reserve(input.taskId, agent);
                workerOwners.set(agent.terminal_id, worker.pane_id);
                return acquired;
              } catch (error) {
                await acquired.cleanup?.("before_dispatch_failure");
                throw error;
              }
            },
          },
          this.herdr,
          (event) => {
            controller.signal.throwIfAborted();
            try {
              this.record(event);
            } catch (error) {
              controller.abort(error);
              throw error;
            }
            // Delivery is not part of execution/persistence success.
            try {
              notify(event);
            } catch {
              /* The task remains queryable. */
            }
          },
        );
      } catch (error) {
        if (!controller.signal.aborted) {
          const detail =
            error instanceof Error ? error.message : "task execution failed";
          this.record({ type: "task_failed", taskId: input.taskId, detail });
        } else if (this.store.get(input.taskId).state !== "cancelling") {
          // A persistence failure is fatal to dispatch; surface it, never synthesize success.
          throw error;
        }
      } finally {
        this.executions.delete(input.taskId);
        const last = this.store.get(input.taskId);
        if (last.questions?.some((q) => q.state === "pending"))
          this.store.update(input.taskId, "questions_expired", (t) => {
            for (const q of t.questions ?? [])
              if (q.state === "pending") q.state = "stale";
          });
        if (terminalTask(this.store.get(input.taskId).state))
          this.release(input.taskId);
      }
      return this.store.get(input.taskId);
    };
    // Register before the scheduler can dispatch or a second command can cancel.
    const done = Promise.resolve().then(execute);
    this.executions.set(input.taskId, { controller, done });
    return done;
  }
  private codingHooks(
    taskId: string,
    precheckDelivery: TeamTaskInput["precheckDelivery"],
  ) {
    let stop: string | undefined;
    const current = () => {
      const task = this.store.get(taskId);
      if (!task.coding) throw new Error("coding task state is missing");
      return versionFromBaseline(
        task.coding.baseline,
        captureCodingTree(task.coding.repository),
      );
    };
    const readonlyStarts = new Map<string, string>();
    return {
      findingIds: () =>
        this.store.get(taskId).coding?.findings.map((f) => f.id) ?? [],
      artifactIds: () =>
        this.store.get(taskId).coding?.artifacts.map((a) => a.id) ?? [],
      evidenceSummary: () => {
        const coding = this.store.get(taskId).coding;
        return {
          stage: coding?.stage,
          versionFingerprint: coding?.versionFingerprint,
          artifacts: (coding?.artifacts ?? []).map((artifact) => ({
            id: artifact.id,
            assignmentId: artifact.assignmentId,
            role: artifact.role,
            versionFingerprint: artifact.versionFingerprint,
            verdict: artifact.verdict,
            evidence: artifact.evidence,
            startVersionFingerprint: artifact.startVersionFingerprint,
            endVersionFingerprint: artifact.endVersionFingerprint,
            driftReason: artifact.driftReason,
            // ISSUE-097：verify 失敗時 Lead 要看得到是哪個指令的 exit code 不是 0。
            ...(artifact.role === "verify"
              ? {
                  verificationPassed: artifact.verificationPassed,
                  commands: artifact.commands.slice(0, 10).map((item) => ({
                    command: item.command.slice(0, 160),
                    exitCode: item.exitCode,
                  })),
                }
              : {}),
          })),
          findings: (coding?.findings ?? []).map((finding) => ({
            id: finding.id,
            status: finding.status,
            summary: finding.summary,
            artifactId: finding.artifactId,
          })),
        };
      },
      onAssignmentStart: (
        assignment: { id: string; coding?: { role?: string } },
        worker: Parameters<typeof assertIndependentReview>[1],
      ) => {
        if (assignment.coding && assignment.coding.role !== "implement")
          readonlyStarts.set(assignment.id, current().fingerprint);
        if (assignment.coding?.role !== "review") return;
        const authors = (this.store.get(taskId).coding?.artifacts ?? [])
          .filter((artifact) => artifact.role === "implement")
          .map((artifact) => ({
            paneId: artifact.authorPaneId,
            session: artifact.authorSession,
          }));
        if (isCodex(worker)) {
          // ISSUE-088：codex 的 session 要等回合結束才能由 rollout 確認（見 onAssignmentDone），
          // 這裡只先擋明確的同 pane；其餘一律在入帳時 fail closed。
          if (!authors.length)
            throw new Error("coding review has no implementation artifact");
          if (authors.some((author) => author.paneId === worker.pane_id))
            throw new Error("same-session review is not an independent review");
          return;
        }
        // ISSUE-107：agy 還沒有 session 時，只先擋沒有 implementation artifact 與同 pane；
        // 未知作者、未知 reviewer、同 session 都在入帳時 fail closed（inconclusive）。
        if (sessionDeferredKind(worker) && !sessionIdentity(worker)) {
          if (!authors.length)
            throw new Error("coding review has no implementation artifact");
          if (authors.some((author) => author.paneId === worker.pane_id))
            throw new Error("same-session review is not an independent review");
          return;
        }
        assertIndependentReview(authors, worker);
      },
      deliveryStop: () => stop,
      onAssignmentDone: async (
        assignment: {
          id: string;
          coding?: Pick<AssignmentCoding, "role" | "access">;
        },
        worker: Parameters<typeof sessionIdentity>[0],
        report: string,
        observedSession?: { kind: string; value: string },
      ) => {
        if (!assignment.coding) return;
        // ISSUE-088：codex 不採用 Herdr 的 agent_session（hook 的 pane 對應不可信），只認 rollout 觀察值。
        // ISSUE-107：優先採用回合內核對的身分，沒有才退回派工紀錄。
        const identity = isCodex(worker)
          ? observedSession
          : (observedSession ?? sessionIdentity(worker));
        let independence: { independent: boolean; failure?: string } = {
          independent: true,
        };
        if (assignment.coding.role === "review") {
          try {
            assertIndependentReview(
              (this.store.get(taskId).coding?.artifacts ?? [])
                .filter((artifact) => artifact.role === "implement")
                .map((artifact) => ({
                  paneId: artifact.authorPaneId,
                  session: artifact.authorSession,
                })),
              { ...worker, agent_session: identity },
            );
          } catch (error) {
            independence = {
              independent: false,
              failure: error instanceof Error ? error.message : String(error),
            };
          }
        }
        const version = current();
        // ISSUE-089：找不到 rollout 而退回終端畫面時，codex 會依 pane 寬度把 JSON 字串硬換行，
        // 先照原文解析，失敗才用 codex 的 TUI 解析（unwrapCodexJson）接回換行再試一次。
        const parsed =
          parseCodingResult(report) ??
          (isCodex(worker)
            ? (parseCodingResult(unwrapCodexJson(report)) ??
              parseCodingResult(repairCodexCommandJson(report)))
            : undefined);
        const result =
          parsed?.kind === assignment.coding.role ? parsed : undefined;
        const coding = this.store.get(taskId).coding!;
        const settled = settleReadonlyVersion({
          role: assignment.coding.role,
          startFingerprint: readonlyStarts.get(assignment.id),
          endFingerprint: version.fingerprint,
          implementFingerprints: coding.artifacts
            .filter((artifact) => artifact.role === "implement")
            .map((artifact) => artifact.versionFingerprint),
        });
        const drifted = Boolean(settled.driftReason);
        let precheckWarning: string | undefined;
        let precheckWarningCode: DeliveryPrecheckWarningCode | undefined;
        // Coding v1 validates implement (including fixes) as the sole writer role.
        // A limit violation terminates the scheduler after this wave.
        if (assignment.coding.access === "write" && precheckDelivery) {
          try {
            const exceeded = await precheckDelivery(coding.repository, version);
            if (exceeded) stop = deliveryLimitMessage(exceeded);
          } catch (error) {
            if (error instanceof DeliveryPrecheckError) precheckWarningCode = error.code;
            const reason =
              error instanceof Error
                ? stripAnsi(error.message).split(/\r?\n/).find((line) => line.trim())
                : undefined;
            precheckWarning = `無法預檢 PR diff：${redactSecrets(reason ?? "未知錯誤").slice(0, 240)}`;
          }
        }
        const artifact: CodingArtifactRecord = {
          id: `a-${assignment.id}-${coding.artifacts.length + 1}`,
          assignmentId: assignment.id,
          ...(precheckWarning ? { precheckWarning } : {}),
          ...(precheckWarningCode ? { precheckWarningCode } : {}),
          role: assignment.coding.role,
          versionFingerprint: settled.versionFingerprint,
          mode: version.mode,
          baseSha: version.baseSha,
          headSha: version.headSha,
          stagedDiffSha256: version.stagedDiffSha256,
          unstagedDiffSha256: version.unstagedDiffSha256,
          deliveryPaths: version.deliveryPaths,
          untracked: version.untracked,
          findingIds: result?.findings.map((finding) => finding.id) ?? [],
          commands: result?.commands ?? [],
          evidence: result ? "recorded" : "missing",
          ...(assignment.coding.role === "implement"
            ? {
                authorPaneId: worker.pane_id,
                authorSession: identity,
              }
            : {
                startVersionFingerprint: readonlyStarts.get(assignment.id),
                endVersionFingerprint: version.fingerprint,
                ...(settled.driftReason
                  ? { driftReason: settled.driftReason }
                  : {}),
              }),
          ...(assignment.coding.role === "review"
            ? {
                reviewerPaneId: worker.pane_id,
                reviewerSession: identity,
                independentReview: independence.independent,
                ...(independence.failure
                  ? { independenceFailure: independence.failure }
                  : {}),
                reportedVerdict: result?.verdict,
                verdict:
                  drifted || !independence.independent
                    ? "inconclusive"
                    : result?.verdict,
              }
            : {}),
          ...(assignment.coding.role === "verify"
            ? {
                verificationPassed: drifted
                  ? false
                  : Boolean(
                      result &&
                      result.commands.length > 0 &&
                      result.commands.every(
                        (command) => command.exitCode === 0,
                      ),
                    ),
              }
            : {}),
        };
        writeCodingArtifact(
          this.store.journalDirectory(),
          coding.repository,
          taskId,
          artifact.id,
          { ...artifact, outsideWorktree: true },
        );
        this.store.update(taskId, "coding_artifact_recorded", (task) => {
          task.coding!.artifacts.push(artifact);
          applyCodingResult(
            task.coding!,
            artifact,
            drifted ? undefined : result,
          );
          task.coding!.versionFingerprint = version.fingerprint;
          task.coding!.headSha = version.headSha;
          task.coding!.stage = deriveCodingStage(
            task.coding!,
            version.fingerprint,
          );
        });
      },
      unrecoverable: () => {
        const task = this.store.get(taskId);
        const version = current();
        if (version.overflow || task.coding!.baseline.overflow)
          return VERSION_CAPTURE_OVERFLOW;
        // ISSUE-219：同版本 verify 一再沒被記錄 evidence，再追加驗證只會用光規劃輪數。
        return unrecordedVerifyCount(task.coding!, version.fingerprint) >=
          UNRECORDED_VERIFY_LIMIT
          ? "verify evidence repeatedly not recorded"
          : undefined;
      },
      assess: () => {
        const task = this.store.get(taskId);
        const version = current();
        const scopes = task.assignments
          .filter((assignment) => assignment.plan.coding?.access === "write")
          .flatMap((assignment) => assignment.plan.coding!.writeScope);
        const reasons = acceptanceReasons(task.coding!, version, scopes);
        this.store.update(taskId, "coding_assessed", (next) => {
          next.coding!.versionFingerprint = version.fingerprint;
          next.coding!.headSha = version.headSha;
          next.coding!.stage = deriveCodingStage(
            next.coding!,
            version.fingerprint,
          );
          next.coding!.acceptance = {
            ok: reasons.length === 0,
            reasons: [...reasons],
            versionFingerprint: version.fingerprint,
          };
        });
        return { reasons: [...reasons], fingerprint: version.fingerprint };
      },
    };
  }
  private record(event: OrchestrationEvent): void {
    this.store.update(event.taskId, event.type, (task) => {
      const assignment = task.assignments.find(
        (a) => a.plan.id === event.assignmentId,
      );
      if (assignment) assignment.updatedAt = new Date().toISOString();
      if (event.type.startsWith("task_") && event.report !== undefined)
        task.synthesis = event.report;
      switch (event.type) {
        case "task_started":
          break;
        case "plan_requested":
          task.state = "planning";
          break;
        case "plan_rejected":
          (task.planRejections ??= []).push({
            round: event.round!,
            rejectionCount: event.rejectionCount!,
            errorMessage: event.detail!,
          });
          break;
        case "plan_validated":
          for (const plan of event.plan!.assignments)
            task.assignments.push({
              plan: structuredClone(plan),
              state: "pending",
              createdAt: task.updatedAt,
              updatedAt: task.updatedAt,
            });
          break;
        case "assignment_started":
          task.state = "running";
          assignment!.state = "assigned";
          assignment!.agent = structuredClone(event.agent!);
          assignment!.continuity = event.detail;
          break;
        case "report_resend_requested":
          // ISSUE-238：留下發生紀錄供統計，不改變任何狀態。
          (task.reportResends ??= []).push({
            at: new Date().toISOString(),
            phase: event.phase!,
            ...(event.assignmentId
              ? { assignmentId: event.assignmentId }
              : {}),
          });
          break;
        case "turn_dispatched":
          task.turns.push({
            agent: structuredClone(event.agent!),
            phase: event.phase!,
            assignmentId: event.assignmentId,
            state: "dispatched",
          });
          if (assignment) assignment.state = "working";
          break;
        case "turn_settled": {
          const turn = task.turns.find(
            (t) =>
              t.phase === event.phase && t.assignmentId === event.assignmentId,
          );
          if (event.turnState === "done") {
            for (const q of task.questions ?? [])
              if (
                q.phase === event.phase &&
                q.assignmentId === event.assignmentId &&
                q.state === "pending"
              )
                q.state = "stale";
          }
          if (event.turnState === "done")
            task.turns = task.turns.filter((t) => t !== turn);
          else if (turn) turn.state = "blocked";
          break;
        }
        case "assignment_completed":
          assignment!.state = "done";
          assignment!.report = event.report;
          break;
        case "assignment_blocked":
          assignment!.state = "blocked";
          assignment!.blocker = event.detail;
          break;
        case "assignment_failed":
          assignment!.state = "failed";
          assignment!.blocker = event.detail;
          for (const turn of task.turns.filter(
            (t) => t.assignmentId === event.assignmentId,
          ))
            turn.state = "uncertain";
          break;
        case "synthesis_started":
          task.state = "synthesizing";
          break;
        case "task_completed":
          task.state = "completed";
          break;
        case "task_blocked":
          task.state = "blocked";
          task.detail = event.detail;
          break;
        case "task_failed":
          task.turns = task.turns.filter((turn) => turn.state !== "dispatched");
          task.state = "failed";
          task.detail = event.detail;
          if (task.turns.length) {
            task.state = "blocked";
            task.recovery = {
              status: "unknown",
              reason:
                "Unsettled dispatch; inspect before cancelling. No automatic replay.",
              observations: [],
            };
          }
          break;
      }
      if (
        !["cancelling", "completed", "failed", "cancelled"].includes(
          task.state,
        ) &&
        task.questions?.some(
          (q) => q.state === "pending" || q.state === "sending",
        )
      )
        task.state = "blocked";
    });
  }
  reply(id: string, questionId: string, answer: string): Promise<void> {
    const key = `${id}/${questionId}`;
    if (this.replies.has(key))
      return Promise.reject(new Error("question reply already in progress"));
    const operation = this.deliverReply(id, questionId, answer).finally(() =>
      this.replies.delete(key),
    );
    this.replies.set(key, operation);
    return operation;
  }
  private async deliverReply(
    id: string,
    questionId: string,
    answer: string,
  ): Promise<void> {
    const task = this.store.get(id);
    this.authorize(task);
    const q = task.questions?.find((q) => q.id === questionId);
    const execution = this.executions.get(id);
    if (
      !q ||
      q.state !== "pending" ||
      !execution ||
      execution.controller.signal.aborted ||
      task.recovery ||
      Date.now() >= Date.parse(q.expiresAt)
    )
      throw new Error(
        "question is not replyable; inspect team questions/status",
      );
    if (!answer.trim() || answer.length > 12000)
      throw new Error("answer must contain 1–12000 characters");
    const current = (await this.herdr.listAgentsWithWorkspaceNames()).find(
      (a) => sameTaskSession(a, q.agent),
    );
    if (!current || current.agent_status !== "blocked")
      throw new Error("question session changed or is no longer blocked");
    const snapshot = stripAnsi(
      await this.herdr.readAgent(current.pane_id, "visible", 40),
    ).slice(-6000);
    const verified = (await this.herdr.listAgentsWithWorkspaceNames()).find(
      (a) => sameTaskSession(a, q.agent),
    );
    execution.controller.signal.throwIfAborted();
    if (
      !verified ||
      verified.agent_status !== "blocked" ||
      questionFingerprint(verified, snapshot) !== q.fingerprint
    )
      throw new Error(
        "question changed; refresh team questions before answering",
      );
    const latest = this.store.get(id);
    if (latest.questions?.find((v) => v.id === q.id)?.state !== "pending")
      throw new Error("question is no longer pending");
    this.store.update(id, "question_reply_intent", (t) => {
      t.questions!.find((v) => v.id === q.id)!.state = "sending";
    });
    try {
      await this.herdr.sendAgent!(current.pane_id, answer, { retries: 0 });
    } catch (error) {
      this.store.update(id, "question_reply_uncertain", (t) => {
        t.questions!.find((v) => v.id === q.id)!.state = "unknown";
      });
      throw error;
    }
    this.store.update(id, "question_answered", (t) => {
      t.questions!.find((v) => v.id === q.id)!.state = "answered";
      if (t.state === "cancelling" || terminalTask(t.state)) return;
      const a = t.assignments.find((a) => a.plan.id === q.assignmentId);
      if (a?.state === "blocked") {
        a.state = "working";
        a.blocker = undefined;
        a.updatedAt = new Date().toISOString();
      }
      if (
        !t.questions!.some(
          (v) =>
            v.state === "pending" ||
            v.state === "sending" ||
            v.state === "unknown",
        ) &&
        t.state === "blocked"
      )
        t.state =
          q.phase === "assignment"
            ? "running"
            : q.phase === "planning"
              ? "planning"
              : "synthesizing";
    });
  }
  /** Restart never resumes an old promise or treats matching idle/done as a report. */
  async reconcile(): Promise<DurableTeamTask[]> {
    let live: AgentRecord[] = [];
    let unavailable = false;
    try {
      live = await this.herdr.listAgentsWithWorkspaceNames();
    } catch {
      unavailable = true;
    }
    const reconciled: DurableTeamTask[] = [];
    for (const old of this.store.list().filter((t) => !terminalTask(t.state))) {
      const permitted =
        !this.allowedWorkspaces.length ||
        this.allowedWorkspaces.includes(old.workspaceId);
      const identities = [
        old.lead,
        ...old.assignments.flatMap((a) => (a.agent ? [a.agent] : [])),
      ];
      const observations = identities.map((a) => {
        const current = live.find(
          (v) => v.pane_id === a.pane_id && v.workspace_id === a.workspace_id,
        );
        return `${a.pane_id}: ${unavailable || !permitted ? "unavailable" : !current ? "missing" : sameTaskSession(a, current) ? `same-session/${current.agent_status}; turn continuity unverified` : "unknown or replaced session"}`;
      });
      this.store.update(old.taskId, "restart_reconciled", (task) => {
        if (task.state !== "cancelling") task.state = "blocked";
        task.recovery = {
          status:
            !unavailable &&
            permitted &&
            identities.every((a) => live.some((v) => sameTaskSession(a, v)))
              ? "recoverable"
              : "unknown",
          reason:
            "Bridge restarted; execution stopped being observed. Inspect/cancel; no automatic redispatch or synthesis.",
          observations,
        };
        for (const q of task.questions ?? [])
          if (["pending", "sending"].includes(q.state)) q.state = "unknown";
        for (const turn of task.turns) {
          turn.state = "uncertain";
          turn.recovered = true;
        }
        for (const a of task.assignments)
          if (["assigned", "working"].includes(a.state)) {
            a.state = "blocked";
            a.blocker = "restart: turn continuity unknown";
            a.updatedAt = new Date().toISOString();
          }
      });
      // Quarantine the original terminals until an explicit whole-task cancellation.
      for (const identity of identities)
        this.reserve(old.taskId, identity, true);
      reconciled.push(this.store.get(old.taskId));
    }
    return reconciled;
  }
  cancel(id: string): Promise<DurableTeamTask> {
    const existing = this.cancellations.get(id);
    if (existing) return existing;
    const operation = this.cancelTask(id).finally(() =>
      this.cancellations.delete(id),
    );
    this.cancellations.set(id, operation);
    return operation;
  }
  private async cancelTask(id: string): Promise<DurableTeamTask> {
    const task = this.store.get(id);
    this.authorize(task);
    if (terminalTask(task.state)) return task;
    this.store.update(id, "cancel_requested", (t) => {
      t.state = "cancelling";
    });
    const execution = this.executions.get(id);
    execution?.controller.abort(new Error("Team Task cancellation requested"));
    // Do not release reservations while a lazy acquisition or dispatch is still in flight.
    await this.interruptUntilSettled(id, execution);
    await Promise.allSettled(
      [...this.replies.entries()]
        .filter(([key]) => key.startsWith(`${id}/`))
        .map(([, value]) => value),
    );
    const remaining: string[] = [];
    for (const turn of this.store.get(id).turns) {
      try {
        const live = await this.herdr.listAgentsWithWorkspaceNames();
        const current = live.find(
          (a) =>
            a.pane_id === turn.agent.pane_id &&
            a.workspace_id === turn.agent.workspace_id,
        );
        if (
          !current ||
          (knownSession(current) &&
            knownSession(turn.agent) &&
            !sameTaskSession(current, turn.agent))
        ) {
          this.settleCancelledTurn(
            id,
            turn.agent.terminal_id,
            "original session absent/replaced; no signal sent",
          );
          continue;
        }
        if (!sameTaskSession(current, turn.agent)) {
          // ISSUE-066：任務記錄的 Lead 當時還沒有 session（剛啟動的 Agent），之後 Herdr 才登記，
          // 永遠對不上。pane／terminal／workspace／Agent 種類都相符且已 idle／done 時，這個 turn 已經結束，
          // 不需要送任何訊號就能收尾（不送 Ctrl-C、只釋放保留）；working／blocked 且身份不明仍然不送訊號。
          if (
            !knownSession(turn.agent) &&
            current.pane_id === turn.agent.pane_id &&
            current.terminal_id === turn.agent.terminal_id &&
            current.workspace_id === turn.agent.workspace_id &&
            current.agent === turn.agent.agent &&
            ["idle", "done"].includes(current.agent_status)
          ) {
            this.settleCancelledTurn(
              id,
              turn.agent.terminal_id,
              "already settled; recorded session was empty so identity is unverifiable; no signal sent",
            );
            continue;
          }
          remaining.push(
            `${turn.agent.pane_id}: session identity unknown; no signal sent`,
          );
          continue;
        }
        if (["idle", "done"].includes(current.agent_status)) {
          this.settleCancelledTurn(
            id,
            turn.agent.terminal_id,
            "already settled; no completion inferred",
          );
          continue;
        }
        if (turn.cancelAttempted) {
          remaining.push(
            `${current.pane_id}: previous cancel unconfirmed; inspect manually`,
          );
          continue;
        }
        if (!["working", "blocked"].includes(current.agent_status)) {
          remaining.push(`${current.pane_id}: state unknown`);
          continue;
        }
        // After restart, same session does not prove the current work is our turn.
        if (turn.recovered) {
          remaining.push(
            `${current.pane_id}: recovered turn ownership unknown; inspect/stop manually`,
          );
          continue;
        }
        this.store.update(id, "cancel_signal_intent", (t) => {
          t.turns.find(
            (v) => v.agent.terminal_id === current.terminal_id,
          )!.cancelAttempted = true;
        });
        await this.herdr.cancelAgent(current.pane_id);
        const stopped = (await this.herdr.listAgentsWithWorkspaceNames()).find(
          (a) =>
            a.pane_id === current.pane_id &&
            a.workspace_id === current.workspace_id,
        );
        if (
          !stopped ||
          (sameTaskSession(stopped, current) &&
            ["idle", "done"].includes(stopped.agent_status))
        )
          this.settleCancelledTurn(id, current.terminal_id, "cancel confirmed");
        else
          remaining.push(
            `${current.pane_id}: cancel sent; stop not yet confirmed`,
          );
      } catch (error) {
        remaining.push(
          `${turn.agent.pane_id}: ${error instanceof Error ? error.message : "cancel failed"}`,
        );
      }
    }
    const result = this.store.update(
      id,
      remaining.length ? "cancel_unconfirmed" : "task_cancelled",
      (t) => {
        t.detail =
          remaining.join("\n") ||
          "All task turns settled; no CLI session was closed.";
        if (!remaining.length && !t.turns.length) {
          t.state = "cancelled";
          for (const q of t.questions ?? [])
            if (["pending", "sending", "unknown"].includes(q.state))
              q.state = "cancelled";
          for (const a of t.assignments)
            if (!["done", "failed", "cancelled"].includes(a.state)) {
              a.state = "cancelled";
              a.updatedAt = new Date().toISOString();
            }
        }
      },
    );
    if (result.state === "cancelled") this.release(id);
    return result;
  }
  /**
   * ISSUE-061：Herdr 的 atomic agent.prompt(wait) 要等 Agent 自己停下才返回，所以只等 execution.done
   * 會讓取消卡到 Agent 目前的長時間指令結束。等待期間定期檢查：本任務已記錄的 turn，其 Agent 身份相符
   * 且已經在 working，就先送一次 Ctrl-C（每個 turn 至多一次；沒開始工作的不送，派送本身仍要先 settle
   * 才釋放保留）。之後的收尾流程不變。
   */
  private async interruptUntilSettled(
    id: string,
    execution: { done: Promise<unknown> } | undefined,
  ): Promise<void> {
    if (!execution) return;
    let finished = false;
    const done = execution.done.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      },
    );
    while (!finished) {
      await Promise.race([
        done,
        new Promise((resolve) => setTimeout(resolve, this.cancelPollMs)),
      ]);
      if (finished) break;
      try {
        await this.interruptWorkingTurns(id);
      } catch {
        /* 收尾流程會重新檢查並如實回報；這裡不因單次失敗中斷等待。 */
      }
    }
  }
  private async interruptWorkingTurns(id: string): Promise<void> {
    for (const turn of this.store.get(id).turns) {
      if (turn.cancelAttempted || turn.recovered) continue;
      const current = (await this.herdr.listAgentsWithWorkspaceNames()).find(
        (a) =>
          a.pane_id === turn.agent.pane_id &&
          a.workspace_id === turn.agent.workspace_id,
      );
      if (!current || current.agent_status !== "working") continue;
      // 與收尾流程同一套身份規則：記錄當時有 session 就必須是同一個；沒有 session（剛啟動的 Agent，
      // ISSUE-066）則只看 pane／terminal／workspace／種類。
      const sameIdentity = knownSession(turn.agent)
        ? sameTaskSession(current, turn.agent)
        : current.terminal_id === turn.agent.terminal_id &&
          current.agent === turn.agent.agent;
      if (!sameIdentity) continue;
      this.store.update(id, "cancel_signal_intent", (t) => {
        t.turns.find(
          (v) => v.agent.terminal_id === current.terminal_id,
        )!.cancelAttempted = true;
      });
      await this.herdr.cancelAgent(current.pane_id);
    }
  }
  private settleCancelledTurn(
    id: string,
    terminal: string,
    detail: string,
  ): void {
    this.store.update(id, "cancel_turn_settled", (task) => {
      task.turns = task.turns.filter((t) => t.agent.terminal_id !== terminal);
      task.detail = detail;
    });
  }
}

function questionFingerprint(agent: AgentRecord, snapshot: string): string {
  return createHash("sha256")
    .update(JSON.stringify([agent.state_change_seq, snapshot]))
    .digest("hex");
}
