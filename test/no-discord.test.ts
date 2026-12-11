import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { acquireInstanceLock } from "../src/instance-lock.js";
import {
  DISCORD_DISABLED_MESSAGE,
  assertDiscordApprovalAvailable,
  createDisabledDiscord,
  isDiscordDisabled,
} from "../src/discord-disabled.js";
import { createCardNotifier } from "../src/card-notify.js";
import { CardStore } from "../src/card-store.js";
import { fakeCoreServer } from "./helpers/fake-core-server.js";

const TOKEN = "123456789012345678.secret-part.secret-tail";

function tempDir(t: TestContext, prefix = "nd-"): string {
  const dir = fs.mkdtempSync(path.join("/tmp", prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withConfig(
  t: TestContext,
  config: unknown,
  env: Record<string, string> = {},
) {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(config));
  const saved = { ...process.env };
  for (const key of ["HERDR_DISCORD_BOT_TOKEN", "DISCORD_BOT_TOKEN"])
    delete process.env[key];
  Object.assign(process.env, { HERDR_PLUGIN_CONFIG_DIR: dir }, env);
  t.after(() => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  return loadConfig();
}

test("config: 只有布林 enabled=false 是明確關閉，且環境 token 不會被使用", (t) => {
  const off = withConfig(t, { discord: { enabled: false } }, {
    HERDR_DISCORD_BOT_TOKEN: TOKEN,
  });
  assert.equal(off.discord.disabledByConfig, true);
  assert.equal(off.discord.enabled, false);
  assert.equal(off.discord.botToken, "");
  for (const discord of [{}, { enabled: true }, { enabled: "false" }]) {
    const missing = withConfig(t, { discord });
    assert.equal(missing.discord.disabledByConfig, false, JSON.stringify(discord));
    assert.equal(missing.discord.enabled, false);
  }
  const normal = withConfig(t, { discord: { botToken: TOKEN } });
  assert.equal(normal.discord.disabledByConfig, false);
  assert.equal(normal.discord.enabled, true);
});

test("鎖: 無 Discord key 擋住第二個、錯誤不含 key、釋放後可再取、不影響 bot 鎖", async () => {
  const key = `/cfg/${randomUUID()}|/state`;
  const release = await acquireInstanceLock("", { noDiscordKey: key });
  await assert.rejects(
    acquireInstanceLock("", { noDiscordKey: key }),
    (error: Error) =>
      /already running/.test(error.message) && !error.message.includes(key),
  );
  // 同一個字串當 bot token 時是另一把鎖（相容既有 bot 鎖）。
  const bot = await acquireInstanceLock(key);
  await bot();
  await release();
  await (await acquireInstanceLock("", { noDiscordKey: key }))();
});

test("停用版 Discord：送訊息一律以固定訊息拒絕，生命週期 no-op，核准不可用", async () => {
  const discord = createDisabledDiscord();
  assert.equal(isDiscordDisabled(discord), true);
  assert.equal(await Promise.resolve(discord), discord); // 不是 thenable
  await discord.start();
  await discord.stop();
  assert.equal(discord.isPaused(), false);
  await assert.rejects(
    discord.postToOrigin({ channelId: "1", threadId: "1" }, "SECRET text"),
    (error: Error) => error.message === DISCORD_DISABLED_MESSAGE,
  );
  assert.throws(
    () => assertDiscordApprovalAvailable(discord),
    /Discord 核准不可用；未放行/,
  );
  assert.doesNotThrow(() => assertDiscordApprovalAvailable({}));
});

test("card-notify: discord: 通知在無 Discord 時略過，只記固定短句、不呼叫、不重試", async (t) => {
  const dir = tempDir(t);
  const store = new CardStore(dir);
  const id = "REQ-20261209-nodiscord";
  assert.ok(
    store.create({
      id,
      type: "requirement",
      status: "ready",
      title: "t",
      version: 1,
      created: "2026-12-09",
      updated: "2026-12-09",
      body: "私密描述",
      notify: "discord:12345",
    }).ok,
  );
  store.recordEvent(id, {
    event: "pr_opened",
    time: "2026-12-09T00:00:01Z",
    eventId: "pr-1-opened",
    url: "https://github.com/owner/repo/pull/1",
    number: 1,
    headSha: "a".repeat(40),
  });
  const calls: string[] = [],
    logs: string[] = [];
  const notifier = createCardNotifier({
    store,
    now: () => "2026-12-09T00:00:02Z",
    startedAt: "2026-12-09T00:00:00Z",
    prUrl: () => undefined,
    discordEnabled: false,
    discord: async (thread, text) => {
      calls.push(`${thread}:${text}`);
    },
    pane: async () => undefined,
    agent: async () => undefined,
    log: (text) => logs.push(text),
  });
  await notifier.tick();
  await notifier.tick();
  assert.deepEqual(calls, []);
  assert.equal(logs.length, 1);
  assert.deepEqual(logs, ["Discord 未啟用，通知略過"]);
  const ledger = JSON.stringify(store.read(id));
  assert.ok(!/-try\d|-error\d|Discord failed/.test(ledger));
});

// ---- 子行程：兩種 runtime 的正式啟動路徑 ----

const probe = path.resolve("test/helpers/discord-login-probe.mjs");
const entry = path.resolve("dist/src/index.js");
const sendCli = path.resolve("dist/src/send-cli.js");

interface Bridge {
  child: ChildProcess;
  out: () => string;
  exited: Promise<number | null>;
  stop: () => Promise<void>;
}

function spawnBridge(
  dir: string,
  env: Record<string, string>,
  args: string[] = [],
): Bridge {
  let out = "";
  const child = spawn(process.execPath, ["--import", probe, entry, ...args], {
    env: {
      ...process.env,
      HERDR_DISCORD_BOT_TOKEN: TOKEN,
      LOGIN_MARK: path.join(dir, "login-mark"),
      HERDR_PLUGIN_CONFIG_DIR: dir,
      HERDR_PLUGIN_STATE_DIR: path.join(dir, "state"),
      HERDR_DISCORD_SEND_SOCKET: path.join(dir, "send.sock"),
      HERDR_DISCORD_HOOK_SOCKET: path.join(dir, "hooks.sock"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  return {
    child,
    out: () => out,
    exited,
    stop: async () => {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(timer);
    },
  };
}

async function waitFor(bridge: Bridge, pattern: RegExp, ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pattern.test(bridge.out())) return;
    if (bridge.child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`未等到 ${pattern}；輸出：${bridge.out()}`);
}

async function fakeHerdr(t: TestContext, dir: string): Promise<string> {
  const socketPath = path.join(dir, "h.sock");
  const server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const request = JSON.parse(buffer.slice(0, newline)) as {
          id: string;
          method: string;
        };
        buffer = buffer.slice(newline + 1);
        const results: Record<string, unknown> = {
          ping: { type: "pong" },
          "agent.list": { agents: [] },
          "workspace.list": { workspaces: [] },
        };
        socket.write(
          JSON.stringify({ id: request.id, result: results[request.method] ?? {} }) +
            "\n",
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  t.after(() => server.close());
  return socketPath;
}

function runSend(dir: string) {
  return spawnSync(process.execPath, [sendCli, "hello", "SECRET-BODY"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HERDR_PANE_ID: "w1:p1",
      HERDR_DISCORD_SEND_SOCKET: path.join(dir, "send.sock"),
    },
  });
}

function assertNoLoginNoToken(dir: string, bridge: Bridge) {
  assert.equal(fs.existsSync(path.join(dir, "login-mark")), false);
  assert.ok(!bridge.out().includes(TOKEN.split(".")[1]));
  assert.ok(!bridge.out().includes(TOKEN));
}

const noticeCount = (text: string) =>
  text.split("無 Discord 模式（discord.enabled=false）").length - 1;

test("Herdr runtime：enabled=false 即使環境有 token 也啟動、不登入、鎖擋第二個、send CLI 明確失敗", async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const socket = await fakeHerdr(t, dir);
  const env = { HERDR_SOCKET_PATH: socket };
  const first = spawnBridge(dir, env);
  t.after(() => first.stop());
  await waitFor(first, /pane console ready/);
  assert.equal(noticeCount(first.out()), 1);
  assertNoLoginNoToken(dir, first);

  const send = runSend(dir);
  assert.equal(send.status, 1);
  assert.match(send.stderr, /bridge 未啟用 Discord/);
  assert.ok(!send.stderr.includes("SECRET-BODY"));

  const second = spawnBridge(dir, env);
  assert.notEqual(await second.exited, 0);
  assert.match(second.out(), /Another bridge instance for this config/);
  assert.ok(!second.out().includes(dir));

  await first.stop();
  const again = spawnBridge(dir, env);
  t.after(() => again.stop());
  await waitFor(again, /pane console ready/);
  assertNoLoginNoToken(dir, again);
});

test("Core runtime：enabled=false 即使環境有 token 也啟動、持有鎖、不登入、send CLI 明確失敗、與 Herdr 互斥、SIGTERM 正常關閉", async (t) => {
  const fake = await fakeCoreServer();
  t.after(() => fake.close());
  const dir = path.dirname(fake.socketPath);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const env = {
    HERDR_BRIDGE_RUNTIME: "core",
    HC_SOCKET: fake.socketPath,
  };
  const core = spawnBridge(dir, env);
  t.after(() => core.stop());
  await waitFor(core, /無 Discord 模式/);
  await waitFor(core, /Core|core/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(core.child.exitCode, null, `Core 應維持程序：${core.out()}`);
  assert.equal(noticeCount(core.out()), 1);
  assertNoLoginNoToken(dir, core);

  const send = runSend(dir);
  assert.equal(send.status, 1);
  assert.match(send.stderr, /bridge 未啟用 Discord/);

  // 同一份設定改用 Herdr runtime 也要被同一把鎖擋住。
  const other = spawnBridge(dir, { HERDR_BRIDGE_RUNTIME: "herdr" });
  assert.notEqual(await other.exited, 0);
  assert.match(other.out(), /Another bridge instance for this config/);

  await core.stop();
  assert.equal(await core.exited, 0);
  const again = spawnBridge(dir, env);
  t.after(() => again.stop());
  await waitFor(again, /無 Discord 模式/);
});

test("漏設 token（enabled 未寫／true／字串 false）兩種 runtime 仍以明確錯誤結束且不登入", async (t) => {
  for (const discord of [{}, { enabled: true }, { enabled: "false" }]) {
    for (const runtime of ["herdr", "core"]) {
      const fake = await fakeCoreServer();
      t.after(() => fake.close());
      const dir = path.dirname(fake.socketPath);
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ discord }));
      const bridge = spawnBridge(dir, {
        HERDR_BRIDGE_RUNTIME: runtime,
        HC_SOCKET: fake.socketPath,
        HERDR_DISCORD_BOT_TOKEN: "",
      });
      assert.equal(await bridge.exited, 1, `${runtime} ${JSON.stringify(discord)}`);
      assert.match(
        bridge.out(),
        /Discord is disabled or its bot token is missing/,
      );
      assert.equal(fs.existsSync(path.join(dir, "login-mark")), false);
      assert.equal(noticeCount(bridge.out()), 0);
    }
  }
});

// ---- r1–r3 回歸（2026-12-09）：console／autopick 本機 context、殘留路由 relay、核准入口、run.sh --core ----

test("無 Discord：help 與 card list 經 handleCommand 在 console 與 autopick 本機 context 輸出實際內容", async (t) => {
  const { handleCommand } = await import("../src/main.js");
  const { createConsoleContext } = await import("../src/console.js");
  const state = tempDir(t, "nd-state-");
  const previous = process.env.HERDR_PLUGIN_STATE_DIR;
  process.env.HERDR_PLUGIN_STATE_DIR = state;
  t.after(() => {
    if (previous === undefined) delete process.env.HERDR_PLUGIN_STATE_DIR;
    else process.env.HERDR_PLUGIN_STATE_DIR = previous;
  });
  const runtime = {
    config: { discord: { commandPrefix: "herdr" } },
    discord: createDisabledDiscord(),
  } as unknown as Parameters<typeof handleCommand>[3];
  for (const user of [undefined, "autopick"]) {
    const output: string[] = [];
    const context = createConsoleContext((text) => output.push(text), user);
    await handleCommand("help", [], context, runtime);
    assert.match(output.join("\n"), /card/, `help ${user}`);
    output.length = 0;
    await handleCommand("card", ["list"], context, runtime);
    assert.match(output.join("\n"), /沒有卡片/, `card list ${user}`);
  }
});

test("無 Discord：本機 context 可 editProgress／postOutput／postFiles；非本機目的地仍回報停用", async () => {
  const { createConsoleContext } = await import("../src/console.js");
  const printed: string[] = [];
  const { message } = createConsoleContext((text) => printed.push(text));
  const discord = createDisabledDiscord();
  await discord.editProgress(message, "progress");
  await discord.postOutput(message, "final");
  await discord.postFiles(message, [{ path: "/tmp/x.txt", name: "x.txt" }]);
  assert.deepEqual(printed.slice(0, 2), ["progress", "final"]);
  assert.equal(printed.length, 3);
  const remote = { channelId: "123", reply: async () => undefined } as never;
  for (const call of [
    () => discord.reply(remote, "x"),
    () => discord.editProgress(remote, "x"),
    () => discord.postOutput(remote, "x"),
    () => discord.postFiles(remote, [{ path: "/tmp/x", name: "x" }]),
  ])
    await assert.rejects(call, (e: Error) => e.message === DISCORD_DISABLED_MESSAGE);
});

test("無 Discord：殘留 thread route 在 idle／done 時不讀畫面、不送訊息、不記錄失敗", async () => {
  const { relayDirectMarkers, deliverToAgentThread } = await import("../src/main.js");
  let reads = 0;
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(" "));
  try {
    const runtime = {
      herdr: {
        readAgent: async () => {
          reads++;
          return "[[discord-send]]\nhi\n[[/discord-send]]";
        },
      },
      routing: {
        allMappings: () => [
          {
            discordGuildId: "g",
            discordChannelId: "c",
            discordThreadId: "t",
            workspaceId: "w1",
            updatedAt: "2026-01-01",
          },
        ],
      },
      discord: createDisabledDiscord(),
    } as unknown as Parameters<typeof relayDirectMarkers>[1];
    const agent = {
      pane_id: "p1",
      terminal_id: "t1",
      workspace_id: "w1",
      agent: "codex",
    } as unknown as Parameters<typeof relayDirectMarkers>[0];
    await relayDirectMarkers(agent, runtime);
    assert.equal(reads, 0);
    assert.deepEqual(await deliverToAgentThread(agent, ["x"], [], runtime), {
      ok: false,
      message: DISCORD_DISABLED_MESSAGE,
    });
    assert.deepEqual(errors, []);
  } finally {
    console.error = originalError;
  }
});

function hookRequest(socketPath: string): Promise<{ output: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const socket = net.connect(socketPath);
    let output = "";
    socket.setEncoding("utf8");
    socket.on("data", (c: string) => (output += c));
    socket.on("close", () => resolve({ output, ms: Date.now() - started }));
    socket.on("error", reject);
    socket.write(
      JSON.stringify({
        event: "PermissionRequest",
        sessionId: "s1",
        paneId: "p1",
        message: "m",
        toolName: "Bash",
      }) + "\n",
    );
  });
}

test("PermissionRequest hook 入口：無 Discord 立即結束、不輸出決定、不登記等待者；有 Discord 才等待", async (t) => {
  const { startHookServer, HookEventStore, PermissionBroker } = await import(
    "../src/hook-events.js"
  );
  const dir = tempDir(t, "nd-hook-");
  const log = console.log;
  console.log = () => undefined;
  t.after(() => {
    console.log = log;
  });
  const off = new PermissionBroker();
  const offPath = path.join(dir, "off.sock");
  const stopOff = await startHookServer(new HookEventStore(), offPath, off, {
    approvalAvailable: false,
  });
  t.after(stopOff);
  const denied = await hookRequest(offPath);
  assert.equal(denied.output, ""); // 沒有 allow／deny：回到 TUI，不放行
  assert.ok(denied.ms < 2000, `立即回應，實際 ${denied.ms}ms`);
  assert.equal(off.has("p1"), false);

  const on = new PermissionBroker();
  const onPath = path.join(dir, "on.sock");
  const stopOn = await startHookServer(new HookEventStore(), onPath, on);
  t.after(stopOn);
  const pending = hookRequest(onPath);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(on.has("p1"), true); // 有 Discord 時仍等待決定
  on.decide("p1", "allow");
  assert.match((await pending).output, /allow/);
});

test("scripts/run.sh --core：明確關閉放行到 Core 檢查；漏設 token 且環境有 token 仍拒絕", (t) => {
  const bin = tempDir(t, "nd-bin-");
  const called = path.join(bin, "called");
  fs.writeFileSync(
    path.join(bin, "herdr-core"),
    `#!/bin/sh\necho called >> "${called}"\necho stub-stop >&2\nexit 1\n`,
    { mode: 0o755 },
  );
  const run = (discord: unknown) => {
    const dir = tempDir(t, "nd-cfg-");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ discord }));
    fs.rmSync(called, { force: true });
    const result = spawnSync("bash", ["scripts/run.sh", "--core"], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HERDR_PLUGIN_CONFIG_DIR: dir,
        HERDR_PLUGIN_STATE_DIR: path.join(dir, "state"),
        HERDR_DISCORD_BOT_TOKEN: TOKEN,
      },
    });
    return { text: result.stdout + result.stderr, called: fs.existsSync(called) };
  };
  const off = run({ enabled: false });
  assert.doesNotMatch(off.text, /Core 模式需把 token/);
  assert.equal(off.called, true);
  assert.ok(!off.text.includes(TOKEN));
  for (const discord of [{}, { enabled: true }]) {
    const missing = run(discord);
    assert.match(missing.text, /Core 模式需把 token/);
    assert.equal(missing.called, false);
    assert.ok(!missing.text.includes(TOKEN));
  }
});

test("無 Discord：兩個 token 環境變數都清空，Herdr 與 Core 仍能啟動且不登入", async (t) => {
  for (const runtime of ["herdr", "core"]) {
    const fake = await fakeCoreServer();
    t.after(() => fake.close());
    const dir = path.dirname(fake.socketPath);
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ discord: { enabled: false } }),
    );
    const env: Record<string, string> = {
      HERDR_BRIDGE_RUNTIME: runtime,
      HC_SOCKET: fake.socketPath,
      HERDR_DISCORD_BOT_TOKEN: "",
      DISCORD_BOT_TOKEN: "",
    };
    if (runtime === "herdr") env.HERDR_SOCKET_PATH = await fakeHerdr(t, dir);
    const bridge = spawnBridge(dir, env);
    t.after(() => bridge.stop());
    await waitFor(bridge, /無 Discord 模式/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(bridge.child.exitCode, null, `${runtime}：${bridge.out()}`);
    assert.equal(fs.existsSync(path.join(dir, "login-mark")), false);
    await bridge.stop();
  }
});

test("無 Discord：相對路徑、絕對路徑與 symlink 指到同一組目錄時鎖互斥", async (t) => {
  const dir = fs.realpathSync(tempDir(t));
  const alias = tempDir(t, "nd-alias-");
  const link = path.join(alias, "link");
  fs.symlinkSync(dir, link);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const socket = await fakeHerdr(t, dir);
  const env = { HERDR_SOCKET_PATH: socket };
  const first = spawnBridge(dir, env);
  t.after(() => first.stop());
  await waitFor(first, /pane console ready/);
  for (const aliasDir of [link, path.relative(process.cwd(), dir)]) {
    const second = spawnBridge(dir, {
      ...env,
      HERDR_PLUGIN_CONFIG_DIR: aliasDir,
      HERDR_PLUGIN_STATE_DIR: path.join(aliasDir, "state"),
    });
    assert.notEqual(await second.exited, 0, aliasDir);
    assert.match(second.out(), /Another bridge instance for this config/);
  }
});

test("無 Discord：持久化 thread 選擇與 discord status 都不影響本機行為", async (t) => {
  const { routeConsoleCommand, createConsoleContext } = await import("../src/console.js");
  const { handleCommand } = await import("../src/main.js");
  const context = createConsoleContext(() => undefined);
  const store = {
    allMappings: () => [],
    consoleThread: () => "stale-thread",
  } as never;
  const config = (disabledByConfig: boolean) =>
    ({
      discord: {
        disabledByConfig,
        allowedGuildIds: [],
        allowedChannelIds: [],
        allowedUserIds: ["console"],
      },
      allowedWorkspaceIds: [],
    }) as never;
  assert.equal(await routeConsoleCommand("card", ["list"], context, store, config(true)), context);
  await assert.rejects(
    routeConsoleCommand("card", ["list"], context, store, config(false)),
    /Shared thread is unavailable/,
  );
  const runtime = {
    config: config(true),
    discord: createDisabledDiscord(),
  } as unknown as Parameters<typeof handleCommand>[3];
  await assert.rejects(
    handleCommand("discord", ["status"], context, runtime),
    /bridge 未啟用 Discord/,
  );
});

test("F7：同一份 config.json 只改 HERDR_PLUGIN_STATE_DIR，第二個 bridge 仍被鎖擋住", async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const socket = await fakeHerdr(t, dir);
  const env = { HERDR_SOCKET_PATH: socket };
  const first = spawnBridge(dir, env);
  t.after(() => first.stop());
  await waitFor(first, /pane console ready/);
  const second = spawnBridge(dir, {
    ...env,
    HERDR_PLUGIN_STATE_DIR: path.join(dir, "other-state"),
  });
  assert.notEqual(await second.exited, 0);
  assert.match(second.out(), /Another bridge instance for this config/);
});

test("F8：無 Discord 的 Core 不綁定預設 send socket，不擋後來的 Discord bridge", async (t) => {
  const fake = await fakeCoreServer();
  t.after(() => fake.close());
  const dir = path.dirname(fake.socketPath);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false }, runtime: "core" }),
  );
  const home = tempDir(t, "nd-home-");
  const env = {
    HC_SOCKET: fake.socketPath,
    HERDR_BRIDGE_RUNTIME: "core",
    HOME: home,
    HERDR_DISCORD_SEND_SOCKET: "",
  };
  const core = spawnBridge(dir, env);
  t.after(() => core.stop());
  await waitFor(core, /無 Discord 模式/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(
    fs.existsSync(path.join(home, ".config", "herdr-discord-bridge", "send.sock")),
    false,
  );
  const { startSendServer } = await import("../src/send-ipc.js");
  const stop = await startSendServer(
    async () => ({ ok: true, message: "ok" }),
    path.join(home, ".config", "herdr-discord-bridge", "send.sock"),
  );
  stop();
});

// ---- F11／F12／F13（ISSUE-258）：預設 CLI 停用辨識與 hook socket 隔離 ----

/** 不指定自訂 socket：CLI 與 bridge 都走預設路徑（以 HOME 隔離）。 */
function runSendDefault(
  home: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  // 非同步執行：同一程序內的假 Discord 實例要能回應。
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [sendCli, "hello", "SECRET-BODY"], {
      env: {
        ...process.env,
        HOME: home,
        HERDR_PANE_ID: "w1:p1",
        HERDR_DISCORD_SEND_SOCKET: "",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const defaultDir = (home: string) =>
  path.join(home, ".config", "herdr-discord-bridge");

/** 假的 Discord 實例：綁預設 send.sock 並記錄收到的請求。 */
async function fakeDiscordSend(t: TestContext, home: string) {
  const { startSendServer } = await import("../src/send-ipc.js");
  const received: string[] = [];
  const stop = await startSendServer(async (request) => {
    received.push(request.text ?? "");
    return { ok: true, message: "sent to discord" };
  }, path.join(defaultDir(home), "send.sock"));
  t.after(stop);
  return received;
}

const isolatedEnv = (home: string) => ({
  HOME: home,
  HERDR_DISCORD_SEND_SOCKET: "",
  HERDR_DISCORD_HOOK_SOCKET: "",
});

test("F13：Herdr runtime 預設設定（無自訂 socket）：CLI 非零退出並回報停用；共存的 Discord 實例收不到訊息", async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const home = tempDir(t, "nd-home-");
  const socket = await fakeHerdr(t, dir);
  const received = await fakeDiscordSend(t, home);
  const bridge = spawnBridge(dir, {
    HERDR_SOCKET_PATH: socket,
    ...isolatedEnv(home),
  });
  t.after(() => bridge.stop());
  await waitFor(bridge, /pane console ready/);
  const send = await runSendDefault(home);
  assert.equal(send.status, 1);
  assert.match(send.stderr, /bridge 未啟用 Discord/);
  assert.doesNotMatch(send.stderr, /not running/);
  assert.ok(!send.stderr.includes("SECRET-BODY"));
  assert.deepEqual(received, []);
});

test("F13：Core runtime 預設設定（無自訂 socket）：CLI 非零退出並回報停用；共存的 Discord 實例收不到訊息", async (t) => {
  const fake = await fakeCoreServer();
  t.after(() => fake.close());
  const dir = path.dirname(fake.socketPath);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const home = tempDir(t, "nd-home-");
  const received = await fakeDiscordSend(t, home);
  const bridge = spawnBridge(dir, {
    HERDR_BRIDGE_RUNTIME: "core",
    HC_SOCKET: fake.socketPath,
    ...isolatedEnv(home),
  });
  t.after(() => bridge.stop());
  await waitFor(bridge, /無 Discord 模式/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const send = await runSendDefault(home);
  assert.equal(send.status, 1);
  assert.match(send.stderr, /bridge 未啟用 Discord/);
  assert.deepEqual(received, []);
});

test("F11：沒有無 Discord 實例時，預設 CLI 仍送到 Discord 實例；都沒有時回報 bridge 未運行", async (t) => {
  const home = tempDir(t, "nd-home-");
  const none = await runSendDefault(home);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /bridge is not running/);
  const received = await fakeDiscordSend(t, home);
  const ok = await runSendDefault(home);
  assert.equal(ok.status, 0);
  assert.deepEqual(received, ["hello SECRET-BODY"]);
});

async function hookDeps(t: TestContext) {
  const hooks = await import("../src/hook-events.js");
  const log = console.log;
  console.log = () => undefined;
  t.after(() => {
    console.log = log;
  });
  return hooks;
}

test("F12：無 Discord 先啟動、Discord 後啟動，Discord 仍取得預設 hook socket 並等待核准", async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const home = tempDir(t, "nd-home-");
  const hookPath = path.join(defaultDir(home), "hooks.sock");
  const socket = await fakeHerdr(t, dir);
  const bridge = spawnBridge(dir, {
    HERDR_SOCKET_PATH: socket,
    ...isolatedEnv(home),
  });
  t.after(() => bridge.stop());
  await waitFor(bridge, /pane console ready/);
  assert.equal(fs.existsSync(hookPath), false); // 無 Discord 不佔預設 hook socket

  const { startHookServer, HookEventStore, PermissionBroker } =
    await hookDeps(t);
  const broker = new PermissionBroker();
  const stop = await startHookServer(new HookEventStore(), hookPath, broker);
  t.after(stop);
  const pending = hookRequest(hookPath);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(broker.has("p1"), true);
  broker.decide("p1", "allow");
  assert.match((await pending).output, /allow/);
});

test("F12：Discord 先啟動、無 Discord 後啟動，Discord 的 hook socket 不受影響", async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ discord: { enabled: false } }),
  );
  const home = tempDir(t, "nd-home-");
  const hookPath = path.join(defaultDir(home), "hooks.sock");
  const { startHookServer, HookEventStore, PermissionBroker } =
    await hookDeps(t);
  const broker = new PermissionBroker();
  const stop = await startHookServer(new HookEventStore(), hookPath, broker);
  t.after(stop);

  const socket = await fakeHerdr(t, dir);
  const bridge = spawnBridge(dir, {
    HERDR_SOCKET_PATH: socket,
    ...isolatedEnv(home),
  });
  t.after(() => bridge.stop());
  await waitFor(bridge, /pane console ready/);
  assert.doesNotMatch(bridge.out(), /Hook socket unavailable/);
  const pending = hookRequest(hookPath);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(broker.has("p1"), true);
  broker.decide("p1", "deny");
  assert.match((await pending).output, /deny/);
  await bridge.stop(); // 無 Discord 實例結束後，Discord 的 socket 仍在
  assert.equal(fs.existsSync(hookPath), true);
});
