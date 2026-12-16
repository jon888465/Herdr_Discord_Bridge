import { parseCardRoles, type CardRoles } from "./card-role-assignment.js";
import { parseLead, type LeadSpec } from "./card-lead.js";
import path from "node:path";
import type { AutopickLead } from "./policy.js";

export type CardType = "requirement" | "ticket";

export interface CardLinks {
  related_docs?: string[];
  related_issues?: string[];
  parent?: string;
}

export interface CardExternal {
  notion?: string | null;
  github?: string | null;
  mantis?: string | null;
}

export interface Card {
  id: string;
  type: CardType;
  status: string;
  title: string;
  version: number;
  created: string;
  updated: string;
  source?: string;
  notify?: string;
  lead?: AutopickLead;
  /** ISSUE-225：`lead` 寫成 `machine:agent[:model[:effort]]` 時的完整指定（`lead` 仍是 agent 種類，舊程式照舊讀）。 */
  leadSpec?: LeadSpec;
  /** `readonly`：只讀任務，自動撿卡不建 worktree、不走 coding／commit／PR 流程（ISSUE-162）。 */
  mode?: "readonly";
  quota?: "ignore";
  roles?: CardRoles;
  autopick_workspace_id?: string;
  autopick_workspace_label?: string;
  project?: string;
  /** `<機器 id>:<repo 目錄名>`，由 bridge 寫入（ADR-0002 決定 4）。 */
  projects?: string[];
  /** 由 bridge 寫入：這張卡曾經交給哪些 Team 任務（ADR-0002 階段 2 決定 Q5）。 */
  tasks?: string[];
  links?: CardLinks;
  external?: CardExternal;
  body: string;
}

export type ParseResult =
  { ok: true; card: Card } | { ok: false; error: string };

const REQUIRED_KEYS = [
  "id",
  "type",
  "status",
  "title",
  "version",
  "created",
  "updated",
] as const;

const KNOWN_KEYS = new Set<string>([
  ...REQUIRED_KEYS,
  "source",
  "notify",
  "lead",
  "mode",
  "quota",
  "roles",
  "autopick_workspace_id",
  "autopick_workspace_label",
  "project",
  "projects",
  "tasks",
  "links",
  "external",
]);

const CARD_TYPES: readonly string[] = ["requirement", "ticket"];
export const CARD_STATUSES: readonly string[] = [
  "draft",
  "discussing",
  "refined",
  "recorded",
  "ready",
  "in_progress",
  "done",
  "cancelled",
];
/** 匯入來源不可信，也是預設值。 */
export const IMPORT_MAX_FILE_BYTES = 512 * 1024;
/** bridge 自己管理的營運卡片（ADR-0002 決定 10）；也是任何呼叫端能放寬到的絕對上限。 */
export const LEDGER_MAX_FILE_BYTES = 1024 * 1024;

export interface ReadOptions {
  /** 整檔位元組上限；預設 IMPORT_MAX_FILE_BYTES，最大 LEDGER_MAX_FILE_BYTES。 */
  maxFileBytes?: number;
}

export function formatByteLimit(bytes: number): string {
  return bytes % (1024 * 1024) === 0
    ? `${bytes / (1024 * 1024)} MiB`
    : `${bytes / 1024} KiB`;
}

// 上限放寬是呼叫端的程式決定，不是資料：不合法的值是程式錯誤，不能悄悄關掉保護。
export function resolveMaxFileBytes(options?: ReadOptions): number {
  const value = options?.maxFileBytes ?? IMPORT_MAX_FILE_BYTES;
  if (!Number.isInteger(value) || value < 1 || value > LEDGER_MAX_FILE_BYTES)
    throw new RangeError(
      `maxFileBytes must be an integer between 1 and ${LEDGER_MAX_FILE_BYTES}`,
    );
  return value;
}
const MAX_FRONTMATTER_BYTES = 8 * 1024;
const MAX_TITLE_LENGTH = 120;

const ID_PATTERN = /^(REQ|TKT)-\d{8}-[a-z0-9][a-z0-9-]{1,40}$/;

export function isCardId(value: string): boolean {
  return ID_PATTERN.test(value);
}

// key: value，key 以字母開頭；縮排、清單項目與 "<<" 合併鍵都不符合。
const KEY_LINE = /^([A-Za-z][A-Za-z0-9_-]*):(?: +(.*))?$/;
const INNER_KEY = /^[A-Za-z][A-Za-z0-9_-]*/;

export type Scalar = string | number | null;
export type CardValue =
  Scalar | Scalar[] | { [key: string]: Scalar | Scalar[] };
type Value = CardValue;

class CardError extends Error {}

function reject(message: string): never {
  throw new CardError(message);
}

class Cursor {
  pos = 0;
  constructor(readonly text: string) {}

  get done(): boolean {
    return this.pos >= this.text.length;
  }

  peek(): string {
    return this.text[this.pos] ?? "";
  }

  skipSpaces(): number {
    const start = this.pos;
    while (this.peek() === " " || this.peek() === "\t") this.pos += 1;
    return this.pos - start;
  }
}

function readQuoted(cursor: Cursor): string {
  cursor.pos += 1;
  let out = "";
  while (!cursor.done) {
    const ch = cursor.peek();
    cursor.pos += 1;
    if (ch === '"') return out;
    if (ch === "\\") {
      const next = cursor.peek();
      if (next !== '"' && next !== "\\") reject("unsupported escape sequence");
      out += next;
      cursor.pos += 1;
    } else {
      out += ch;
    }
  }
  return reject("unterminated quoted string");
}

function toScalar(token: string): Scalar {
  if (token === "null") return null;
  if (/^-?\d+$/.test(token)) return Number(token);
  return token;
}

function readBare(cursor: Cursor, inline: boolean): Scalar {
  const rest = cursor.text.slice(cursor.pos);
  const stop = inline ? rest.search(/[,\]}]/) : rest.search(/\s#/);
  const token = (stop < 0 ? rest : rest.slice(0, stop)).trim();
  cursor.pos += stop < 0 ? rest.length : stop;
  if (token === "") reject("empty value");
  if (/^[&*!|>]/.test(token)) reject("unsupported value syntax");
  if (/:(\s|$)/.test(token)) reject("unquoted value must not contain ': '");
  return toScalar(token);
}

function readScalar(cursor: Cursor, inline: boolean): Scalar {
  cursor.skipSpaces();
  const ch = cursor.peek();
  if (ch === '"') return readQuoted(cursor);
  if (ch === "[" || ch === "{") reject("nesting is not allowed here");
  return readBare(cursor, inline);
}

function readArray(cursor: Cursor): Scalar[] {
  cursor.pos += 1;
  const items: Scalar[] = [];
  cursor.skipSpaces();
  if (cursor.peek() === "]") {
    cursor.pos += 1;
    return items;
  }
  for (;;) {
    items.push(readScalar(cursor, true));
    cursor.skipSpaces();
    const ch = cursor.peek();
    cursor.pos += 1;
    if (ch === "]") return items;
    if (ch !== ",") reject("unbalanced inline array");
  }
}

function readObject(cursor: Cursor): { [key: string]: Scalar | Scalar[] } {
  cursor.pos += 1;
  const entries: { [key: string]: Scalar | Scalar[] } = {};
  cursor.skipSpaces();
  if (cursor.peek() === "}") {
    cursor.pos += 1;
    return entries;
  }
  for (;;) {
    cursor.skipSpaces();
    const keyMatch = INNER_KEY.exec(cursor.text.slice(cursor.pos));
    if (!keyMatch) reject("invalid key in inline object");
    const key = keyMatch[0];
    cursor.pos += key.length;
    if (cursor.peek() !== ":") reject("expected ':' in inline object");
    cursor.pos += 1;
    if (key in entries) reject(`duplicate key "${key}" in inline object`);
    cursor.skipSpaces();
    entries[key] =
      cursor.peek() === "[" ? readArray(cursor) : readScalar(cursor, true);
    cursor.skipSpaces();
    const ch = cursor.peek();
    cursor.pos += 1;
    if (ch === "}") return entries;
    if (ch !== ",") reject("unbalanced inline object");
  }
}

function parseValue(raw: string): Value {
  const cursor = new Cursor(raw);
  const ch = cursor.peek();
  let value: Value;
  if (ch === "[") value = readArray(cursor);
  else if (ch === "{") value = readObject(cursor);
  else if (ch === '"') value = readQuoted(cursor);
  else value = readBare(cursor, false);
  const skipped = cursor.skipSpaces();
  if (!cursor.done) {
    if (cursor.peek() !== "#" || skipped === 0)
      reject("unexpected text after value");
  }
  return value;
}

function asString(key: string, value: Value | undefined): string {
  if (typeof value !== "string") return reject(`"${key}" must be a string`);
  return value;
}

function asStringArray(key: string, value: Value | undefined): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    return reject(`"${key}" must be an array of strings`);
  return value as string[];
}

function asRecord(
  key: string,
  value: Value | undefined,
  allowed: readonly string[],
): { [key: string]: Scalar | Scalar[] } {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return reject(`"${key}" must be an inline object`);
  for (const inner of Object.keys(value)) {
    if (!allowed.includes(inner)) reject(`unknown key "${key}.${inner}"`);
  }
  return value;
}

/** `<機器 id>:<repo 目錄名>`；機器 id 為 local 或 machines 設定的格式，目錄名不可只由點組成。 */
export const PROJECT_NAME =
  /^(?:local|[A-Za-z][A-Za-z0-9_-]{1,31}):(?!\.+$)[A-Za-z0-9._-]{1,64}$/;
export const MAX_PROJECTS = 20;

export const MAX_TASKS = 50;
const TASK_ENTRY = /^[A-Za-z0-9._-]{1,64}$/;

function buildTasks(value: Value | undefined): string[] {
  if (!Array.isArray(value)) return reject('"tasks" must be an inline array');
  if (value.length > MAX_TASKS)
    reject(`"tasks" has more than ${MAX_TASKS} entries`);
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || !TASK_ENTRY.test(item))
      reject('"tasks" entries must be task ids (letters, digits, . _ -)');
    if (seen.has(item)) reject(`"tasks" has a duplicate entry ${item}`);
    seen.add(item);
  }
  return value as string[];
}

function buildProjects(value: Value | undefined): string[] {
  if (!Array.isArray(value))
    return reject('"projects" must be an inline array');
  if (value.length > MAX_PROJECTS)
    reject(`"projects" has more than ${MAX_PROJECTS} entries`);
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || !PROJECT_NAME.test(item))
      reject('"projects" entries must look like <machine>:<directory>');
    if (seen.has(item)) reject(`"projects" has a duplicate entry ${item}`);
    seen.add(item);
  }
  return value as string[];
}

function buildLinks(value: Value | undefined): CardLinks {
  const record = asRecord("links", value, [
    "related_docs",
    "related_issues",
    "parent",
  ]);
  const links: CardLinks = {};
  if ("related_docs" in record)
    links.related_docs = asStringArray(
      "links.related_docs",
      record.related_docs,
    );
  if ("related_issues" in record)
    links.related_issues = asStringArray(
      "links.related_issues",
      record.related_issues,
    );
  if ("parent" in record) {
    const parent = asString("links.parent", record.parent);
    if (!ID_PATTERN.test(parent)) reject('"links.parent" is not a card id');
    links.parent = parent;
  }
  return links;
}

function buildExternal(value: Value | undefined): CardExternal {
  const record = asRecord("external", value, ["notion", "github", "mantis"]);
  const external: CardExternal = {};
  for (const key of ["notion", "github", "mantis"] as const) {
    if (!(key in record)) continue;
    const inner = record[key];
    if (inner !== null && typeof inner !== "string")
      reject(`"external.${key}" must be a string or null`);
    external[key] = inner;
  }
  return external;
}

export function isCardDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [match[1], match[2], match[3]].map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function checkDate(key: string, value: string): string {
  if (!isCardDate(value)) reject(`"${key}" must be a valid YYYY-MM-DD date`);
  return value;
}

function checkRequired(
  fields: Map<string, Value>,
  filename: string | undefined,
): Omit<Card, "body"> {
  for (const key of REQUIRED_KEYS) {
    if (!fields.has(key)) reject(`missing required field "${key}"`);
  }
  const id = asString("id", fields.get("id"));
  if (!ID_PATTERN.test(id)) reject('"id" does not match the card id format');
  if (filename !== undefined && path.basename(filename) !== `${id}.md`)
    reject(`filename must be ${id}.md`);
  const type = asString("type", fields.get("type"));
  if (!CARD_TYPES.includes(type))
    reject('"type" must be requirement or ticket');
  const status = asString("status", fields.get("status"));
  if (!CARD_STATUSES.includes(status)) reject(`unknown status "${status}"`);
  const title = asString("title", fields.get("title"));
  const titleLength = Array.from(title).length;
  if (titleLength < 1 || titleLength > MAX_TITLE_LENGTH)
    reject(`"title" must be 1 to ${MAX_TITLE_LENGTH} characters`);
  const version = fields.get("version");
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1)
    reject('"version" must be a positive integer');
  return {
    id,
    type: type as CardType,
    status,
    title,
    version,
    created: checkDate("created", asString("created", fields.get("created"))),
    updated: checkDate("updated", asString("updated", fields.get("updated"))),
  };
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function parseFields(lines: string[]): Map<string, Value> {
  const fields = new Map<string, Value>();
  for (const line of lines) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const match = KEY_LINE.exec(line);
    if (!match) reject(`unsupported frontmatter line: ${line}`);
    const key = match[1];
    if (fields.has(key)) reject(`duplicate key "${key}"`);
    if (!KNOWN_KEYS.has(key)) reject(`unknown key "${key}"`);
    const raw = match[2] ?? "";
    if (raw === "") reject(`empty value for "${key}"`);
    fields.set(key, parseValue(raw));
  }
  return fields;
}

export interface CardDocument {
  fields: Map<string, CardValue>;
  body: string;
}

export type ReadResult =
  { ok: true; document: CardDocument } | { ok: false; error: string };

// 只做結構解析（frontmatter 子集、大小限制），不檢查欄位語意。
export function readCardDocument(
  text: string,
  options?: ReadOptions,
): ReadResult {
  const maxFileBytes = resolveMaxFileBytes(options);
  if (Buffer.byteLength(text, "utf8") > maxFileBytes)
    return fail(`card file exceeds ${formatByteLimit(maxFileBytes)}`);
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  if (lines[0] !== "---") return fail("missing frontmatter start delimiter");
  const end = lines.indexOf("---", 1);
  if (end < 0) return fail("unterminated frontmatter block");
  const frontmatter = lines.slice(1, end);
  if (Buffer.byteLength(frontmatter.join("\n"), "utf8") > MAX_FRONTMATTER_BYTES)
    return fail("frontmatter exceeds 8 KiB");
  try {
    return {
      ok: true,
      document: {
        fields: parseFields(frontmatter),
        body: lines
          .slice(end + 1)
          .join("\n")
          .replace(/^\n/, ""),
      },
    };
  } catch (error) {
    if (error instanceof CardError) return fail(error.message);
    throw error;
  }
}

// 驗證欄位語意並組出 Card；filename 有值時必須等於 <id>.md。
export function buildCard(
  document: CardDocument,
  filename?: string,
): ParseResult {
  const { fields } = document;
  try {
    const card: Card = {
      ...checkRequired(fields, filename),
      body: document.body,
    };
    if (fields.has("roles")) {
      try {
        card.roles = parseCardRoles(fields.get("roles"));
      } catch (error) {
        reject(error instanceof Error ? error.message : "invalid roles");
      }
    }
    if (fields.has("lead")) {
      const value = asString("lead", fields.get("lead"));
      const parsedLead = parseLead(value);
      if (!parsedLead.ok) reject(parsedLead.error);
      else {
        card.lead = parsedLead.kind as AutopickLead;
        if (parsedLead.spec) card.leadSpec = parsedLead.spec;
      }
    }
    if (fields.has("quota")) {
      if (asString("quota", fields.get("quota")) !== "ignore")
        reject("invalid quota; use ignore");
      card.quota = "ignore";
    }
    if (fields.has("mode")) {
      if (asString("mode", fields.get("mode")) !== "readonly")
        reject("invalid mode; use readonly");
      card.mode = "readonly";
    }
    if (fields.has("notify")) {
      const value = asString("notify", fields.get("notify"));
      if (!parseNotifyTarget(value)) reject("invalid notify destination");
      card.notify = value;
    }
    for (const key of [
      "autopick_workspace_id",
      "autopick_workspace_label",
    ] as const) {
      if (fields.has(key)) {
        const value = asString(key, fields.get(key));
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) reject(`invalid ${key}`);
        card[key] = value;
      }
    }
    if (fields.has("source"))
      card.source = asString("source", fields.get("source"));
    if (fields.has("project"))
      card.project = asString("project", fields.get("project"));
    if (fields.has("projects"))
      card.projects = buildProjects(fields.get("projects"));
    if (fields.has("tasks")) card.tasks = buildTasks(fields.get("tasks"));
    if (fields.has("links")) card.links = buildLinks(fields.get("links"));
    if (fields.has("external"))
      card.external = buildExternal(fields.get("external"));
    return { ok: true, card };
  } catch (error) {
    if (error instanceof CardError) return fail(error.message);
    throw error;
  }
}

export function parseCard(
  text: string,
  filename?: string,
  options?: ReadOptions,
): ParseResult {
  const read = readCardDocument(text, options);
  if (!read.ok) return read;
  return buildCard(read.document, filename);
}

/** Colon-separated pane identities may include a machine prefix; terminal and kind cannot. */
export function parseNotifyTarget(
  value: string,
):
  | { kind: "discord"; thread: string }
  | { kind: "agent"; pane: string; terminal: string; agent: string }
  | undefined {
  const discord = /^discord:([0-9]{1,24})$/.exec(value);
  if (discord) return { kind: "discord", thread: discord[1] };
  const agent =
    /^agent:((?:[A-Za-z0-9_.-]{1,64}:){1,2}[A-Za-z0-9_.-]{1,64}):([A-Za-z0-9_.-]{1,128}):([A-Za-z0-9_.-]{1,40})$/.exec(
      value,
    );
  if (agent)
    return {
      kind: "agent",
      pane: agent[1],
      terminal: agent[2],
      agent: agent[3],
    };
  return undefined;
}
