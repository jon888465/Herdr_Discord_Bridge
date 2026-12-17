import { matchesWorkspaceIdentity, workspaceIdentityOf } from "../src/card-worktrees.js";

import { directoryMissing } from "../src/card-worktrees.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CardWorktreeStore, isCardWorktreeWorkspace, restoreCardWorktreeAuthorization } from "../src/card-worktrees.js";

import type { WorkspaceRecord } from "../src/types.js";

function file(): string {
  return path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "card-worktrees-")),
    "state",
    "card-worktrees.json",
  );
}

const entry = {
  cardId: "REQ-20261103-one",
  workspaceId: "w9",
  sourceWorkspaceId: "w3",
  path: "/Users/example/.herdr/worktrees/repo/card-req-20261103-one",
  repoPath: "/Users/example/git_wk/repo",
  branch: "card/REQ-20261103-one",
};
const T1 = "2026-11-03T08:00:00Z";
const T2 = "2026-11-03T09:00:00Z";

test("a missing file is an empty store and nothing is created until something is recorded", () => {
  const f = file();
  const store = new CardWorktreeStore(f);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.activeWorkspaceIds(), []);
  assert.equal(store.active("REQ-20261103-one"), undefined);
  assert.equal(fs.existsSync(f), false);
});

test("a recorded worktree persists, is active, and is private", () => {
  const f = file();
  new CardWorktreeStore(f).record(entry, T1);
  const reopened = new CardWorktreeStore(f);
  assert.deepEqual(reopened.active("REQ-20261103-one"), {
    ...entry,
    createdAt: T1,
  });
  assert.deepEqual(reopened.activeWorkspaceIds(), ["w9"]);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  }
});

test("a card can have only one active worktree, and a second record is refused", () => {
  const f = file();
  const store = new CardWorktreeStore(f);
  store.record(entry, T1);
  const before = fs.readFileSync(f, "utf8");
  assert.throws(
    () => store.record({ ...entry, workspaceId: "w10" }, T2),
    /already has an active worktree/,
  );
  assert.equal(fs.readFileSync(f, "utf8"), before);
});

test("ISSUE-218: 重用的 workspace id，別張卡的過期紀錄（目錄已不存在）被標記移除；目錄還在就拒絕", () => {
  const f = file();
  const store = new CardWorktreeStore(f);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-wt-dir-"));
  store.record({ ...entry, path: dir }, T1);
  // 目錄還在：另一張卡不能用同一個 workspace id。
  assert.throws(
    () => store.record({ ...entry, cardId: "REQ-20261103-two", branch: "card/REQ-20261103-two" }, T2),
    /already recorded/,
  );
  // 目錄不見了：過期紀錄標記為已移除，新的記得進去，歷史保留。
  fs.rmSync(dir, { recursive: true });
  store.record({ ...entry, cardId: "REQ-20261103-two", branch: "card/REQ-20261103-two", path: `${dir}-two` }, T2);
  const all = store.list();
  assert.equal(all.length, 2);
  assert.equal(all[0]?.removedAt, T2);
  assert.equal(all[1]?.removedAt, undefined);
  assert.deepEqual(store.activeWorkspaceIds(), ["w9"]);
  // 同一張卡自己的作用中紀錄永遠不會被當成過期。
  assert.throws(
    () => store.record({ ...entry, cardId: "REQ-20261103-two", branch: "card/REQ-20261103-two", path: `${dir}-three` }, T2),
    /already has an active worktree/,
  );
});

test("markRemoved ends the worktree, frees the card for a new one, and keeps the history", () => {
  const f = file();
  const store = new CardWorktreeStore(f);
  store.record(entry, T1);
  store.markRemoved(store.active("REQ-20261103-one")!, T2);
  assert.equal(store.active("REQ-20261103-one"), undefined);
  assert.deepEqual(store.activeWorkspaceIds(), []);
  assert.equal(store.list()[0].removedAt, T2);
  store.record({ ...entry, workspaceId: "w12" }, "2026-11-03T10:00:00Z");
  assert.deepEqual(
    new CardWorktreeStore(f)
      .list()
      .map((item) => [item.workspaceId, item.removedAt]),
    [
      ["w9", T2],
      ["w12", undefined],
    ],
  );
  assert.throws(
    () => store.markRemoved(store.latest(entry.cardId)!, T2),
    /unknown worktree snapshot/,
  );
});

test("invalid entries are refused and nothing is written", () => {
  const f = file();
  const store = new CardWorktreeStore(f);
  const bad: Array<[string, Partial<typeof entry>]> = [
    ["cardId", { cardId: "../x" }],
    ["workspaceId", { workspaceId: "w 9" }],
    ["sourceWorkspaceId", { sourceWorkspaceId: "" }],
    ["path", { path: "relative/path" }],
    ["repoPath", { repoPath: "/repo\n" }],
    ["branch", { branch: "a b" }],
  ];
  for (const [field, patch] of bad)
    assert.throws(
      () => store.record({ ...entry, ...patch }, T1),
      new RegExp(field),
      field,
    );
  assert.throws(() => store.record(entry, "yesterday"), /time/);
  assert.equal(fs.existsSync(f), false);
});

test("a corrupt or tampered file is refused instead of being treated as empty", () => {
  const good = { ...entry, createdAt: T1 };
  for (const content of [
    "not json",
    JSON.stringify({ version: 2, worktrees: [] }),
    JSON.stringify({ version: 1, worktrees: [{ ...good, path: "rel" }] }),
    JSON.stringify({ version: 1, worktrees: [{ ...good, createdAt: "x" }] }),
    JSON.stringify({ version: 1, worktrees: [good, good] }),
  ]) {
    const f = file();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
    assert.throws(
      () => new CardWorktreeStore(f),
      /card-worktrees/,
      content.slice(0, 60),
    );
  }
});

test("latest prefers the active worktree, else the most recent removed one, else nothing", () => {
  const store = new CardWorktreeStore(file());
  assert.equal(store.latest("REQ-20261103-one"), undefined);
  store.record(entry, T1);
  store.markRemoved(store.active("REQ-20261103-one")!, T2);
  assert.equal(store.latest("REQ-20261103-one")?.workspaceId, "w9");
  assert.equal(store.latest("REQ-20261103-one")?.removedAt, T2);
  store.record({ ...entry, workspaceId: "w12" }, "2026-11-03T10:00:00Z");
  assert.equal(store.latest("REQ-20261103-one")?.workspaceId, "w12");
  assert.equal(store.latest("REQ-20261103-one")?.removedAt, undefined);
});

test("ISSUE-221: bridge 開的 repo 主 workspace 標記：還有作用中的 worktree 就不交出，最後一個移除後交出一次，重載後仍保留標記", () => {
  const f = file();
  const store = new CardWorktreeStore(f);
  const repo = entry.repoPath;
  store.record(entry, T1);
  store.record({ ...entry, cardId: "REQ-20261103-two", workspaceId: "w10", branch: "card/REQ-20261103-two", path: `${entry.path}-two` }, T1);
  store.markRepoWorkspace(repo, "w8");
  assert.equal(store.releaseRepoWorkspace(repo), undefined, "還有作用中的 worktree");
  store.markRemoved(store.active(entry.cardId)!, T2);
  assert.equal(new CardWorktreeStore(f).releaseRepoWorkspace(repo), undefined, "還剩一個，重載後標記仍在但不交出");
  store.markRemoved(store.active("REQ-20261103-two")!, T2);
  const reloaded = new CardWorktreeStore(f);
  assert.equal(reloaded.releaseRepoWorkspace(repo), "w8");
  assert.equal(reloaded.releaseRepoWorkspace(repo), undefined, "只交出一次");
  assert.equal(new CardWorktreeStore(f).releaseRepoWorkspace(repo), undefined, "標記已清除並寫回檔案");
  // 沒標記過（使用者自己開的主 workspace）永遠不交出。
  assert.equal(new CardWorktreeStore(f).releaseRepoWorkspace("/Users/example/git_wk/other"), undefined);
});

test("ISSUE-237: 舊紀錄整理先列出，確認後只標記列過且目錄仍不存在的項目", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wt-stale-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "card-worktrees.json");
  const store = new CardWorktreeStore(file);
  const add = (name: string, workspaceId: string) => {
    const target = path.join(root, name);
    fs.mkdirSync(target);
    store.record(
      {
        cardId: `REQ-20261207-${name}`,
        workspaceId,
        sourceWorkspaceId: "w1",
        path: target,
        repoPath: root,
        branch: `card/${name}`,
      },
      "2026-12-07T00:00:00Z",
    );
    return target;
  };
  const gone = add("gone", "w2");
  const back = add("back", "w3");
  add("live", "w4");
  const later = add("later", "w5");
  const at = "2026-12-07T01:00:00Z";
  assert.throws(() => store.confirmStale("thread-a", at), /--stale/);
  fs.rmSync(gone, { recursive: true });
  fs.rmSync(back, { recursive: true });
  const before = fs.readFileSync(file, "utf8");
  assert.deepEqual(
    store.listStale("thread-a").stale.map((e) => e.cardId),
    ["REQ-20261207-gone", "REQ-20261207-back"],
  );
  assert.equal(fs.readFileSync(file, "utf8"), before);
  // 別的 thread 沒列過清單，不能確認。
  assert.throws(() => store.confirmStale("thread-b", at), /--stale/);
  fs.mkdirSync(back);
  fs.rmSync(later, { recursive: true });
  assert.deepEqual(
    store.confirmStale("thread-a", at).map((e) => e.cardId),
    ["REQ-20261207-gone"],
  );
  const reloaded = new CardWorktreeStore(file);
  assert.deepEqual(
    reloaded.list().map((e) => e.removedAt),
    [at, undefined, undefined, undefined],
  );
  assert.throws(() => store.confirmStale("thread-a", at), /--stale/);
});

test("ISSUE-237: 權限等 stat 錯誤不算目錄不存在", (t) => {
  t.mock.method(fs, "lstatSync", () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  });
  assert.throws(() => directoryMissing("/Users/example/x"), /denied/);
});

test("stale confirmation can retry after an index write fails", (t) => {
  const index = file();
  const store = new CardWorktreeStore(index);
  const missing = path.join(path.dirname(index), "missing");
  store.record({ ...entry, path: missing }, T1);
  store.listStale("thread-a");
  const rename = t.mock.method(fs, "renameSync", () => {
    throw new Error("index write failed");
  });

  assert.throws(() => store.confirmStale("thread-a", T2), /index write failed/);
  assert.equal(store.active(entry.cardId)?.path, missing);
  assert.equal(new CardWorktreeStore(index).active(entry.cardId)?.path, missing);

  rename.mock.restore();
  assert.deepEqual(store.confirmStale("thread-a", T2), [
    { cardId: entry.cardId, path: missing },
  ]);
  assert.equal(new CardWorktreeStore(index).latest(entry.cardId)?.removedAt, T2);
});

test("workspace identity requires the matching id and absolute checkout, preferring checkout_path", () => {
  const worktree = { workspaceId: "w9", path: "/example/checkout" };
  const match = (fields: Partial<WorkspaceRecord>) => isCardWorktreeWorkspace({ workspace_id: "w9", ...fields }, worktree);
  assert.equal(match({ worktree: { checkout_path: worktree.path }, cwd: "/example/other" }), true);
  assert.equal(match({ path: worktree.path }), true);
  assert.equal(match({ cwd: worktree.path, worktree: { checkout_path: "" } }), true);
  assert.equal(match({ cwd: worktree.path, worktree: { checkout_path: "/example/other" } }), false);
  assert.equal(match({}), false);
  assert.equal(match({ path: "" }), false);
  assert.equal(match({ path: path.relative(process.cwd(), worktree.path) }), false);
  assert.equal(match({ workspace_id: "w10", path: worktree.path }), false);
  assert.equal(isCardWorktreeWorkspace(undefined, worktree), false);
  assert.equal(isCardWorktreeWorkspace({ workspace_id: "w9", path: worktree.path }, {
    ...worktree, path: path.relative(process.cwd(), worktree.path),
  }), false);
});

test("workspace identity normalizes trailing slashes, parent segments and real symlinks", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-worktree-identity-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const checkout = path.join(dir, "checkout");
  const link = path.join(dir, "alias");
  fs.mkdirSync(checkout);
  fs.symlinkSync(checkout, link, "junction");

  const worktree = { workspaceId: "w9", path: checkout };
  for (const checkoutPath of [`${checkout}/`, `${checkout}/../checkout`, link]) {
    assert.equal(isCardWorktreeWorkspace({
      workspace_id: "w9",
      worktree: { checkout_path: checkoutPath },
    }, worktree), true);
  }
});

const restoreEntry = { ...entry, createdAt: T1 };
const restoreDefaults = {
  listEntries: () => [restoreEntry],
  authorize(allowed: string[], sourceId: string, workspaceId: string) {
    if (allowed.includes(sourceId) && !allowed.includes(workspaceId)) allowed.push(workspaceId);
  },
};

test("startup restoration authorizes only a matching checkout with an allowed source and tracks new ids", async () => {
  for (const [workspace, sourceAllowed, expected] of [
    [{ workspace_id: "w9", path: "/example/other" }, true, []],
    [{ workspace_id: "w9" }, true, []],
    [{ workspace_id: "w9", path: entry.path }, false, []],
    [{ workspace_id: "w9", path: entry.path }, true, ["w9"]],
  ] as const) {
    const allowed = [sourceAllowed ? entry.sourceWorkspaceId : "w1"];
    const before = [...allowed];
    const options = { ...restoreDefaults, allowed, listWorkspaces: async () => [workspace] };
    assert.deepEqual(await restoreCardWorktreeAuthorization(options), expected);
    assert.deepEqual(allowed, [...before, ...expected]);
    assert.deepEqual(await restoreCardWorktreeAuthorization(options), []);
  }
});

test("startup restoration logs once and authorizes nothing when the Herdr list throws or is malformed", async () => {
  for (const [listWorkspaces, reason] of [
    [async () => { throw new Error("Herdr unavailable"); }, "Herdr unavailable"],
    [async () => ({}) as unknown as WorkspaceRecord[], "expected an array of workspaces"],
  ] as const) {
    const logs: string[] = [];
    const allowed = [entry.sourceWorkspaceId];
    assert.deepEqual(await restoreCardWorktreeAuthorization({
      ...restoreDefaults, allowed, listWorkspaces, authorize: () => assert.fail("must not authorize"),
      logError: (message) => logs.push(message),
    }), []);
    assert.deepEqual(allowed, [entry.sourceWorkspaceId]);
    assert.deepEqual(logs, [`Card worktree authorization not restored (Herdr workspace list unavailable): ${reason}`]);
  }
});

test("startup restoration skips Herdr with an empty allowlist or no active worktrees", async () => {
  const listWorkspaces = async (): Promise<WorkspaceRecord[]> => assert.fail("must not list workspaces");
  const authorize = () => assert.fail("must not authorize");
  assert.deepEqual(await restoreCardWorktreeAuthorization({
    allowed: [], listEntries: () => assert.fail("must not read the index"), listWorkspaces, authorize,
  }), []);
  for (const entries of [[], [{ ...restoreEntry, removedAt: T2 }]]) {
    assert.deepEqual(await restoreCardWorktreeAuthorization({
      allowed: [entry.sourceWorkspaceId], listEntries: () => entries, listWorkspaces, authorize,
    }), []);
  }
});

test("startup restoration logs index errors without listing workspaces", async () => {
  const logs: string[] = [];
  assert.deepEqual(await restoreCardWorktreeAuthorization({
    ...restoreDefaults,
    allowed: [entry.sourceWorkspaceId],
    listEntries: () => { throw new Error("index unavailable"); },
    listWorkspaces: async () => assert.fail("must not list workspaces"),
    authorize: () => assert.fail("must not authorize"),
    logError: (message) => logs.push(message),
    formatError: () => "formatted index error",
  }), []);
  assert.deepEqual(logs, ["Card worktree index unavailable: formatted index error"]);
});

test("workspace identity uses checkout path and canonical local paths", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hdb-workspace-identity-"));
  try {
    const original = path.join(directory, "checkout");
    const alias = path.join(directory, "alias");
    fs.mkdirSync(original);
    fs.symlinkSync(original, alias);
    const workspace = { workspace_id: "w1", name: "review", path: directory, worktree: { checkout_path: alias } };
    assert.deepEqual(workspaceIdentityOf(workspace), { label: "review", path: alias });
    assert.ok(matchesWorkspaceIdentity(workspace, { workspaceId: "w1", path: original, label: "review" }));
    assert.equal(matchesWorkspaceIdentity(workspace, { workspaceId: "w1", path: directory }), false);
    assert.equal(matchesWorkspaceIdentity(workspace, { workspaceId: "w2" }), false);
    assert.ok(matchesWorkspaceIdentity(workspace, { workspaceId: "w1" }));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("remote workspace identity uses POSIX paths and a matching label", (t) => {
  t.mock.method(fs, "realpathSync", () => assert.fail("remote lookup must not use local realpath"));
  const expected = { workspaceId: "pod:w1", remote: true, machine: "pod", label: "review", path: "/checkout/review" };
  const workspace = { workspace_id: "pod:w1", label: "pod:review" };
  assert.ok(matchesWorkspaceIdentity({ ...workspace, cwd: "/checkout/old/../review/" }, expected));
  assert.ok(matchesWorkspaceIdentity(workspace, expected));
  assert.ok(matchesWorkspaceIdentity({ ...workspace, label: "review" }, expected));
  assert.equal(matchesWorkspaceIdentity({ ...workspace, label: "other" }, expected), false);
  assert.equal(matchesWorkspaceIdentity({ ...workspace, path: "/checkout/other" }, expected), false);
  assert.equal(matchesWorkspaceIdentity({ ...workspace, path: "checkout/review" }, expected), false);
});

test("terminal or pane evidence must match when workspace agents are listed", () => {
  const workspace: WorkspaceRecord = { workspace_id: "w1", agents: [{
    terminal_id: "term1", pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", agent_status: "idle",
  }] };
  const expected = { workspaceId: "w1", terminalIds: ["term2"], paneIds: ["w1:p1"] };
  assert.ok(matchesWorkspaceIdentity(workspace, expected));
  assert.equal(matchesWorkspaceIdentity({ ...workspace, agents: [] }, expected), false);
  assert.ok(matchesWorkspaceIdentity({ workspace_id: "w1" }, expected));
});
