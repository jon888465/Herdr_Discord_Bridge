import { agyReady } from "./helpers/agy-screen.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgyWorktreeTrust } from "../src/agy-worktree-trust.js";

function linkWorktree(repo: string, cwd: string, branch: string) {
  const gitdir = path.join(repo, ".git/worktrees", path.basename(cwd));
  fs.mkdirSync(gitdir, { recursive: true });
  for (const [file, text] of [[path.join(gitdir, "gitdir"), `${cwd}/.git`], [path.join(gitdir, "HEAD"), `ref: refs/heads/${branch}`], [path.join(cwd, ".git"), `gitdir: ${gitdir}`]]) fs.writeFileSync(file!, `${text}\n`);
  return gitdir;
}

function fixture() {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agy-trust-")),
  );
  const home = path.join(root, "home");
  const cwd = path.join(home, ".herdr/worktrees/repo/card-req-test");
  fs.mkdirSync(cwd, { recursive: true });
  linkWorktree(root, cwd, "card/test");
  const settings = path.join(root, "settings.json");
  assert.ok(!settings.startsWith(os.homedir() + path.sep));
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  fs.writeFileSync(
    path.join(state, "card-worktrees.json"),
    JSON.stringify({
      version: 1,
      worktrees: [
        {
          cardId: "REQ-20261107-test",
          workspaceId: "w1",
          sourceWorkspaceId: "w0",
          path: cwd,
          repoPath: root,
          branch: "card/test",
          createdAt: "2026-11-07T00:00:00Z",
        },
      ],
    }),
  );
  const original = {
    trustedWorkspaces: ["/user/original"],
    permissions: { a: "unchanged" },
    unknown: [1, "two"],
  };
  fs.writeFileSync(settings, JSON.stringify(original), { mode: 0o640 });
  const logs: string[] = [];
  const events: unknown[] = [];
  const options = {
    home,
    stateDirectory: state,
    settingsPath: settings,
    log: (s: string) => logs.push(s),
    event: (_id: string, e: unknown) => events.push(e),
  };
  const trust = new AgyWorktreeTrust(options);
  return {
    root,
    home,
    cwd,
    settings,
    state,
    original,
    logs,
    events,
    options,
    trust,
    read: () => JSON.parse(fs.readFileSync(settings, "utf8")),
  };
}

test("registered local agy path is added once; ownership survives restart and cleanup preserves user entries", () => {
  const f = fixture();
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.deepEqual(f.read(), {
    ...f.original,
    trustedWorkspaces: ["/user/original", f.cwd],
  });
  assert.equal(fs.statSync(f.settings).mode & 0o777, 0o640);
  const text = fs.readFileSync(f.settings, "utf8");
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.equal(fs.readFileSync(f.settings, "utf8"), text);
  new AgyWorktreeTrust(f.options).cleanup("REQ-20261107-test", f.cwd);
  assert.deepEqual(f.read(), f.original);
  assert.equal(f.logs.length, 3);
  assert.equal(f.events.length, 3);
});

test("preexisting user trust is never owned or removed; other kinds and unindexed paths never edit", () => {
  const f = fixture();
  const original = JSON.stringify({
    ...f.original,
    trustedWorkspaces: ["/user/original", f.cwd],
  });
  fs.writeFileSync(f.settings, original);
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  f.trust.cleanup("REQ-20261107-test", f.cwd);
  for (const kind of ["claude", "codex", "pi", "opencode"])
    f.trust.beforeLaunch(kind, "w1:p1", f.cwd);
  for (const cwd of [
    f.home,
    f.root,
    path.dirname(f.cwd),
    path.dirname(path.dirname(f.cwd)),
    path.join(f.root, "user"),
  ])
    f.trust.beforeLaunch("agy", "w1:p1", cwd);
  assert.equal(fs.readFileSync(f.settings, "utf8"), original);
  assert.ok(!fs.existsSync(path.join(f.state, "agy-worktree-trust.json")));
});

test("indexed parents, home, main repo and symlinks escaping the worktree root are rejected", () => {
  const f = fixture();
  const file = path.join(f.state, "card-worktrees.json");
  const index = JSON.parse(fs.readFileSync(file, "utf8"));
  const symlink = path.join(path.dirname(f.cwd), "card-req-escape");
  fs.symlinkSync(f.root, symlink);
  for (const cwd of [
    f.home,
    f.root,
    path.dirname(f.cwd),
    path.dirname(path.dirname(f.cwd)),
    symlink,
  ]) {
    index.worktrees[0].path = cwd;
    fs.writeFileSync(file, JSON.stringify(index));
    f.trust.beforeLaunch("agy", "w1:p1", cwd);
    assert.deepEqual(f.read(), f.original);
  }
});

test("missing, invalid JSON and malformed arrays are unchanged and clearly reported", () => {
  for (const text of [
    undefined,
    "{broken",
    '{"trustedWorkspaces":{}}',
    '{"trustedWorkspaces":[1]}',
    "{}",
  ]) {
    const f = fixture();
    if (text === undefined) fs.unlinkSync(f.settings);
    else fs.writeFileSync(f.settings, text);
    f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
    if (text === undefined) assert.equal(fs.existsSync(f.settings), false);
    else assert.equal(fs.readFileSync(f.settings, "utf8"), text);
    assert.match(f.logs[0], /add error.*settings.json/);
    assert.equal(f.events.length, 1);
  }
});

test("concurrent settings edit is reread and preserved before atomic replacement", () => {
  const f = fixture();
  let once = true;
  const trust = new AgyWorktreeTrust({
    ...f.options,
    beforeRecheck: () => {
      if (!once) return;
      once = false;
      fs.writeFileSync(
        f.settings,
        JSON.stringify({
          ...f.original,
          editorAdded: "keep",
          trustedWorkspaces: ["/user/original", "/editor"],
        }),
      );
    },
  });
  trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.deepEqual(f.read(), {
    ...f.original,
    editorAdded: "keep",
    trustedWorkspaces: ["/user/original", "/editor", f.cwd],
  });
  assert.deepEqual(
    fs.readdirSync(f.root).filter((s) => s.endsWith(".tmp")),
    [],
  );
});

test("cleanup failure only warns and retains ownership for retry", () => {
  const f = fixture();
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  fs.writeFileSync(f.settings, "broken");
  assert.doesNotThrow(() => f.trust.cleanup("REQ-20261107-test", f.cwd));
  assert.match(f.logs.at(-1)!, /remove error/);
  assert.equal(
    JSON.parse(
      fs.readFileSync(path.join(f.state, "agy-worktree-trust.json"), "utf8"),
    ).length,
    1,
  );
});

test("remote indexed agy warns without reading or touching local settings", () => {
  const f = fixture();
  fs.unlinkSync(f.settings);
  f.trust.beforeLaunch("agy", "agy-machine:w1:p1", f.cwd);
  assert.equal(fs.existsSync(f.settings), false);
  assert.match(f.logs[0], /remote agy trust needs manual handling/);
  assert.equal(f.events.length, 1);
});

test("text outside the array and escaped existing entries remain byte-for-byte unchanged", () => {
  const f = fixture();
  const original =
    '{ "unknown" : {"trustedWorkspaces": ["nested"]}, "trustedWorkspaces" : ["\\u002fuser\\/original"], "permissions" : { "z":true } }\n';
  fs.writeFileSync(f.settings, original);
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.equal(
    fs.readFileSync(f.settings, "utf8"),
    original.replace(
      '["\\u002fuser\\/original"]',
      '["\\u002fuser\\/original",' + JSON.stringify(f.cwd) + "]",
    ),
  );
  f.trust.cleanup("REQ-20261107-test", f.cwd);
  assert.equal(fs.readFileSync(f.settings, "utf8"), original);
});

import { startAgentInPane } from "../src/agent-start.js";
import { runAgentStart } from "../src/agent-launch.js";
import { cleanupCardWorktree } from "../src/card-worktree-flow.js";
import { gitWorktreePort } from "../src/worktree.js";
import { HerdrClient, HerdrError } from "../src/herdr.js";
import type { AgentRecord } from "../src/types.js";

function agent(cwd: string): AgentRecord {
  return {
    pane_id: "w1:p2",
    terminal_id: "t2",
    workspace_id: "w1",
    tab_id: "w1:t1",
    agent: "agy",
    agent_status: "idle",
    cwd,
  };
}

test("fake launch port sees trust before starting; malformed settings never prevent launch", async () => {
  for (const malformed of [false, true]) {
    const f = fixture();
    if (malformed) fs.writeFileSync(f.settings, "broken");
    let launched = false;
    const port = {
      prepareWorkspaceTrust: (kind: string, pane: string, cwd?: string) =>
        f.trust.beforeLaunch(kind, pane, cwd),
      async request(method: string) {
        assert.equal(method, "agent.start");
        if (!malformed) assert.ok(f.read().trustedWorkspaces.includes(f.cwd));
        launched = true;
        return {};
      },
      async listAgentsWithWorkspaceNames() {
        return [agent(f.cwd)];
      },
    };
    await startAgentInPane(port, {
      paneId: "w1:p2",
      kind: "agy",
      name: "test",
      cwd: f.cwd,
    });
    assert.equal(launched, true);
  }
});

test("agent start --cwd cannot authorize even an indexed worktree", async () => {
  const f = fixture();
  const port = {
    prepareWorkspaceTrust: () =>
      assert.fail("agent start must not request preauthorization"),
    async request(method: string) {
      if (method === "agent.read") return { read: { text: agyReady } };
      if (method === "pane.layout")
        return {
          layout: {
            panes: [{ pane_id: "w1:p1", rect: { width: 200, height: 60 } }],
          },
        };
      if (method === "pane.split")
        return {
          pane: { pane_id: "w1:p2", workspace_id: "w1", terminal_id: "t2" },
        };
      if (method === "pane.get") return { pane: { terminal_id: "t2" } };
      return {};
    },
    async listAgentsWithWorkspaceNames() {
      return [agent(f.cwd)];
    },
  };
  await runAgentStart(
    {
      port,
      selected: { ...agent(f.cwd), pane_id: "w1:p1" },
      machineIds: [],
      allowedWorkspaceIds: [],
      workspacePath: f.cwd,
    },
    { spec: "agy", cwd: f.cwd },
  );
  assert.deepEqual(f.read(), f.original);
});

test("agent start trusts a configured directory only; indexed worktrees and other cwd stay untrusted", async () => {
  const f = fixture();
  const dir = path.join(f.home, "git_wk");
  fs.mkdirSync(dir, { recursive: true });
  const trust = new AgyWorktreeTrust({ ...f.options, trustedDirectories: [dir] });
  const port = {
    prepareWorkspaceTrust: () =>
      assert.fail("agent start must not request card worktree preauthorization"),
    prepareConfiguredDirectoryTrust: (kind: string, pane: string, cwd?: string) =>
      trust.beforeLaunchConfigured(kind, pane, cwd),
    async request(method: string) {
      if (method === "agent.read") return { read: { text: agyReady } };
      if (method === "pane.layout")
        return {
          layout: {
            panes: [{ pane_id: "w1:p1", rect: { width: 200, height: 60 } }],
          },
        };
      if (method === "pane.split")
        return {
          pane: { pane_id: "w1:p2", workspace_id: "w1", terminal_id: "t2" },
        };
      if (method === "pane.get") return { pane: { terminal_id: "t2" } };
      return {};
    },
    async listAgentsWithWorkspaceNames() {
      return [agent(dir)];
    },
  };
  const run = (cwd: string) =>
    runAgentStart(
      {
        port,
        selected: { ...agent(cwd), pane_id: "w1:p1" },
        machineIds: [],
        allowedWorkspaceIds: [],
        workspacePath: cwd,
      },
      { spec: "agy", cwd },
    );
  await run(f.cwd);
  assert.deepEqual(f.read(), f.original);
  await run(dir);
  assert.deepEqual(f.read().trustedWorkspaces, ["/user/original", dir]);
});

test("card cleanup removes owned trust only after successful worktree removal", async () => {
  const f = fixture();
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  const entry = JSON.parse(
    fs.readFileSync(path.join(f.state, "card-worktrees.json"), "utf8"),
  ).worktrees[0];
  const result = await cleanupCardWorktree(
    {
      port: {
        async request<T>(method: string) {
          if (method === "workspace.list")
            return {
              workspaces: [
                { workspace_id: entry.workspaceId, worktree: { checkout_path: entry.path } },
              ],
            } as T;
          return { type: "worktree_removed", forced: false } as T;
        },
        cleanupWorkspaceTrust: (id, cwd) => f.trust.cleanup(id, cwd),
      },
      worktrees: { active: () => entry, markRemoved: () => {} },
      git: { ...gitWorktreePort, isDirty: async () => false },
      deauthorize: () => {},
      now: () => "2026-11-07T00:00:00Z",
    },
    "REQ-20261107-test",
  );
  assert.equal(result.removed, true);
  assert.deepEqual(f.read(), f.original);
});

test("Herdr profile launches preauthorize through injected manager before agent.start", async () => {
  const f = fixture();
  const lead = { ...agent(f.cwd), pane_id: "w1:p1" };
  class FakeHerdr extends HerdrClient {
    override async listAgents() {
      return [lead, agent(f.cwd)];
    }
    override async listAgentsWithWorkspaceNames() {
      return [lead, agent(f.cwd)];
    }
    override async request<T>(method: string): Promise<T> {
      if (method === "pane.layout")
        return {
          layout: {
            panes: [{ pane_id: "w1:p1", rect: { width: 200, height: 60 } }],
          },
        } as T;
      if (method === "pane.split")
        return {
          pane: { pane_id: "w1:p2", workspace_id: "w1", terminal_id: "t2" },
        } as T;
      if (method === "pane.get") return { pane: { terminal_id: "t2" } } as T;
      if (method === "agent.start")
        assert.ok(f.read().trustedWorkspaces.includes(f.cwd));
      return {} as T;
    }
  }
  const client = new FakeHerdr("unused", 1, 1, f.trust);
  await client.startProfile(lead, { id: "agy", kind: "agy" }, "test", () => {});
  assert.ok(f.read().trustedWorkspaces.includes(f.cwd));
});

test("trust implementation has no terminal key or input path and emits no stdout", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "src/agy-worktree-trust.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /send.?keys|send_input|sendKeys|console\.log|process\.stdout|pane\.request/,
  );
  const f = fixture();
  const write = process.stdout.write;
  let writes = 0;
  process.stdout.write = (() => {
    writes++;
    return true;
  }) as typeof write;
  try {
    f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
    f.trust.cleanup("REQ-20261107-test", f.cwd);
  } finally {
    process.stdout.write = write;
  }
  assert.equal(writes, 0);
});

test("remote agy outside local index still reports manual handling without settings access", () => {
  const f = fixture();
  f.trust.beforeLaunch("agy", "agy-machine:w1:p2", "/remote/project");
  assert.match(f.logs[0] ?? "", /remote agy trust needs manual handling/);
  assert.deepEqual(f.read(), f.original);
});

// review：已登記的路徑本身必須是正規路徑；登記的是 symlink（即使目標也在 worktree 根目錄底下）就不信任，
// 否則已登記的 card-req-A 被換成指向未登記 card-req-B 的 symlink，就會信任到不是 bridge 建立的目錄。
test("a registered path that is a symlink is never trusted, even when its target is another card directory", () => {
  const f = fixture();
  const other = path.join(path.dirname(f.cwd), "card-req-other");
  fs.mkdirSync(other);
  const alias = path.join(path.dirname(f.cwd), "card-req-alias");
  fs.symlinkSync(other, alias);
  const indexPath = path.join(f.state, "card-worktrees.json");
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  index.worktrees[0].path = alias;
  fs.writeFileSync(indexPath, JSON.stringify(index));
  f.trust.beforeLaunch("agy", "w1:p1", alias);
  assert.deepEqual(f.read(), f.original);
  assert.ok(!fs.existsSync(path.join(f.state, "agy-worktree-trust.json")));
  // 原本登記的目錄被換成 symlink 的情況也一樣。
  index.worktrees[0].path = f.cwd;
  fs.writeFileSync(indexPath, JSON.stringify(index));
  fs.rmSync(f.cwd, { recursive: true });
  fs.symlinkSync(other, f.cwd);
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.deepEqual(f.read(), f.original);
});

// 使用者真實的設定是多行縮排的 JSON：加入只多一行，cleanup 後逐位元組還原。
test("a pretty-printed settings file gets exactly one added line and is restored byte-for-byte after cleanup", () => {
  const f = fixture();
  const pretty =
    JSON.stringify(
      { ...f.original, trustedWorkspaces: ["/user/a", "/user/b"] },
      null,
      2,
    ) + "\n";
  fs.writeFileSync(f.settings, pretty, { mode: 0o640 });
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.equal(
    fs.readFileSync(f.settings, "utf8"),
    pretty.replace(
      '"/user/b"\n  ]',
      `"/user/b",\n    ${JSON.stringify(f.cwd)}\n  ]`,
    ),
  );
  new AgyWorktreeTrust(f.options).cleanup("REQ-20261107-test", f.cwd);
  assert.equal(fs.readFileSync(f.settings, "utf8"), pretty);
});

// symlink 的設定檔不能被 rename 換成一般檔案。
test("a settings.json that is a symlink is left alone and reported", () => {
  const f = fixture();
  const real = path.join(f.root, "real-settings.json");
  fs.renameSync(f.settings, real);
  fs.symlinkSync(real, f.settings);
  const before = fs.readFileSync(real, "utf8");
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.ok(fs.lstatSync(f.settings).isSymbolicLink());
  assert.equal(fs.readFileSync(real, "utf8"), before);
  assert.ok(f.logs.some((line) => /symlink/.test(line)));
});

// review：symlink 檢查要在每次重試與最後 rename 之前都做；設定檔被換成 symlink（即使指向同一個檔案）不能被覆蓋成一般檔案。
test("settings.json swapped for a symlink to itself while editing is detected and never replaced", () => {
  const f = fixture();
  const real = path.join(f.root, "elsewhere.json");
  let swapped = false;
  const trust = new AgyWorktreeTrust({
    ...f.options,
    beforeRecheck: () => {
      if (swapped) return;
      swapped = true;
      fs.renameSync(f.settings, real);
      fs.symlinkSync(real, f.settings);
    },
  });
  trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.ok(fs.lstatSync(f.settings).isSymbolicLink());
  assert.deepEqual(JSON.parse(fs.readFileSync(real, "utf8")), f.original);
  assert.ok(f.logs.some((line) => /symlink/.test(line)));
});

// review：agy 可能同時寫設定檔，rename 之間無法互斥；每次修改前把驗證過的原內容備份到 state 目錄，使用者能還原。
test("each edit keeps a private backup of the verified original in the state directory, newest five only", () => {
  const f = fixture();
  const backups = path.join(f.state, "agy-settings-backups");
  const before = fs.readFileSync(f.settings, "utf8");
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  const first = fs.readdirSync(backups);
  assert.equal(first.length, 1);
  assert.equal(fs.readFileSync(path.join(backups, first[0]), "utf8"), before);
  assert.equal(fs.statSync(path.join(backups, first[0])).mode & 0o777, 0o600);
  for (let n = 0; n < 8; n++) {
    new AgyWorktreeTrust(f.options).cleanup("REQ-20261107-test", f.cwd);
    f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  }
  assert.equal(fs.readdirSync(backups).length, 5);
});

// review：備份要在最後核對「之前」完成，核對通過後立刻 rename，中間不能再有額外的檔案操作。
test("the backup is written before the final recheck, so nothing else runs between the recheck and the rename", () => {
  const f = fixture();
  const backups = path.join(f.state, "agy-settings-backups");
  let seen = -1;
  const trust = new AgyWorktreeTrust({
    ...f.options,
    beforeRecheck: () => {
      seen = fs.existsSync(backups) ? fs.readdirSync(backups).length : 0;
    },
  });
  trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.equal(seen, 1);
});

// review：cleanup 時設定檔暫時壞掉會殘留信任；worktree 已被標成移除，沒有別的重試入口，所以 bridge 啟動時 sweep。
test("trust left behind by a failed cleanup is removed by sweep once the worktree is gone and settings are valid again", () => {
  const f = fixture();
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  const good = fs.readFileSync(f.settings, "utf8");
  fs.writeFileSync(f.settings, "{ not json");
  fs.rmSync(f.cwd, { recursive: true });
  f.trust.cleanup("REQ-20261107-test", f.cwd);
  const ownership = path.join(f.state, "agy-worktree-trust.json");
  assert.equal(JSON.parse(fs.readFileSync(ownership, "utf8")).length, 1);
  fs.writeFileSync(f.settings, good);
  new AgyWorktreeTrust(f.options).sweep();
  assert.deepEqual(f.read(), f.original);
  assert.deepEqual(JSON.parse(fs.readFileSync(ownership, "utf8")), []);
});

test("sweep leaves trust alone while its worktree still exists", () => {
  const f = fixture();
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  const text = fs.readFileSync(f.settings, "utf8");
  new AgyWorktreeTrust(f.options).sweep();
  assert.equal(fs.readFileSync(f.settings, "utf8"), text);
});

test("configured directory is added only for an exact canonical local cwd, never owned or removed", () => {
  const f = fixture();
  const dir = path.join(f.home, "git_wk");
  fs.mkdirSync(path.join(dir, "child"), { recursive: true });
  const link = path.join(f.home, "link_wk");
  fs.symlinkSync(dir, link);
  const missing = path.join(f.home, "missing");
  const trust = new AgyWorktreeTrust({
    ...f.options,
    trustedDirectories: [dir, link, f.home, "relative/dir", missing],
  });
  // 其他種類、遠端 pane、子目錄、上層、symlink、家目錄、相對路徑、不存在的目錄都不動設定。
  trust.beforeLaunch("claude", "w1:p1", dir);
  trust.beforeLaunch("agy", "m:w1:p1", dir);
  for (const cwd of [path.join(dir, "child"), f.home, link, "relative/dir", missing])
    trust.beforeLaunch("agy", "w1:p1", cwd);
  assert.deepEqual(f.read(), f.original);
  // 正好是明列的目錄：補進清單，只多一筆；再啟動不重複；cleanup 不會移除它（沒有所有權紀錄）。
  trust.beforeLaunch("agy", "w1:p1", dir);
  assert.deepEqual(f.read().trustedWorkspaces, ["/user/original", dir]);
  const text = fs.readFileSync(f.settings, "utf8");
  trust.beforeLaunch("agy", "w1:p1", dir);
  assert.equal(fs.readFileSync(f.settings, "utf8"), text);
  trust.cleanup("REQ-20261107-test", dir);
  trust.sweep();
  assert.deepEqual(f.read().trustedWorkspaces, ["/user/original", dir]);
  assert.equal(fs.existsSync(path.join(f.state, "agy-worktree-trust.json")), false);
});

test("configured directory does not weaken card worktree trust or trust an unlisted path", () => {
  const f = fixture();
  const dir = path.join(f.home, "git_wk");
  fs.mkdirSync(dir, { recursive: true });
  const trust = new AgyWorktreeTrust({ ...f.options, trustedDirectories: [dir] });
  trust.beforeLaunch("agy", "w1:p1", f.cwd);
  assert.deepEqual(f.read().trustedWorkspaces, ["/user/original", f.cwd]);
  trust.beforeLaunch("agy", "w1:p1", path.join(f.home, "other"));
  assert.deepEqual(f.read().trustedWorkspaces, ["/user/original", f.cwd]);
  trust.cleanup("REQ-20261107-test", f.cwd);
  assert.deepEqual(f.read(), f.original);
});

import { checkLocalTrustScope, editTrustedWorkspaces } from "../src/agy-worktree-trust.js";

test("checkLocalTrustScope accepts only the indexed canonical card directory", () => {
  const good = "/h/.herdr/worktrees/repo/card-req-a";
  const check = (cwd: string, o: { link?: string; removedAt?: string; file?: boolean } = {}) =>
    checkLocalTrustScope({ cwd, entries: [{ cardId: "REQ-20261111-a", workspaceId: "w1", sourceWorkspaceId: "w0", path: cwd, repoPath: "/r", branch: "b", createdAt: "", ...(o.removedAt ? { removedAt: o.removedAt } : {}) }], home: "/h", realpath: (p) => (p === o.link ? "/elsewhere" : p), isDirectory: () => !o.file });
  assert.deepEqual(check(good), { ok: true, target: good, cardId: "REQ-20261111-a" });
  for (const [cwd, reason, o] of [
    [`${good}\nx`, "control"], [`${good}\u007f`, "control"], [`${good}\u0080`, "control"], [`${good}\u0085`, "control"], [`${good}\u009f`, "control"],
    ["/h/.herdr/worktrees/repo/card-req-b/../card-req-a", "dotdot"], ["/h/.herdr/worktrees/repo/./card-req-a", "dotdot"], ["rel/card-req-a", "dotdot"],
    [good, "not_indexed", { removedAt: "x" }],
    ["/", "outside_root"], ["/h", "outside_root"], ["/h/.herdr/worktrees", "outside_root"], ["/h/.herdr/worktrees/repo", "outside_root"],
    ["/tmp/repo/card-req-a", "outside_root"], [`${good}/sub`, "outside_root"], ["/h/.herdr/worktrees/repo/feature-a", "outside_root"],
    [good, "symlink", { link: good }], [good, "root_not_canonical", { link: "/h/.herdr/worktrees" }], [good, "not_directory", { file: true }],
  ] as const)
    assert.deepEqual(check(cwd, o), { ok: false, reason }, cwd);
});

test("an indexed path with .. is never trusted", () => {
  const f = fixture();
  fs.mkdirSync(path.join(path.dirname(f.cwd), "card-req-other"));
  const indexPath = path.join(f.state, "card-worktrees.json");
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  index.worktrees[0].path = `${path.dirname(f.cwd)}/card-req-other/../card-req-test`;
  fs.writeFileSync(indexPath, JSON.stringify(index));
  f.trust.beforeLaunch("agy", "w1:p1", index.worktrees[0].path);
  assert.deepEqual(f.read(), f.original);
  assert.ok(!fs.existsSync(path.join(f.state, "agy-worktree-trust.json")));
});

test("editTrustedWorkspaces add/remove restores byte-for-byte", () => {
  for (const original of ['{"a":1,"trustedWorkspaces":[],"b":[2]}', '{\n  "trustedWorkspaces": [\n    "/x",\n    "/y"\n  ],\n  "z": "\\"]"\n}\n']) {
    const added = editTrustedWorkspaces(original, "/w/dir", true)!;
    assert.equal(JSON.parse(added).trustedWorkspaces.at(-1), "/w/dir");
    assert.deepEqual([editTrustedWorkspaces(added, "/w/dir", true), editTrustedWorkspaces(added, "/w/dir", false), editTrustedWorkspaces(original, "/w/dir", false)], [null, original, null]);
  }
  for (const bad of ["{", "{}", '{"trustedWorkspaces":[1]}']) assert.throws(() => editTrustedWorkspaces(bad, "/w", true));
});

test("removal failure keeps trust and ownership", async () => {
  const f = fixture();
  f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
  const entry = JSON.parse(fs.readFileSync(path.join(f.state, "card-worktrees.json"), "utf8")).worktrees[0];
  const port = { request: async (method: string) => { if (method === "workspace.list") return { workspaces: [{ workspace_id: entry.workspaceId, worktree: { checkout_path: entry.path } }] }; throw new HerdrError("worktree.remove", "dirty_worktree_requires_force", "dirty"); }, cleanupWorkspaceTrust: (id: string, cwd: string) => f.trust.cleanup(id, cwd) };
  const deps = { port, git: { ...gitWorktreePort, isDirty: async () => false }, worktrees: { active: () => entry, markRemoved: () => {} }, deauthorize: () => {}, now: () => "" };
  assert.equal((await cleanupCardWorktree(deps as never, "REQ-20261107-test")).removed, false);
  assert.deepEqual(f.read().trustedWorkspaces, ["/user/original", f.cwd]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.state, "agy-worktree-trust.json"), "utf8")).length, 1);
});

test("F1: a replaced or misdirected worktree is refused", () => {
  type F = ReturnType<typeof fixture>;
  const wt = (f: F, file: string) => path.join(f.root, ".git/worktrees/card-req-test", file);
  const dotGit = (f: F) => path.join(f.cwd, ".git");
  const cases: Array<[string, (f: F) => void]> = [
    ["plain directory", (f) => fs.rmSync(dotGit(f))],
    [".git is a directory", (f) => { fs.rmSync(dotGit(f)); fs.mkdirSync(dotGit(f)); }],
    [".git is a symlink", (f) => { fs.rmSync(dotGit(f)); fs.symlinkSync(wt(f, ""), dotGit(f)); }],
    ["gitdir missing", (f) => fs.writeFileSync(dotGit(f), `gitdir: ${f.root}/.git/worktrees/missing\n`)],
    ["gitdir in another repo", (f) => { fs.mkdirSync(path.join(f.root, "other")); fs.writeFileSync(dotGit(f), `gitdir: ${linkWorktree(path.join(f.root, "other"), f.cwd, "card/test")}\n`); }],
    ["back pointer elsewhere", (f) => fs.writeFileSync(wt(f, "gitdir"), `${f.root}/elsewhere/.git\n`)],
    ["branch mismatch", (f) => fs.writeFileSync(wt(f, "HEAD"), "ref: refs/heads/card/other\n")],
    ["detached HEAD", (f) => fs.writeFileSync(wt(f, "HEAD"), `${"a".repeat(40)}\n`)],
  ];
  for (const [name, tamper] of cases) {
    const f = fixture();
    tamper(f);
    f.trust.beforeLaunch("agy", "w1:p1", f.cwd);
    assert.deepEqual(f.read(), f.original, name);
    assert.ok(!fs.existsSync(path.join(f.state, "agy-worktree-trust.json")), name);
  }
});
