import test from "node:test";
import assert from "node:assert/strict";
import {
  agentDisplayName,
  latestAgentResponse,
  modelCommandFor,
  modelOptionsFor,
  normalizeTerminalResponse,
} from "../src/cli-adapter.js";

test("latestAgentResponse keeps a long Codex response intact", () => {
  const prompt = "please inspect the bridge";
  const response = "answer line\n".repeat(600);
  const output = `before\n› ${prompt}\n${response}`;

  assert.equal(
    latestAgentResponse("codex", prompt, output, "before"),
    response.trim(),
  );
});

test("latestAgentResponse uses the OpenCode prompt boundary", () => {
  const prompt = "inspect the bridge";
  const output = `before\n> ${prompt}\nOpenCode response\n`;

  assert.equal(
    latestAgentResponse("opencode", prompt, output, "before"),
    "OpenCode response",
  );
});

const grokBox = (body: string) => ` ┌                         ┐
${body
  .split("\n")
  .map((line, i) => ` │   ${line}${i === 0 ? "   2:13 PM" : ""}  │`)
  .join("\n")}
 └                         ┘
 Worked for 9.6s
 ╭──────────╮
 │ ❯        │
 ╰──────────╯`;

test("Grok extracts a changed answer box despite truncated prompt echo", () => {
  assert.equal(
    latestAgentResponse(
      "grok",
      "long prompt",
      grokBox("new answer"),
      grokBox("old answer"),
    ),
    "new answer",
  );
  assert.equal(
    latestAgentResponse(
      "grok",
      "long prompt",
      grokBox("old answer"),
      grokBox("old answer"),
    ),
    "",
  );
});

const grokPlain = (body: string) =>
  `     ❯ truncated probe…   2:18 PM\n\n${body
    .split("\n")
    .map((line, i) => `     ${line}${i === 0 ? "   2:18 PM" : ""}     █`)
    .join("\n")}\n\n     Worked for 6.2s     █`;

for (const [name, render] of [
  ["boxed", grokBox],
  ["unboxed", grokPlain],
] as const) {
  // 期限 10 ms（200 是讀取行數）。用注入的時鐘，結果不依賴機器速度。
  for (const elapsed of [9, 10])
  test(`Grok ${name} turn survives timestamps and wrapped markers (${elapsed} ms of 10)`, async () => {
    const { runTeamTurn } = await import("../src/team-turn.js");
    const agent = {
      pane_id: "p",
      tab_id: "tab",
      terminal_id: "t",
      workspace_id: "w",
      agent: "grok",
      agent_status: "idle" as const,
    };
    let output = grokBox("old answer");
    let now = 0;
    const clock = {
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
      },
    };
    const port = {
      readAgent: async () => output,
      promptAgent: async (_target: string, prompt: string) => {
        now += elapsed;
        const begin = prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
        const end = prompt.match(/BRIDGE_END_[a-f0-9]+/)![0];
        output = render(
          `${begin.slice(0, 35)}\n${begin.slice(35)} GROK_ADAPTER_OK\n${end.slice(0, 35)}\n${end.slice(35)}`,
        );
      },
      waitAgent: async () => agent,
      listAgentsWithWorkspaceNames: async () => [agent],
    };
    const turn = runTeamTurn(agent, "probe", port, 10, 200, {
      promptRetry: { clock },
    });
    if (elapsed < 10) assert.equal((await turn).text, "GROK_ADAPTER_OK");
    else await assert.rejects(turn, /no verified completion/);
  });
}

test("Grok preserves code indentation and ignores input, chrome and incomplete boxes", () => {
  const answer = "```ts\n  const n = 1;\n```\n│ quoted border";
  assert.equal(
    latestAgentResponse(
      "grok",
      "probe",
      `\x1b[32m${grokBox(answer)}\x1b[0m`,
      "",
    ),
    answer,
  );
  assert.equal(
    latestAgentResponse("grok", "probe", "│ ❯ probe │\nWorked for 1s", ""),
    "",
  );
  assert.equal(
    latestAgentResponse("grok", "probe", "┌    ┐\n │   partial │", ""),
    "",
  );
  assert.equal(
    latestAgentResponse(
      "grok",
      "probe",
      grokBox("old").replace("2:13 PM", "2:14 PM"),
      grokBox("old"),
    ),
    "",
  );
  assert.equal(
    latestAgentResponse(
      "grok",
      "probe",
      grokBox("old"),
      grokBox("old") + "\n" + grokBox("new"),
    ),
    "",
  );
});

test("Grok unboxed completed response excludes prompt, clock and scrollbar", () => {
  const output =
    "     ❯ probe     2:18 PM\n       wrapped prompt…\n\n     ◆ Thought for 1.2s\n\n     answer     2:18 PM\n       indented code      █\n\n     Worked for 6.2s    █\n │ ❯ │";
  assert.equal(
    latestAgentResponse("grok", "probe", output, ""),
    "answer\n  indented code",
  );
  assert.equal(latestAgentResponse("grok", "probe", output, output), "");
  assert.equal(
    latestAgentResponse(
      "grok",
      "probe",
      output.replace("Worked for", "Working for"),
      "",
    ),
    "",
  );
});

// Synthetic Claude terminal fixtures, not a captured live answer.
const claudeScreen = (prompt: string, body: string) =>
  `Claude Code v2.1.289\n❯ ${prompt}\n\n⏺ ${body.split("\n").join("\n  ")}\n\n✻ Worked for 2s\n────────────────────\n❯\n────────────────────\n  ⏵⏵ auto mode on (shift+tab to cycle)`;

test("Claude model picker uses Claude aliases and keeps explicit model names", () => {
  for (const kind of ["claude", "Claude", "claude-code"]) {
    assert.deepEqual(modelOptionsFor(kind), ["sonnet", "opus", "haiku"]);
    assert.equal(modelCommandFor(kind, "sonnet"), "/model sonnet");
    assert.equal(
      modelCommandFor(kind, "claude-sonnet-5-5"),
      "/model claude-sonnet-5-5",
    );
  }
});

test("Claude extracts multiline prompt replies and preserves code indentation", () => {
  const prompt = "inspect the bridge\n\nand report";
  const answer = "Result\n```ts\n  const n = 1;\n```\n> quoted text";
  assert.equal(
    latestAgentResponse(
      "claude",
      prompt,
      claudeScreen("inspect the bridge\n  \n  and report", answer),
      "",
    ),
    answer,
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      "inspect the bridge and report",
      claudeScreen("inspect the bridge\n  \n  and report", answer),
      "",
    ),
    answer,
  );
});

test("Claude rejects prompt-only output, unrelated turns and redraws of old answers", () => {
  const old = claudeScreen("probe", "old answer");
  assert.equal(latestAgentResponse("claude", "probe", old, old), "");
  assert.equal(
    latestAgentResponse("claude", "probe", old.replace("2s", "3s"), old),
    "",
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      "probe",
      claudeScreen("another prompt", "other answer"),
      "",
    ),
    "",
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      "probe",
      "❯ probe\n────────────────────\n❯\n  ? for shortcuts",
      "",
    ),
    "",
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      "probe",
      "Claude Code\n⏺ historical answer",
      "",
    ),
    "",
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      "probe",
      old + "\n❯ another prompt\n\n⏺ other answer",
      old,
    ),
    "",
  );
});

test("Claude baseline overlap extracts new blocks but never guesses after history loss", () => {
  const baseline = "❯ probe\n\n⏺ First step";
  assert.equal(
    latestAgentResponse(
      "claude",
      "probe",
      baseline + "\n\n⏺ New answer",
      baseline,
    ),
    "First step\n\nNew answer",
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      "probe",
      "⏺ First step\n\n⏺ New answer",
      baseline,
    ),
    "New answer",
  );
  assert.equal(
    latestAgentResponse("claude", "probe", "⏺ unrelated answer", baseline),
    "",
  );
});

test("Claude shared turn normalization excludes prompt, tool results and input chrome", () => {
  assert.equal(
    normalizeTerminalResponse(
      "claude",
      "❯ probe\n\n⏺ Bash(BRIDGE_BEGIN_fake BRIDGE_END_fake)\n  ⎿  tool result\n     BRIDGE_BEGIN_fake\n     BRIDGE_END_fake\n\n⏺ Public answer\n  next line\n────────────────────\n❯ draft\n  input continuation",
    ),
    "Public answer\nnext line",
  );
});

test("Claude terminal answers reach the shared Team turn receiver", async () => {
  const { runTeamTurn } = await import("../src/team-turn.js");
  const agent = {
    pane_id: "p",
    tab_id: "tab",
    terminal_id: "t",
    workspace_id: "w",
    agent: "claude",
    agent_status: "idle" as const,
  };
  let output = claudeScreen("old", "old answer");
  const port = {
    readAgent: async () => output,
    promptAgent: async (_target: string, prompt: string) => {
      const begin = prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
      const end = prompt.match(/BRIDGE_END_[a-f0-9]+/)![0];
      output = claudeScreen(
        prompt.replace(/\n/g, "\n  "),
        `${begin.slice(0, 30)}\n${begin.slice(30)}\nCLAUDE_ADAPTER_OK\n${end.slice(0, 30)}\n${end.slice(30)}`,
      );
    },
    waitAgent: async () => agent,
    listAgentsWithWorkspaceNames: async () => [agent],
  };
  assert.equal(
    (await runTeamTurn(agent, "probe", port, 50, 200)).text,
    "CLAUDE_ADAPTER_OK",
  );
});

test("Claude tools cannot complete a Team turn by echoing its markers", async () => {
  const { runTeamTurn } = await import("../src/team-turn.js");
  const agent = {
    pane_id: "p",
    tab_id: "tab",
    terminal_id: "t",
    workspace_id: "w",
    agent: "claude",
    agent_status: "idle" as const,
  };
  let output = "";
  const port = {
    readAgent: async () => output,
    promptAgent: async (_target: string, prompt: string) => {
      const begin = prompt.match(/BRIDGE_BEGIN_[a-f0-9]+/)![0];
      const end = prompt.match(/BRIDGE_END_[a-f0-9]+/)![0];
      output = `❯ ${prompt.replace(/\n/g, "\n  ")}\n\n⏺ Bash(echo ${begin} TOOL_ONLY ${end})\n  ⎿  ${begin}\n     TOOL_ONLY\n     ${end}`;
    },
    waitAgent: async () => agent,
    listAgentsWithWorkspaceNames: async () => [agent],
  };
  await assert.rejects(
    runTeamTurn(agent, "probe", port, 20, 200),
    /no verified completion/,
  );
});

// Reproduces the observed 2026-10-05 narrow Claude 2.1.289 viewport.
test("Claude correlates Chinese and word-internal soft wraps without inventing spaces", () => {
  const prompt =
    "這是一般回覆相容性測試，請不要讀寫檔案或使用工具，也不要呼叫其他Agent，僅回答CLAUDE_SINGLE_OK。";
  const output =
    "❯ 這是一般回覆相容性測試，請不要讀寫檔案或使用工具\n  ，也不要呼叫其他Agent，僅回答CLAUDE_SINGLE_OK。\n\n● CLAUDE_SINGLE_OK\n\n✻ Worked for 4s · done 上午11:10\n────────────────────\n❯\n────────────────────\n  ⏵⏵ auto mode on";
  assert.equal(
    latestAgentResponse("claude", prompt, output, ""),
    "CLAUDE_SINGLE_OK",
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      "inspect the implementation",
      claudeScreen("inspect the implemen\n  tation", "okay"),
      "",
    ),
    "okay",
  );
  assert.equal(
    latestAgentResponse(
      "claude",
      prompt.replace("不要讀寫", "請讀寫"),
      output,
      "",
    ),
    "",
  );
});

test("Claude matches an echoed prompt whose image paths became [Image #n] attachments", () => {
  const prompt =
    '1.png qxb pdf的pass應該要像2.png pass一樣是的藍色\n\n使用者附圖（本機檔案）：\n"/work/.herdr-discord-bridge/attachments/message-XroCNb/1.png"\n"/work/.herdr-discord-bridge/attachments/message-XroCNb/2.png"\n請使用圖片檢視工具讀取這些檔案；若無法讀取，請明確告知，不要假設已看見圖片。';
  const screen =
    "Claude Code v2.1.289\n❯ [Image #1] [Image #2]1.png qxb pdf的pass應該要像2.png pass一樣是的藍色\n  使用者附圖（本機檔案）：\n  請使用圖片檢視工具讀取這些檔案；若無法讀取，請明確告知，不要假設已看見圖片。\n  ⎿  [Image #1]\n  ⎿  [Image #2]\n\n● 檔案裡已經有，所以這次沒再改程式。\n\n✻ Worked for 4m 54s\n────────────────────\n❯\n────────────────────\n  ⏵⏵ auto mode on (shift+tab to cycle)";
  assert.equal(
    latestAgentResponse("claude", prompt, screen, ""),
    "檔案裡已經有，所以這次沒再改程式。",
  );
});

const claudeBox = (draft: string) =>
  `${"─".repeat(40)}\n❯ ${draft}\n${"─".repeat(40)}\n  ⏵⏵ auto mode on (shift+tab to cycle)`;

test("Claude ignores a next-message draft in the input box and a tool summary after the echo", () => {
  const screen = [
    "❯ clone repo",
    "",
    "  Ran 1 shell command",
    "",
    "⏺ cloned the repo.",
    "",
    "✻ Brewed for 1m · done 1:50 PM",
    "",
    claudeBox("next question"),
  ].join("\n");
  assert.equal(
    latestAgentResponse("claude", "clone repo", screen, "old screen"),
    "cloned the repo.",
  );
});

test("Claude recovers a long answer whose prompt echo scrolled out of a visible-only read", () => {
  const clipped = [
    "",
    "  step two of the long answer",
    "",
    "⏺ closing paragraph",
    "",
    "✻ Baked for 10s · done 1:53 PM",
    "",
    claudeBox("next question"),
  ].join("\n");
  const baseline = "⏺ previous answer\n\n" + claudeBox("");
  const text = latestAgentResponse(
    "claude",
    "long question",
    clipped,
    baseline,
  );
  assert.match(text, /step two of the long answer/);
  assert.match(text, /closing paragraph/);
});

// Synthetic pi TUI fixtures modelled on a 2026-10-19 pi 1.2.0 screen read: no
// glyph before user/assistant text, ` $ cmd`/` Took` tool blocks, rule-framed input box.
const rule = "─".repeat(40);
const piScreen = (prompt: string, body: string, draft = "") =>
  [
    ` ${prompt.split("\n").join("\n ")}`,
    "",
    " $ git status --short",
    "",
    "  M src/a.ts",
    "",
    " Took 1.2s",
    "",
    ` ${body.split("\n").join("\n ")}`,
    "",
    rule,
    draft,
    rule,
    "~/wk/demo (main)",
    "↑1k ↓2k $0.01 (sub)    (openai-codex) gpt-6.1-sol • medium",
  ].join("\n");

test("pi extracts the reply after its prompt echo, minus tool blocks and chrome", () => {
  const answer = "Done.\n```ts\n  const n = 1;\n```";
  assert.equal(
    latestAgentResponse(
      "pi",
      "check status",
      piScreen("check status", answer),
      "",
    ),
    answer,
  );
  assert.equal(modelCommandFor("pi", "gpt-6.1-sol"), "/model gpt-6.1-sol");
  assert.equal(
    normalizeTerminalResponse("pi", piScreen("p", "hello")).includes("Took"),
    false,
  );
});

test("pi tolerates soft-wrapped prompt echoes and ignores the input-box draft", () => {
  const screen = piScreen(
    "inspect the bri\ndge and report",
    "ok",
    "next draft",
  );
  assert.equal(
    latestAgentResponse("pi", "inspect the bridge and report", screen, ""),
    "ok",
  );
});

test("pi rejects redraws of an old answer and unrelated prompts", () => {
  const old = piScreen("probe", "old answer");
  assert.equal(latestAgentResponse("pi", "probe", old, old), "");
  assert.equal(
    latestAgentResponse(
      "pi",
      "probe",
      old.replace("Took 1.2s", "Took 1.3s"),
      old,
    ),
    "",
  );
  assert.equal(latestAgentResponse("pi", "probe", "", ""), "");
});

test("pi keeps a reply that follows an unfinished tool header", () => {
  const screen = " go\n\n $ sleep 5\n\n Working\n";
  assert.equal(latestAgentResponse("pi", "go", screen, ""), "Working");
});

test("conversationMovedPast detects a newer user input line after the prompt", async () => {
  const { conversationMovedPast } = await import("../src/cli-adapter.js");
  const screen = "❯ gemma4呢\n\n⏺ 回答\n\n❯ 開新分支 feat/roleplay\n";
  assert.equal(conversationMovedPast("gemma4呢", screen), true);
  assert.equal(
    conversationMovedPast("gemma4呢", "❯ gemma4呢\n\n⏺ 回答\n\n❯ \n"),
    false,
  );
  assert.equal(conversationMovedPast("不在畫面", screen), false);
});

test("agy multi-line prompt echo with indented continuation still yields the answer", async () => {
  const { latestAgentResponse } = await import("../src/cli-adapter.js");
  const prompt =
    'Webui修圖想多增加一個功能\n\n使用者附圖（本機檔案）：\n"/p/1.png"\n請使用圖片檢視工具讀取這些檔案；若無法讀取，請明確告知，不要假設已看見圖片。';
  const screen = [
    "舊回覆內容",
    "────────────────",
    "> Webui修圖想多增加一個功能",
    "",
    "  使用者附圖（本機檔案）：",
    '  "/p/1.png"',
    "  請使用圖片檢視工具讀取這些檔案；若無法讀取，請明確告知，不要假設已看見圖片。",
    "────────── Conversation compacted ──────────",
    "",
    "○ Thought for 14m",
    "  已完成所有程式碼的清理與測試。",
  ].join("\n");
  const out = latestAgentResponse("agy", prompt, screen, "");
  assert.match(out, /已完成所有程式碼的清理與測試/);
  assert.doesNotMatch(out, /使用者附圖|舊回覆內容/);
});

test("claude turn footer detection and update banner removal (ISSUE-040)", async () => {
  const { claudeTurnComplete, latestAgentResponse } =
    await import("../src/cli-adapter.js");
  const rule = "─".repeat(40);
  const box = `${rule}\n❯ \n${rule}\n  ⏵⏵ auto mode on`;
  const streaming = `❯ 問題\n\n⏺ 接下來：\n  1. 第一點\n  2.\n          Update available! Run: brew upgrade claude-code\n${box}`;
  const done = `❯ 問題\n\n⏺ 接下來：\n  1. 第一點\n  2. 第二點\n\n✻ Cogitated for 10m 56s · done 下午1:04\n          Update available! Run: brew upgrade claude-code\n${box}`;
  assert.equal(claudeTurnComplete(streaming), false);
  assert.equal(claudeTurnComplete(done), true);
  const text = latestAgentResponse("claude", "問題", done, "");
  assert.match(text, /2\. 第二點/);
  assert.doesNotMatch(text, /Update available/);
  assert.doesNotMatch(
    latestAgentResponse("claude", "問題", streaming, ""),
    /Update available/,
  );
});

test("stableScreen ignores a blinking Claude input cursor and trailing whitespace", async () => {
  const { stableScreen } = await import("../src/cli-adapter.js");
  const rule = "─".repeat(40);
  const screen = (cursor: string, answer = "answer") =>
    [
      `⏺ ${answer}`,
      "",
      "✻ Baked for 16s",
      rule,
      cursor,
      rule,
      "  ⏵⏵ auto mode on",
    ].join("\n");
  assert.equal(
    stableScreen("claude", screen("❯")),
    stableScreen("claude", screen("❯ ")),
  );
  assert.notEqual(
    stableScreen("claude", screen("❯")),
    stableScreen("claude", screen("❯", "answer 2")),
  );
  assert.equal(stableScreen("agy", "a  \nb \n\n"), "a\nb");
});

test("claude turn footer followed by a recap line still counts as complete (ISSUE-044)", async () => {
  const { claudeTurnComplete, latestAgentResponse } =
    await import("../src/cli-adapter.js");
  const rule = "─".repeat(40);
  const box = `${rule}\n❯ \n${rule}\n  ⏵⏵ auto mode on`;
  const done = `❯ 問題\n\n⏺ 答案\n\n✻ Brewed for 22s · done 上午9:46\n\n※ recap: 目標是讓 Herdr 同時顯示與轉傳\n${box}`;
  assert.equal(claudeTurnComplete(done), true);
  assert.doesNotMatch(latestAgentResponse("claude", "問題", done, ""), /recap/);
});

test("display names use the adapter's existing CLI identity and preserve roles", () => {
  assert.equal(
    agentDisplayName({ kind: "Claude Code", role: "reviewer" }),
    "claude·reviewer",
  );
  assert.equal(
    agentDisplayName({ kind: "antigravity", role: "worker" }),
    "agy·worker",
  );
  assert.equal(agentDisplayName({ kind: "pi", role: "agent" }), "pi·agent");
});

// ISSUE-115：codex 在 linked worktree 要能寫自己的 git 目錄；只加這一個 --add-dir。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  CODEX_ADD_DIR_IGNORED,
  detectIgnoredAddDir,
  extraLaunchArgsFor,
  levelArgsFor,
  type GitDirs,
} from "../src/cli-adapter.js";

const RELAXING = [
  "--dangerously-bypass-approvals-and-sandbox",
  "-a",
  "--ask-for-approval",
  "--approve-for-me",
  "-s",
  "--sandbox",
  "danger-full-access",
];

function realTmp(name: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));
}
function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, {
    cwd,
    stdio: "ignore",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
  });
}
/** 拋棄式 repo＋linked worktree；回傳各路徑（全部 realpath）。 */
export function makeLinkedWorktree() {
  const root = realTmp("hdb-wt-");
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i");
  const wt = path.join(root, "wt");
  git(repo, "worktree", "add", "-q", wt, "-b", "side");
  return { root, repo, wt, gitDir: path.join(repo, ".git", "worktrees", "wt") };
}

test("codex in a real linked worktree gets exactly one --add-dir with that worktree's git dir", () => {
  const { wt, gitDir } = makeLinkedWorktree();
  const args = extraLaunchArgsFor("codex", wt);
  assert.deepEqual(args, ["--add-dir", gitDir]);
  assert.equal(args.filter((a) => a === "--add-dir").length, 1);
  assert.ok(!args.some((a) => RELAXING.includes(a)));
});

test("non-codex kinds never get extra args, even in a linked worktree", () => {
  const { wt } = makeLinkedWorktree();
  for (const kind of ["claude", "agy", "pi", "opencode", "grok", "unknown", ""])
    assert.deepEqual(extraLaunchArgsFor(kind, wt), [], kind);
});

test("codex in a normal repo, a non-git dir or a missing dir adds nothing", () => {
  const { repo } = makeLinkedWorktree();
  assert.deepEqual(extraLaunchArgsFor("codex", repo), []);
  assert.deepEqual(extraLaunchArgsFor("codex", realTmp("hdb-nogit-")), []);
  assert.deepEqual(extraLaunchArgsFor("codex", "/nonexistent/hdb-x"), []);
  assert.deepEqual(extraLaunchArgsFor("codex", undefined), []);
});

test("a git dir whose realpath leaves <repo>/.git/worktrees/ adds nothing", () => {
  const { root, wt, gitDir } = makeLinkedWorktree();
  // 把 worktrees/wt 換成指向別處的 symlink（內容複製過去，git 仍可解析）。
  const elsewhere = path.join(root, "elsewhere");
  fs.cpSync(gitDir, elsewhere, { recursive: true });
  fs.rmSync(gitDir, { recursive: true });
  fs.symlinkSync(elsewhere, gitDir);
  assert.deepEqual(extraLaunchArgsFor("codex", wt), []);
});

test("injected resolver: only a dir directly under <common>/worktrees/ is accepted; failures add nothing", () => {
  const dir = realTmp("hdb-inj-");
  const common = path.join(dir, "main", ".git");
  const inside = path.join(common, "worktrees", "a");
  fs.mkdirSync(inside, { recursive: true });
  const ok: GitDirs = { gitDir: inside, commonDir: common };
  assert.deepEqual(extraLaunchArgsFor("codex", dir, () => ok), ["--add-dir", inside]);
  const cases: Array<GitDirs | undefined> = [
    undefined,
    { gitDir: common, commonDir: common },
    { gitDir: path.join(common, "worktrees"), commonDir: common },
    { gitDir: path.join(common, "worktrees", "a", "b"), commonDir: common },
    { gitDir: path.join(dir, "main"), commonDir: common },
    { gitDir: os.homedir(), commonDir: common },
    { gitDir: path.join(common, "worktrees", "missing"), commonDir: common },
  ];
  for (const bad of cases)
    assert.deepEqual(extraLaunchArgsFor("codex", dir, () => bad), [], JSON.stringify(bad));
  assert.deepEqual(
    extraLaunchArgsFor("codex", dir, () => {
      throw new Error("boom");
    }),
    [],
  );
});

test("detectIgnoredAddDir recognises codex refusing --add-dir and nothing else", () => {
  assert.ok(detectIgnoredAddDir("Error adding directories: Ignoring --add-dir /x because ..."));
  assert.ok(detectIgnoredAddDir("the effective permissions do not allow additional writable roots"));
  assert.ok(!detectIgnoredAddDir("Trust this folder?"));
  assert.ok(CODEX_ADD_DIR_IGNORED.includes("--add-dir 被忽略，有效沙箱不是 workspace-write"));
});

test("pi levelArgsFor accepts documented thinking levels and rejects invalid formats", () => {
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    assert.deepEqual(levelArgsFor("pi", level), { ok: true, args: ["--thinking", level] }, level);
  }
  for (const bad of ["", "-x", "--thinking", "high;ls", "hi gh", "high\nx", "high\0", "a".repeat(33), true, 123, null]) {
    const res = levelArgsFor("pi", bad as never);
    assert.equal(res.ok, false, JSON.stringify(bad));
  }
});
