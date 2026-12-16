import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPatch, emptyState, PatchError } from "../skills/grill-me-ui/lib/state.mjs";

const base = () => {
  const s = emptyState({ topic: "T", doc: "docs/t.md", project: "/p" });
  return applyPatch(s, {
    agent: { status: "waiting" },
    questions: [
      { id: "q1", round: 1, title: "One", options: [{ k: "A", text: "a" }, { k: "B", text: "b" }], rec: { option: "A", why: "w" } },
    ],
  });
};

test("new questions get defaults and server-stamped times", () => {
  const s = base();
  const q = s.questions[0];
  assert.equal(q.status, "open");
  assert.deepEqual(q.deps, []);
  assert.deepEqual(q.thread, []);
  assert.equal(s.agent.status, "waiting");
  assert.ok(s.agent.since);
});

test("known questions merge one level and threads append", () => {
  let s = base();
  s = applyPatch(s, { questions: [{ id: "q1", thread: [{ who: "user", text: "hi", at: "2026-01-01T00:00:00Z" }] }] });
  s = applyPatch(s, { questions: [{ id: "q1", status: "answered", answer: { kind: "accept", option: "A" }, thread: [{ who: "agent", text: "yo" }] }] });
  const q = s.questions[0];
  assert.equal(q.thread.length, 2);
  assert.equal(q.thread[0].at, "2026-01-01T00:00:00Z");
  assert.ok(q.thread[1].at);
  assert.equal(q.status, "answered");
  assert.equal(q.title, "One");
});

test("null deletes a key", () => {
  let s = applyPatch(base(), { questions: [{ id: "q1", answer: { kind: "accept" }, status: "answered" }] });
  s = applyPatch(s, { questions: [{ id: "q1", answer: null, status: "reopened" }] });
  assert.equal("answer" in s.questions[0], false);
});

test("unknown id without title is rejected (ids are case-sensitive)", () => {
  assert.throws(() => applyPatch(base(), { questions: [{ id: "Q1", status: "answered" }] }), PatchError);
});

test("validation rejects bad ratings, levels and recs", () => {
  const q = (extra) => ({ questions: [{ id: "q2", round: 1, title: "Two", options: [{ k: "A", text: "a" }], rec: { option: "A" }, ...extra }] });
  assert.throws(() => applyPatch(base(), q({ level: "careful" })), /levelReason/);
  assert.throws(() => applyPatch(base(), q({ rec: { option: "Z" } })), /rec.option/);
  assert.throws(() => applyPatch(base(), q({ options: [{ k: "A", text: "a", ratings: { vibes: "good" } }] })), /unknown axis/);
  assert.throws(() => applyPatch(base(), q({ level: "yours", levelReason: "taste", options: [{ k: "A", text: "a", ratings: { ux: "good" } }] })), /no ratings/);
  assert.throws(() => applyPatch(base(), q({ deps: ["q9"] })), /unknown q9/);
  assert.doesNotThrow(() => applyPatch(base(), q({ level: "check", levelReason: "clear", options: [{ k: "A", text: "a", ratings: { ux: "good", risk: "na" } }] })));
});

test("multi questions need a rec set", () => {
  const p = { questions: [{ id: "q2", round: 1, title: "M", multi: true, options: [{ k: "A", text: "a" }, { k: "B", text: "b" }], rec: { option: "A" } }] };
  assert.throws(() => applyPatch(base(), p), /multi/);
  p.questions[0].rec = { options: ["A", "B"], why: "" };
  assert.doesNotThrow(() => applyPatch(base(), p));
});

test("terms are keyed by term", () => {
  let s = applyPatch(base(), { terms: [{ term: "Round", def: "one turn" }] });
  s = applyPatch(s, { terms: [{ term: "round", def: "one agent turn", avoid: ["batch"] }, { term: "Send", def: "one press" }] });
  assert.equal(s.terms.length, 2);
  assert.equal(s.terms[0].def, "one agent turn");
});

test("visual merges, appends thread and stamps at on version change", () => {
  let s = applyPatch(base(), { visual: { kind: "diagram", version: 0, drawing: { seq: 1 } } });
  assert.ok(s.visual.drawing.since);
  s = applyPatch(s, { visual: { version: 1, note: "v1", drawing: null, thread: [{ who: "agent", text: "drawn" }] } });
  assert.equal(s.visual.version, 1);
  assert.ok(s.visual.at);
  assert.equal("drawing" in s.visual, false);
  assert.equal(s.visual.thread.length, 1);
});

test("a rejected patch leaves the input untouched", () => {
  const s = base();
  const before = JSON.stringify(s);
  assert.throws(() => applyPatch(s, { agent: { status: "sleeping" } }));
  assert.equal(JSON.stringify(s), before);
});
