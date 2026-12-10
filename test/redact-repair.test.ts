// ISSUE-251 重新開啟後的八項修正（rd-commit、rd-findings、rd-journal、rd-discord、rd-notify、rd-preview、rd-audit、rd-evidence）。
// 全部是明顯的假值，執行時拼接。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ThreadChannel } from "discord.js";
import { DiscordAdapter } from "../src/discord.js";
import { RoutingStore } from "../src/routing.js";
import { agentHeader } from "../src/format.js";
import { commitVerifiedVersion, type CommitTaskView } from "../src/card-commit.js";
import { openCardPullRequest, type PrFlowDeps } from "../src/card-pr-flow.js";
import { CardStore } from "../src/card-store.js";
import { createCardNotifier } from "../src/card-notify.js";
import { runCardCommand, type CardCommandDeps } from "../src/card-command.js";
import { parseAssignmentPlan } from "../src/team-orchestration.js";
import { handoffTaskEvidence, publicText } from "../src/handoff-evidence.js";
import { registerBridgeSecrets, streamAgent } from "../src/main.js";
import { startMachineControlServer } from "../src/machine-control-channel.js";
import { LEDGER_MAX_FILE_BYTES, type Card } from "../src/card.js";
import { DEFAULT_POLICY } from "../src/policy.js";
import {
  clearExactSecrets,
  redactOutbound,
  redactStreamPreview,
  registerExactSecret,
} from "../src/redact-secrets.js";

const cat = (...parts: string[]): string => parts.join("");
const TOKEN = cat("ya", "29.", "FAKE0123456789abcdefXYZ0123456789");
const TAIL = "UNIQUETAILMARK0123456789";
const BOT = cat("MTIzNDU2Nzg5MDEyMzQ1Njc4", ".", "GFAKE0", ".", "fakefakefakefakefakefakefake1");
const EXACT = cat("exact-", "FAKE-secret-value-0123456789-abcdefghijklmnopqrstuvwxyz-0123456789ABCDEF");
const warnings = (t: test.TestContext): string[] => {
  const lines: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => void lines.push(args.join(" ")));
  return lines;
};

// ── rd-commit ──
const commitCard = { id: "REQ-20261210-commit", title: `修正 ${TOKEN}` } as Card;
const commitTask = {
  taskId: "task-1",
  state: "completed",
  coding: {
    stage: "ready-to-integrate",
    versionFingerprint: "fp",
    baseline: { headSha: "a".repeat(40) },
    repository: "/work/repo",
  },
} as unknown as CommitTaskView;

function adapter(t: test.TestContext, sent: unknown[]) {
  const a = new DiscordAdapter(
    {
      enabled: true, botToken: "", allowedGuildIds: [], allowedChannelIds: [], allowedUserIds: [],
      messageContent: true, commandPrefix: "/herdr", requireMention: true, soloThreadNoMention: false,
    },
    new RoutingStore(path.join(os.tmpdir(), "unused-redact-repair-routing.json")),
  );
  t.mock.method(a["client"].channels, "fetch", async () =>
    Object.assign(Object.create(ThreadChannel.prototype), {
      send: async (payload: unknown) => void sent.push(payload),
    }),
  );
  return a;
}

test("rd-commit: card commit refuses a credential title before git add or commit", (t) => {
  const log = warnings(t);
  for (const title of [commitCard.title, `x ${EXACT}`]) {
    clearExactSecrets();
    registerExactSecret("test-secret", EXACT);
    const calls: string[][] = [];
    assert.throws(
      () =>
        commitVerifiedVersion(
          { card: { ...commitCard, title }, branch: "card/b", worktreePath: "/work/repo", task: commitTask },
          {
            git: (_cwd, args) => {
              calls.push(args);
              return args[0] === "rev-parse" ? "card/b\n" : "";
            },
            currentVersion: () =>
              ({ fingerprint: "fp", mode: "uncommitted", deliveryPaths: ["a.txt"], overflow: false }) as never,
          },
        ),
      (e: Error) => !e.message.includes("FAKE") && /機敏/.test(e.message),
    );
    assert.ok(!calls.some((a) => a[0] === "add" || a[0] === "commit"), JSON.stringify(calls));
  }
  clearExactSecrets();
  assert.ok(log.some((l) => /exit=card-commit action=rejected types=google-access-token/.test(l)));
  assert.ok(!log.join("\n").includes("FAKE"));
});

test("rd-commit: card pr (new and existing PR path) refuses a credential title before a git or gh call", async (t) => {
  warnings(t);
  const exec: string[] = [];
  const deps: PrFlowDeps = {
    exec: async (file, args) => {
      exec.push(`${file} ${args.join(" ")}`);
      return { stdout: "" };
    },
    policy: () => ({ status: "loaded", file: "/cfg/p.yml", policy: { default: "L1", projects: {} } }) as never,
    prs: { forCard: () => [], record: () => {}, updateHead: () => {} } as never,
    now: () => "2026-12-10T00:00:00Z",
  };
  const baseCard = {
    id: "REQ-20261210-pr",
    type: "requirement",
    status: "done",
    version: 1,
    created: "2026-12-10",
    updated: "2026-12-10",
    tasks: [],
    body: "# t\n\n## 異動專案\n\n### local:repo\n\n- base：03364e63f79f\n",
  };
  const worktree = { repoPath: "/x/repo", path: "/x/wt", branch: "card/REQ-20261210-pr" };
  for (const title of [`t ${TOKEN}`, `t ${cat("sk", "-ant-api03-", "FAKE0123456789abcdefXYZ")}`]) {
    await assert.rejects(
      openCardPullRequest(deps, { card: { ...baseCard, title } as Card, worktree }),
      (e: Error) => !e.message.includes("FAKE") && /機敏/.test(e.message),
    );
  }
  assert.deepEqual(exec, []);
});

// ── rd-findings ──
function cardStore(t: test.TestContext, id: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "redact-repair-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(root, `${id}.md`),
    `---\nid: ${id}\ntype: requirement\nstatus: draft\ntitle: x\nversion: 1\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n\n# x\n`,
  );
  return { root, store: new CardStore(root) };
}
const onDisk = (root: string): string =>
  fs.readdirSync(root).map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n");

test("rd-discord: header fields are masked before they are shortened (the 24-char cut would hide the token from a later rule)", (t) => {
  warnings(t);
  const header = agentHeader(TOKEN, "wk-" + TOKEN, "w1:p1", TOKEN);
  assert.ok(!header.includes("FAKE") && !header.includes("ya" + "29."), header);
  assert.ok(header.includes("[REDACTED:"));
});

test("rd-discord: model picker, recovery post and attachment display name carry no token; attachment content path is untouched", async (t) => {
  warnings(t);
  const sent: unknown[] = [];
  const a = adapter(t, sent);
  const replies: Array<{ content: string; components: Array<{ components: Array<{ data: { options: Array<{ label: string; value: string }> } }> }> }> = [];
  const message = { reply: async (p: never) => void replies.push(p) } as never;
  await a.showModelPicker(message, { pane_id: "w1:p1", agent: TOKEN, workspace_id: "w1" } as never, [`model-${TOKEN}`]);
  const reply = replies[0];
  const options = reply.components[0].components[0].data.options;
  assert.ok(!JSON.stringify([reply.content, options]).includes("FAKE0123"));
  await a.postRecovery({ discordThreadId: "th", agentName: TOKEN, workspaceId: "w1", paneId: "w1:p1" } as never, "idle");
  const fake = { channel: { send: async (p: unknown) => void sent.push(p) } } as never;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "attach-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "note.txt");
  fs.writeFileSync(file, `keep ${TOKEN}`);
  await a.postFiles(fake, [{ path: file, name: `${TOKEN}.txt` }]);
  const attachments = (sent.at(-1) as { files: Array<{ name: string; attachment: string }> }).files;
  assert.ok(!attachments[0].name.includes("FAKE0123"));
  assert.equal(attachments[0].attachment, file);
  assert.equal(fs.readFileSync(file, "utf8"), `keep ${TOKEN}`);
  assert.ok(!JSON.stringify(sent.slice(0, -1)).includes("FAKE0123"));
});

test("rd-discord: card show masks an old decision before the 1000-char cut", async (t) => {
  warnings(t);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "card-show-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const rootDir = path.join(base, "cards");
  const store = new CardStore(rootDir, { maxFileBytes: LEDGER_MAX_FILE_BYTES });
  store.create({
    id: "REQ-20261210-show", type: "requirement", status: "draft", title: "t", version: 1,
    created: "2026-12-01", updated: "2026-12-01",
    body: `# t\n\n## 決議\n${"字".repeat(985)} ${TOKEN}\n`,
  } as Card);
  const deps = { rootDir, today: () => "2026-12-10", source: "discord", attachments: [], now: () => "2026-12-10T00:00:00Z", policy: () => ({ status: "missing", policy: DEFAULT_POLICY, file: "/p" }) } as unknown as CardCommandDeps;
  const text = await runCardCommand(["show", "REQ-20261210-show"], deps);
  assert.ok(!text.includes("FAKE") && !text.includes("ya" + "29") && !text.includes("XYZ0123"), text);
});

// ── rd-notify ──
test("rd-notify: an old ledger profile name never reaches the Discord or Agent destination; the ledger is not rewritten", async (t) => {
  warnings(t);
  for (const notify of ["discord:12345", "agent:w4:p2:term:codex"]) {
    const id = "REQ-20261210-notify";
    const { root, store } = cardStore(t, id);
    const file = path.join(root, `${id}.md`);
    const read = store.read(id);
    assert.ok(read.ok);
    assert.ok(store.update(id, read.hash, (c) => ({ ...c, notify, status: "ready" })).ok);
    store.appendLog(id, [{ event: "failed", eventId: "old-fail", time: "2026-12-10T00:00:01Z", text: "卡片角色指定無效：lead：profile PLACEHOLDERNAMEPLACEHOLDERNAME 的 model／modelFlag 不合法" }]);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("PLACEHOLDERNAMEPLACEHOLDERNAME", TOKEN));
    const out: string[] = [];
    await createCardNotifier({
      store, now: () => "2026-12-10T00:00:02Z", startedAt: "2026-12-10T00:00:00Z", prUrl: () => undefined,
      discord: async (_t: string, text: string) => void out.push(text),
      pane: async () => ({ pane_id: "w4:p2", terminal_id: "term", agent: "codex", agent_status: "idle" }) as never,
      agent: async (_t: string, text: string) => void out.push(text),
      log: () => {},
    } as never).tick();
    assert.ok(out.length >= 1, notify);
    assert.ok(out.every((text) => !text.includes("FAKE0123")), out.join("\n"));
    assert.ok(out.some((text) => text.includes("[REDACTED:google-access-token]")), out.join("\n"));
    assert.ok(onDisk(root).includes(TOKEN), "history kept");
  }
});

// ── rd-preview ──
test("rd-preview: a registered exact value never appears in every progressive update, and ordinary text is verbatim once complete", (t) => {
  warnings(t);
  clearExactSecrets();
  t.after(() => clearExactSecrets());
  registerExactSecret("test-secret", EXACT);
  for (let len = 1; len <= EXACT.length; len++) {
    const shown = redactStreamPreview(`working ${EXACT.slice(0, len)}`);
    // 前綴太短（< 4）時還看不出是祕密；4 字以上都不能留下原值的片段
    if (len >= 4) assert.ok(!shown.includes(EXACT.slice(0, Math.min(len, 8))), `${len}: ${shown}`);
  }
  assert.equal(redactStreamPreview("edit src/rt.ts"), "edit src/rt.ts");
  assert.equal(redactStreamPreview("see https://example.com//path"), "see https://example.com//path");
  assert.equal(redactStreamPreview("done.\nnext line"), "done.\nnext line");
});

test("rd-preview: a Discord bot token is masked in every progressive update", (t) => {
  warnings(t);
  for (let len = 18; len <= BOT.length; len++) {
    const shown = redactStreamPreview(`x ${BOT.slice(0, len)}`);
    assert.ok(!shown.includes("MTIzNDU2Nzg5MDEyMzQ1Njc4"), `${len}: ${shown}`);
  }
  assert.equal(redactStreamPreview("version 1.2.3 released"), "version 1.2.3 released");
});

test("rd-preview: underscore Markdown around a token keeps the outer markup", (t) => {
  warnings(t);
  assert.equal(redactOutbound(`_${TOKEN}_`, "discord-final"), "_[REDACTED:google-access-token]_");
  assert.equal(redactOutbound(`__${TOKEN}__`, "discord-final"), "__[REDACTED:google-access-token]__");
  assert.equal(redactOutbound(`**${TOKEN}**`, "discord-final"), "**[REDACTED:google-access-token]**");
  assert.equal(redactOutbound(`\`${TOKEN}\``, "discord-final"), "`[REDACTED:google-access-token]`");
  assert.equal(redactOutbound(`_${BOT}_`, "discord-final"), "_[REDACTED:discord-bot-token]_");
  assert.equal(redactOutbound("snake_case_name and _italic_", "discord-final"), "snake_case_name and _italic_");
});

// ── rd-audit ──
test("rd-evidence: the real exact-value registrations (bot token from config, machine-control token at start) mask in the outgoing path", async (t) => {
  warnings(t);
  clearExactSecrets();
  t.after(() => clearExactSecrets());
  const botToken = cat("not-a-pattern-", "FAKE-bot-token-value-0123456789");
  registerBridgeSecrets({ discord: { botToken } });
  const sent: unknown[] = [];
  const a = adapter(t, sent);
  await a.postDirect({ discordGuildId: "g", discordChannelId: "c", discordThreadId: "th" } as never, [`leak ${botToken}`], []);
  assert.ok(!JSON.stringify(sent).includes("FAKE-bot"));
  assert.ok(JSON.stringify(sent).includes("[REDACTED:discord-bot-token]"));

  const dir = fs.mkdtempSync(path.join("/tmp", "mc-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { socketPath: path.join(dir, "run", "mc.sock"), tokenFile: path.join(dir, "state", "token") };
  const stop = await startMachineControlServer({ connectMachine: () => ({ ok: true }), disconnectMachine: () => ({ ok: true }) } as never, env);
  try {
    const token = fs.readFileSync(env.tokenFile, "utf8");
    assert.equal(redactOutbound(`t ${token}`, "discord-send"), "t [REDACTED:machine-control-token]");
  } finally {
    stop();
  }
});

test("rd-evidence: the real streamAgent progress edits never carry a full, tail-cut or half-written secret, and plain preview text is verbatim", async (t) => {
  warnings(t);
  clearExactSecrets();
  t.after(() => clearExactSecrets());
  registerExactSecret("test-secret", EXACT);
  for (const [preview, plain] of [
    [`working ${TOKEN}`, "working"],
    [`working ${EXACT.slice(0, 40)}`, "working"],
    [`k`.repeat(1480) + ` ${TOKEN}`, ""],
    [`edit src/rt.ts`, "edit src/rt.ts"],
  ] as const) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const agent = { terminal_id: "term", pane_id: "w2:p1", workspace_id: "w2", tab_id: "w2:t1", agent: "codex", agent_status: "working" };
    const cards: string[] = [];
    const finals: string[] = [];
    const runtime = {
      config: { streamIntervalMs: 2000, outputLines: 40 },
      herdr: { listAgentsWithWorkspaceNames: async () => [agent], readAgent: async () => preview },
      discord: {
        editProgress: async (_m: unknown, text: string) => void cards.push(text),
        postOutput: async (_m: unknown, text: string) => void finals.push(text),
      },
    } as unknown as Parameters<typeof streamAgent>[2];
    const transcript = { poll: async () => {}, turn: { completed: true, final: "done", preview } } as unknown as Parameters<typeof streamAgent>[5];
    const task = streamAgent(agent, {} as Parameters<typeof streamAgent>[1], runtime, "question", "", transcript);
    t.mock.timers.tick(2000);
    await task;
    const all = cards.join("\n");
    assert.ok(cards.length > 0);
    assert.ok(!all.includes("FAKE") && !all.includes("ya" + "29") && !all.includes(EXACT.slice(0, 12)), all);
    if (plain) assert.ok(all.includes(plain), all);
    t.mock.timers.reset();
  }
});

test("rd-findings: a credential in a finding summary is omitted, in a path rejects the batch, normal findings stay verbatim", (t) => {
  const log = warnings(t);
  const id = "REQ-20261210-find";
  const { root, store } = cardStore(t, id);
  const batch = (path: string, summary: string) => ({
    round: 1, scope: "whole", headSha: "abc1234", verdict: "changes_requested" as const,
    findings: [{ severity: "high" as const, path, summary }],
  });
  const ok = store.recordFindings(id, batch("src/a.ts", `leak ${TOKEN}`), "2026-12-10");
  assert.ok(ok.ok);
  assert.ok(!onDisk(root).includes("FAKE0123"));
  const rejected = store.recordFindings(id, { ...batch(TOKEN, "x"), round: 2 }, "2026-12-10");
  assert.equal(rejected.ok, false);
  assert.ok(!onDisk(root).includes("FAKE0123"));
  const plain = store.recordFindings(id, { ...batch("src/b.ts", "邏輯錯誤：沒有檢查 null"), round: 3 }, "2026-12-10");
  assert.ok(plain.ok);
  assert.ok(onDisk(root).includes("邏輯錯誤：沒有檢查 null"));
  assert.ok(log.some((l) => /exit=card-findings action=omitted types=google-access-token/.test(l)));
  assert.ok(log.some((l) => /exit=card-findings action=rejected types=google-access-token/.test(l)));
});

// ── rd-journal ──
test("rd-journal: Lead instruction is masked in the parsed plan; routing values are kept", (t) => {
  warnings(t);
  const plan = parseAssignmentPlan(
    JSON.stringify({ assignments: [{ id: "a1", workerPaneId: "w1:p2", instruction: `do it ${TOKEN}`, dependsOn: [] }] }),
  );
  assert.ok(!JSON.stringify(plan).includes("FAKE0123"));
  assert.equal(plan.assignments[0].id, "a1");
  assert.equal(plan.assignments[0].workerPaneId, "w1:p2");
  assert.match(plan.assignments[0].instruction, /do it \[REDACTED:google-access-token\]/);
});

test("rd-journal: handing off an old journal masks every field, even right after a JSON newline escape and across truncation", (t) => {
  warnings(t);
  const old = {
    taskId: "task-old",
    state: "completed",
    originalPrompt: `prompt\n${TOKEN}`,
    lead: { terminal_id: "term" },
    assignments: [
      { plan: { id: "a1" }, state: "done", report: `report\n${TOKEN}\n${TAIL}`, blocker: `b\n${TOKEN}`, agent: { terminal_id: "term" } },
    ],
    synthesis: `syn\n${TOKEN}`,
    recovery: { note: `r\n${TOKEN}` },
  };
  const json = handoffTaskEvidence([old as never], "term");
  assert.ok(!json.includes("FAKE0123") && !json.includes("ya" + "29"), json);
  assert.ok(json.includes(TAIL));
  assert.ok(json.includes("task-old"));
  // 之後的 publicText 截斷不會留下殘尾
  const cut = publicText(`${"p".repeat(40)} ${TOKEN}`, 70);
  assert.ok(!cut.includes("FAKE0123") && !cut.includes("XYZ0123456789"));
});

// ── rd-discord ──

test("rd-audit: omitted ledger reasons, rejected ledger appends and rejected PRs log the real exit and type, never the value", async (t) => {
  const log = warnings(t);
  const id = "REQ-20261210-audit";
  const { store } = cardStore(t, id);
  assert.ok(store.recordEvent(id, { event: "failed", code: "x_failed", reason: `boom ${TOKEN}`, time: "2026-12-10T00:00:00Z", eventId: "e1" } as never).ok);
  const refused = store.appendLog(id, [{ time: "2026-12-10T00:00:01Z", eventId: "e2", text: `leak ${TOKEN}` } as never]);
  assert.equal(refused.ok, false);
  const { createPullRequest } = await import("../src/github.js");
  await assert.rejects(
    createPullRequest(async () => ({ stdout: "" }), { owner: "o", name: "r" } as never, { base: "main", head: "card/REQ-20261210-ab", title: `t ${TOKEN}`, body: "ok" }),
    (e: Error) => !e.message.includes("FAKE"),
  );
  const joined = log.join("\n");
  assert.match(joined, /exit=card-ledger action=omitted types=google-access-token/);
  assert.match(joined, /exit=card-ledger action=rejected types=google-access-token/);
  assert.match(joined, /exit=pull-request action=rejected types=google-access-token/);
  assert.ok(!joined.includes("FAKE") && !joined.includes("blocked"));
});

// ── rd-evidence ──
