import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RoutingStore } from "../src/routing.js";

import test from "node:test";
import assert from "node:assert/strict";
import { handleCommand } from "../src/main.js";
import { createConsoleContext } from "../src/console.js";

async function list(options: { live?: string[]; allowed?: string[]; fail?: boolean } = {}) {
  const output: string[] = [];
  const ids = ["w-live", "w-deleted", "remote:w-offline"];
  const runtime = {
    config: { allowedWorkspaceIds: options.allowed ?? [] },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [],
      listWorkspaces: async () => {
        if (options.fail) throw new Error("workspace lookup failed");
        return (options.live ?? ["w-live"]).map((workspace_id) => ({ workspace_id }));
      },
    },
    routing: {
      resolve: () => ({ workspaceId: "w-deleted", paneId: "w-deleted:p1" }),
      workspaceTeamIds: () => ids,
      workspaceTargets: (workspaceId: string) => [{ workspaceId, paneId: `${workspaceId}:p1`, agentName: "worker" }],
    },
    discord: { reply: async (_: unknown, text: string) => { output.push(text); } },
  } as unknown as Parameters<typeof handleCommand>[3];
  await handleCommand("team", ["list"], createConsoleContext(() => {}), runtime);
  assert.deepEqual(ids, ["w-live", "w-deleted", "remote:w-offline"]);
  return output.join("\n");
}

test("team list hides deleted local workspaces including the active route, but retains stale members and unverified remote Teams", async () => {
  const text = await list();
  assert.doesNotMatch(text, /w-deleted/);
  assert.match(text, /Workspace w-live/);
  assert.match(text, /stale/);
  assert.match(text, /remote:w-offline/);
});

test("team list still applies the workspace allowlist", async () => {
  const text = await list({ allowed: ["w-live"] });
  assert.match(text, /w-live/);
  assert.doesNotMatch(text, /remote:|w-deleted/);
});

test("team list reports no Teams when all configured local workspaces are gone", async () => {
  assert.match(await list({ live: [], allowed: ["w-deleted"] }), /No workspace Teams configured/);
});

test("workspace lookup failure is surfaced without treating Teams as deleted", async () => {
  await assert.rejects(list({ fail: true }), /workspace lookup failed/);
});

test("team list clears the persisted Team for a reused workspace id and omits its section", async () => {
  const directory = mkdtempSync(join(tmpdir(), "hdb-team-list-"));
  const routing = new RoutingStore(join(directory, "routing.json"));
  const context = createConsoleContext(() => {});
  const output: string[] = [];
  routing.bind(context.routing, { workspaceId: "w1" });
  routing.bindWorkspace("w1", { workspaceId: "w1", paneId: "w1:p1", agentName: "old-worker" }, {
    workspace: { workspace_id: "w1", label: "old", path: "/checkout/old" },
  });
  const runtime = {
    config: { allowedWorkspaceIds: [] },
    herdr: {
      listAgentsWithWorkspaceNames: async () => [],
      listWorkspaces: async () => [{ workspace_id: "w1", label: "new", path: "/checkout/new" }],
    },
    routing,
    discord: { reply: async (_: unknown, text: string) => { output.push(text); } },
  } as unknown as Parameters<typeof handleCommand>[3];
  try {
    await handleCommand("team", ["list"], context, runtime);
    assert.match(output.join("\n"), /No workspace Teams configured/);
    assert.doesNotMatch(output.join("\n"), /old-worker|Workspace w1/);
    assert.deepEqual(routing.workspaceTeamIds(), []);
  } finally {
    routing.flush();
    rmSync(directory, { recursive: true, force: true });
  }
});
