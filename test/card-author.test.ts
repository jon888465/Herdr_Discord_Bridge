import test from "node:test";
import assert from "node:assert/strict";
import { resolveCardAuthor } from "../src/card-author.js";
import { artifact, assignment, task, worker } from "./card-author-fixtures.js";

const id = (value: string) => ({ kind: "id", value });

test("the author is the implement writer: kind, machine and session come from the recorded assignment", () => {
  const session = { kind: "path", value: "/r/rollout.jsonl" };
  const result = resolveCardAuthor(task([assignment("impl-1", "implement", worker({ agent: "codex", machine: "codex-pod" }))], [artifact("impl-1", "implement", { authorPaneId: "codex-pod:w3:p1", authorSession: session })]));
  assert.deepEqual(result, { ok: true, author: { kind: "codex", machine: "codex-pod", session, assignmentId: "impl-1" }, sessions: [session] });
});

test("a missing machine on the writer record means local; only records are read, so the pane need not be alive", () => {
  const result = resolveCardAuthor(task([assignment("impl-1", "implement", worker())], [artifact("impl-1", "implement", { authorSession: id("s1") })]));
  assert.equal(result.ok && result.author.machine, "local");
  assert.equal(result.ok && result.author.kind, "claude");
});

test("the latest implement artifact is the author, and every writer session is reported for the independence check", () => {
  const result = resolveCardAuthor(task(
    [assignment("impl-1", "implement", worker()), assignment("impl-2", "implement", worker({ agent: "agy" })), assignment("rev-1", "review", worker({ agent: "codex" }))],
    [artifact("impl-1", "implement", { authorSession: id("s1") }), artifact("rev-1", "review", { reviewerSession: id("r") }), artifact("impl-2", "implement", { authorSession: id("s2") })],
  ));
  assert.ok(result.ok);
  assert.equal(result.author.kind, "agy");
  assert.deepEqual(result.sessions, [id("s1"), id("s2")]);
});

test("no writer record gives an explicit refusal reason", () => {
  for (const t of [{ assignments: [], coding: undefined }, task([], []), task([assignment("rev-1", "review", worker())], [artifact("rev-1", "review")])]) {
    const result = resolveCardAuthor(t);
    assert.equal(!result.ok && result.code, "no_writer");
    assert.match(!result.ok ? result.reason : "", /implement/);
  }
});

test("an unknown writer session is refused and never filled in from the assignment's agent_session (codex included)", () => {
  const w = worker({ agent: "codex", agent_session: id("herdr-guess") as never });
  assert.equal((resolveCardAuthor(task([assignment("impl-1", "implement", w)], [artifact("impl-1", "implement")])) as { code?: string }).code, "session_unknown");
});

test("a writer with an unknown session refuses, even when the latest one is known", () => {
  const result = resolveCardAuthor(task([assignment("impl-1", "implement", worker()), assignment("impl-2", "implement", worker())], [artifact("impl-1", "implement"), artifact("impl-2", "implement", { authorSession: id("s2") })]));
  assert.equal(!result.ok && result.code, "session_unknown");
});

test("an artifact whose assignment record has no worker is refused as unknown", () => {
  const result = resolveCardAuthor(task([assignment("impl-1", "implement")], [artifact("impl-1", "implement", { authorSession: id("s1") })]));
  assert.equal(!result.ok && result.code, "writer_unknown");
});
