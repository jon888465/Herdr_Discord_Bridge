// 每輪 `card fix` 成功後記下的 fixer 身分；下一輪 `card review` 的作者改用它（docs/remote-lead.md §3 D、E）。
// session 不明就照實存成沒有 session，由 review 端 fail closed；不從 Herdr 的猜測補值。每次操作重讀檔案，不快取。

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isCardId } from "./card.js";
import { TASK_ID } from "./card-fields.js";

export interface CardFixer {
  cardId: string;
  taskId: string;
  round: number;
  kind: string;
  machine: string;
  session?: { kind: string; value: string };
  headSha: string;
  recordedAt: string;
}

function valid(e: CardFixer, label: string): CardFixer {
  const s = e.session;
  const checks: Array<[string, boolean]> = [
    ["cardId", isCardId(e.cardId)],
    ["taskId", TASK_ID.test(e.taskId)],
    ["round", Number.isInteger(e.round) && e.round >= 1],
    ["kind", /^[a-z][a-z0-9_-]{0,31}$/.test(e.kind)],
    ["machine", /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(e.machine)],
    ["headSha", /^[0-9a-f]{40}$/.test(e.headSha)],
    ["recordedAt", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(e.recordedAt)],
    ["session", s === undefined || ((s.kind === "id" || s.kind === "path") && typeof s.value === "string" && s.value.length > 0)],
  ];
  for (const [field, ok] of checks) if (!ok) throw new Error(`${label}: invalid ${field}`);
  return e;
}

export class CardFixerStore {
  constructor(private readonly file: string) {}

  private load(): CardFixer[] {
    let body: string;
    try {
      body = fs.readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    let parsed: { version?: number; fixers?: CardFixer[] };
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(`card-fixers file is not valid JSON: ${this.file}`);
    }
    if (parsed?.version !== 1 || !Array.isArray(parsed.fixers)) throw new Error(`card-fixers file has an unsupported format: ${this.file}`);
    return parsed.fixers.map((item, index) => valid(item, `card-fixers entry ${index}`));
  }

  /** 該卡該 task 的 fixer，輪次由小到大。 */
  forTask(cardId: string, taskId: string): CardFixer[] {
    return this.load().filter((f) => f.cardId === cardId && f.taskId === taskId).sort((a, b) => a.round - b.round);
  }

  /** 同一卡、task、輪次再記一次就取代前一筆。 */
  record(entry: CardFixer): void {
    const next = valid(entry, "fixer");
    const all = this.load().filter((f) => !(f.cardId === next.cardId && f.taskId === next.taskId && f.round === next.round));
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, `${JSON.stringify({ version: 1, fixers: [...all, next] }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, this.file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
}
