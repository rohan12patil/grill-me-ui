#!/usr/bin/env node
// grill-me-ui command line. Run `node bin/grill.mjs help` for the list.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createServer } from "../lib/server.mjs";
import {
  createSession,
  files,
  listSessions,
  patchSession,
  pending,
  readEvents,
  readState,
  runningServer,
  touchListener,
} from "../lib/session.mjs";
import { PatchError } from "../lib/state.mjs";
import { pidAlive, readJson, sleep, writeJsonAtomic } from "../lib/util.mjs";

const SELF = fileURLToPath(import.meta.url);
const PORT_RANGE = [4870, 4899];

const HELP = `grill-me-ui

  new      --topic T [--intent I] [--doc P]       create a session, print {"session":...}
  serve    --session DIR [--port N] [--open] [--detach]
                                                  serve the page; print one line per Send
  url      --session DIR [--timeout S]            print the running server's URL
  patch    --session DIR [--file P]               apply a JSON patch (stdin or P) to state.json
  wait     --session DIR [--after N] [--timeout S]
                                                  block until the next Send (exit 3 on timeout)
  pending  --session DIR                          print Sends the agent has not handled yet
  sessions [--all]                                list this project's sessions
  stop     --session DIR                          stop the session's server
`;

const out = (v) => process.stdout.write((typeof v === "string" ? v : JSON.stringify(v)) + "\n");
const die = (msg, code = 1) => {
  process.stderr.write(`grill: ${msg}\n`);
  process.exit(code);
};

function args(spec) {
  try {
    return parseArgs({ args: process.argv.slice(3), options: spec, allowPositionals: false }).values;
  } catch (err) {
    die(err.message);
  }
}

function needSession(v) {
  if (!v.session) die("--session is required");
  const dir = path.resolve(v.session);
  if (!fs.existsSync(files(dir).state)) die(`no session at ${dir}`);
  return dir;
}

function openBrowser(url) {
  const [cmd, argv] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, argv, { stdio: "ignore", detached: true });
    child.on("error", () => process.stderr.write(`grill: could not open a browser; open ${url}\n`));
    child.unref();
  } catch {
    process.stderr.write(`grill: could not open a browser; open ${url}\n`);
  }
}

async function cmdNew() {
  const v = args({ topic: { type: "string" }, intent: { type: "string" }, doc: { type: "string" } });
  try {
    out(createSession({ topic: v.topic, intent: v.intent, doc: v.doc }));
  } catch (err) {
    die(err.message);
  }
}

async function cmdServe() {
  const v = args({
    session: { type: "string" },
    port: { type: "string" },
    open: { type: "boolean" },
    detach: { type: "boolean" },
  });
  const dir = needSession(v);
  const f = files(dir);

  const already = runningServer(dir);
  if (already) {
    out({ type: "ready", already: true, url: already.url });
    return;
  }

  if (v.detach) {
    const log = fs.openSync(f.log, "a");
    const childArgs = [SELF, "serve", "--session", dir];
    if (v.port) childArgs.push("--port", v.port);
    if (v.open) childArgs.push("--open");
    const child = spawn(process.execPath, childArgs, {
      detached: true,
      stdio: ["ignore", log, log],
      env: { ...process.env, GRILL_ME_DETACHED: "1" },
    });
    child.unref();
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      const info = runningServer(dir);
      if (info && info.pid === child.pid) {
        out({ type: "ready", url: info.url, pid: info.pid, detached: true });
        return;
      }
    }
    die(`server did not start; see ${f.log}`);
  }

  // A foreground serve is what a Monitor runs: its stdout reaches the agent.
  const monitored = process.env.GRILL_ME_DETACHED !== "1";
  const app = createServer({ session: dir, monitored });
  const previous = readJson(f.server, null);
  const candidates = [];
  if (v.port) candidates.push(Number(v.port));
  else {
    if (previous?.port) candidates.push(previous.port);
    for (let p = PORT_RANGE[0]; p <= PORT_RANGE[1]; p++) candidates.push(p);
    candidates.push(0);
  }
  let port;
  for (const p of candidates) {
    try {
      port = await app.listen(p);
      break;
    } catch (err) {
      if (err.code !== "EADDRINUSE" || v.port) die(`cannot listen on ${p}: ${err.message}`);
    }
  }
  const url = `http://127.0.0.1:${port}/`;
  writeJsonAtomic(f.server, { url, port, pid: process.pid, started: new Date().toISOString() });
  out({ type: "ready", url });
  if (v.open) openBrowser(url);

  const cleanup = () => {
    const info = readJson(f.server, null);
    if (info?.pid === process.pid) {
      info.pid = null;
      try {
        writeJsonAtomic(f.server, info); // keep the port so a resume reuses it
      } catch {
        /* folder gone */
      }
    }
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

async function cmdUrl() {
  const v = args({ session: { type: "string" }, timeout: { type: "string" } });
  const dir = needSession(v);
  const deadline = Date.now() + Number(v.timeout || 5) * 1000;
  for (;;) {
    const info = runningServer(dir);
    if (info) return out(info.url);
    if (Date.now() > deadline) die("no server is running for this session; start one with serve", 2);
    await sleep(150);
  }
}

async function cmdPatch() {
  const v = args({ session: { type: "string" }, file: { type: "string" } });
  const dir = needSession(v);
  const text = v.file ? fs.readFileSync(v.file, "utf8") : fs.readFileSync(0, "utf8");
  let patch;
  try {
    patch = JSON.parse(text);
  } catch (err) {
    die(`patch is not valid JSON: ${err.message}`);
  }
  try {
    out(patchSession(dir, patch));
  } catch (err) {
    if (err instanceof PatchError) die(`patch rejected, state unchanged: ${err.message}`);
    throw err;
  }
}

async function cmdWait() {
  const v = args({ session: { type: "string" }, after: { type: "string" }, timeout: { type: "string" } });
  const dir = needSession(v);
  const after = v.after !== undefined ? Number(v.after) : readState(dir).agent.handled;
  const deadline = Date.now() + Number(v.timeout || 480) * 1000;
  let beat = 0;
  for (;;) {
    if (Date.now() - beat > 5000) {
      touchListener(dir, { after });
      beat = Date.now();
    }
    const next = readEvents(dir).find((e) => e.seq > after);
    if (next) {
      out(next);
      return;
    }
    if (Date.now() > deadline) {
      process.stderr.write("grill: no send yet (timeout); run wait again\n");
      process.exit(3);
    }
    await sleep(300);
  }
}

async function cmdPending() {
  const v = args({ session: { type: "string" } });
  for (const e of pending(needSession(v))) out(e);
}

async function cmdSessions() {
  const v = args({ all: { type: "boolean" } });
  for (const s of listSessions({ all: v.all })) out(s);
}

async function cmdStop() {
  const v = args({ session: { type: "string" } });
  const dir = needSession(v);
  const info = runningServer(dir);
  if (!info) return out({ stopped: false, reason: "not running" });
  process.kill(info.pid, "SIGTERM");
  for (let i = 0; i < 30 && pidAlive(info.pid); i++) await sleep(100);
  out({ stopped: !pidAlive(info.pid), pid: info.pid });
}

const commands = {
  new: cmdNew,
  serve: cmdServe,
  url: cmdUrl,
  patch: cmdPatch,
  wait: cmdWait,
  pending: cmdPending,
  sessions: cmdSessions,
  stop: cmdStop,
};

const name = process.argv[2];
if (!name || name === "help" || name === "--help") out(HELP);
else if (!commands[name]) die(`unknown command "${name}"\n\n${HELP}`);
else await commands[name]();
