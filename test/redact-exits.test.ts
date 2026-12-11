import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ThreadChannel } from "discord.js";
import { DiscordAdapter } from "../src/discord.js";
import { RoutingStore } from "../src/routing.js";
import { splitDiscordText } from "../src/format.js";
import { splitFinalMarkdown } from "../src/final-format.js";
import { rollingPreview } from "../src/response-stream.js";
import { redactStreamPreview } from "../src/redact-secrets.js";
import { boundedHandoffSummary } from "../src/handoff-summary.js";
import { parseCodingResult } from "../src/coding-workflow.js";
import { bounded } from "../src/team-orchestration.js";
import { createPullRequest, type Exec } from "../src/github.js";
import { CardStore } from "../src/card-store.js";

// 全部是明顯的假值，執行時拼接。
const cat = (...parts: string[]): string => parts.join("");
const TOKEN = cat("ya", "29.", "FAKE0123456789abcdefXYZ0123456789");
const ANTHROPIC = cat("sk", "-ant-api03-", "FAKE0123456789abcdefXYZ0123456789");
const mute = (t: test.TestContext) => t.mock.method(console, "warn", () => {});

function adapter(t: test.TestContext, sent: unknown[]) {
  const a = new DiscordAdapter(
    {
      enabled: true,
      botToken: "",
      allowedGuildIds: [],
      allowedChannelIds: [],
      allowedUserIds: [],
      messageContent: true,
      commandPrefix: "/herdr",
      requireMention: true,
      soloThreadNoMention: false,
    },
    new RoutingStore(path.join(os.tmpdir(), "unused-redact-routing.json")),
  );
  t.mock.method(a["client"].channels, "fetch", async () =>
    Object.assign(Object.create(ThreadChannel.prototype), {
      send: async (payload: unknown) => {
        sent.push(payload);
      },
    }),
  );
  return a;
}
const text = (sent: unknown[]): string =>
  sent.map((p) => (typeof p === "string" ? p : (p as { content: string }).content)).join("\n");

test("splitDiscordText masks a token that would straddle the chunk boundary", (t) => {
  mute(t);
  const input = "x".repeat(1880) + " " + TOKEN + " tail";
  const chunks = splitDiscordText(input, 1900);
  const joined = chunks.join("\n");
  assert.ok(!joined.includes("ya" + "29"));
  assert.ok(!joined.includes("FAKE0123"));
  assert.ok(joined.includes("[REDACTED:google-access-token]"));
});

test("splitFinalMarkdown masks tokens at the in-line 1750 cut and keeps normal text verbatim", (t) => {
  mute(t);
  for (const offset of [1740, 1745, 1750, 1755, 1760]) {
    const chunks = splitFinalMarkdown("y".repeat(offset) + " " + TOKEN + " end");
    const joined = chunks.join("");
    assert.ok(!joined.includes("FAKE0123"), `offset ${offset}`);
    assert.ok(!joined.includes("ya" + "29"), `offset ${offset}`);
  }
  const plain = "第一行\n```ts\nconst a = 1;\n```\n結尾\n";
  assert.equal(splitFinalMarkdown(plain).join(""), plain);
});

test("Discord adapter payloads: postDirect, postToChannel, postRecoveredOutput, postOutput, editProgress, reply", async (t) => {
  mute(t);
  const sent: unknown[] = [];
  const a = adapter(t, sent);
  const target = { discordGuildId: "g", discordChannelId: "c", discordThreadId: "th" };
  await a.postDirect(target as never, [`direct ${TOKEN}`], []);
  await a.postToChannel({ send: async (p) => void sent.push(p) }, [`chan ${ANTHROPIC}`], []);
  await a.postRecoveredOutput("th", `recovered ${TOKEN}`);
  const edits: string[] = [];
  const fake = {
    channel: { send: async (p: unknown) => void sent.push(p) },
    edit: async (p: { content: string }) => void edits.push(p.content),
    reply: async (p: { content: string }) => {
      sent.push(p);
      return fake;
    },
  };
  await a.postOutput(fake as never, `out ${TOKEN}`);
  await a.editProgress(fake as never, `progress ${TOKEN}`);
  await a.reply(fake as never, `reply ${ANTHROPIC}`);
  const all = text(sent) + edits.join("\n");
  assert.ok(!all.includes("FAKE0123"), all);
  assert.ok(!all.includes("ya" + "29."));
  assert.ok(!all.includes("sk" + "-ant"));
  assert.equal((all.match(/\[REDACTED:/g) ?? []).length, 6);
});

test("streaming preview: complete, tail-cut and half-written tokens never reach the message", (t) => {
  mute(t);
  const render = (s: string) => rollingPreview(redactStreamPreview(s));
  // 完整 token
  assert.ok(!render(`a ${TOKEN} b`).includes("FAKE0123"));
  // 被 1500 字尾端切過：token 在最前面被切掉一部分
  const cut = render(TOKEN + " " + "z".repeat(1460));
  assert.ok(!cut.includes("FAKE0123") && !cut.includes("ya" + "29"));
  const tailCut = render("k".repeat(1480) + " " + TOKEN);
  assert.ok(!tailCut.includes("FAKE0123"));
  // 只輸出一半：前綴被換掉，下一次更新完整後也被遮蔽
  assert.ok(!render("working " + TOKEN.slice(0, 12)).includes("ya" + "29"));
  assert.ok(!render("working " + TOKEN).includes("ya" + "29"));
  // 沒有 token 時逐字不變
  assert.equal(render("plain progress\nline 2"), "plain progress\nline 2");
});

test("createPullRequest refuses a title or body containing a token and never calls gh", async (t) => {
  mute(t);
  const calls: string[][] = [];
  const exec: Exec = async (_file, args) => {
    calls.push(args);
    return { stdout: "https://github.com/o/r/pull/1\n" };
  };
  const repo = { owner: "o", name: "r" } as never;
  for (const input of [
    { title: `t ${TOKEN}`, body: "ok" },
    { title: "ok", body: `b ${ANTHROPIC}` },
  ])
    await assert.rejects(
      createPullRequest(exec, repo, { base: "main", head: "card/REQ-20261103-ab", ...input }),
      (e: Error) => !e.message.includes("FAKE0123") && /credential/.test(e.message),
    );
  assert.equal(calls.length, 0);
});

test("handoff summary, team bounded and coding report summaries are masked before truncation", (t) => {
  mute(t);
  const h = boundedHandoffSummary("a\n" + "p".repeat(40) + " " + TOKEN, TOKEN.length - 5 + 40);
  assert.ok(!h.includes("FAKE0123"));
  const b = bounded("q".repeat(10) + " " + TOKEN, 20);
  assert.ok(!b.includes("FAKE0123") && !b.includes("ya" + "29"));
  const report = `{"codingResult":{"kind":"diagnose","findings":[{"id":"f1","summary":"leak ${TOKEN}"}]}}`;
  const parsed = parseCodingResult(report);
  assert.ok(parsed);
  assert.ok(!JSON.stringify(parsed).includes("FAKE0123"));
});

test("card ledger: recordEvent omits a token reason and appendLog refuses it; file has no raw value", (t) => {
  mute(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "redact-card-"));
  const id = "REQ-20261101-alpha";
  const file = path.join(root, `${id}.md`);
  fs.writeFileSync(
    file,
    `---\nid: ${id}\ntype: requirement\nstatus: draft\ntitle: x\nversion: 1\ncreated: 2026-11-01\nupdated: 2026-11-01\n---\n\n# x\n`,
  );
  const store = new CardStore(root);
  const event = { event: "failed", code: "x_failed", reason: `boom ${TOKEN}`, time: "2026-12-10T00:00:00Z", eventId: "e1" } as const;
  assert.ok(store.recordEvent(id, event).ok);
  const raw = store.appendLog(id, [{ time: "2026-12-10T00:00:01Z", eventId: "e2", text: `leak ${ANTHROPIC}` } as never]);
  assert.equal(raw.ok, false);
  const onDisk = fs.readdirSync(root).map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n");
  assert.ok(!onDisk.includes("FAKE0123"));
  assert.ok(onDisk.includes("內容已省略"));
});
