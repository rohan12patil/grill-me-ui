// GLOSSARY.md and ADR writing, directly and through the CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { END, START, withRecordsLock, writeGlossary } from "../lib/records.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "grill-rec-"));

test("glossary is created with a managed block", () => {
  const dir = tmp();
  const r = writeGlossary(dir, [{ term: "Round", def: "One agent turn of questions.", avoid: ["batch"] }]);
  const text = fs.readFileSync(path.join(dir, "GLOSSARY.md"), "utf8");
  assert.deepEqual(r.added, ["Round"]);
  assert.match(text, /^# Glossary/);
  assert.ok(text.includes(START) && text.includes(END));
  assert.match(text, /### Round\n\nOne agent turn of questions\.\n\n_Avoid_: batch/);
});

test("glossary merges: keeps hand-written terms and earlier grills, updates changed ones", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "GLOSSARY.md"), "# Our words\n\n## Cart\n\nHand-written, do not touch.\n");
  writeGlossary(dir, [{ term: "Round", def: "v1" }, { term: "Send", def: "One press." }]);
  const r = writeGlossary(dir, [{ term: "round", def: "v2" }, { term: "Cart", def: "Overwrite attempt" }, { term: "Frontier", def: "Askable now." }]);
  const text = fs.readFileSync(path.join(dir, "GLOSSARY.md"), "utf8");
  assert.deepEqual(r.skipped, ["Cart"]);
  assert.deepEqual(r.updated, ["round"]);
  assert.deepEqual(r.added, ["Frontier"]);
  assert.match(text, /## Cart\n\nHand-written, do not touch\./);
  assert.ok(!text.includes("Overwrite attempt"));
  assert.match(text, /### Send\n\nOne press\./); // from the earlier run, still there
  assert.match(text, /### round\n\nv2/);
  assert.equal(text.split(START).length, 2); // one block only
  // Idempotent.
  const before = fs.readFileSync(path.join(dir, "GLOSSARY.md"), "utf8");
  writeGlossary(dir, [{ term: "round", def: "v2" }]);
  assert.equal(fs.readFileSync(path.join(dir, "GLOSSARY.md"), "utf8"), before);
});

// ---- CLI ----
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "grill.mjs");

test("adr and glossary commands write into the project and log it", () => {
  const project = tmp();
  const HOME = tmp();
  const env = { ...process.env, GRILL_ME_HOME: HOME };
  const run = (args, input) => spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8", cwd: project });
  const { session } = JSON.parse(execFileSync(process.execPath, [CLI, "new", "--topic", "Checkout"], { env, encoding: "utf8", cwd: project }));
  fs.mkdirSync(path.join(project, "docs/adr"), { recursive: true });
  fs.writeFileSync(path.join(project, "docs/adr/0007-older.md"), "# 0007. Older\n");
  run(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting" },
    terms: [{ term: "Guest checkout", def: "Paying without an account." }],
    questions: [{
      id: "q1", round: 1, title: "Where should guest checkout live?", body: "Sign-in is step one today.", durable: true,
      options: [{ k: "A", text: "First step", ratings: { ux: "good", risk: "mixed" } }, { k: "B", text: "Link under sign-in", ratings: { ux: "mixed", risk: "good" } }],
      rec: { option: "A", why: "Removes the wall." },
    }],
  }));
  assert.notEqual(run(["adr", "--session", session, "--q", "q1"]).status, 0); // not answered yet
  run(["patch", "--session", session], JSON.stringify({ questions: [{ id: "q1", status: "answered", answer: { kind: "accept", option: "A" } }] }));

  const a = run(["adr", "--session", session, "--q", "q1", "--file", "-"], JSON.stringify({ consequences: "Fewer accounts at first.", rejected: { B: "Keeps the wall." } }));
  assert.equal(a.status, 0, a.stderr);
  const r = JSON.parse(a.stdout);
  assert.equal(r.number, 8);
  assert.equal(r.path, "docs/adr/0008-where-should-guest-checkout-live.md");
  const adr = fs.readFileSync(path.join(project, r.path), "utf8");
  assert.match(adr, /^# 0008\. Where should guest checkout live\n/);
  assert.match(adr, /## Decision\n\n\*\*First step\*\*/);
  assert.match(adr, /\| \*\*A\. First step\*\* \| good \| - \| mixed \| - \|/);
  assert.match(adr, /- B\. Link under sign-in: Keeps the wall\./);
  assert.match(adr, /## Consequences\n\nFewer accounts at first\./);

  // Reopened and decided again: same file, same number.
  run(["patch", "--session", session], JSON.stringify({ questions: [{ id: "q1", answer: { kind: "option", option: "B" } }] }));
  const again = JSON.parse(run(["adr", "--session", session, "--q", "q1"]).stdout);
  assert.equal(again.path, r.path);
  assert.match(fs.readFileSync(path.join(project, r.path), "utf8"), /\*\*Link under sign-in\*\*/);

  const g = JSON.parse(run(["glossary", "--session", session]).stdout);
  assert.equal(g.path, "GLOSSARY.md");
  const state = JSON.parse(fs.readFileSync(path.join(session, "state.json"), "utf8"));
  assert.deepEqual(state.written.map((w) => w.kind).sort(), ["adr", "glossary"]);

  // A later decision replaces an older ADR: both files link to each other.
  fs.writeFileSync(path.join(project, "docs/adr/0003-old-way.md"), "# 0003. Old way\n\n- Status: Accepted\n- Date: 2026-01-01\n");
  const sup = run(["adr", "--session", session, "--q", "q1", "--supersedes", "3"]);
  assert.equal(sup.status, 0, sup.stderr);
  assert.deepEqual(JSON.parse(sup.stdout).superseded, [3]);
  assert.match(fs.readFileSync(path.join(project, r.path), "utf8"), /- Supersedes: \[ADR 0003\]\(0003-old-way\.md\)/);
  assert.match(fs.readFileSync(path.join(project, "docs/adr/0003-old-way.md"), "utf8"), /- Status: Superseded by \[ADR 0008\]\(0008-where-should-guest-checkout-live\.md\)/);
  assert.notEqual(run(["adr", "--session", session, "--q", "q1", "--supersedes", "42"]).status, 0, "unknown ADR numbers are refused");

  // Switched off: the command refuses.
  run(["patch", "--session", session], JSON.stringify({ record: { adr: false } }));
  assert.notEqual(run(["adr", "--session", session, "--q", "q1"]).status, 0);
});

test("two grills on one topic get different design doc paths", () => {
  const project = tmp();
  const env = { ...process.env, GRILL_ME_HOME: tmp() };
  const make = () => JSON.parse(execFileSync(process.execPath, [CLI, "new", "--topic", "Checkout"], { env, encoding: "utf8", cwd: project })).doc;
  const date = new Date().toISOString().slice(0, 10);
  assert.equal(make(), `docs/${date}-checkout-design.md`);
  assert.equal(make(), `docs/${date}-checkout-2-design.md`);
});

test("the records lock lets one writer in at a time and clears stale locks", () => {
  const project = tmp();
  const lock = path.join(project, ".grill-me-ui", "records.lock");
  assert.equal(withRecordsLock(project, () => fs.existsSync(lock)), true);
  assert.equal(fs.existsSync(lock), false);
  fs.writeFileSync(lock, "");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  assert.equal(withRecordsLock(project, () => "ran"), "ran");
});
