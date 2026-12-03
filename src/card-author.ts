import { machineOfActor } from "./card-role-assignment.js";
import type { DurableTeamTask } from "./team-task-store.js";
// 作者＝implement 的 writer 記錄；session 不明就拒絕，不退回 Herdr 的 `agent_session`（docs/remote-lead.md §3）。

type Session = { kind: string; value: string };
export interface CardAuthor {
  kind: string;
  machine: string;
  session: Session;
  assignmentId: string;
}
export type CardAuthorResult =
  | { ok: true; author: CardAuthor; sessions: Session[] }
  | { ok: false; code: "no_writer" | "writer_unknown" | "session_unknown"; reason: string };

const validSession = (value: unknown): value is Session => {
  const s = value as Partial<Session> | undefined;
  return !!s && (s.kind === "id" || s.kind === "path") && typeof s.value === "string" && s.value.length > 0;
};

export function resolveCardAuthor(task: Pick<DurableTeamTask, "assignments" | "coding">): CardAuthorResult {
  const writers = (task.coding?.artifacts ?? []).filter((artifact) => artifact.role === "implement");
  if (!writers.length)
    return { ok: false, code: "no_writer", reason: "任務紀錄沒有 implement 的 writer 記錄，無法確定作者；沒有寫程式的卡不能 review" };
  const sessions: Session[] = [];
  let last: CardAuthor | undefined;
  for (const writer of writers) {
    const agent = task.assignments.find((item) => item.plan.id === writer.assignmentId)?.agent;
    if (!agent)
      return { ok: false, code: "writer_unknown", reason: `implement 記錄 ${writer.assignmentId} 找不到 writer 的指派紀錄，無法確定作者的種類與 machine` };
    if (!validSession(writer.authorSession))
      return { ok: false, code: "session_unknown", reason: `作者（implement ${writer.assignmentId}）的 session 不明，無法確認 reviewer 與作者是不同 session，不放行` };
    sessions.push({ ...writer.authorSession });
    last = { kind: agent.agent ?? "", machine: machineOfActor(agent), session: { ...writer.authorSession }, assignmentId: writer.assignmentId };
  }
  if (!last?.kind) return { ok: false, code: "writer_unknown", reason: "writer 的指派紀錄沒有 agent 種類，無法確定作者" };
  return { ok: true, author: last, sessions };
}
