import test from "node:test";
import assert from "node:assert/strict";
import { mayCancelFromWorkspace } from "../src/team-cancel-scope.js";

test("同一個 workspace 一律允許，不查 workspace 列表", async () => {
  let listed = 0;
  assert.equal(
    await mayCancelFromWorkspace("w1", "w1", async () => {
      listed++;
      return [];
    }),
    true,
  );
  assert.equal(listed, 0);
});

test("task 的 workspace 還存在時，從別的 workspace 取消仍被拒絕", async () => {
  assert.equal(
    await mayCancelFromWorkspace("w6W", "w5D", async () => ["w5D", "w6W"]),
    false,
  );
});

test("task 的 workspace 已關閉時，允許從別的 workspace 取消（ISSUE-157）", async () => {
  assert.equal(
    await mayCancelFromWorkspace("w6W", "w5D", async () => ["w5D", "w2"]),
    true,
  );
});

test("列不出 workspace 時維持拒絕", async () => {
  assert.equal(
    await mayCancelFromWorkspace("w6W", "w5D", async () => {
      throw new Error("herdr unavailable");
    }),
    false,
  );
});

test("a reused workspace id does not identify the original task workspace", async () => {
  const currentWorkspace = { workspace_id: "w6W", label: "new", path: "/checkout/new" };
  const taskIdentity = { label: "old", path: "/checkout/old" };
  const calls: string[] = [];
  const list = async () => {
    calls.push("list");
    return [currentWorkspace];
  };
  const other = await mayCancelFromWorkspace("w6W", "w5D", list, { taskIdentity });
  const reused = await mayCancelFromWorkspace("w6W", "w6W", list, { taskIdentity, currentWorkspace });
  assert.deepEqual({ other, reused, calls }, { other: true, reused: true, calls: ["list", "list"] });
});

test("cancel requires live confirmation when the task records a workspace identity", async () => {
  const taskIdentity = { label: "old", path: "/checkout/old" };
  const original = { workspace_id: "w1", ...taskIdentity };
  const reused = { workspace_id: "w1", label: "new", path: "/checkout/new" };
  let lookups = 0;
  const unavailable = async () => {
    lookups++;
    throw new Error("workspace lookup failed");
  };
  assert.equal(await mayCancelFromWorkspace("w1", "w2", async () => [original], { taskIdentity }), false);
  assert.equal(await mayCancelFromWorkspace("w1", "w1", unavailable, {
    taskIdentity, currentWorkspace: original,
  }), true);
  assert.equal(lookups, 0);
  assert.equal(await mayCancelFromWorkspace("w1", "w1", unavailable, {
    taskIdentity, currentWorkspace: reused,
  }), false);
  assert.equal(await mayCancelFromWorkspace("w1", "w1", async () => [original], { taskIdentity }), true);
  assert.equal(await mayCancelFromWorkspace("w1", "w1", async () => [reused], { taskIdentity }), true);
  assert.equal(await mayCancelFromWorkspace("w1", "w1", unavailable, { taskIdentity }), false);
  assert.equal(lookups, 2);
});

test("remote cancel requires a valid workspace list from the task machine", async (t) => {
  const { listCancelWorkspaces } = await import("../src/team-cancel-scope.js");
  const { HerdrHub } = await import("../src/machines.js");
  const hub = new HerdrHub([], undefined, 100, 100);
  const observation = { id: "pod", reachable: true, disconnected: false };
  const observations = t.mock.method(hub, "machineObservations", () => [observation]);
  const disconnected = t.mock.method(hub, "isDisconnected", () => false);
  const request = t.mock.method(hub, "requestOn", async (machine: string, method: string): Promise<{ workspaces: unknown }> => {
    assert.equal(machine, "pod");
    assert.equal(method, "workspace.list");
    return { workspaces: [] };
  });
  const list = () => listCancelWorkspaces(hub, "pod:w1");
  const authorize = () => mayCancelFromWorkspace("pod:w1", "w2", list, {
    taskIdentity: { label: "old", machine: "pod", remote: true },
  });

  observations.mock.mockImplementation(() => []);
  assert.equal(await authorize(), false);
  observations.mock.mockImplementation(() => [{ ...observation, reachable: false }]);
  assert.equal(await authorize(), false);
  observations.mock.mockImplementation(() => [observation]);
  disconnected.mock.mockImplementation(() => true);
  assert.equal(await authorize(), false);
  assert.equal(request.mock.callCount(), 0);

  disconnected.mock.mockImplementation(() => false);
  assert.equal(await authorize(), true);
  assert.equal(request.mock.callCount(), 1);
  request.mock.mockImplementation(async () => ({ workspaces: null }));
  assert.equal(await authorize(), false);
  request.mock.mockImplementation(async () => { throw new Error("remote lookup failed"); });
  assert.equal(await authorize(), false);
});
