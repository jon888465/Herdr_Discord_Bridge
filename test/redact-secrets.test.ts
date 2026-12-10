import test from "node:test";
import assert from "node:assert/strict";
import {
  clearExactSecrets,
  containsOutboundSecret,
  redactOutbound,
  redactStreamPreview,
  registerExactSecret,
} from "../src/redact-secrets.js";

// 樣本在執行時拼接，避免原始碼字面量被 secret scanning 當成真的憑證；全部是明顯的假值。
const cat = (...parts: string[]): string => parts.join("");
const body = (n: number): string => "FAKE0123456789abcdefXYZ_-".repeat(4).slice(0, n);
const alnum = (n: number): string => body(n).replace(/[_-]/g, "x");
const b64url = (s: string): string =>
  Buffer.from(s).toString("base64url");

const jwt = cat("ey", "J", "FAKEHEADER01.", "FAKEPAYLOAD01.", "FAKESIGNATURE01");
const discordFirst = b64url("123456789012345678");
const discordToken = `${discordFirst}.FAKE01.${body(30)}`;

// [類型, 文字, 不得再出現的片段]
const secrets: Array<[string, string, string]> = [
  ["google-access-token", cat("ya", "29.", body(40)), cat("ya", "29.")],
  ["google-refresh-token", cat("1/", "/0", body(50)), cat("1/", "/0FAKE")],
  ["jwt", jwt, cat("ey", "JFAKEHEADER")],
  ["openai-refresh-token", cat("rt", ".", body(60)), cat("rt", ".FAKE")],
  ["openai-key", cat("sk", "-", body(30)), cat("sk", "-FAKE")],
  ["openai-key", cat("sk", "-proj-", body(30)), cat("sk", "-proj-")],
  ["anthropic-key", cat("sk", "-ant-api03-", body(40)), cat("sk", "-ant-")],
  ["anthropic-key", cat("sk", "-ant-oat01-", body(40)), cat("oat", "01-FAKE")],
  ["anthropic-key", cat("sk", "-ant-ort01-", body(40)), cat("ort", "01-FAKE")],
  ["github-token", cat("gh", "p_", alnum(36)), cat("gh", "p_FAKE")],
  ["github-token", cat("gh", "o_", alnum(36)), cat("gh", "o_FAKE")],
  ["github-token", cat("gh", "u_", alnum(36)), cat("gh", "u_FAKE")],
  ["github-token", cat("gh", "s_", alnum(36)), cat("gh", "s_FAKE")],
  ["github-token", cat("gh", "r_", alnum(36)), cat("gh", "r_FAKE")],
  ["github-token", cat("github_", "pat_", alnum(40)), cat("github_", "pat_FAKE")],
  ["discord-bot-token", discordToken, discordFirst],
];

for (const [type, text, leftover] of secrets) {
  test(`redactOutbound masks ${type}: ${leftover.slice(0, 8)}`, (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const out = redactOutbound(`before ${text} after`, "discord-send");
    assert.equal(out, `before [REDACTED:${type}] after`);
    assert.ok(!out.includes(leftover));
    // 稽核 log：只有出口名稱與類型，沒有原值。
    assert.equal(warn.mock.callCount(), 1);
    const line = String(warn.mock.calls[0].arguments[0]);
    assert.equal(line, `[redact] exit=discord-send types=${type}`);
    assert.ok(!line.includes(text));
    // 冪等
    assert.equal(redactOutbound(out, "discord-send"), out);
  });
}

const untouched: Array<[string, string]> = [
  ["commit SHA", "fix in 81344d6a3b0c9d1e2f4a5b6c7d8e9f0a1b2c3d4e done"],
  ["UUID", "id 3f47044a-0de8-4b65-8c3f-f9a0530a1b2c ok"],
  ["一般 URL", "see https://example.com//path/to/x and https://a.b/c//d"],
  ["檔案路徑", "edit src/redact-secrets.ts and ../a//b/c.ts"],
  ["含 eyJ 的非 JWT 文字", cat("the ey", "J prefix, ey", "Jabc and ey", "Jfoo.bar is not one")],
  ["Google 前綴太短", cat("ya", "29.x and ya", "29.")],
  ["rt. 一般字", "art.config rt.ts rt.short"],
  ["sk- 一般字", "risk-assessment and task-force-planning-document-long"],
  ["sk-ant- 單獨", cat("sk", "-ant-")],
  ["gh 前綴單獨", cat("gh", "p_ alone and gh", "p_short")],
  ["1// 太短或在字中", "v1//short and 1//2 and https://x.y//zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"],
  ["版本號與 a.b.c", "v1.2.3 and file.name.ext and node 24.1.0"],
  ["三段但第一段不是數字 id", `${b64url("not-a-numeric-user-id")}.FAKE01.${body(30)}`],
  ["無敏感資料的中文", "這是一般文字，沒有任何 token。\n第二行 `code`"],
];
for (const [name, text] of untouched) {
  test(`redactOutbound leaves ${name} unchanged`, (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    assert.equal(redactOutbound(text, "discord-send"), text);
    assert.equal(containsOutboundSecret(text), false);
    assert.equal(warn.mock.callCount(), 0);
  });
}

test("multiple tokens in one text, in code blocks and markdown", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const g = cat("ya", "29.", body(30));
  const a = cat("sk", "-ant-api03-", body(40));
  const text = `**key** \`${g}\`\n\`\`\`sh\nexport K=${a}\nexport J=${jwt}\n\`\`\`\n- [x](${cat("gh", "p_", alnum(36))})`;
  const out = redactOutbound(text, "discord-final");
  assert.equal(
    out,
    "**key** `[REDACTED:google-access-token]`\n```sh\nexport K=[REDACTED:anthropic-key]\nexport J=[REDACTED:jwt]\n```\n- [x]([REDACTED:github-token])",
  );
  assert.equal(
    String(warn.mock.calls[0].arguments[0]),
    "[redact] exit=discord-final types=anthropic-key,google-access-token,jwt,github-token",
  );
});

test("exact registered values are masked literally; short or empty values are refused", (t) => {
  t.mock.method(console, "warn", () => {});
  clearExactSecrets();
  t.after(clearExactSecrets);
  assert.equal(registerExactSecret("discord-bot-token", ""), false);
  assert.equal(registerExactSecret("discord-bot-token", undefined), false);
  assert.equal(registerExactSecret("machine-control-token", "short"), false);
  const bot = "plain.value+with/regex*chars?(1234567890)";
  const mc = "0123456789abcdef0123456789abcdef";
  assert.ok(registerExactSecret("discord-bot-token", bot));
  assert.ok(registerExactSecret("machine-control-token", mc));
  assert.equal(
    redactOutbound(`a ${bot} b ${mc} c ${mc}`, "handoff"),
    "a [REDACTED:discord-bot-token] b [REDACTED:machine-control-token] c [REDACTED:machine-control-token]",
  );
  // 值的一部分不換
  assert.equal(redactOutbound(mc.slice(0, 20), "handoff"), mc.slice(0, 20));
});

test("redactStreamPreview masks incomplete trailing token prefixes but keeps normal text", (t) => {
  t.mock.method(console, "warn", () => {});
  const partial = cat("ya", "29.FAKE01");
  assert.equal(
    redactStreamPreview(`working… ${partial}`),
    "working… [REDACTED:partial-token]",
  );
  // 同一個 token 在下一次更新變完整，仍被遮蔽；兩次都沒有原值
  const full = cat("ya", "29.", body(30));
  assert.equal(redactStreamPreview(`working… ${full}`), "working… [REDACTED:google-access-token]");
  // 結尾不是前綴時逐字不變
  assert.equal(redactStreamPreview("done: task-list\n"), "done: task-list\n");
  assert.equal(redactStreamPreview("risk-"), "risk-");
});
