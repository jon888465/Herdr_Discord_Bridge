// PR 階段（card review／card fix）在本機新開的 workspace，不再借用作者的 pane（docs/remote-lead.md §3 D）。

export interface LocalWorkspacePort {
  create(cwd: string, label: string): Promise<{ workspaceId: string; paneId: string }>;
  close(workspaceId: string): Promise<void>;
}

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** 建好卻拿不到 pane 時關掉剛建的 workspace；關不掉就把 workspace id 寫進錯誤，不吞掉。 */
export function localWorkspacePort(request: (method: string, params: Record<string, unknown>) => Promise<unknown>): LocalWorkspacePort {
  return {
    create: async (cwd, label) => {
      const made = (await request("workspace.create", { cwd, label, focus: false })) as { workspace?: { workspace_id?: unknown }; root_pane?: { pane_id?: unknown } } | undefined;
      const workspaceId = made?.workspace?.workspace_id;
      const paneId = made?.root_pane?.pane_id;
      if (typeof workspaceId !== "string") throw new Error("workspace.create 的回應缺少 workspace id");
      if (typeof paneId !== "string") {
        const cleanup = await request("workspace.close", { workspace_id: workspaceId }).then(() => "已關閉剛建立的 workspace", (e: unknown) => `清理失敗，workspace ${workspaceId} 仍在 Herdr，請手動關閉：${text(e)}`);
        throw new Error(`workspace.create 的回應缺少 pane id（${cleanup}）`);
      }
      return { workspaceId, paneId };
    },
    close: async (workspaceId) => void (await request("workspace.close", { workspace_id: workspaceId })),
  };
}

/** 在新 workspace 執行；`keep` 為真（pane 刻意保留）時不關。關閉失敗寫進 `closeNote`，丟錯誤時附在訊息，不吞掉。 */
export async function withWorkspace<T extends { closeNote?: string | undefined }>(
  port: LocalWorkspacePort,
  cwd: string,
  label: string,
  run: (workspace: { workspaceId: string; paneId: string }) => Promise<T>,
  keep: (result: T) => boolean,
): Promise<T> {
  const created = await port.create(cwd, label);
  const settled = await run(created).then((result) => ({ result }), (error: unknown) => ({ error }));
  let note = "";
  if ("error" in settled || !keep(settled.result))
    await port.close(created.workspaceId).catch((e: unknown) => {
      note = `workspace ${created.workspaceId} 關閉失敗，請手動關閉：${text(e)}`;
      console.error(`${label}: ${note}`);
    });
  if ("error" in settled) {
    if (note && settled.error instanceof Error) settled.error.message += `（${note}）`;
    throw settled.error;
  }
  if (note) settled.result.closeNote = settled.result.closeNote ? `${settled.result.closeNote}；${note}` : note;
  return settled.result;
}
