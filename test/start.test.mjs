// The Start screen: a grill that waits for the user, then takes its name from them.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDocPath, topicFrom } from "../skills/grill-me-ui/lib/session.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "grill-me-ui", "bin", "grill.mjs");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "grill-start-"));
const PROJECT = path.join(HOME, "project");
fs.mkdirSync(PROJECT);
const env = { ...process.env, GRILL_ME_HOME: HOME };
const run = (args, input) => spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8", cwd: PROJECT });
const state = () => JSON.parse(fs.readFileSync(path.join(session, "state.json"), "utf8"));
const send = (actions) => fetch(url + "api/send", { method: "POST", body: JSON.stringify({ actions }) });
let session, url;

before(() => {
  session = JSON.parse(run(["new", "--start"]).stdout).session;
  url = JSON.parse(run(["serve", "--session", session, "--detach", "--port", "0"]).stdout).url;
});
after(() => {
  run(["stop", "--session", session]);
  fs.rmSync(HOME, { recursive: true, force: true });
});

test("a topic is still required without --start, and fills the text box with it", () => {
  assert.notEqual(run(["new"]).status, 0);
  const made = JSON.parse(run(["new", "--start", "--topic", "Guest checkout"]).stdout);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(made.session, "state.json"), "utf8")).start, { text: "Guest checkout" });
});

test("the name comes from the first line, cut at a word", () => {
  assert.equal(topicFrom("\n## Guest checkout\nmore"), "Guest checkout");
  const long = topicFrom("word ".repeat(40));
  assert.ok(long.length <= 81 && long.endsWith("word…"));
});

test("the design doc must be a new .md file inside the project", () => {
  fs.writeFileSync(path.join(PROJECT, "taken.md"), "x");
  assert.equal(checkDocPath(PROJECT, "docs\\a.md"), "docs/a.md");
  for (const bad of ["../a.md", "/etc/a.md", "C:\\a.md", "docs/a.txt", "taken.md"]) assert.throws(() => checkDocPath(PROJECT, bad), undefined, bad);
});

test("nothing but Start is accepted while the grill waits", async () => {
  assert.equal((await send([{ type: "finish" }])).status, 400);
  assert.equal((await send([{ type: "start", text: "  " }])).status, 400);
  assert.equal((await send([{ type: "start", text: "Go", doc: "../out.md" }])).status, 400);
  assert.ok(state().start);
  const early = run(["patch", "--session", session], JSON.stringify({ questions: [{ id: "q1", round: 1, title: "Q", rec: { text: "x" } }] }));
  assert.match(early.stderr, /not pressed Start/);
});

test("a failed save brings the Start screen back", async () => {
  const up = await (await fetch(`${url}api/uploads?name=brief.md`, { method: "POST", body: "# Brief" })).json();
  fs.writeFileSync(path.join(PROJECT, "docs"), "a file where the folder should go");
  const res = await send([{ type: "docs", ids: [up.id] }, { type: "start", text: "Guest checkout" }]);
  assert.equal(res.status, 500);
  assert.ok(state().start);
  assert.equal(run(["pending", "--session", session]).stdout, "");
  fs.rmSync(path.join(PROJECT, "docs"));
});

test("Start names the grill, saves the files and reaches the agent", async () => {
  const res = await send([{ type: "docs", ids: ["d1"] }, { type: "start", text: "Guest checkout\nLet people pay without an account.", record: { glossary: true, adr: false } }]);
  assert.equal(res.status, 200);
  const s = state();
  assert.equal(s.start, undefined);
  assert.equal(s.topic, "Guest checkout");
  assert.match(s.intent, /without an account/);
  assert.match(s.doc, /^docs\/\d{4}-\d\d-\d\d-guest-checkout-design\.md$/);
  assert.equal(s.record.adr, false);
  const [docs, start] = JSON.parse(run(["pending", "--session", session]).stdout).actions;
  assert.match(docs.files[0].reference, /-guest-checkout\/brief\.md$/);
  assert.equal(fs.readFileSync(path.join(PROJECT, docs.files[0].reference), "utf8"), "# Brief");
  assert.equal(start.doc, s.doc);
  assert.equal((await send([{ type: "start", text: "again" }])).status, 400);
});
