// GLOSSARY.md and ADR writing, directly and through the CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { END, START, withRecordsLock, writeGlossary } from "../skills/grill-me-ui/lib/records.mjs";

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
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "grill-me-ui", "bin", "grill.mjs");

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
  // MADR 4 layout: front matter, then the standard sections.
  assert.match(adr, /^---\nstatus: accepted\ndate: \d{4}-\d\d-\d\d\nsource: "design grill \\"Checkout\\", question q1"\n---\n\n# Where should guest checkout live\n/);
  assert.match(adr, /## Context and Problem Statement\n\nSign-in is step one today\./);
  assert.match(adr, /## Considered Options\n\n\* A\. First step\n\* B\. Link under sign-in\n/);
  assert.match(adr, /## Decision Outcome\n\nChosen option: "A\. First step", because removes the wall\./);
  assert.match(adr, /We rejected option "B\. Link under sign-in", because keeps the wall\./);
  assert.match(adr, /### Consequences\n\n\* Fewer accounts at first\./);
  assert.match(adr, /\| \*\*A\. First step\*\* \| good \| - \| mixed \| - \|/);
  // The index lists every ADR with its status.
  const index = fs.readFileSync(path.join(project, "docs/adr/README.md"), "utf8");
  assert.match(index, /\| \[0007\]\(0007-older\.md\) \| Older \| unknown \|/);
  assert.match(index, /\| \[0008\]\(0008-where-should-guest-checkout-live\.md\) \| Where should guest checkout live \| accepted \|/);

  // Reopened and decided again: same file, same number.
  run(["patch", "--session", session], JSON.stringify({ questions: [{ id: "q1", answer: { kind: "option", option: "B" } }] }));
  const again = JSON.parse(run(["adr", "--session", session, "--q", "q1"]).stdout);
  assert.equal(again.path, r.path);
  assert.match(fs.readFileSync(path.join(project, r.path), "utf8"), /Chosen option: "B\. Link under sign-in"/);

  const g = JSON.parse(run(["glossary", "--session", session]).stdout);
  assert.equal(g.path, "GLOSSARY.md");
  const state = JSON.parse(fs.readFileSync(path.join(session, "state.json"), "utf8"));
  assert.deepEqual(state.written.map((w) => w.kind).sort(), ["adr", "glossary"]);

  // A later decision replaces an older ADR: both files link to each other.
  fs.writeFileSync(path.join(project, "docs/adr/0003-old-way.md"), "# 0003. Old way\n\n- Status: Accepted\n- Date: 2026-01-01\n");
  const sup = run(["adr", "--session", session, "--q", "q1", "--supersedes", "3"]);
  assert.equal(sup.status, 0, sup.stderr);
  assert.deepEqual(JSON.parse(sup.stdout).superseded, [3]);
  const newer = fs.readFileSync(path.join(project, r.path), "utf8");
  assert.match(newer, /^supersedes: ADR-0003$/m);
  assert.match(newer, /This decision supersedes \[ADR-0003\]\(0003-old-way\.md\)\./);
  assert.match(fs.readFileSync(path.join(project, "docs/adr/0003-old-way.md"), "utf8"), /- Status: Superseded by \[ADR-0008\]\(0008-where-should-guest-checkout-live\.md\) on \d{4}-/);
  assert.match(fs.readFileSync(path.join(project, "docs/adr/README.md"), "utf8"), /\| \[0003\]\(0003-old-way\.md\) \| Old way \| Superseded by/);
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

test("superseding works on MADR, bullet and Nygard layouts, and a hand-written index is left alone", async () => {
  const { adrStatus } = await import("../skills/grill-me-ui/lib/records.mjs");
  assert.equal(adrStatus("---\nstatus: accepted\n---\n# X"), "accepted");
  assert.equal(adrStatus("# 1. X\n\n- Status: Proposed\n"), "Proposed");
  assert.equal(adrStatus("# 1. X\n\n## Status\n\nAccepted\n\n## Context"), "Accepted");

  const project = tmp();
  const env = { ...process.env, GRILL_ME_HOME: tmp() };
  const run = (args, input) => spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8", cwd: project });
  const adrDir = path.join(project, "docs/adr");
  fs.mkdirSync(adrDir, { recursive: true });
  fs.writeFileSync(path.join(adrDir, "0001-madr.md"), "---\nstatus: accepted\ndate: 2026-01-01\n---\n\n# Madr\n");
  fs.writeFileSync(path.join(adrDir, "0002-nygard.md"), "# 2. Nygard\n\n## Status\n\nAccepted\n\n## Context\n");
  fs.writeFileSync(path.join(adrDir, "README.md"), "# Our decisions\n\nHand-written.\n");
  const { session } = JSON.parse(run(["new", "--topic", "Swap"]).stdout);
  run(["patch", "--session", session], JSON.stringify({
    questions: [{ id: "q1", round: 1, title: "Replace both?", durable: true, status: "answered", answer: { kind: "option", option: "A" },
      options: [{ k: "A", text: "Yes" }, { k: "B", text: "No" }], rec: { option: "A", why: "w" } }],
  }));
  const r = run(["adr", "--session", session, "--q", "q1", "--supersedes", "1,2"]);
  assert.equal(r.status, 0, r.stderr);
  const madr = fs.readFileSync(path.join(adrDir, "0001-madr.md"), "utf8");
  assert.match(madr, /^status: "superseded by \[ADR-0003\]\(0003-replace-both\.md\)"\nsuperseded-on: \d{4}-/m);
  assert.match(fs.readFileSync(path.join(adrDir, "0002-nygard.md"), "utf8"), /## Status\n\nSuperseded by \[ADR-0003\]/);
  assert.equal(fs.readFileSync(path.join(adrDir, "README.md"), "utf8"), "# Our decisions\n\nHand-written.\n");
});
