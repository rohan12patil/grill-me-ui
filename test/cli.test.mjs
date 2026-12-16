// End to end through the real CLI: new, patch, serve --detach, send, wait, pending, stop.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "grill-me-ui", "bin", "grill.mjs");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "grill-test-"));
const PROJECT = path.join(HOME, "project");
fs.mkdirSync(PROJECT);
const env = { ...process.env, GRILL_ME_HOME: HOME };
const run = (args, input) => spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8", cwd: PROJECT });
const state = () => JSON.parse(fs.readFileSync(path.join(session, "state.json"), "utf8"));
let session, url;

before(() => {
  const made = JSON.parse(execFileSync(process.execPath, [CLI, "new", "--topic", "Test grill"], { env, encoding: "utf8", cwd: PROJECT }));
  session = made.session;
  assert.equal(fs.realpathSync(made.scratch), fs.realpathSync(path.join(PROJECT, ".grill-me-ui")));
  assert.equal(fs.readFileSync(path.join(made.scratch, ".gitignore"), "utf8"), "*\n");
  const r = run(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting" },
    questions: [{ id: "q1", round: 1, title: "Pick", options: [{ k: "A", text: "a" }, { k: "B", text: "b" }], rec: { option: "A", why: "w" } }],
  }));
  assert.equal(r.status, 0, r.stderr);
  const s = run(["serve", "--session", session, "--detach", "--port", "0"]);
  assert.equal(s.status, 0, s.stderr);
  url = JSON.parse(s.stdout).url;
});

after(() => {
  run(["stop", "--session", session]);
  fs.rmSync(HOME, { recursive: true, force: true });
});

test("serve reports an already running server instead of starting another", () => {
  const again = JSON.parse(run(["serve", "--session", session, "--detach"]).stdout);
  assert.equal(again.already, true);
  assert.equal(again.url, url);
});

test("requests with a foreign Host header are refused", async () => {
  const u = new URL(url);
  const { default: http } = await import("node:http");
  const status = await new Promise((resolve, reject) => {
    const req = http.get(
      { host: "127.0.0.1", port: u.port, path: "/api/state", headers: { host: "evil.example", connection: "close" }, agent: false },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
  });
  assert.equal(status, 403);
});

test("cross-origin sends are refused", async () => {
  const res = await fetch(url + "api/send", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ actions: [{ q: "q1", type: "defer" }] }),
  });
  assert.equal(res.status, 403);
});

test("bad actions are rejected", async () => {
  const res = await fetch(url + "api/send", { method: "POST", body: JSON.stringify({ actions: [{ q: "q9", type: "defer" }] }) });
  assert.equal(res.status, 400);
});

test("a send reaches wait and pending, and clears once handled", async () => {
  const res = await fetch(url + "api/send", {
    method: "POST",
    body: JSON.stringify({ actions: [{ q: "q1", type: "answer", kind: "accept", option: "A" }] }),
  });
  const { seq } = await res.json();
  const w = run(["wait", "--session", session, "--after", String(seq - 1), "--timeout", "3"]);
  assert.equal(w.status, 0, w.stderr);
  assert.equal(JSON.parse(w.stdout).seq, seq);
  assert.equal(state().agent.status, "working", "delivering a send marks the agent working");
  assert.equal(run(["pending", "--session", session]).stdout.trim().split("\n").length, 1);
  run(["patch", "--session", session], JSON.stringify({ agent: { status: "waiting", handled: seq } }));
  assert.equal(run(["pending", "--session", session]).stdout.trim(), "");
  assert.equal(run(["wait", "--session", session, "--timeout", "1"]).status, 3);
});

test("the visual is served sandboxed", async () => {
  fs.writeFileSync(path.join(session, "visual.html"), "<p>hi</p>");
  const res = await fetch(url + "visual");
  assert.equal(res.headers.get("content-security-policy"), "sandbox allow-scripts");
});

test("sessions lists the grill", () => {
  const lines = run(["sessions"]).stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.session === session));
});

test("a patch file in the project's .grill-me-ui folder is applied, then removed", () => {
  const f = path.join(PROJECT, ".grill-me-ui", "patch.json");
  fs.writeFileSync(f, JSON.stringify({ note: "from a file" }));
  const r = run(["patch", "--session", session, "--file", f]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(state().note, "from a file");
  assert.equal(fs.existsSync(f), false);
  const kept = path.join(PROJECT, "keep.json");
  fs.writeFileSync(kept, JSON.stringify({ note: null }));
  assert.equal(run(["patch", "--session", session, "--file", kept]).status, 0);
  assert.equal(fs.existsSync(kept), true, "files elsewhere are left alone");
});

test("once a finish is queued, further sends are refused", async () => {
  const send = (actions) => fetch(url + "api/send", { method: "POST", body: JSON.stringify({ actions }) });
  const f = await send([{ type: "finish" }]);
  assert.equal(f.status, 200);
  const late = await send([{ q: "q1", type: "defer" }]);
  assert.equal(late.status, 409);
  assert.match((await late.json()).error, /finishing/);
  run(["patch", "--session", session], JSON.stringify({ agent: { handled: (await f.json()).seq } }));
});

test("stop clears the pid in server.json", () => {
  const r = JSON.parse(run(["stop", "--session", session]).stdout);
  assert.equal(r.stopped, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(session, "server.json"), "utf8")).pid, null);
});
