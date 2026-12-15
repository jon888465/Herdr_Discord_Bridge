import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { initialCodingState } from "../src/coding-workflow.js";
import { cliStateDirectory } from "../src/config.js";
import {
  compactTaskJournals,
  runCompactCli,
} from "../src/task-journal-compact.js";
import {
  TeamTaskStore,
  type TaskState,
  type TaskJournalEvent,
} from "../src/team-task-store.js";
import type { AgentRecord } from "../src/types.js";

const lead: AgentRecord = {
  pane_id: "w1:p1",
  terminal_id: "lead",
  workspace_id: "w1",
  tab_id: "t1",
  agent: "claude",
  agent_status: "idle",
};
const baseline = {
  repository: "/repo",
  branch: "card/test",
  headSha: "a".repeat(40),
  stagedDiffSha256: "b".repeat(64),
  unstagedDiffSha256: "c".repeat(64),
  overflow: false,
  files: [],
};
const posix = process.platform !== "win32";

function tmp(t: test.TestContext, prefix = "journal-compact-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function createTask(store: TeamTaskStore, id: string, coding = false): void {
  store.create({
    taskId: id,
    prompt: "Inspect",
    lead,
    workers: [],
    ...(coding
      ? { coding: true, codingBaseline: initialCodingState(baseline) }
      : {}),
  });
}
const PATHS: Record<string, TaskState[]> = {
  completed: ["running", "synthesizing", "completed"],
  failed: ["running", "failed"],
  cancelled: ["cancelling", "cancelled"],
};
function drive(store: TeamTaskStore, id: string, steps: TaskState[]): void {
  for (const state of steps)
    store.update(id, `to_${state}`, (task) => {
      task.state = state;
    });
}
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));

for (const coding of [false, true])
  for (const [terminal, steps] of Object.entries(PATHS))
    test(`${coding ? "coding" : "general"} task reaching ${terminal} writes a compact v4 journal`, (t) => {
      const dir = tmp(t);
      const store = new TeamTaskStore(dir);
      createTask(store, "task-a", coding);
      const file = join(dir, "task-a.json");
      assert.equal(readJson(file).schemaVersion, coding ? 3 : 2);
      drive(store, "task-a", steps.slice(0, -1));
      assert.equal(readJson(file).schemaVersion, coding ? 3 : 2);
      drive(store, "task-a", steps.slice(-1));
      const journal = readJson(file);
      assert.equal(journal.schemaVersion, 4);
      const count = steps.length + 1;
      assert.equal(journal.events.length, count);
      journal.events.forEach(
        (event: Record<string, unknown>, index: number) => {
          assert.equal(event.sequence, index + 1);
          if (index < count - 1) {
            assert.equal("task" in event, false);
            assert.deepEqual(Object.keys(event).sort(), [
              "at",
              "sequence",
              "state",
              "type",
            ]);
          } else assert.equal(typeof event.task, "object");
        },
      );
      const reloaded = new TeamTaskStore(dir);
      assert.deepEqual(reloaded.get("task-a"), store.get("task-a"));
      assert.deepEqual(reloaded.list(), store.list());
      assert.deepEqual(
        reloaded.eventIndex("task-a"),
        store.eventIndex("task-a"),
      );
      assert.deepEqual(
        reloaded.eventIndex("task-a").map((event) => event.state),
        ["planning", ...steps],
      );
      assert.throws(() => reloaded.events("task-a"), /eventIndex\(\)/);
    });

test("post-terminal updates keep the compact format and the first terminal sequence", (t) => {
  const dir = tmp(t);
  const store = new TeamTaskStore(dir);
  createTask(store, "task-a");
  drive(store, "task-a", PATHS.completed!);
  const first = store
    .eventIndex("task-a")
    .find((event) => event.state === "completed")?.sequence;
  assert.equal(first, 4);
  store.update("task-a", "later_note", (task) => {
    task.detail = "note";
  });
  const journal = readJson(join(dir, "task-a.json"));
  assert.equal(journal.schemaVersion, 4);
  assert.equal(journal.events.length, 5);
  for (const event of journal.events.slice(0, -1))
    assert.equal("task" in event, false);
  assert.equal(journal.events[4].task.detail, "note");
  assert.equal(journal.events[3].state, "completed");
  assert.throws(
    () =>
      store.update("task-a", "bad", (task) => {
        task.originalPrompt = "changed";
      }),
    /immutable/,
  );
  assert.throws(
    () =>
      store.update("task-a", "bad", (task) => {
        task.state = "running";
      }),
    /invalid task transition/,
  );
  const reloaded = new TeamTaskStore(dir);
  assert.equal(reloaded.get("task-a").detail, "note");
  assert.equal(
    reloaded.eventIndex("task-a").find((e) => e.state === "completed")
      ?.sequence,
    first,
  );
  assert.equal(reloaded.eventIndex("task-a").length, 5);
  assert.throws(() => reloaded.eventIndex("missing"), /not found/);
});

test("non-terminal tasks keep full v2/v3 journals and expose events", (t) => {
  const dir = tmp(t);
  const store = new TeamTaskStore(dir);
  createTask(store, "plain");
  createTask(store, "coded", true);
  drive(store, "plain", ["running", "blocked"]);
  drive(store, "coded", ["running", "blocked"]);
  for (const [id, version] of [
    ["plain", 2],
    ["coded", 3],
  ] as const) {
    const journal = readJson(join(dir, `${id}.json`));
    assert.equal(journal.schemaVersion, version);
    assert.equal(journal.events.length, 3);
    for (const event of journal.events)
      assert.equal(typeof event.task, "object");
    const events: TaskJournalEvent[] = store.events(id);
    assert.equal(events.length, 3);
    assert.deepEqual(
      store.eventIndex(id).map((event) => event.state),
      ["planning", "running", "blocked"],
    );
  }
});

function compactJournalFixture(t: test.TestContext) {
  const dir = tmp(t);
  const store = new TeamTaskStore(dir);
  createTask(store, "t1");
  drive(store, "t1", PATHS.completed!);
  return { journal: readJson(join(dir, "t1.json")), root: dir };
}
type Mutable = {
  schemaVersion: number;
  events: Array<Record<string, unknown> & { task?: Record<string, unknown> }>;
};
function rejectsCompact(
  t: test.TestContext,
  mutate: (journal: Mutable) => void,
  pattern: RegExp,
  fileName = "t1.json",
): void {
  const { journal } = compactJournalFixture(t);
  mutate(journal);
  const dir = tmp(t);
  writeFileSync(join(dir, fileName), JSON.stringify(journal));
  assert.throws(() => new TeamTaskStore(dir), pattern);
}

test("readJournal rejects invalid compact journals", (t) => {
  rejectsCompact(
    t,
    (j) => (j.events[1]!.sequence = 5),
    /invalid task journal event/,
  );
  rejectsCompact(
    t,
    (j) => (j.events[1]!.at = "nope"),
    /invalid task journal event/,
  );
  rejectsCompact(
    t,
    (j) => (j.events[1]!.type = ""),
    /invalid task journal event/,
  );
  rejectsCompact(
    t,
    (j) => (j.events[1]!.state = "bogus"),
    /invalid task journal event state/,
  );
  rejectsCompact(
    t,
    (j) => (j.events[0]!.state = "running"),
    /start in planning/,
  );
  rejectsCompact(
    t,
    (j) => (j.events[1]!.state = "completed"),
    /invalid task transition/,
  );
  rejectsCompact(
    t,
    (j) => {
      const last = j.events[3]!;
      last.sequence = 2;
      last.task!.state = "running";
      j.events = [j.events[0]!, last];
    },
    /terminal state/,
  );
  rejectsCompact(
    t,
    (j) => {
      const last = j.events[3]!;
      last.sequence = 1;
      j.events = [last];
    },
    /at least two events/,
  );
  rejectsCompact(t, (j) => delete j.events[3]!.task, /needs a task/);
  rejectsCompact(
    t,
    (j) => (j.events[3]!.task!.taskId = "bad id!"),
    /invalid durable task/,
  );
  rejectsCompact(
    t,
    (j) => (j.events[1]!.task = structuredClone(j.events[3]!.task)),
    /must not carry a task/,
  );
  rejectsCompact(
    t,
    (j) => (j.events[3]!.state = "failed"),
    /final state mismatch/,
  );
  rejectsCompact(t, () => undefined, /identity mismatch/, "other.json");
  const dir = tmp(t);
  writeFileSync(join(dir, "n.json"), "null");
  assert.throws(() => new TeamTaskStore(dir), /invalid task journal/);
});

/** 建立舊格式（完整）的已結束 journal：先用 store 寫出未結束的完整 journal，再補上終態事件。 */
function legacyTerminal(
  dir: string,
  id: string,
  terminal: TaskState,
  options: { coding?: boolean; version?: 1 | 2 | 3 } = {},
): void {
  const staging = mkdtempSync(join(tmpdir(), "journal-legacy-"));
  try {
    const store = new TeamTaskStore(staging);
    createTask(store, id, options.coding);
    drive(store, id, PATHS[terminal]!.slice(0, -1));
    const journal = readJson(join(staging, `${id}.json`));
    const last = journal.events.at(-1);
    const at = new Date(Date.parse(last.at) + 1000).toISOString();
    journal.events.push({
      sequence: journal.events.length + 1,
      at,
      type: "task_finished",
      task: { ...last.task, state: terminal, updatedAt: at, finishedAt: at },
    });
    if (options.version) journal.schemaVersion = options.version;
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(journal) + "\n");
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
function snapshotDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    out[name] = statSync(full).isDirectory()
      ? JSON.stringify(snapshotDir(full))
      : readFileSync(full, "utf8");
  }
  return out;
}
function migrationFixture(t: test.TestContext) {
  const base = tmp(t, "journal-migrate-");
  const dir = join(base, "team-tasks");
  mkdirSync(join(dir, "artifacts"), { recursive: true });
  writeFileSync(join(dir, "artifacts", "keep.json"), "not a journal");
  legacyTerminal(dir, "a-v1", "completed", { version: 1 });
  legacyTerminal(dir, "b-v2", "failed");
  legacyTerminal(dir, "c-v3", "cancelled", { coding: true });
  const live = new TeamTaskStore(join(base, "live"));
  createTask(live, "d-open");
  drive(live, "d-open", ["running"]);
  writeFileSync(
    join(dir, "d-open.json"),
    readFileSync(join(base, "live", "d-open.json")),
  );
  createTask(live, "e-done");
  drive(live, "e-done", PATHS.failed!);
  writeFileSync(
    join(dir, "e-done.json"),
    readFileSync(join(base, "live", "e-done.json")),
  );
  return { base, dir };
}

test("migration --dry-run (default and explicit) changes nothing and creates no backup", (t) => {
  const { base, dir } = migrationFixture(t);
  const before = snapshotDir(base);
  for (const args of [
    ["--dir", dir],
    ["--dry-run", "--dir", dir],
  ]) {
    const result = runCompactCli(args, () => "/unused");
    assert.equal(result.code, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /a-v1\.json/);
    assert.match(result.stdout, /可壓縮 3 份/);
    assert.match(result.stdout, /略過 d-open\.json/);
    assert.match(result.stdout, /略過 e-done\.json/);
    assert.deepEqual(snapshotDir(base), before);
  }
  assert.deepEqual(readdirSync(base).sort(), ["live", "team-tasks"]);
});

test("migration --apply backs up originals and compacts so the store reads them back identically", (t) => {
  const { base, dir } = migrationFixture(t);
  const originals = snapshotDir(dir);
  const store = new TeamTaskStore(dir);
  const expected = Object.fromEntries(
    ["a-v1", "b-v2", "c-v3"].map((id) => [
      id,
      { task: store.get(id), index: store.eventIndex(id) },
    ]),
  );
  const backup = join(base, "backup");
  const result = runCompactCli(
    ["--apply", "--dir", dir, "--backup-dir", backup],
    () => "/unused",
  );
  assert.equal(result.code, 0, result.stderr + result.stdout);
  for (const id of ["a-v1", "b-v2", "c-v3"]) {
    const name = `${id}.json`;
    assert.equal(readFileSync(join(backup, name), "utf8"), originals[name]);
    assert.equal(readJson(join(dir, name)).schemaVersion, 4);
    assert.ok(statSync(join(dir, name)).size < originals[name]!.length);
    if (posix) assert.equal(statSync(join(backup, name)).mode & 0o777, 0o600);
  }
  if (posix) assert.equal(statSync(backup).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(backup).sort(), [
    "a-v1.json",
    "b-v2.json",
    "c-v3.json",
  ]);
  const reloaded = new TeamTaskStore(dir);
  for (const [id, value] of Object.entries(expected)) {
    assert.deepEqual(reloaded.get(id), value.task);
    assert.deepEqual(reloaded.eventIndex(id), value.index);
  }
  for (const name of ["d-open.json", "e-done.json"])
    assert.equal(readFileSync(join(dir, name), "utf8"), originals[name]);
  assert.equal(
    readFileSync(join(dir, "artifacts", "keep.json"), "utf8"),
    "not a journal",
  );
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith(".tmp")),
    [],
  );
  // 第二次執行：全部已壓縮，沒有東西可做，也不會覆寫備份。
  const again = runCompactCli(
    ["--apply", "--dir", dir, "--backup-dir", backup],
    () => "/unused",
  );
  assert.equal(again.code, 0);
  assert.match(again.stdout, /已壓縮 0 份/);
});

test("migration default backup directory is a sibling of the target directory", (t) => {
  const { base, dir } = migrationFixture(t);
  const result = compactTaskJournals({
    directory: dir,
    apply: true,
    now: () => new Date("2026-12-15T01:02:03.000Z"),
  });
  assert.equal(result.ok, true, result.error);
  assert.match(
    result.backupDirectory ?? "",
    /team-tasks-backup-2026-12-15T01-02-03-000Z$/,
  );
  assert.equal(join(result.backupDirectory!, ".."), realpathSync(base));
  assert.ok(existsSync(result.backupDirectory!));
  assert.equal(result.entries.length, 3);
});

test("migration stops at the first invalid journal and leaves it and later files untouched", (t) => {
  const { base, dir } = migrationFixture(t);
  const bad = readJson(join(dir, "b-v2.json"));
  bad.events[1].sequence = 9;
  writeFileSync(join(dir, "b-v2.json"), JSON.stringify(bad));
  const before = snapshotDir(dir);
  const dry = runCompactCli(["--dir", dir], () => "/unused");
  assert.equal(dry.code, 1);
  assert.match(dry.stdout, /b-v2\.json/);
  assert.deepEqual(snapshotDir(dir), before);
  const backup = join(base, "backup");
  const applied = runCompactCli(
    ["--apply", "--dir", dir, "--backup-dir", backup],
    () => "/unused",
  );
  assert.equal(applied.code, 1);
  assert.match(applied.stdout, /失敗，已停止/);
  const after = snapshotDir(dir);
  assert.equal(readJson(join(dir, "a-v1.json")).schemaVersion, 4);
  assert.equal(after["b-v2.json"], before["b-v2.json"]);
  assert.equal(after["c-v3.json"], before["c-v3.json"]);
  assert.deepEqual(readdirSync(backup), ["a-v1.json"]);
});

test("migration rejects unsafe targets and never overwrites backups", (t) => {
  const { base, dir } = migrationFixture(t);
  const before = snapshotDir(dir);
  for (const backup of [dir, join(dir, "inner"), join(dir, "artifacts")]) {
    const result = compactTaskJournals({
      directory: dir,
      apply: true,
      backupDirectory: backup,
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /outside the target/);
  }
  assert.deepEqual(snapshotDir(dir), before);
  // 備份已存在：停下，不覆寫，目標保持原樣。
  const backup = join(base, "backup");
  mkdirSync(backup);
  writeFileSync(join(backup, "a-v1.json"), "precious");
  const existing = compactTaskJournals({
    directory: dir,
    apply: true,
    backupDirectory: backup,
  });
  assert.equal(existing.ok, false);
  assert.equal(readFileSync(join(backup, "a-v1.json"), "utf8"), "precious");
  assert.deepEqual(snapshotDir(dir), before);
  // 符號連結：fail closed。
  rmSync(backup, { recursive: true });
  symlinkSync(join(dir, "a-v1.json"), join(dir, "0-link.json"));
  const link = compactTaskJournals({
    directory: dir,
    apply: true,
    backupDirectory: backup,
  });
  assert.equal(link.ok, false);
  assert.match(link.error ?? "", /symlink/);
  assert.equal(existsSync(backup), false);
  rmSync(join(dir, "0-link.json"));
  assert.deepEqual(snapshotDir(dir), before);
  // 目標目錄不存在。
  assert.equal(runCompactCli(["--dir", join(base, "nope")], () => "").code, 1);
});

test("migration CLI rejects conflicting and unknown flags", () => {
  for (const args of [
    ["--dry-run", "--apply"],
    ["--bogus"],
    ["--dir"],
    ["--backup-dir", "x"],
  ])
    assert.equal(runCompactCli(args, () => "/unused").code, 2, args.join(" "));
  const help = runCompactCli(["--help"], () => "/unused");
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--apply/);
});

test("nothing in the bridge's automatic paths references the migration tool", () => {
  for (const file of ["main.ts", "team-task-store.ts", "team-task-engine.ts"]) {
    const text = readFileSync(join(process.cwd(), "src", file), "utf8");
    assert.doesNotMatch(text, /task-journal-compact|compactTaskJournals/);
  }
});

test("migration CLI default state directory follows the scripts/run.sh fallback", () => {
  const home = "/home/user";
  const standalone = join(home, ".config", "herdr-discord-bridge");
  const plugin = join(
    home,
    ".config",
    "herdr",
    "plugins",
    "config",
    "herdr-discord-bridge",
    "config.json",
  );
  const pluginState = join(
    home,
    ".local",
    "state",
    "herdr",
    "plugins",
    "herdr-discord-bridge",
  );
  const existing = (files: string[]) => (file: string) => files.includes(file);
  // 只有 Herdr plugin 的 config.json：用 Herdr plugin 的 state 目錄。
  assert.equal(cliStateDirectory({}, home, existing([plugin])), pluginState);
  // 獨立安裝的 config.json 存在：維持獨立安裝的 state 目錄。
  assert.equal(
    cliStateDirectory(
      {},
      home,
      existing([join(standalone, "config.json"), plugin]),
    ),
    join(standalone, "state"),
  );
  // 兩者都沒有：同 stateDirectory() 的預設值。
  assert.equal(
    cliStateDirectory({}, home, existing([])),
    join(standalone, "state"),
  );
  // 明確指定的目錄永遠優先，不 fallback。
  assert.equal(
    cliStateDirectory(
      { HERDR_PLUGIN_STATE_DIR: "/srv/state" },
      home,
      existing([plugin]),
    ),
    "/srv/state",
  );
  assert.equal(
    cliStateDirectory(
      { HERDR_PLUGIN_CONFIG_DIR: "/srv/config" },
      home,
      existing([plugin]),
    ),
    join("/srv/config", "state"),
  );
});

test("migration CLI output names the target directory", (t) => {
  const { dir } = migrationFixture(t);
  const result = runCompactCli([], () => dir);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.ok(result.stdout.includes(`目標目錄：${dir}`), result.stdout);
});
