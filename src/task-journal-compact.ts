import fs from "node:fs";
import path from "node:path";
import {
  compactTaskJournal,
  parseTaskJournal,
  terminalTask,
  writeTaskJournalAtomic,
  type FullJournal,
} from "./team-task-store.js";

/**
 * ISSUE-254：舊的完整 Team task journal 一次性遷移成壓縮格式（schemaVersion 4）。
 * 這是手動執行的獨立工具；bridge 啟動與任何自動路徑都不得呼叫。
 */
export interface CompactOptions {
  directory: string;
  apply: boolean;
  /** 只在 apply 時使用；預設是目標目錄旁邊的 `<目錄名>-backup-<時間>`。 */
  backupDirectory?: string;
  now?: () => Date;
}
export interface CompactEntry {
  name: string;
  before: number;
  after: number;
}
export interface CompactResult {
  ok: boolean;
  applied: boolean;
  backupDirectory?: string;
  entries: CompactEntry[];
  skipped: Array<{ name: string; reason: string }>;
  error?: string;
}

const isPosix = process.platform !== "win32";

function fsyncDirectory(directory: string): void {
  if (!isPosix) return;
  const fd = fs.openSync(directory, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}
function defaultBackupDirectory(directory: string, now: Date): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  return path.join(
    path.dirname(directory),
    `${path.basename(directory)}-backup-${stamp}`,
  );
}
function resolveExisting(target: string): string {
  // 備份目錄可能還不存在：用最近的既有上層目錄的 realpath 加上剩下的部分。
  const rest: string[] = [];
  let current = path.resolve(target);
  while (!fs.existsSync(current)) {
    rest.unshift(path.basename(current));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...rest);
}
function writeBackup(backupDirectory: string, name: string, raw: Buffer): void {
  if (!fs.existsSync(backupDirectory)) {
    fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
    if (isPosix) fs.chmodSync(backupDirectory, 0o700);
  }
  // wx：既有備份永遠不會被覆蓋。
  const fd = fs.openSync(path.join(backupDirectory, name), "wx", 0o600);
  try {
    fs.writeFileSync(fd, raw);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fsyncDirectory(backupDirectory);
}

export function compactTaskJournals(options: CompactOptions): CompactResult {
  const result: CompactResult = {
    ok: false,
    applied: options.apply,
    entries: [],
    skipped: [],
  };
  try {
    const stat = fs.lstatSync(options.directory);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error(`not a plain directory: ${options.directory}`);
    const directory = fs.realpathSync(options.directory);
    let backupDirectory: string | undefined;
    if (options.apply) {
      backupDirectory = path.resolve(
        options.backupDirectory ??
          defaultBackupDirectory(
            directory,
            (options.now ?? (() => new Date()))(),
          ),
      );
      if (inside(directory, resolveExisting(backupDirectory)))
        throw new Error(
          "backup directory must be outside the target directory",
        );
      result.backupDirectory = backupDirectory;
    }
    const names = fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort();
    for (const name of names) {
      const file = path.join(directory, name);
      const entryStat = fs.lstatSync(file);
      if (entryStat.isSymbolicLink())
        throw new Error(`refusing to follow symlink: ${name}`);
      if (entryStat.isDirectory()) continue;
      if (!entryStat.isFile()) throw new Error(`not a regular file: ${name}`);
      const original = fs.readFileSync(file);
      const raw = original.toString("utf8");
      let journal;
      try {
        journal = parseTaskJournal(raw, name);
      } catch (error) {
        throw new Error(
          `${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (journal.schemaVersion === 4) {
        result.skipped.push({ name, reason: "already compact" });
        continue;
      }
      const state = journal.events.at(-1)!.task.state;
      if (!terminalTask(state)) {
        result.skipped.push({ name, reason: `not terminal (${state})` });
        continue;
      }
      const compactText =
        JSON.stringify(compactTaskJournal(journal as FullJournal)) + "\n";
      try {
        parseTaskJournal(compactText, name);
      } catch (error) {
        throw new Error(
          `${name}: compacted journal failed validation: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      const entry = {
        name,
        before: original.length,
        after: Buffer.byteLength(compactText),
      };
      if (options.apply) {
        writeBackup(backupDirectory!, name, original);
        writeTaskJournalAtomic(directory, name, JSON.parse(compactText));
        const written = fs.readFileSync(file, "utf8");
        const reread = parseTaskJournal(written, name);
        if (reread.schemaVersion !== 4 || written !== compactText)
          throw new Error(`${name}: read-back check failed after replace`);
      }
      result.entries.push(entry);
    }
    result.ok = true;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

export const COMPACT_USAGE = `用法：herdr-compact-task-journals [--dry-run | --apply] [--dir <路徑>] [--backup-dir <路徑>]

把已結束（completed／failed／cancelled）的舊 Team task journal 壓縮成
事件索引＋最後一份完整快照（schemaVersion 4）。預設只列出會壓縮的檔案（--dry-run）。
--apply  先把原檔備份到 --backup-dir（預設：目標目錄旁的 <目錄名>-backup-<時間>），再逐檔原子替換；
         任何一檔驗證失敗就停下，該檔保持原樣。
--dir    journal 目錄（預設：bridge state 目錄下的 team-tasks；state 目錄的找法與 scripts/run.sh 相同，
         沒有獨立安裝的 config.json 而有 Herdr plugin 的 config.json 時，用 Herdr plugin 的 state 目錄）
bridge 啟動時不會自動遷移；這個工具只能手動執行。`;

export function runCompactCli(
  args: string[],
  defaultDirectory: () => string,
): { code: number; stdout: string; stderr: string } {
  let apply = false;
  let dryRun = false;
  let directory: string | undefined;
  let backupDirectory: string | undefined;
  const fail = (message: string) => ({
    code: 2,
    stdout: "",
    stderr: `${message}\n${COMPACT_USAGE}\n`,
  });
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-h" || arg === "--help")
      return { code: 0, stdout: `${COMPACT_USAGE}\n`, stderr: "" };
    else if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--dir" || arg === "--backup-dir") {
      const value = args[++i];
      if (!value || value.startsWith("--")) return fail(`${arg} 需要路徑`);
      if (arg === "--dir") directory = value;
      else backupDirectory = value;
    } else return fail(`未知的參數：${arg}`);
  }
  if (apply && dryRun) return fail("--dry-run 與 --apply 不能同時使用");
  if (backupDirectory && !apply)
    return fail("--backup-dir 只能搭配 --apply 使用");
  const target = path.resolve(directory ?? defaultDirectory());
  const result = compactTaskJournals({
    directory: target,
    apply,
    backupDirectory,
  });
  const lines: string[] = [];
  lines.push(apply ? "模式：--apply" : "模式：--dry-run（不會修改任何檔案）");
  lines.push(`目標目錄：${target}`);
  if (result.backupDirectory) lines.push(`備份目錄：${result.backupDirectory}`);
  let before = 0;
  let after = 0;
  for (const entry of result.entries) {
    before += entry.before;
    after += entry.after;
    lines.push(
      `${apply ? "已壓縮" : "會壓縮"} ${entry.name}：${entry.before} → ${entry.after} bytes（省 ${entry.before - entry.after}）`,
    );
  }
  for (const item of result.skipped)
    lines.push(`略過 ${item.name}：${item.reason}`);
  lines.push(
    `${apply ? "已壓縮" : "可壓縮"} ${result.entries.length} 份，合計 ${before} → ${after} bytes（省 ${before - after}）`,
  );
  if (!result.ok) {
    lines.push(`失敗，已停止：${result.error}`);
    return { code: 1, stdout: `${lines.join("\n")}\n`, stderr: "" };
  }
  return { code: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
}
