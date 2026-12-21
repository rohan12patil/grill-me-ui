// The listener must survive the page's server reading its files, and be reported when it stops.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listenerOf, touchListener } from "../skills/grill-me-ui/lib/session.mjs";
import { readJson, writeJsonAtomic } from "../skills/grill-me-ui/lib/util.mjs";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "grill-listener-"));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

test("a write waits for a reader instead of failing (Windows locks open files)", async () => {
  const file = path.join(DIR, "busy.json");
  writeJsonAtomic(file, { n: 0 });
  // Another process holds the file open for a while, then lets go.
  const holder = spawn(process.execPath, ["-e", 'const fs=require("fs");const h=fs.openSync(process.argv[1],"r");console.log("open");setTimeout(()=>fs.closeSync(h),400)', file]);
  await new Promise((r) => holder.stdout.once("data", r));
  writeJsonAtomic(file, { n: 1 });
  assert.equal(readJson(file).n, 1);
  assert.deepEqual(fs.readdirSync(DIR).filter((f) => f.endsWith(".tmp")), []);
});

test("a heartbeat that cannot be written does not stop the listener", () => {
  assert.doesNotThrow(() => touchListener(path.join(DIR, "missing")));
});

test("listenerOf follows the last sign of life", () => {
  const s = path.join(DIR, "s");
  fs.mkdirSync(s);
  const beat = (secondsAgo) => fs.writeFileSync(path.join(s, "listener.json"), JSON.stringify({ pid: 1, at: new Date(Date.now() - secondsAgo * 1000).toISOString() }));
  assert.equal(listenerOf(s, false).listening, false);
  beat(90); // between two waits, with a slow agent
  assert.equal(listenerOf(s, false).listening, true);
  beat(150);
  assert.equal(listenerOf(s, false).listening, false);
  assert.ok(listenerOf(s, false).at);
  assert.equal(listenerOf(s, true).listening, true); // a Monitor runs the server itself
});
