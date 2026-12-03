import { resolveCardAuthor, type CardAuthorResult } from "../src/card-author.js";
import type { CodingArtifactRecord } from "../src/coding-workflow.js";
import type { DurableAssignment } from "../src/team-task-store.js";
import type { AgentRecord } from "../src/types.js";

export const worker = (patch: Partial<AgentRecord> = {}): AgentRecord => ({ pane_id: "w9:p2", terminal_id: "term_w", workspace_id: "w9", tab_id: "w9:t1", agent: "claude", agent_status: "done", ...patch });
export const assignment = (id: string, role: "implement" | "review", agent?: AgentRecord): DurableAssignment => ({
  plan: { id, workerPaneId: "w9:p2", instruction: "x", coding: { role, access: role === "implement" ? "write" : "read", writeScope: ["src"], artifactRefs: [], findingRefs: [] } },
  state: "done", ...(agent ? { agent } : {}), createdAt: "2026-12-03T00:00:00Z", updatedAt: "2026-12-03T00:00:00Z",
});
export const artifact = (assignmentId: string, role: "implement" | "review", patch: Partial<CodingArtifactRecord> = {}) =>
  ({ id: `a-${assignmentId}-1`, assignmentId, role, versionFingerprint: "f", mode: "worktree", baseSha: "b", headSha: "h", stagedDiffSha256: "s", unstagedDiffSha256: "u", deliveryPaths: [], untracked: [], findingIds: [], commands: [], evidence: "recorded", ...patch }) as CodingArtifactRecord;
export const task = (assignments: DurableAssignment[], artifacts: CodingArtifactRecord[]) => ({ assignments, coding: { artifacts } as never });
export const formalWriterRecord = (kind: string, session: { kind: string; value: string }): CardAuthorResult =>
  resolveCardAuthor(task([assignment("impl-1", "implement", worker({ agent: kind }))], [artifact("impl-1", "implement", { authorSession: session })]));
