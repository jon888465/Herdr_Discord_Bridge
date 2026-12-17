import { matchesWorkspaceIdentity, type WorkspaceIdentity } from "./card-worktrees.js";
import type { HerdrClient } from "./herdr.js";
import { HerdrHub } from "./machines.js";
import type { DurableTeamTask } from "./team-task-store.js";
import type { WorkspaceRecord } from "./types.js";

export type CancelWorkspaceIdentity = WorkspaceIdentity & {
  machine?: string;
  remote?: boolean;
  terminalIds?: readonly string[];
  paneIds?: readonly string[];
};

export function taskWorkspaceIdentity(
  task: Pick<DurableTeamTask, "workspaceId" | "workspaceIdentity">,
): CancelWorkspaceIdentity | undefined {
  if (!task.workspaceIdentity) return undefined;
  const machine = task.workspaceId.includes(":") ? task.workspaceId.split(":")[0] : undefined;
  return machine ? { ...task.workspaceIdentity, machine, remote: true } : task.workspaceIdentity;
}

export async function listCancelWorkspaces(
  herdr: HerdrClient,
  taskWorkspaceId: string,
): Promise<WorkspaceRecord[]> {
  if (!taskWorkspaceId.includes(":") || !(herdr instanceof HerdrHub))
    return herdr.listWorkspaces();

  const machine = taskWorkspaceId.split(":")[0]!;
  const observation = herdr.machineObservations().find((entry) => entry.id === machine);
  if (herdr.isDisconnected(machine) || observation?.disconnected || !observation?.reachable)
    throw new Error("remote workspace machine unavailable");

  const result = await herdr.requestOn<{ workspaces?: WorkspaceRecord[] }>(machine, "workspace.list");
  if (!Array.isArray(result?.workspaces)) throw new Error("workspace.list returned no workspaces array");
  return result.workspaces;
}

/**
 * ISSUE-157：原 workspace 已關閉時，允許從其他已授權 workspace 取消。
 * 列不出 workspace 時維持拒絕，不把「查不到」當成「已關閉」。
 */
export async function mayCancelFromWorkspace(
  taskWorkspaceId: string,
  currentWorkspaceId: string,
  listWorkspaces: () => Promise<readonly (string | WorkspaceRecord)[]>,
  options?: { taskIdentity?: CancelWorkspaceIdentity; currentWorkspace?: WorkspaceRecord },
): Promise<boolean> {
  const { taskIdentity, currentWorkspace } = options ?? {};
  const hasIdentity = Boolean(taskIdentity?.label || taskIdentity?.path ||
    taskIdentity?.terminalIds?.length || taskIdentity?.paneIds?.length);
  const matches = (workspace: WorkspaceRecord) =>
    matchesWorkspaceIdentity(workspace, { ...taskIdentity, workspaceId: taskWorkspaceId });
  if (
    taskWorkspaceId === currentWorkspaceId &&
    (!hasIdentity || (currentWorkspace && matches(currentWorkspace)))
  )
    return true;
  try {
    const workspaces = await listWorkspaces();
    if (!Array.isArray(workspaces)) return false;
    const original = workspaces.some((workspace) =>
      typeof workspace !== "string" && matches(workspace),
    );
    if (original) return taskWorkspaceId === currentWorkspaceId;
    return !workspaces.some((workspace) =>
      workspace === taskWorkspaceId,
    );
  } catch {
    return false;
  }
}
