import test from "node:test";
import assert from "node:assert/strict";
import { HerdrError } from "../src/herdr.js";
import {
  WorktreePartialError,
  agentNameForCard,
  cleanupCardWorktree,
  prepareCardWorktree,
  type CleanupDeps,
  type PrepareDeps,
} from "../src/card-worktree-flow.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CardWorktreeStore, type CardWorktree } from "../src/card-worktrees.js";
import type { AgentRecord } from "../src/types.js";

const CARD = "REQ-20261103-one";
const lead: AgentRecord = {
  pane_id: "w3:p1",
  terminal_id: "t-lead",
  workspace_id: "w3",
  tab_id: "w3:t1",
  agent: "claude",
  agent_status: "idle",
  foreground_cwd: "/Users/example/git_wk/repo/src",
};
const started: AgentRecord = {
  ...lead,
  pane_id: "w9:p1",
  terminal_id: "t-new",
  workspace_id: "w9",
  tab_id: "w9:t1",
};
const created = {
  type: "worktree_created",
  workspace: { workspace_id: "w9" },
  worktree: {
    path: "/Users/example/.herdr/worktrees/repo/card-req-20261103-one",
    branch: `card/${CARD}`,
  },
  root_pane: { pane_id: "w9:p1" },
  tab: { tab_id: "w9:t1" },
};

function setup(overrides: Partial<PrepareDeps> = {}) {
  const log: string[] = [];
  const requests: Array<{ method: string; params: unknown }> = [];
  const recorded: Array<Omit<CardWorktree, "createdAt" | "removedAt">> = [];
  const deps: PrepareDeps = {
    port: {
      async request<T>(method: string, params?: Record<string, unknown>) {
        requests.push({ method, params });
        log.push(method);
        if (method === "ping") return { version: "0.9.1" } as T;
        if (method === "worktree.create") return created as T;
        throw new Error(`unexpected ${method}`);
      },
    },
    lead,
    sourceWorkspaceId: "w3",
    repoRoot: async (dir) => {
      log.push(`repoRoot:${dir}`);
      return "/Users/example/git_wk/repo";
    },
    headSha: async () => "0123456789abcdef0123456789abcdef01234567",
    startAgent: async (input) => {
      log.push(`startAgent:${input.kind}@${input.paneId}`);
      return started;
    },
    worktrees: {
      active: () => undefined,
      record: (entry) => {
        log.push("record");
        recorded.push(entry);
      },
    },
    authorize: (id) => log.push(`authorize:${id}`),
    switchRoute: (id, agent) => log.push(`switch:${id}:${agent.pane_id}`),
    now: () => "2026-11-03T08:00:00Z",
    ...overrides,
  };
  return { deps, log, requests, recorded };
}

test("prepare creates the worktree, records it, starts the same kind of Agent, authorizes and switches the route — in that order", async () => {
  const { deps, log, requests, recorded } = setup();
  const result = await prepareCardWorktree(deps, CARD);
  assert.deepEqual(log, [
    "repoRoot:/Users/example/git_wk/repo/src",
    "ping",
    "workspace.list",
    "worktree.create",
    "record",
    "authorize:w9",
    "startAgent:claude@w9:p1",
    "switch:w9:w9:p1",
  ]);
  assert.deepEqual(requests.find((request) => request.method === "worktree.create"), {
    method: "worktree.create",
    params: {
      cwd: "/Users/example/git_wk/repo",
      branch: `card/${CARD}`,
      focus: false,
    },
  });
  assert.deepEqual(recorded, [
    {
      cardId: CARD,
      workspaceId: "w9",
      sourceWorkspaceId: "w3",
      path: created.worktree.path,
      repoPath: "/Users/example/git_wk/repo",
      branch: `card/${CARD}`,
    },
  ]);
  assert.deepEqual(result, {
    workspaceId: "w9",
    path: created.worktree.path,
    branch: `card/${CARD}`,
    repoPath: "/Users/example/git_wk/repo",
    baseSha: "0123456789abcdef0123456789abcdef01234567",
    agent: started,
    agentReady: true,
  });
});

test("a missing base sha does not stop the preparation", async () => {
  const { deps } = setup({ headSha: async () => undefined });
  const result = await prepareCardWorktree(deps, CARD);
  assert.equal(result.baseSha, undefined);
});

test("preparation is refused before anything is created when it cannot work", async () => {
  const cases: Array<[string, Partial<PrepareDeps>, RegExp]> = [
    [
      "card already has a worktree",
      { worktrees: { active: () => ({}) as CardWorktree, record: () => {} } },
      /已有.*worktree/,
    ],
    [
      "Agent has no working directory",
      { lead: { ...lead, foreground_cwd: undefined, cwd: undefined } },
      /工作目錄/,
    ],
    ["Agent has no kind", { lead: { ...lead, agent: undefined } }, /種類/],
    ["not inside a git repository", { repoRoot: async () => undefined }, /git/],
    [
      "Herdr too old",
      {
        port: {
          async request<T>() {
            return { version: "0.8.0" } as T;
          },
        },
      },
      /0\.9\.1/,
    ],
  ];
  for (const [name, patch, message] of cases) {
    const { deps, log } = setup(patch);
    await assert.rejects(prepareCardWorktree(deps, CARD), message, name);
    assert.equal(log.includes("worktree.create"), false, name);
    assert.equal(log.includes("record"), false, name);
  }
});

test("a failed worktree creation records nothing", async () => {
  const { deps, log } = setup({
    port: {
      async request<T>(method: string) {
        if (method === "ping") return { version: "0.9.1" } as T;
        throw new HerdrError(
          "worktree.create",
          "worktree_create_failed",
          "fatal: already exists",
        );
      },
    },
  });
  await assert.rejects(prepareCardWorktree(deps, CARD), /already exists/);
  assert.equal(log.includes("record"), false);
  assert.equal(
    log.some((entry) => entry.startsWith("authorize")),
    false,
  );
});

test("if the Agent cannot start the worktree stays recorded and authorized, the route is not switched, and the error says where it is", async () => {
  const { deps, log } = setup({
    startAgent: async () => {
      throw new Error("agent did not become ready");
    },
  });
  await assert.rejects(
    prepareCardWorktree(deps, CARD),
    (error: unknown) =>
      error instanceof WorktreePartialError &&
      error.workspaceId === "w9" &&
      error.path === created.worktree.path &&
      /did not become ready/.test(error.message),
  );
  assert.ok(log.includes("record"));
  assert.ok(log.includes("authorize:w9"));
  assert.equal(
    log.some((entry) => entry.startsWith("switch")),
    false,
  );
});

test("if recording the index fails the worktree is reported instead of being lost", async () => {
  const { deps, log } = setup({
    worktrees: {
      active: () => undefined,
      record: () => {
        throw new Error("disk full");
      },
    },
  });
  await assert.rejects(
    prepareCardWorktree(deps, CARD),
    (error: unknown) =>
      error instanceof WorktreePartialError &&
      error.workspaceId === "w9" &&
      /disk full/.test(error.message),
  );
  assert.equal(
    log.some((entry) => entry.startsWith("startAgent")),
    false,
  );
});

const ownWorkspace = {
  workspace_id: "w9",
  worktree: { checkout_path: created.worktree.path, is_linked_worktree: true },
};
const unused = async (): Promise<never> => {
  throw new Error("git was not expected");
};
/** 目錄存在且乾淨、走 Herdr 路徑時，git 只做唯讀檢查。 */
const presentGit: CleanupDeps["git"] = {
  directoryMissing: () => false,
  isRegistered: unused,
  isDirty: async () => false,
  remove: unused,
  prune: unused,
};

function cleanupSetup(
  reply: (method: string) => unknown,
  active: CardWorktree | null = {
    cardId: CARD,
    workspaceId: "w9",
    sourceWorkspaceId: "w3",
    path: created.worktree.path,
    repoPath: "/Users/example/git_wk/repo",
    branch: `card/${CARD}`,
    createdAt: "2026-11-03T08:00:00Z",
  },
) {
  const log: string[] = [];
  const deps: CleanupDeps = {
    port: {
      async request<T>(method: string, params?: Record<string, unknown>) {
        if (method === "workspace.list")
          return { workspaces: [ownWorkspace] } as T;
        if (method === "worktree.list") return { worktrees: [] } as T;
        log.push(`${method}:${JSON.stringify(params)}`);
        return (await reply(method)) as T;
      },
    },
    git: presentGit,
    worktrees: {
      active: () => active ?? undefined,
      markRemoved: (entry) => log.push(`markRemoved:${entry.cardId}`),
    },
    deauthorize: (id) => log.push(`deauthorize:${id}`),
    now: () => "2026-11-03T09:00:00Z",
  };
  return { deps, log };
}

test("cleanup removes a clean worktree, marks it removed and withdraws the authorization", async () => {
  const { deps, log } = cleanupSetup(() => ({
    type: "worktree_removed",
    forced: false,
  }));
  const result = await cleanupCardWorktree(deps, CARD);
  assert.deepEqual(result, {
    removed: true,
    workspaceId: "w9",
    path: created.worktree.path,
    branch: `card/${CARD}`,
    repoPath: "/Users/example/git_wk/repo",
  });
  assert.deepEqual(log, [
    'worktree.remove:{"workspace_id":"w9"}',
    `markRemoved:${CARD}`,
    "deauthorize:w9",
  ]);
});

test("cleanup keeps a worktree with uncommitted changes and changes nothing else", async () => {
  const { deps, log } = cleanupSetup(() => {
    throw new HerdrError(
      "worktree.remove",
      "dirty_worktree_requires_force",
      "dirty",
    );
  });
  const result = await cleanupCardWorktree(deps, CARD);
  assert.deepEqual(result, {
    removed: false,
    reason: "dirty_worktree",
    workspaceId: "w9",
    path: created.worktree.path,
    branch: `card/${CARD}`,
    repoPath: "/Users/example/git_wk/repo",
  });
  assert.deepEqual(log, ['worktree.remove:{"workspace_id":"w9"}']);
});

test("cleanup refuses a card without a worktree and passes other errors through untouched", async () => {
  const none = cleanupSetup(() => ({}), null);
  await assert.rejects(cleanupCardWorktree(none.deps, CARD), /沒有.*worktree/);
  assert.deepEqual(none.log, []);

  const broken = cleanupSetup(() => {
    throw new HerdrError("worktree.remove", "workspace_not_found", "gone");
  });
  await assert.rejects(
    cleanupCardWorktree(broken.deps, CARD),
    /workspace_not_found/,
  );
  assert.equal(
    broken.log.some((entry) => entry.startsWith("markRemoved")),
    false,
  );
});

test("a started Agent that is blocked is reported as not ready, but the route still moves to the new workspace", async () => {
  const { deps, log } = setup({
    startAgent: async () => ({ ...started, agent_status: "blocked" }),
  });
  const result = await prepareCardWorktree(deps, CARD);
  assert.equal(result.agentReady, false);
  assert.equal(result.agent.agent_status, "blocked");
  assert.ok(log.includes("switch:w9:w9:p1"));
  assert.ok(log.includes("record"));
});

// Herdr 的 agent.start 只接受 1–32 字元、小寫字母開頭、只含小寫字母、數字、`-`、`_`（ISSUE-072）。
const HERDR_AGENT_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

test("a short card id keeps the readable name card-<id> unchanged (ISSUE-072)", () => {
  assert.equal(agentNameForCard("REQ-20261103-one"), "card-req-20261103-one");
  assert.equal(
    agentNameForCard("REQ-20261103-agy-cancel"),
    "card-req-20261103-agy-cancel",
  );
});

test("a name that is exactly 32 characters is not shortened (ISSUE-072)", () => {
  const id = "REQ-20261103-abcdefghijklmn"; // card-req-20261103-abcdefghijklmn = 32
  const name = agentNameForCard(id);
  assert.equal(name.length, 32);
  assert.equal(name, `card-${id.toLowerCase()}`);
});

test("a long card id is shortened to 32 characters with a 4-character hash and stays valid for Herdr (ISSUE-072)", () => {
  const name = agentNameForCard("REQ-20261104-sensitive-accept");
  assert.equal(name.length, 32);
  assert.match(name, HERDR_AGENT_NAME);
  assert.match(name, /^card-req-20261104-sensitiv[a-z0-9-]*-[0-9a-f]{4}$/);
});

test("the longest possible card id still produces a valid name (ISSUE-072)", () => {
  const id = `REQ-20261104-${"a".repeat(41)}`;
  const name = agentNameForCard(id);
  assert.ok(name.length <= 32, name);
  assert.match(name, HERDR_AGENT_NAME);
});

test("two long ids sharing the same prefix get different names, and the same id always gets the same name (ISSUE-072)", () => {
  const a = agentNameForCard("REQ-20261104-sensitive-accept-one");
  const b = agentNameForCard("REQ-20261104-sensitive-accept-two");
  assert.notEqual(a, b);
  assert.equal(a, agentNameForCard("REQ-20261104-sensitive-accept-one"));
});

test("the prefix never ends with a dash right before the hash (ISSUE-072)", () => {
  // card-req-20261104-abcd-efg- is 27 characters and ends with a dash.
  const dashed = agentNameForCard("REQ-20261104-abcd-efg-hijklmnop");
  assert.doesNotMatch(dashed, /--/);
  assert.match(dashed, HERDR_AGENT_NAME);
});

test("prepare starts the Agent with a Herdr-valid name even for a long card id (ISSUE-072)", async () => {
  const names: string[] = [];
  const { deps } = setup({
    startAgent: async (input) => {
      names.push(input.name);
      return started;
    },
  });
  await prepareCardWorktree(deps, "REQ-20261104-sensitive-accept");
  assert.equal(names.length, 1);
  assert.match(names[0], HERDR_AGENT_NAME);
});

// codex 當 Lead 時，新 workspace 的 Agent 啟動回來還是 working（REQ-20261109-codex-lead-agy）。
test("an Agent that is still working at start is awaited, and the ready one is used", async () => {
  const working = { ...started, agent_status: "working" };
  const ready = { ...started, agent_status: "idle" };
  const { deps, log } = setup({
    startAgent: async () => working,
    awaitReady: async (agent) => {
      log.push(`await:${agent.agent_status}`);
      return ready;
    },
  });
  const result = await prepareCardWorktree(deps, CARD);
  assert.equal(result.agentReady, true);
  assert.equal(result.agent, ready);
  assert.ok(log.includes("await:working"));
});

test("an Agent that never becomes ready keeps the not-ready result instead of failing, and a done Agent counts as ready", async () => {
  const working = { ...started, agent_status: "working" };
  for (const awaitReady of [
    async () => undefined,
    async () => {
      throw new Error("boom");
    },
  ]) {
    const { deps } = setup({ startAgent: async () => working, awaitReady });
    const result = await prepareCardWorktree(deps, CARD);
    assert.equal(result.agentReady, false);
    assert.equal(result.agent, working);
  }
  const { deps } = setup({
    startAgent: async () => ({ ...started, agent_status: "done" }),
  });
  assert.equal((await prepareCardWorktree(deps, CARD)).agentReady, true);
});

test("an Agent that starts blocked on a skippable prompt is awaited the same way as a working one", async () => {
  const blocked = { ...started, agent_status: "blocked" };
  const ready = { ...started, agent_status: "idle" };
  const seen: string[] = [];
  const { deps } = setup({
    startAgent: async () => blocked,
    awaitReady: async (agent) => {
      seen.push(agent.agent_status);
      return ready;
    },
  });
  const result = await prepareCardWorktree(deps, CARD);
  assert.deepEqual(seen, ["blocked"]);
  assert.equal(result.agentReady, true);
});

// ISSUE-183：codex 啟動後前幾秒狀態是 unknown（之後才變 blocked 的更新選單），回傳當下是 unknown 也要等，不能直接判未就緒。
test("an Agent whose status is still unknown at start is awaited too", async () => {
  const unknown = { ...started, agent_status: "unknown" };
  const ready = { ...started, agent_status: "idle" };
  const seen: string[] = [];
  const { deps } = setup({
    startAgent: async () => unknown,
    awaitReady: async (agent) => {
      seen.push(agent.agent_status);
      return ready;
    },
  });
  const result = await prepareCardWorktree(deps, CARD);
  assert.deepEqual(seen, ["unknown"]);
  assert.equal(result.agentReady, true);
  assert.equal(result.agent, ready);
});

import { doneAsReady, waitUntilReady } from "../src/agent-ready.js";

test("update prompt skipped before agentReady", async (t) => {
  t.mock.method(console, "log", () => {});
  const update = "Update available · 0.166.0 → 0.167.0\n› 1. Update now\n  2. Skip\n  3. Skip until next version";
  const screens = [update, "› Ready"];
  const statuses = ["blocked", "idle"];
  const { deps, log } = setup({
    lead: { ...lead, agent: "codex" },
    startAgent: async () => ({ ...started, agent: "codex", agent_status: "blocked" }),
  });
  const panePort = doneAsReady({
    request: async (m, p) => (log.push(`${m}${p?.keys ?? ""}`), m === "agent.read" ? { read: { text: screens.shift() } } : {}),
    listAgentsWithWorkspaceNames: async () => [{ ...started, agent: "codex", agent_status: statuses.length > 1 ? statuses.shift()! : statuses[0] }],
  });
  deps.awaitReady = async (a) => {
    const ready = await waitUntilReady({ panePort, readyPollMs: 1 }, { paneId: a.pane_id, terminalId: a.terminal_id }, a);
    return ready.ok ? ready.agent : undefined;
  };
  assert.equal((await prepareCardWorktree(deps, CARD)).agentReady, true);
  assert.deepEqual(log.slice(-4), ["agent.read", "pane.send_keys2", "agent.read", "switch:w9:w9:p1"]);
});

test("ISSUE-221: 沒有來源 workspace（自動撿卡的 worktree 卡）時，索引的 sourceWorkspaceId 記成 worktree 自己的 workspace", async () => {
  const { deps, recorded } = setup({ sourceWorkspaceId: undefined });
  const result = await prepareCardWorktree(deps, CARD);
  assert.equal(result.workspaceId, "w9");
  assert.equal(recorded[0]?.workspaceId, "w9");
  assert.equal(recorded[0]?.sourceWorkspaceId, "w9");
});

test("ISSUE-221: prepare 把 bridge 開的 repo 主 workspace 記起來；cleanup 在最後一個 worktree 移除後關掉它", async () => {
  const marked: Array<[string, string]> = [];
  const requests: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const { deps } = setup();
  const port = deps.port;
  let listed = 0;
  deps.port = {
    request: async <T>(method: string, params?: Record<string, unknown>) => {
      if (method === "workspace.list")
        return { workspaces: listed++ === 0 ? [] : [{ workspace_id: "w8", pane_count: 1, agent_status: "unknown", worktree: { is_linked_worktree: false, repo_root: "/Users/example/git_wk/repo" } }] } as T;
      return port.request<T>(method, params);
    },
  };
  deps.worktrees = { ...deps.worktrees, markRepoWorkspace: (repo, id) => void marked.push([repo, id]) };
  await prepareCardWorktree(deps, CARD);
  assert.deepEqual(marked, [["/Users/example/git_wk/repo", "w8"]]);

  const closed: string[] = [];
  const entry = { cardId: CARD, workspaceId: "w9", sourceWorkspaceId: "w3", path: "/Users/example/.herdr/worktrees/repo/x", repoPath: "/Users/example/git_wk/repo", branch: `card/${CARD}`, createdAt: "2026-11-03T08:00:00Z" };
  const result = await cleanupCardWorktree(
    {
      port: {
        request: async <T>(method: string, params?: Record<string, unknown>) => {
          requests.push({ method, params });
          if (method === "workspace.list") return { workspaces: [{ workspace_id: "w9", worktree: { checkout_path: entry.path } }, { workspace_id: "w8", pane_count: 1, agent_status: "unknown", worktree: { is_linked_worktree: false, repo_root: "/Users/example/git_wk/repo" } }] } as T;
          if (method === "workspace.close") closed.push(String(params?.workspace_id));
          return { path: entry.path } as T;
        },
      },
      worktrees: { active: () => entry, markRemoved: () => {}, releaseRepoWorkspace: () => "w8" },
      git: presentGit,
      deauthorize: () => {},
      now: () => "2026-11-03T09:00:00Z",
    },
    CARD,
  );
  assert.equal(result.removed, true);
  assert.deepEqual(closed, ["w8"]);
});

// ISSUE-237：現場不完整時的收尾。
const REPO = "/Users/example/git_wk/repo";
const WT = created.worktree.path;
const shellPane = { pane_id: "w9:p1", workspace_id: "w9", agent_status: "unknown" };
const idleShell = { shell_pid: 10, foreground_processes: [{ pid: 10, name: "zsh" }] };

function scene(
  options: {
    missing?: boolean;
    registered?: boolean;
    stillRegistered?: boolean;
    dirty?: boolean;
    removeError?: string;
    workspaces?: unknown[] | "error";
    worktrees?: unknown[];
    panes?: unknown[];
    process?: unknown;
    ps?: string;
  } = {},
) {
  const log: string[] = [];
  let registered = options.registered ?? true;
  const { deps: base } = cleanupSetup(() => ({}));
  const deps: CleanupDeps = {
    ...base,
    readProcesses: async () => options.ps ?? "10 1 pts/1 zsh\n",
    port: {
      async request<T>(method: string, params?: Record<string, unknown>) {
        if (method === "workspace.list") {
          if (options.workspaces === "error") throw new Error("down");
          return { workspaces: options.workspaces ?? [] } as T;
        }
        if (method === "worktree.list")
          return { worktrees: options.worktrees ?? [] } as T;
        if (method === "pane.list")
          return { panes: options.panes ?? [shellPane] } as T;
        if (method === "pane.process_info")
          return { process_info: options.process ?? idleShell } as T;
        log.push(`${method}:${JSON.stringify(params)}`);
        return {} as T;
      },
      cleanupWorkspaceTrust: (_id, cwd) => log.push(`trust:${cwd}`),
    },
    git: {
      directoryMissing: () => options.missing ?? false,
      isRegistered: async () => registered,
      isDirty: async () => options.dirty ?? false,
      remove: async (repo, target) => {
        if (options.removeError) throw new Error(options.removeError);
        log.push(`git.remove:${repo}:${target}`);
      },
      prune: async (repo) => {
        registered = options.stillRegistered ?? false;
        log.push(`git.prune:${repo}`);
      },
    },
    worktrees: {
      active: base.worktrees.active,
      markRemoved: (entry) => log.push(`markRemoved:${entry.cardId}`),
      releaseRepoWorkspace: (repo) => {
        log.push(`release:${repo}`);
        return undefined;
      },
    },
    deauthorize: (id) => log.push(`deauthorize:${id}`),
  };
  return { deps, log };
}
const done = [`markRemoved:${CARD}`, `trust:${WT}`, "deauthorize:w9", `release:${REPO}`];
const info = { workspaceId: "w9", path: WT, branch: `card/${CARD}`, repoPath: REPO };

test("ISSUE-237: workspace 不存在且乾淨 → 以 git 移除並記已移除", async () => {
  const { deps, log } = scene();
  assert.deepEqual(await cleanupCardWorktree(deps, CARD), {
    removed: true,
    via: "git",
    ...info,
  });
  assert.deepEqual(log, [`git.remove:${REPO}:${WT}`, ...done]);
});

test("ISSUE-237: workspace 不存在且有未提交或未追蹤檔案 → 保留", async () => {
  const { deps, log } = scene({ dirty: true });
  assert.deepEqual(await cleanupCardWorktree(deps, CARD), {
    removed: false,
    reason: "dirty_worktree",
    ...info,
  });
  assert.deepEqual(log, []);
});

test("ISSUE-237: git 移除的其他錯誤（locked、repo 不存在）照拋，不改紀錄", async () => {
  const { deps, log } = scene({ removeError: "locked" });
  await assert.rejects(cleanupCardWorktree(deps, CARD), /locked/);
  assert.deepEqual(log, []);
});

test("ISSUE-237: workspace id 對應別的路徑 → 不呼叫 worktree.remove、不撤銷它的授權", async () => {
  for (const options of [
    { workspaces: [{ workspace_id: "w9", worktree: { checkout_path: "/Users/example/other" } }] },
    { workspaces: [{ workspace_id: "w9", cwd: "/Users/example/other" }] },
    {
      workspaces: [ownWorkspace],
      worktrees: [{ path: "/Users/example/other", open_workspace_id: "w9" }],
    },
  ]) {
    const { deps, log } = scene(options);
    assert.equal((await cleanupCardWorktree(deps, CARD)).removed, true);
    assert.deepEqual(log, [
      `git.remove:${REPO}:${WT}`,
      `markRemoved:${CARD}`,
      `trust:${WT}`,
      `release:${REPO}`,
    ]);
  }
});

test("ISSUE-237: 無法確認 workspace 對應的路徑 → 走 git", async () => {
  for (const workspaces of ["error" as const, [{ workspace_id: "w9" }]]) {
    const { deps, log } = scene({ workspaces });
    await cleanupCardWorktree(deps, CARD);
    assert.equal(log[0], `git.remove:${REPO}:${WT}`);
    assert.equal(log.some((line) => /^(worktree\.|deauthorize)/.test(line)), false);
  }
});

test("ISSUE-237: worktree.list 的 open_workspace_id 指到索引路徑 → 走 Herdr", async () => {
  const { deps, log } = scene({
    workspaces: [{ workspace_id: "w9" }],
    worktrees: [{ path: WT, open_workspace_id: "w9" }],
  });
  await cleanupCardWorktree(deps, CARD);
  assert.equal(log[0], 'worktree.remove:{"workspace_id":"w9"}');
});

test("ISSUE-237: 目錄不存在 → 只 prune 並更新紀錄", async () => {
  const { deps, log } = scene({ missing: true });
  assert.deepEqual(await cleanupCardWorktree(deps, CARD), {
    removed: true,
    via: "missing",
    ...info,
  });
  assert.deepEqual(log, [`git.prune:${REPO}`, ...done]);

  const unregistered = scene({ missing: true, registered: false });
  await cleanupCardWorktree(unregistered.deps, CARD);
  assert.deepEqual(unregistered.log, [...done]);
});

test("ISSUE-237: prune 後仍登記（例如 locked）→ 拋出、不改紀錄", async () => {
  const { deps, log } = scene({ missing: true, stillRegistered: true });
  await assert.rejects(cleanupCardWorktree(deps, CARD), /仍登記/);
  assert.deepEqual(log, [`git.prune:${REPO}`]);
});

test("ISSUE-237: 目錄不存在、workspace 只剩空 shell → 關閉", async () => {
  const { deps, log } = scene({ missing: true, workspaces: [ownWorkspace] });
  const result = await cleanupCardWorktree(deps, CARD);
  assert.equal(result.removed && result.workspace, "closed");
  assert.deepEqual(log, [
    `git.prune:${REPO}`,
    'workspace.close:{"workspace_id":"w9"}',
    ...done,
  ]);
});

test("ISSUE-237: 目錄不存在、有 Agent、執行中的程式或無法確認的 pane → 不關並列出", async () => {
  for (const options of [
    { panes: [{ ...shellPane, agent: "claude", agent_status: "idle" }] },
    { process: { shell_pid: 10, foreground_processes: [{ pid: 11, name: "vim" }] } },
    { process: { shell_pid: 10, foreground_processes: [{ pid: 10, name: "node" }] } },
    { process: {} },
    { ps: "11 1 pts/1 zsh" },
    { ps: "10 1 ?? zsh" },
    { ps: "malformed process table" },
  ]) {
    const { deps, log } = scene({ missing: true, workspaces: [ownWorkspace], ...options });
    const result = await cleanupCardWorktree(deps, CARD);
    assert.equal(result.removed && result.workspace, "kept");
    assert.deepEqual(result.removed && result.panes, ["w9:p1"]);
    assert.equal(log.some((line) => line.startsWith("workspace.close")), false);
  }
});

test("ISSUE-237: 目錄不存在、workspace id 已被重用 → 完全不碰", async () => {
  const { deps, log } = scene({
    missing: true,
    workspaces: [{ workspace_id: "w9", worktree: { checkout_path: "/Users/example/other" } }],
  });
  await cleanupCardWorktree(deps, CARD);
  assert.deepEqual(log, [`git.prune:${REPO}`, `markRemoved:${CARD}`, `trust:${WT}`, `release:${REPO}`]);
});

test("ISSUE-237: 關閉前複核到 workspace id 換了路徑、查詢失敗或已消失 → 不呼叫 workspace.close", async () => {
  const reused = { workspace_id: "w9", worktree: { checkout_path: "/Users/example/other" } };
  for (const [second, workspace, deauthorized] of [
    [[reused], undefined, false],
    ["error", "unverified", false],
    [[], undefined, true],
  ] as const) {
    const { deps, log } = scene({ missing: true });
    const request = deps.port.request.bind(deps.port);
    let queries = 0;
    deps.port.request = async <T>(method: string, params?: Record<string, unknown>) => {
      if (method !== "workspace.list") return request<T>(method, params);
      if (queries++ === 0) return { workspaces: [ownWorkspace] } as T;
      if (second === "error") throw new Error("down");
      return { workspaces: second } as T;
    };
    const result = await cleanupCardWorktree(deps, CARD);
    assert.equal(queries, 2);
    assert.equal(result.removed && result.workspace, workspace);
    assert.equal(result.removed && result.panes, undefined);
    assert.equal(log.some((line) => line.startsWith("workspace.close")), false);
    assert.equal(log.includes("deauthorize:w9"), deauthorized);
  }
});

test("ISSUE-237: workspace 屬於本卡但工作樹有未追蹤檔案 → 不呼叫 worktree.remove", async () => {
  const { deps, log } = scene({ workspaces: [ownWorkspace], dirty: true });
  assert.deepEqual(await cleanupCardWorktree(deps, CARD), {
    removed: false,
    reason: "dirty_worktree",
    ...info,
  });
  assert.deepEqual(log, []);
});

test("ISSUE-237: dirty 檢查失敗 → 拋出、不呼叫 worktree.remove", async () => {
  const { deps, log } = scene({ workspaces: [ownWorkspace] });
  deps.git.isDirty = async () => {
    throw new Error("status failed");
  };
  await assert.rejects(cleanupCardWorktree(deps, CARD), /status failed/);
  assert.deepEqual(log, []);
});

test("cleanup cannot mark a replacement worktree removed after stale confirmation", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-cleanup-race-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new CardWorktreeStore(path.join(root, "index.json"));
  const { deps, log } = scene({ missing: true });
  const original = {
    cardId: CARD,
    path: path.join(root, "checkout"),
    repoPath: root,
    workspaceId: "w9",
    sourceWorkspaceId: "w3",
    branch: `card/${CARD}`,
  };
  store.record(original, deps.now());
  deps.worktrees = store;
  deps.git.prune = async () => {
    store.listStale("thread-a");
    store.confirmStale("thread-a", deps.now());
    fs.mkdirSync(original.path);
    store.record(original, deps.now());
    deps.git.isRegistered = async () => false;
  };

  await assert.rejects(cleanupCardWorktree(deps, CARD), /新的 worktree/);
  assert.equal(store.active(CARD)?.path, original.path);
  assert.deepEqual(log, []);
});

test("an idle foreground shell with background or stopped jobs keeps the workspace open", async () => {
  for (const job of [
    "11 10 pts/1 sleep",
    "11 10 pts/1 vim",
    "11 10 ? sleep",
    "11 1 pts/1 sleep",
  ]) {
    const { deps, log } = scene({
      missing: true,
      workspaces: [ownWorkspace],
      ps: `10 1 pts/1 zsh\n${job}\n`,
    });
    const result = await cleanupCardWorktree(deps, CARD);
    assert.equal(result.removed && result.workspace, "kept");
    assert.deepEqual(result.removed && result.panes, ["w9:p1"]);
    assert.equal(log.some((line) => line.startsWith("workspace.close")), false);
  }
});
