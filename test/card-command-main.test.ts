import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleCommand } from "../src/main.js";
import { createConsoleContext } from "../src/console.js";

const card = `---
id: REQ-20261102-from-console
type: requirement
status: ready
title: 從 console 匯入
version: 1
created: 2026-11-02
updated: 2026-11-02
---

# 從 console 匯入
`;

async function withState<T>(
  body: (
    state: string,
    run: (...args: string[]) => Promise<string>,
  ) => Promise<T>,
): Promise<T> {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "card-main-"));
  const previous = process.env.HERDR_PLUGIN_STATE_DIR;
  process.env.HERDR_PLUGIN_STATE_DIR = state;
  const output: string[] = [];
  const context = createConsoleContext((text) => output.push(text));
  const runtime = {
    config: { discord: { commandPrefix: "herdr" } },
    discord: {
      reply: async (_: unknown, text: string) => {
        output.push(text);
      },
    },
  } as unknown as Parameters<typeof handleCommand>[3];
  const run = async (...args: string[]): Promise<string> => {
    output.length = 0;
    await handleCommand("card", args, context, runtime);
    return output.join("\n");
  };
  try {
    return await body(state, run);
  } finally {
    if (previous === undefined) delete process.env.HERDR_PLUGIN_STATE_DIR;
    else process.env.HERDR_PLUGIN_STATE_DIR = previous;
  }
}

test("card commands run through handleCommand: import a local file in the console, then list and show it", async () => {
  await withState(async (state, run) => {
    const file = path.join(state, "incoming.md");
    fs.writeFileSync(file, card);
    assert.match(await run("list"), /沒有卡片/);
    assert.match(
      await run("import", file),
      /已匯入 REQ-20261102-from-console（draft）/,
    );
    assert.ok(
      fs.existsSync(path.join(state, "cards", "REQ-20261102-from-console.md")),
    );
    assert.match(
      await run("list"),
      /REQ-20261102-from-console · draft · requirement · 從 console 匯入/,
    );
    assert.match(
      await run("show", "REQ-20261102-from-console"),
      /從 console 匯入/,
    );
  });
});

test("card errors reach the caller instead of being swallowed", async () => {
  await withState(async (_state, run) => {
    await assert.rejects(run("bogus"), /usage: card/);
    await assert.rejects(run("show", "../etc/passwd"), /不是合法的卡片 id/);
  });
});

import { runCardCommand, type CardCommandDeps } from "../src/card-command.js";
import { CardStore } from "../src/card-store.js";
import { prepareCardWorktree, type PrepareDeps } from "../src/card-worktree-flow.js";
import { doneAsReady, waitUntilReady } from "../src/agent-ready.js";
import type { AgentRecord } from "../src/types.js";

test("ISSUE-142: update prompt skipped before assign starts the task", async (t) => {
  t.mock.method(console, "log", () => {});
  const id = "REQ-20261111-update-lead";
  const order: string[] = [];
  const agent = (agent_status: string) => ({ pane_id: "w9:p1", terminal_id: "t9", workspace_id: "w9", agent: "codex", agent_status, foreground_cwd: "/r" }) as AgentRecord;
  const update = "Update available · 0.166.0 → 0.167.0\n› 1. Update now\n  2. Skip\n  3. Skip until next version";
  const screens = [update, "› Ready"];
  const statuses = ["blocked", "idle"];
  const panePort = doneAsReady({
    request: async (method, params) => (order.push(`${method}${params?.keys ?? ""}`), method === "agent.read" ? { read: { text: screens.shift() } } : {}),
    listAgentsWithWorkspaceNames: async () => [agent(statuses.length > 1 ? statuses.shift()! : statuses[0])],
  });
  const rootDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "issue142-")), "cards");
  new CardStore(rootDir).create({ id, type: "requirement", status: "ready", title: "t", version: 1, created: "2026-11-11", updated: "2026-11-11", body: "# t\n\n## 描述\nx\n\n## 驗收條件\n- ok\n" });
  const prepare: PrepareDeps = {
    port: { request: async <T>(m: string) => (m === "ping" ? { version: "0.9.1" } : { worktree: { path: "/wt", branch: "b" }, workspace: { workspace_id: "w9" }, root_pane: { pane_id: "w9:p1" } }) as T },
    lead: agent("idle"), sourceWorkspaceId: "w3", repoRoot: async () => "/r", headSha: async () => undefined, startAgent: async () => agent("blocked"),
    awaitReady: async (a) => {
      const ready = await waitUntilReady({ panePort, readyPollMs: 1 }, { paneId: a.pane_id, terminalId: a.terminal_id }, a);
      return order.push(`ready:${ready.ok}`), ready.ok ? ready.agent : undefined;
    },
    worktrees: { active: () => undefined, record: () => {} }, authorize: () => {}, switchRoute: () => {}, now: () => "2026-11-11T00:00:00Z",
  };
  const deps = {
    rootDir, today: () => "2026-11-11", source: "console", attachments: [], now: () => "2026-11-11T00:00:00Z",
    assignments: { record: () => {}, forCard: () => [] }, taskInfo: () => undefined,
    prepareWorktree: (card: { id: string }) => prepareCardWorktree(prepare, card.id),
    startTask: async () => (order.push("startTask"), { taskId: "task-1111-aaaa", lead: { agent: "codex", machine: "local" } }),
  } as unknown as CardCommandDeps;
  const reply = await runCardCommand(["assign", id, "--worktree", "--coding"], deps);
  assert.deepEqual(order, ["agent.read", "pane.send_keys2", "agent.read", "ready:true", "startTask"]);
  assert.doesNotMatch(reply, /任務沒有啟動/);
  assert.match(reply, new RegExp(`已指派 ${id}`));
});

import { AUTOPICK_USER } from "../src/autopick-wiring.js";
import { parseConsoleCommand } from "../src/console.js";
import { DiscordAdapter, type CommandContext } from "../src/discord.js";
import type { DiscordConfig } from "../src/config.js";
import type { RoutingStore } from "../src/routing.js";

test("handleCommand restricts finding transitions to interactive console and allowlisted Discord users", async () => {
  await withState(async (state, run) => {
    const id = "REQ-20261102-from-console";
    const file = path.join(state, "incoming.md");
    fs.writeFileSync(file, card);
    await run("import", file);
    const store = new CardStore(path.join(state, "cards"));
    assert.ok(store.recordFindings(id, {
      round: 1, scope: "whole", headSha: "a".repeat(40), verdict: "changes_requested",
      findings: ["console", "discord", "rejection"].map((summary) => ({
        severity: "medium", path: "src/example.ts", summary,
      })),
    }, "2026-11-02").ok);
    assert.match(await run("finding", id, "F1", "fixed"), /F1：open → fixed/);

    const config: DiscordConfig = {
      enabled: true, botToken: "", allowedGuildIds: ["test-guild"],
      allowedChannelIds: ["test-channel"], allowedUserIds: ["test-user"],
      messageContent: true, commandPrefix: "herdr", requireMention: false,
    };
    const output: string[] = [];
    const discord = new DiscordAdapter(config, {} as RoutingStore);
    const runtime = (discordConfig: DiscordConfig) => ({
      config: { discord: discordConfig },
      discord: { reply: async (_: unknown, text: string) => { output.push(text); } },
    }) as unknown as Parameters<typeof handleCommand>[3];
    const message = (content: string, id = "test-user", bot = false) => ({
      ...createConsoleContext(() => {}).message,
      author: { id, bot },
      channelId: "test-thread",
      guildId: "test-guild",
      channel: { id: "test-thread", parentId: "test-channel", isThread: () => true },
      content,
    }) as CommandContext["message"];
    const parseDiscord = (content: string, user?: string, bot?: boolean) => {
      const parsed = discord["parseCommand"](message(content, user, bot));
      assert.ok(parsed);
      return parsed;
    };
    const allowed = parseDiscord(`herdr card finding ${id} F2 dismissed 整理  完成`);
    await handleCommand(allowed.name, allowed.args, allowed.context, runtime(config));
    assert.match(output.join("\n"), /F2：open → dismissed.*discord/);
    assert.match(output.join("\n"), /整理  完成/);

    const saved = path.join(state, "cards", `${id}.md`);
    const before = fs.readFileSync(saved);
    const args = ["finding", id, "F3", "fixed"];
    const parsed = parseDiscord(`herdr card ${args.join(" ")}`);
    const refusals: Array<[CommandContext, DiscordConfig]> = [
      [createConsoleContext(() => {}, AUTOPICK_USER), config],
      [createConsoleContext(() => {}, "synthetic"), config],
      [parseDiscord(`herdr card ${args.join(" ")}`, "other-user").context, config],
      [parseDiscord(`herdr card ${args.join(" ")}`, "test-user", true).context, config],
      [{ ...parsed.context, routing: { ...parsed.context.routing, userId: "other-user" } }, config],
      [parsed.context, { ...config, allowedUserIds: [] }],
      [parsed.context, { ...config, allowedGuildIds: [] }],
      [parsed.context, { ...config, allowedChannelIds: [] }],
    ];
    for (const [context, discordConfig] of refusals)
      await assert.rejects(handleCommand("card", args, context, runtime(discordConfig)), /只有互動 console/);

    for (const reason of ["多\n行", "尾端\n", "\n", "尾端\t", "尾端\r", "控制\u0000字元", "a | b"]) {
      const line = `herdr card finding ${id} F3 fixed ${reason}`;
      const console = parseConsoleCommand(line, config.commandPrefix);
      assert.ok(console);
      assert.equal(console.args[4], reason);
      await assert.rejects(run(...console.args), /控制字元/);
      const parsed = parseDiscord(line);
      assert.equal(parsed.args[4], reason);
      await assert.rejects(handleCommand(parsed.name, parsed.args, parsed.context, runtime(config)), /控制字元/);
    }
    assert.deepEqual(fs.readFileSync(saved), before);
  });
});
