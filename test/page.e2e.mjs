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

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "grill-me-ui", "bin", "grill.mjs");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "grill-e2e-"));
const env = { ...process.env, GRILL_ME_HOME: HOME };
const cli = (args, input) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
};

const PROJECT = path.join(HOME, "project");
fs.mkdirSync(PROJECT);
const session = JSON.parse(execFileSync(process.execPath, [CLI, "new", "--topic", "E2E grill", "--intent", "Prove the loop"], { env, encoding: "utf8", cwd: PROJECT })).session;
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
  await page.waitForSelector('#sources [data-remove-doc] >> xpath=..', { state: "attached" });
  await page.waitForSelector("#sources .doc:has-text('PRD.md'):has(.state)");
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["a,b\n1,2"], "data.csv", { type: "text/csv" }));
    for (const type of ["dragenter", "dragover", "drop"]) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true }));
  });
  await page.waitForSelector("#sources .doc:has-text('data.csv'):has(.state)");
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
  // Wait for the finished upload (a removable chip), not the "Uploading…" placeholder.
  await page.waitForSelector('#side .att:has(button[aria-label="Remove wallets.md"])');
  await page.waitForFunction(() => /Q2 1 file/.test(document.querySelector("#staged-summary").textContent));
  // Paste a screenshot into the discussion box: it attaches to Q2 with a timestamped
  // name. A paste that also carries text (a rich copy) pastes the text only.
  const pasteImage = (withText) =>
    page.evaluate((withText) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
      if (withText) dt.setData("text/plain", "copied text");
      document.querySelector('[data-key="note:q2"]').dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, withText);
  await pasteImage(true);
  await pasteImage(false);
  await page.waitForFunction(() => /Q2 2 files/.test(document.querySelector("#staged-summary").textContent));
  await page.click("#btn-send");
  const att = JSON.parse(cli(["wait", "--session", session, "--after", String(up.seq), "--timeout", "5"]));
  assert.equal(att.actions[0].q, "q2");
  assert.equal(att.actions[0].files[0].name, "wallets.md");
  assert.match(att.actions[0].files[1].name, /^screenshot-\d{4}-\d\d-\d\d-\d{6}\.png$/);
  assert.equal(att.actions[0].files.length, 2);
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

  // One mode button cycles Indigo light → Indigo dark → Terminal light → Terminal dark.
  // A scheme equal to the system's is not stored, so the page follows the system again.
  await page.emulateMedia({ colorScheme: "light" });
  const mode = async () => [await page.getAttribute("html", "data-style"), await page.getAttribute('meta[name="color-scheme"]', "content")];
  assert.deepEqual(await mode(), ["indigo", "light dark"]);
  await page.click("#mode-toggle");
  assert.deepEqual(await mode(), ["indigo", "dark"]);
  await page.click("#mode-toggle");
  assert.deepEqual(await mode(), ["terminal", "light dark"]);
  await page.click("#mode-toggle");
  assert.deepEqual(await mode(), ["terminal", "dark"]);
  assert.match(await page.getAttribute("#mode-toggle", "aria-label"), /Terminal, dark\. Switch to Default, light/);
  await page.waitForTimeout(300);
  const raw = await (await fetch(url)).text();
  assert.match(raw, /<meta name="color-scheme" content="dark">/);
  assert.match(raw, /data-style="terminal"/);
  await page.reload();
  await page.waitForSelector(".opt");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
  assert.match(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /monospace|Mono|Menlo|Consolas/);
  await page.click("#mode-toggle");
  assert.deepEqual(await mode(), ["indigo", "light dark"]);

  // The divider resizes the discussion panel, and the width survives a reload.
  await page.setViewportSize({ width: 1400, height: 800 });
  const sideW = () => page.evaluate(() => Math.round(document.querySelector("#side").getBoundingClientRect().width));
  assert.equal(await sideW(), 360);
  const box = await page.locator("#split").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 140, box.y + 200, { steps: 5 });
  await page.mouse.up();
  assert.equal(await sideW(), 500);
  await page.focus("#split");
  await page.keyboard.press("ArrowRight");
  assert.equal(await sideW(), 476);
  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForSelector(".opt");
  assert.equal(await sideW(), 476);
  await page.dblclick("#split");
  assert.equal(await sideW(), 360);

  // Sources folds away and stays folded after a reload.
  assert.equal(await page.isVisible("#sources .fold-body"), true);
  await page.click("#sources summary");
  assert.equal(await page.isVisible("#sources .fold-body"), false);
  await page.waitForTimeout(400);
  await page.reload();
  await page.waitForSelector(".opt");
  assert.equal(await page.isVisible("#sources .fold-body"), false);
  await page.click("#sources summary");
  assert.equal(await page.isVisible("#sources .fold-body"), true);

  // Add docs opens the Docs screen: pick or drop files, preview, remove, close.
  await page.click("#btn-docs");
  await page.waitForSelector("#docs-dialog[open]");
  const before = await page.locator("#docs-dialog .file").count();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="red"/></svg>'], "box.svg", { type: "image/svg+xml" }));
    const zone = document.querySelector("#docs-dialog .drop");
    zone.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true }));
    if (!document.querySelector("#dropzone").hidden) throw new Error("the page drop overlay should stay away");
    zone.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.querySelector('#docs-dialog .file:has([title="box.svg"]) img')?.naturalWidth === 40);
  assert.equal(await page.locator("#docs-dialog .file").count(), before + 1);
  assert.match(await page.textContent("#docs-dialog [data-refs-note]"), /docs\/references\/\d{4}-\d\d-\d\d-e2e-grill\//);
  await page.click('#docs-dialog [aria-label="Remove box.svg"]');
  await page.waitForFunction((n) => document.querySelectorAll("#docs-dialog .file").length === n, before);
  await page.click("#docs-dialog >> text=Done");
  assert.equal(await page.isVisible("#docs-dialog"), false);

  // A grill made with --start opens on the Start screen.
  const s2 = JSON.parse(execFileSync(process.execPath, [CLI, "new", "--start", "--topic", "Guest checkout"], { env, encoding: "utf8", cwd: PROJECT })).session;
  const url2 = JSON.parse(cli(["serve", "--session", s2, "--detach", "--port", "0"])).url;
  try {
    const p2 = await browser.newPage();
    p2.on("pageerror", (e) => errors.push(e.message));
    p2.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await p2.goto(url2);
    await p2.waitForSelector("#start-text");
    assert.equal(await p2.inputValue("#start-text"), "Guest checkout");
    assert.equal(await p2.isVisible(".layout"), false);
    await p2.fill("#start-text", "");
    await p2.click("#btn-start");
    assert.match(await p2.textContent("#start-error"), /Say what needs to be done/);
    await p2.fill("#start-text", "Guest checkout\nNo account needed.");
    await p2.setInputFiles("#start [data-add-files]", { name: "brief.md", mimeType: "text/markdown", buffer: Buffer.from("# Brief") });
    await p2.waitForSelector('#start [aria-label="Remove brief.md"]');
    await p2.click("#start-options summary");
    await p2.uncheck("#start-adr");
    await p2.waitForTimeout(500);
    await p2.reload(); // what was typed, added and chosen survives a reload
    await p2.waitForSelector('#start [aria-label="Remove brief.md"]');
    assert.equal(await p2.inputValue("#start-text"), "Guest checkout\nNo account needed.");
    assert.equal(await p2.isChecked("#start-adr"), false);
    await p2.press("#start-text", "Control+Enter");
    const go = JSON.parse(cli(["wait", "--session", s2, "--after", "0", "--timeout", "5"]));
    assert.deepEqual(go.actions.map((a) => a.type), ["docs", "start"]);
    assert.equal(go.actions[1].record.adr, false);
    assert.ok(fs.existsSync(path.join(PROJECT, go.actions[0].files[0].reference)));
    await p2.waitForSelector("text=preparing the first round");
    cli(["patch", "--session", s2], JSON.stringify({ agent: { status: "waiting", handled: 1 }, questions: [{ id: "q1", round: 1, title: "First?", options: [{ k: "A", text: "a" }], rec: { option: "A" } }] }));
    await p2.waitForSelector(".opt");
    assert.equal(await p2.isVisible("#start"), false);
    await p2.close();
  } finally {
    cli(["stop", "--session", s2]);
  }

  // No Trusted Types or CSP violations.
  const violations = await page.evaluate(() => window.__cspViolations || 0);
  assert.equal(violations, 0);

  // Finished: the page says it can be closed and stops polling, so stopping the
  // server afterwards does not report the page as disconnected.
  cli(["patch", "--session", session], JSON.stringify({ finished: { doc: "docs/e2e-design.md" } }));
  await page.waitForFunction(() => /Done\. You can close this tab\. Design doc: docs\/e2e-design\.md/.test(document.querySelector("#send-status").textContent));
  cli(["stop", "--session", session]);
  await page.waitForTimeout(3000);
  assert.equal(await page.textContent("#agent-status"), "Finished");

  // When the listener stops, the page says so; it recovers when an agent is back.
  const s3 = JSON.parse(execFileSync(process.execPath, [CLI, "new", "--topic", "Quiet agent"], { env, encoding: "utf8", cwd: PROJECT })).session;
  cli(["patch", "--session", s3], JSON.stringify({ agent: { status: "waiting" }, questions: [{ id: "q1", round: 1, title: "First?", options: [{ k: "A", text: "a" }], rec: { option: "A" } }] }));
  const url3 = JSON.parse(cli(["serve", "--session", s3, "--detach", "--port", "0"])).url;
  const quietFor = (min) => {
    const t = new Date(Date.now() - min * 60_000);
    fs.rmSync(path.join(s3, "listener.json"), { force: true });
    fs.utimesSync(path.join(s3, "state.json"), t, t);
  };
  try {
    const p3 = await browser.newPage();
    p3.on("pageerror", (e) => errors.push(e.message));
    const shot = async (name) => process.env.E2E_SHOTS && p3.screenshot({ path: path.join(process.env.E2E_SHOTS, `${name}.png`) });
    await p3.goto(url3);
    await p3.waitForSelector(".opt");
    assert.equal(await p3.isVisible("#banner"), false);
    quietFor(3);
    await p3.waitForSelector("#banner.error-banner[role=alert]:has-text('stopped listening')");
    assert.match(await p3.textContent("#banner"), /\/grill-me-ui resume/);
    assert.match(await p3.title(), /Agent stopped/);
    assert.equal(await p3.textContent("#agent-status .l"), "Agent not listening");
    await p3.fill('[data-key="note:q1"]', "Still there?");
    await p3.click("#btn-send"); // still saved
    await p3.waitForSelector("#banner:has-text('Your last Send is saved')");
    await p3.waitForSelector("#side:has-text('has not read this yet')");
    assert.equal(await p3.isVisible("#side .work-bar"), false);
    await shot("stopped");
    cli(["wait", "--session", s3, "--after", "0", "--timeout", "5"]);
    await p3.waitForSelector("#banner", { state: "hidden" });
    quietFor(11); // working, but silent
    await p3.waitForSelector("#banner[role=status]:has-text('No update from the agent')");
    await shot("quiet");
    cli(["stop", "--session", s3]);
    await p3.waitForSelector("#banner.error-banner:has-text('lost its connection')");
    await shot("disconnected");
    cli(["serve", "--session", s3, "--detach"]); // same port, so the open tab reconnects
    await p3.waitForSelector("#banner:has-text('No update from the agent')");
    // After Finish, nothing is asked of the user: no error, even with nobody listening.
    cli(["patch", "--session", s3], JSON.stringify({ agent: { status: "waiting", handled: 1 } }));
    quietFor(3);
    await p3.waitForSelector("#banner.error-banner");
    await p3.click("#btn-finish");
    await p3.click("#confirm-finish");
    await p3.waitForSelector("#banner", { state: "hidden" });
    await p3.waitForFunction(() => /Grill finished\. You can close this tab\. The agent is writing the design doc to docs\//.test(document.querySelector("#send-status").textContent));
    assert.equal(await p3.textContent("#agent-status .l"), "Grill finished");
    await p3.waitForTimeout(2500); // several polls, nobody listening
    assert.equal(await p3.isVisible("#banner"), false);
    assert.doesNotMatch(await p3.title(), /⚠/);
    await shot("finishing");
    cli(["stop", "--session", s3]); // still no error with the server gone
    await p3.waitForTimeout(3000);
    assert.equal(await p3.isVisible("#banner"), false);
    await p3.reload().catch(() => {});
    await p3.close();
  } finally {
    spawnSync(process.execPath, [CLI, "stop", "--session", s3], { env });
  }

  assert.deepEqual(errors, []);
  console.log("page e2e: ok");
} finally {
  await browser.close();
  spawnSync(process.execPath, [CLI, "stop", "--session", session], { env });
  fs.rmSync(HOME, { recursive: true, force: true });
}
