// 對外輸出的憑證遮蔽（REQ-20261209-credential-redaction，ISSUE-251）。
//
// 與 redact.ts 的分工：redact.ts 是「偵測後拒絕或省略」的保守政策（含 name=value 之類的寬鬆規則），
// 保持不變；本模組是「把已知 token 格式換成固定標記、其餘文字逐字保留」，用在會送出去的輸出副本。
// 只防意外輸出，擋不住 agent 主動讀取憑證後經其他管道外送。

import { redactSecrets } from "./redact.js";

/** 固定的出口名稱，稽核 log 只會出現這些字串。 */
export type RedactExit =
  | "discord-header"
  | "discord-picker"
  | "discord-attachment-name"
  | "card-command"
  | "card-findings"
  | "card-commit"
  | "card-notify"
  | "team-plan"
  | "discord-send"
  | "discord-final"
  | "discord-stream"
  | "discord-thread-name"
  | "handoff"
  | "team-journal"
  | "coding-report"
  | "card-ledger"
  | "card-review"
  | "pull-request";

interface Rule {
  type: string;
  pattern: RegExp;
  /** 額外驗證；回傳 false 表示不是 token，不遮。 */
  accept?: (match: string) => boolean;
}

/** Discord bot token 的第一段是 base64 編碼的數字 user id。 */
function isDiscordFirstSegment(segment: string): boolean {
  try {
    const decoded = Buffer.from(
      segment.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    return /^\d{17,20}$/.test(decoded);
  } catch {
    return false;
  }
}

// 順序有意義：較具體的先換（anthropic 先於 openai 的 sk-，JWT 先於 discord）。
const RULES: Rule[] = [
  {
    type: "anthropic-key",
    pattern: /(?<![A-Za-z0-9-])sk-ant-[A-Za-z0-9_-]{20,}/g,
  },
  {
    type: "openai-key",
    pattern: /(?<![A-Za-z0-9-])sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
  },
  {
    type: "openai-refresh-token",
    pattern: /(?<![A-Za-z0-9])rt\.[A-Za-z0-9_-]{40,}/g,
  },
  {
    type: "google-access-token",
    pattern: /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9_-]{20,}/g,
  },
  {
    type: "google-refresh-token",
    pattern: /(?<![A-Za-z0-9:/.-])1\/\/[A-Za-z0-9_-]{30,}/g,
  },
  {
    type: "jwt",
    pattern:
      /(?<![A-Za-z0-9-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  },
  {
    type: "github-token",
    pattern: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{20,}/g,
  },
  {
    type: "github-token",
    pattern: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g,
  },
  {
    type: "discord-bot-token",
    pattern:
      /(?<![A-Za-z0-9.-])[A-Za-z0-9_-]{18,40}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/g,
    accept: (match) => isDiscordFirstSegment(match.split(".")[0]),
  },
];

const MIN_EXACT_LENGTH = 16;
const exactSecrets = new Map<string, string>();

/** 註冊 bridge 自己的祕密值（bot token、machine-control token）；空值或太短（<16）不註冊，回傳是否註冊。 */
export function registerExactSecret(name: string, value: unknown): boolean {
  if (typeof value !== "string" || value.length < MIN_EXACT_LENGTH)
    return false;
  exactSecrets.set(value, name);
  return true;
}

/** 測試用：清掉所有註冊值。 */
export function clearExactSecrets(): void {
  exactSecrets.clear();
}

/** 找出文字中的 token 類型（去重、不含原值）。 */
function scan(text: string): { out: string; types: string[] } {
  const types: string[] = [];
  let out = text;
  const byLength = [...exactSecrets.entries()].sort(
    (a, b) => b[0].length - a[0].length,
  );
  for (const [value, name] of byLength) {
    if (!out.includes(value)) continue;
    out = out.split(value).join(`[REDACTED:${name}]`);
    types.push(name);
  }
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (match) => {
      // `_…_` 斜體：token 字元含底線，前後的 Markdown 底線不屬於 token，要留在標記外面。
      const lead = /^_+/.exec(match)?.[0] ?? "";
      const tail = /_+$/.exec(match.slice(lead.length))?.[0] ?? "";
      const core = match.slice(lead.length, match.length - tail.length);
      if (!core || (rule.accept && !rule.accept(core))) return match;
      types.push(rule.type);
      return `${lead}[REDACTED:${rule.type}]${tail}`;
    });
  }
  return { out, types: [...new Set(types)] };
}

/** 文字是否含可辨識的 token（不記 log）。供「偵測後拒絕或省略」的出口使用。 */
export function containsOutboundSecret(text: string): boolean {
  return scan(text).types.length > 0;
}

/** 把已知 token 換成固定標記；其餘文字逐字不變。有遮蔽時只記出口名與類型，不含原值。 */
export function redactOutbound(text: string, exit: RedactExit): string {
  if (!text) return text;
  const { out, types } = scan(text);
  if (types.length)
    console.warn(`[redact] exit=${exit} types=${types.join(",")}`);
  return out;
}

/** 遞迴遮蔽物件裡的字串值（鍵不動）；用在要先序列化成 JSON 的出口，避免 `\\n` 之類的跳脫字元貼住 token。 */
export function redactDeep<T>(value: T, exit: RedactExit): T {
  if (typeof value === "string") return redactOutbound(value, exit) as T;
  if (Array.isArray(value))
    return value.map((item) => redactDeep(item, exit)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item, exit)]),
    ) as T;
  return value;
}

/** 偵測到的 token 類型（去重、不含原值、不記 log）。 */
export function outboundSecretTypes(text: string): string[] {
  return scan(text).types;
}

/**
 * 「偵測後省略或拒絕」出口用：新規則加舊規則（redact.ts）任一命中就算敏感。
 * 命中時記一行「出口、動作、實際類型」，不含原值；回傳是否敏感。
 */
export function screenSensitive(
  text: string,
  exit: RedactExit,
  action: "omitted" | "rejected",
): boolean {
  const types = scan(text).types;
  if (redactSecrets(text) !== text) types.push("legacy-pattern");
  if (!types.length) return false;
  console.warn(`[redact] exit=${exit} action=${action} types=${types.join(",")}`);
  return true;
}

// 串流中尚未寫完的 token 前綴：太短所以規則還不會遮，但下一次更新就會變成完整 token。
// rt. 前面是路徑或副檔名點時（src/rt.ts）是正常文字，不當前綴。
const TRAILING_PARTIAL =
  /(?:(?<![A-Za-z0-9])(?:ya29\.|1\/\/|sk-|gh[pousr]_|github_pat_|eyJ)|(?<![A-Za-z0-9\/.-])rt\.)[A-Za-z0-9_.-]*$/;
// Discord token 尚未寫完：第一段（解碼為數字 id）加零到兩個後續段落。
const TRAILING_DISCORD =
  /(?<![A-Za-z0-9.-])([A-Za-z0-9_-]{18,40})(?:\.[A-Za-z0-9_-]{0,6}(?:\.[A-Za-z0-9_-]{0,38})?)?$/;
const MIN_PARTIAL_EXACT = 4;

/** 結尾是否為某個註冊精確值的真前綴（不含完整值，完整值已被換掉）。回傳起點，沒有則 -1。 */
function exactPrefixStart(text: string): number {
  let start = -1;
  for (const value of exactSecrets.keys()) {
    const max = Math.min(value.length - 1, text.length);
    for (let len = max; len >= MIN_PARTIAL_EXACT; len--) {
      if (text.endsWith(value.slice(0, len))) {
        const at = text.length - len;
        if (start === -1 || at < start) start = at;
        break;
      }
    }
  }
  return start;
}

/**
 * 串流預覽用：先完整遮蔽，再把結尾未完成的 token（已知前綴、精確值前綴、Discord token 前段）換成標記。
 * 必須在截斷（rollingPreview 的 slice(-1500)）之前呼叫；最終回覆走 redactOutbound，正常文字逐字保留。
 */
export function redactStreamPreview(
  text: string,
  exit: RedactExit = "discord-stream",
): string {
  const full = redactOutbound(text, exit);
  let cut = -1;
  let type = "partial-token";
  const exactAt = exactPrefixStart(full);
  if (exactAt !== -1) {
    cut = exactAt;
    type = "partial-exact-secret";
  }
  const known = TRAILING_PARTIAL.exec(full);
  if (known && (cut === -1 || known.index < cut)) {
    cut = known.index;
    type = "partial-token";
  }
  const discord = TRAILING_DISCORD.exec(full);
  if (
    discord &&
    isDiscordFirstSegment(discord[1]) &&
    (cut === -1 || discord.index < cut)
  ) {
    cut = discord.index;
    type = "partial-discord-token";
  }
  if (cut === -1) return full;
  console.warn(`[redact] exit=${exit} types=${type}`);
  return `${full.slice(0, cut)}[REDACTED:partial-token]`;
}
