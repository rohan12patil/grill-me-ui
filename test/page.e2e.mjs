// Drives the real page in Chromium: stage, reload, send, agent reply, explore.
// Run: node test/page.e2e.mjs   (needs the `playwright` package resolvable)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PKG || "playwright"));
} catch {
  console.log("skip: playwright is not installed");
  process.exit(0);
}

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "grill.mjs");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "grill-e2e-"));
const env = { ...process.env, GRILL_ME_HOME: HOME };
const cli = (args, input) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
};

const session = JSON.parse(execFileSync(process.execPath, [CLI, "new", "--topic", "E2E grill", "--intent", "Prove the loop"], { env, encoding: "utf8" })).session;
cli(["patch", "--session", session], JSON.stringify({
  agent: { status: "waiting" },
  questions: [
    { id: "q1", round: 1, title: "First", level: "check", levelReason: "clear", options: [{ k: "A", text: "Alpha", ratings: { ux: "good" } }, { k: "B", text: "Beta" }], rec: { option: "A", why: "Because." } },
    { id: "q2", round: 1, title: "Second", options: [{ k: "A", text: "x" }, { k: "B", text: "y" }], rec: { option: "B", why: "y." } },
  ],
}));
const url = JSON.parse(cli(["serve", "--session", session, "--detach", "--port", "0"])).url;
const browser = await chromium.launch();
const errors = [];
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url);
  await page.waitForSelector(".opt");

  // Stage an option and a note, then reload: both survive.
  await page.click(".opt:has([data-opt=B])");
  await page.fill('[data-key="note:q1"]', "Why not B?");
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForSelector(".opt:has(input:checked)");
  assert.equal(await page.inputValue('[data-key="note:q1"]'), "Why not B?");
  assert.match(await page.textContent("#btn-send"), /Send 2/);

  // Send: one event with both actions; the button disables until handled.
  await page.click("#btn-send");
  const ev = JSON.parse(cli(["wait", "--session", session, "--after", "0", "--timeout", "5"]));
  assert.deepEqual(ev.actions.map((a) => a.type), ["answer", "thread"]);
  assert.equal(ev.actions[0].kind, "option");
  await page.waitForFunction(() => document.querySelector("#btn-send").disabled);

  // The agent answers: patch with handled, thread reply, and a new round.
  cli(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting", handled: ev.seq },
    questions: [
      { id: "q1", status: "answered", answer: { kind: "option", option: "B" }, thread: [{ who: "user", text: "Why not B?", at: ev.at }, { who: "agent", text: "B is fine too." }] },
      { id: "q3", round: 2, deps: ["q1"], title: "Third", options: [{ k: "A", text: "p" }, { k: "B", text: "q" }], rec: { option: "A", why: "p." } },
    ],
  }));
  await page.waitForSelector("text=B is fine too.");
  await page.waitForSelector("text=Round 2");
  await page.waitForSelector("text=You chose B");

  // Explore deeper goes out alone, immediately.
  await page.click('.item[data-q="q2"]');
  await page.click('[data-act="explore"]');
  const ex = JSON.parse(cli(["wait", "--session", session, "--after", String(ev.seq), "--timeout", "5"]));
  assert.deepEqual(ex.actions, [{ q: "q2", type: "explore" }]);
  cli(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting", handled: ex.seq },
    questions: [{ id: "q2", explore: { rows: [{ option: "A", pros: ["fast"], cons: ["fragile"] }, { option: "B", pros: ["solid"], cons: ["slow"] }] } }],
  }));
  await page.waitForSelector(".procon >> text=fragile");

  // Upload with the button, and by dropping a file on the page.
  await page.setInputFiles("#file-input", { name: "PRD.md", mimeType: "text/markdown", buffer: Buffer.from("# PRD\nGuests pay first.") });
  await page.waitForSelector("#sources >> text=PRD.md");
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["a,b\n1,2"], "data.csv", { type: "text/csv" }));
    for (const type of ["dragenter", "dragover", "drop"]) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true }));
  });
  await page.waitForSelector("#sources >> text=data.csv");
  assert.equal(await page.isHidden("#dropzone"), true);
  assert.match(await page.textContent("#staged-summary"), /2 files/);
  await page.click("#btn-send");
  const up = JSON.parse(cli(["wait", "--session", session, "--after", String(ex.seq), "--timeout", "5"]));
  assert.equal(up.actions[0].type, "docs");
  assert.deepEqual(up.actions[0].files.map((f) => f.name), ["PRD.md", "data.csv"]);
  cli(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting", handled: up.seq },
    docs: [{ id: "d1", name: "PRD.md", status: "read", summary: "Says guests pay before sign-in." }],
    questions: [{ id: "q3", refs: ["d1"] }],
  }));
  await page.waitForSelector("#sources >> text=Says guests pay before sign-in.");
  await page.click('.item[data-q="q3"]');
  await page.waitForSelector(".refs >> text=PRD.md");

  // Attach a file in a question's discussion: it travels as a docs action for that question.
  await page.click('.item[data-q="q2"]');
  await page.setInputFiles('[data-attach-q="q2"]', { name: "wallets.md", mimeType: "text/markdown", buffer: Buffer.from("Apple Pay share: 31%") });
  await page.waitForSelector("#side .att >> text=wallets.md");
  assert.match(await page.textContent("#staged-summary"), /Q2 1 file/);
  await page.click("#btn-send");
  const att = JSON.parse(cli(["wait", "--session", session, "--after", String(up.seq), "--timeout", "5"]));
  assert.equal(att.actions[0].q, "q2");
  assert.equal(att.actions[0].files[0].name, "wallets.md");
  cli(["patch", "--session", session], JSON.stringify({ agent: { status: "waiting", handled: att.seq } }));
  await page.waitForSelector('#side .atts[aria-label="Files attached to this question"] >> text=wallets.md');

  // Repo docs: switching the ADR box off stages a record action; written files are listed.
  await page.uncheck('[data-record="adr"]');
  assert.match(await page.textContent("#staged-summary"), /Repo docs settings/);
  await page.click("#btn-send");
  const rec = JSON.parse(cli(["wait", "--session", session, "--after", String(att.seq), "--timeout", "5"]));
  assert.deepEqual(rec.actions, [{ type: "record", glossary: true, adr: false }]);
  cli(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting", handled: rec.seq }, record: { adr: false },
    written: [{ path: "GLOSSARY.md", kind: "glossary", title: "Glossary" }],
  }));
  await page.waitForSelector("#records .written >> text=GLOSSARY.md");
  assert.equal(await page.isChecked('[data-record="adr"]'), false);

  // Theme toggle: flips to the opposite of what is shown, persists via the server,
  // and the saved scheme is in the HTML before any script runs.
  await page.emulateMedia({ colorScheme: "light" });
  await page.click("#theme-toggle");
  assert.equal(await page.getAttribute('meta[name="color-scheme"]', "content"), "dark");
  await page.waitForTimeout(300);
  const raw = await (await fetch(url)).text();
  assert.match(raw, /<meta name="color-scheme" content="dark">/);
  await page.reload();
  await page.waitForSelector(".opt");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
  // Toggling back to the system scheme removes the override.
  await page.click("#theme-toggle");
  assert.equal(await page.getAttribute('meta[name="color-scheme"]', "content"), "light dark");

  // Style switch: Indigo by default, Terminal on click, remembered by the server.
  assert.equal(await page.getAttribute("html", "data-style"), "indigo");
  await page.click('[data-style-pick="terminal"]');
  assert.equal(await page.getAttribute('[data-style-pick="terminal"]', "aria-pressed"), "true");
  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForSelector(".opt");
  assert.equal(await page.getAttribute("html", "data-style"), "terminal");
  assert.match(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /monospace|Mono|Menlo|Consolas/);

  // No Trusted Types or CSP violations.
  const violations = await page.evaluate(() => window.__cspViolations || 0);
  assert.equal(violations, 0);

  assert.deepEqual(errors, []);
  console.log("page e2e: ok");
} finally {
  await browser.close();
  spawnSync(process.execPath, [CLI, "stop", "--session", session], { env });
  fs.rmSync(HOME, { recursive: true, force: true });
}
