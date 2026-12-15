import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  TeamTaskStore,
  type TaskJournalEvent,
} from "../src/team-task-store.js";

test("latest task cache and full journals agree across updates and restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "task-store-memory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new TeamTaskStore(dir);
  const histories = new Map<string, TaskJournalEvent[]>();
  for (const id of ["task-a", "task-b"]) {
    const task = store.create({
      taskId: id,
      prompt: "Inspect",
      lead: {
        workspace_id: id,
        tab_id: "tab",
        pane_id: "lead",
        terminal_id: "terminal",
        agent_status: "idle",
      },
      workers: [],
    });
    histories.set(id, [
      { sequence: 1, at: task.createdAt, type: "task_created", task },
    ]);
  }
  function update(current: TeamTaskStore, detail: string) {
    for (const [id, events] of histories) {
      const task = current.update(id, "progress", (task) => {
        task.state = "running";
        task.detail = detail;
      });
      events.push({
        sequence: events.length + 1,
        at: task.updatedAt,
        type: "progress",
        task,
      });
    }
  }
  function check(current: TeamTaskStore) {
    const latest = [...histories.values()].map((events) => events.at(-1)!);
    current.list()[0].lead.terminal_id = "changed";
    assert.deepEqual(
      current.list(),
      latest.map((event) => event.task),
    );
    for (const [id, events] of histories) {
      const task = events.at(-1)!.task;
      current.get(id).detail = "changed";
      current.events(id)[0].task.originalPrompt = "changed";
      assert.deepEqual(current.get(id), task);
      assert.deepEqual(current.list(id), [task]);
      assert.deepEqual(current.events(id), events);
      assert.equal(
        readFileSync(join(dir, id + ".json"), "utf8"),
        JSON.stringify({ schemaVersion: 2, events }) + "\n",
      );
    }
    // Inspect the actual retained values after reading every history.
    assert.deepEqual([...current["latestEvents"].values()], latest);
    assert.throws(() => current.events("missing"), /Team Task not found/);
  }
  update(store, "first update");
  update(store, "second update");
  check(store);
  const restarted = new TeamTaskStore(dir);
  check(restarted);
  update(restarted, "after restart");
  check(restarted);

  const id = "task-a";
  const before = restarted.events(id);
  const outer = restarted.update(id, "outer", (task) => {
    restarted.update(id, "inner", (inner) => {
      inner.detail = "inner update";
    });
    task.detail = "outer update";
  });
  const after = new TeamTaskStore(dir).events(id);
  assert.deepEqual(after.slice(0, -2), before);
  assert.equal(after.at(-2)!.task.detail, "inner update");
  assert.deepEqual(after.at(-1)!.task, outer);
});
