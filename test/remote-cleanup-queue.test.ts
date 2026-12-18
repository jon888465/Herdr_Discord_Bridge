import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CardStore } from "../src/card-store.js";
import { recordRemoteCleanupResult } from "../src/main.js";
import { HerdrHub } from "../src/machines.js";
import { createRemoteCleanupQueue, type PendingRemoteCleanup, type RemoteCleanupOutcome } from "../src/remote-cleanup-queue.js";
import { markerContent, remoteReviewDeps, removeRemoteCheckout, REMOVE_SCRIPT, type RemoteExec } from "../src/remote-checkout.js";
import { startRemoteRole, type RemoteRoleDeps } from "../src/remote-snapshot.js";
import { RemoteTurnDisconnectError, runTeamTurn } from "../src/team-turn.js";

test("cleanup is single-flight per machine and resumes at the remaining item", async () => {
  const events: string[] = [];
  let disconnected = true;
  let removeFails = true;
  const outcomes: RemoteCleanupOutcome[] = [];
  const item: PendingRemoteCleanup = {
    machineId: "pod", label: "review-test", path: "/checkout/review", root: "/checkout",
    cardHash: "a".repeat(10), pending: ["workspace", "trust", "directory"], trustKind: "codex",
  };
  const queue = createRemoteCleanupQueue({
    isDisconnected: () => disconnected,
    onResult: (outcome) => { outcomes.push(outcome); },
    closeWorkspace: async () => assert.fail("the item has only a label"),
    closeWorkspaceLabeled: async () => (events.push("workspace"), 1),
    removeTrust: async () => { events.push("trust"); },
    removeCheckout: async () => {
      events.push("directory");
      if (removeFails) throw new Error("unreachable");
    },
  });
  queue.enqueue(item);
  queue.enqueue(item);
  assert.equal(queue.list("pod").length, 1);
  await queue.flush("pod");
  assert.deepEqual(events, []);
  disconnected = false;
  const flush = queue.flush("pod");
  assert.equal(queue.flush("pod"), flush);
  await flush;
  assert.deepEqual(queue.list("pod")[0]?.pending, ["directory"]);
  removeFails = false;
  await queue.flush("pod");
  assert.deepEqual(events, ["workspace", "trust", "directory", "directory"]);
  assert.deepEqual(queue.machines(), []);
  assert.deepEqual(outcomes, [{ item, result: "cleaned", cleaned: ["workspace", "trust", "directory"], remaining: [] }]);
});

function remoteFixture(mismatch?: "label" | "path") {
  const sha = "1".repeat(40);
  const tree = "2".repeat(40);
  const root = "/checkout";
  const calls: string[] = [];
  const warnings: string[] = [];
  const outcomes: RemoteCleanupOutcome[] = [];
  let reachable = true;
  const probes: (() => void)[] = [];
  let label = "";
  let cwd = "";
  let exists = false;
  const hub = new HerdrHub(
    [{ id: "pod", ssh: "unused", socket: "/unused", cardReview: { root, kinds: ["claude"] } }],
    undefined, 100, 10, () => {}, () => "/unused", undefined,
    (probe) => probes.push(probe),
  );
  const remote = hub["remotes"].get("pod")!;
  remote.tunnel.start = () => {};
  remote.tunnel.stop = () => {};
  const connect = hub.connectMachine.bind(hub);
  hub.connectMachine = (id) => (calls.push("connect"), connect(id));
  remote.client.request = async <T,>(method: string, params?: Record<string, unknown>) => {
    calls.push(method);
    if (!reachable) throw new Error("socket closed");
    if (method === "workspace.create") {
      label = String(params?.label);
      cwd = String(params?.cwd);
      return { workspace: { workspace_id: "w3" }, root_pane: { pane_id: "w3:p1" } } as T;
    }
    if (method === "workspace.list")
      return { workspaces: [{ workspace_id: "w3", label: mismatch === "label" ? "replacement" : label, cwd: mismatch === "path" ? "/checkout/other" : cwd }] } as T;
    if (method === "workspace.close") assert.equal(params?.workspace_id, "w3");
    return {} as T;
  };
  const agent = { pane_id: "pod:w3:p1", terminal_id: "pod:t", workspace_id: "pod:w3", tab_id: "", agent: "claude", machine: "pod", agent_status: "idle" };
  const exec: RemoteExec = async (argv) => {
    if (hub.isDisconnected("pod")) throw new Error("machine 已斷線（pod）");
    if (!reachable) throw new Error("socket closed");
    const command = argv.join(" ");
    if (argv[2] === REMOVE_SCRIPT) {
      calls.push("remove");
      assert.deepEqual(argv.slice(4), [root, cwd, cwd.split("/").at(-1), markerContent(label.split("-")[1]!)]);
    } else if (command.includes("mkdir --")) exists = true;
    const stdout = argv[0] === "realpath" ? argv[2] ?? "" :
      command.endsWith("{tree}") ? `${sha}\n${tree}\n` :
      command.endsWith("rev-parse HEAD") ? sha : "";
    return { code: argv[0] === "test" ? (argv[1] === "-e" && exists ? 0 : 1) : 0, stdout };
  };
  const review = remoteReviewDeps(hub);
  const queue = createRemoteCleanupQueue({
    isDisconnected: (id) => hub.isDisconnected(id),
    closeWorkspace: review.closeWorkspace,
    closeWorkspaceLabeled: review.closeWorkspaceLabeled,
    removeCheckout: (item) => removeRemoteCheckout(exec, item.root, item.path, item.cardHash),
    warn: (warning) => warnings.push(warning),
    onResult: (outcome) => { outcomes.push(outcome); },
  });
  let flushing: Promise<void> | undefined;
  hub.onMachineUp((id) => { flushing = queue.flush(id); });
  const deps: RemoteRoleDeps = {
    ...review,
    exec: () => exec,
    originUrl: async () => "git@github.com:owner/repo.git",
    panePort: () => ({ request: async () => ({}), listAgentsWithWorkspaceNames: async () => [agent] }),
    startAgent: async () => agent,
    snapshot: () => ({ sha, tree, ref: "refs/hdb-snapshot/0123456789abcdef", bundle: "/tmp/b", bytes: 1, digest: "d0", dispose: () => {} }),
    onCleanupPending: queue.enqueue,
  };
  return {
    calls, warnings, outcomes, hub, queue, agent,
    setReachable: (value: boolean) => { reachable = value; },
    flushed: () => flushing,
    start: () => startRemoteRole(deps, {
      machineId: "pod", cardId: "REQ-20261218-cleanup", role: "review", key: "task/assignment", cwd: "/local/worktree",
      profile: { id: "claude", kind: "claude" }, name: "worker",
    }),
    reconnect: async () => {
      assert.equal(hub.connectMachine("pod").ok, true);
      probes.shift()!();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await flushing;
    },
  };
}

test("an expired remote turn queues cleanup until the operator reconnects the machine", async () => {
  const f = remoteFixture();
  const role = await f.start();
  let now = 0;
  let prompts = 0;
  await assert.rejects(runTeamTurn(f.agent, "review", {
    promptAgent: async () => { prompts++; },
    promptAgentAndWait: async () => assert.fail("the remote prompt is sent separately"),
    waitAgent: async () => {
      if (!f.hub.isDisconnected("pod")) f.hub.disconnectMachine("pod");
      throw new Error("machine 已斷線（pod）");
    },
    readAgent: async () => "",
  }, 5_000, 20, {
    promptRetry: { clock: { now: () => now, sleep: async (ms) => { now += ms; } } },
  }), RemoteTurnDisconnectError);
  assert.equal(prompts, 1);
  assert.match(await role.cleanup("failed") ?? "", /cleanup_pending：workspace、directory/);
  await f.queue.flush("pod");
  assert.equal(f.queue.list("pod").length, 1);
  assert.deepEqual(f.calls, ["workspace.create"]);
  await f.reconnect();
  assert.deepEqual(f.calls, ["workspace.create", "connect", "agent.list", "workspace.list", "workspace.close", "remove"]);
  assert.deepEqual(f.queue.list(), []);
});

test("reused workspace identity blocks cleanup and drops the retry", async () => {
  for (const mismatch of ["label", "path"] as const) {
    const f = remoteFixture(mismatch);
    const role = await f.start();
    f.hub.disconnectMachine("pod");
    await role.cleanup("failed");
    await f.reconnect();
    await f.queue.flush("pod");
    assert.deepEqual(f.calls, ["workspace.create", "connect", "agent.list", "workspace.list"]);
    assert.match(f.warnings[0] ?? "", /workspace 身分不符/);
    assert.deepEqual(f.queue.list(), []);
    const [retained] = f.queue.retained("pod");
    assert.ok(retained);
    assert.deepEqual(retained.pending, ["workspace", "directory"]);
    assert.deepEqual(f.outcomes, [{
      item: retained, result: "identity_mismatch", cleaned: [], remaining: ["workspace", "directory"],
    }]);
  }
});

test("remote workspaces retained for inspection stay outside the cleanup queue", async () => {
  for (const reason of ["blocked", "timeout", "uncertain"] as const) {
    const f = remoteFixture();
    const role = await f.start();
    assert.match(await role.cleanup(reason) ?? "", /cleanup_pending/);
    assert.deepEqual(f.queue.list(), []);
    assert.deepEqual(f.calls, ["workspace.create"]);
  }
});

test("network recovery flushes queued workspace and checkout without connecting manually", async () => {
  const f = remoteFixture();
  const role = await f.start();
  f.setReachable(false);
  assert.match(await role.cleanup("failed") ?? "", /cleanup_pending：workspace、directory/);
  assert.equal(f.hub.isDisconnected("pod"), false);
  await f.queue.flush("pod");
  assert.equal(f.queue.list().length, 1);
  f.setReachable(true);
  await f.hub.requestOn("pod", "agent.list");
  const flush = f.flushed();
  assert.ok(flush);
  await flush;
  assert.deepEqual(f.queue.list(), []);
  assert.deepEqual(f.calls.slice(-4), ["agent.list", "workspace.list", "workspace.close", "remove"]);
  assert.equal(f.calls.includes("connect"), false);
  assert.equal(f.outcomes[0]?.item.cardId, "REQ-20261218-cleanup");
});

test("cleanup leaves a label-only workspace pending until it appears", async () => {
  let found = 0;
  let removed = 0;
  const queue = createRemoteCleanupQueue({
    isDisconnected: () => false,
    closeWorkspace: async () => assert.fail("expected label lookup"),
    closeWorkspaceLabeled: async () => found,
    removeCheckout: async () => { removed++; },
  });
  queue.enqueue({
    machineId: "pod", label: "review-test", root: "/checkout", path: "/checkout/review",
    cardHash: "a".repeat(10), pending: ["workspace", "directory"],
  });
  await queue.flush("pod");
  assert.equal(removed, 0);
  assert.deepEqual(queue.list()[0]?.pending, ["workspace", "directory"]);
  found = 1;
  await queue.flush("pod");
  assert.equal(removed, 1);
  assert.deepEqual(queue.list(), []);
});

test("cleanup writes terminal results to the owning card ledger only", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "remote-cleanup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new CardStore(root);
  const cardId = "REQ-20261218-cleanup";
  assert.equal(store.create({
    id: cardId, type: "requirement", status: "draft", title: "遠端清理",
    version: 1, created: "2026-12-18", updated: "2026-12-18", body: "# 遠端清理\n",
  }).ok, true);

  const base: PendingRemoteCleanup = {
    machineId: "pod", workspaceId: "pod:w3", label: "review-test", root: "/checkout", path: "/checkout/review",
    cardHash: "a".repeat(10), pending: ["workspace", "directory"],
  };
  const queue = createRemoteCleanupQueue({
    isDisconnected: () => false,
    closeWorkspace: async (_machine, _workspace, identity) => {
      if (identity?.label === "replacement") throw new Error("workspace 身分不符");
    },
    closeWorkspaceLabeled: async () => assert.fail("expected workspace identity check"),
    removeCheckout: async () => {},
    warn: () => {},
    onResult: (outcome) => recordRemoteCleanupResult(store, outcome),
  });
  for (const item of [
    { ...base, cardId },
    { ...base, cardId, directoryUncertain: true },
    { ...base, cardId, label: "replacement" },
    base,
  ]) {
    queue.enqueue(item);
    await queue.flush("pod");
  }

  const log = store.readLog(cardId);
  assert.ok(log.ok);
  assert.equal(log.entries.length, 3);
  assert.ok(log.entries.every(({ event, eventId }) =>
    event === "remote_cleanup_result" && /^remote-cleanup-[a-f0-9]{40}$/.test(eventId)));
  assert.deepEqual(log.entries.map(({ text }) => text).sort(), [
    "遠端清理（pod）：已完成；已清理：workspace、directory",
    "遠端清理（pod）：部分完成，請人工清理；已清理：workspace；待處理：directory",
    "遠端清理（pod）：workspace 身分不符，請人工清理；待處理：workspace、directory",
  ].sort());
});
