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
import { writeAdr, writeGlossary } from "../lib/records.mjs";
import { pidAlive, readJson, sleep, writeJsonAtomic } from "../lib/util.mjs";

const SELF = fileURLToPath(import.meta.url);
const PORT_RANGE = [4870, 4899];

const HELP = `grill-me-ui

  new      --topic T [--intent I] [--doc P] [--start]
                                                  create a session, print {"session":...}; --start opens the
                                                  Start screen first (T is optional and fills its text box)
  serve    --session DIR [--port N] [--open] [--detach]
                                                  serve the page; print one line per Send
  url      --session DIR [--timeout S]            print the running server's URL
  patch    --session DIR [--file P]               apply a JSON patch (stdin or P) to state.json
  wait     --session DIR [--after N] [--timeout S]
                                                  block until the next Send (exit 3 on timeout)
  pending  --session DIR                          print Sends the agent has not handled yet
  glossary --session DIR [--path P]               merge the grill's terms into GLOSSARY.md
  adr      --session DIR --q ID [--file P|-] [--supersedes N[,N]]
                                                  write the ADR for an answered durable question; --supersedes
                                                  marks earlier ADRs (by number) as superseded by this one
                                                  (P or stdin with -: optional JSON with context, why, consequences,
                                                  rejected {A: "..."}, status)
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

// <project>/.grill-me-ui/ is where an agent writes a patch or ADR file with its own
// file tool when its shell cannot take a heredoc (permission rules, PowerShell).
// It ignores itself in git, and `patch`/`adr` delete a file there once read.
const SCRATCH = ".grill-me-ui";
function makeScratch(project) {
  const dir = path.join(project, SCRATCH);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const ignore = path.join(dir, ".gitignore");
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
    return dir;
  } catch {
    return null;
  }
}
function readInput(file) {
  const text = fs.readFileSync(file === "-" ? 0 : file, "utf8");
  if (file !== "-" && path.basename(path.dirname(path.resolve(file))) === SCRATCH) fs.rmSync(file, { force: true });
  return text;
}

async function cmdNew() {
  const v = args({
    topic: { type: "string" },
    intent: { type: "string" },
    doc: { type: "string" },
    start: { type: "boolean" },
    "no-glossary": { type: "boolean" },
    "no-adr": { type: "boolean" },
  });
  try {
    const made = createSession({ topic: v.topic, intent: v.intent, doc: v.doc, start: v.start });
    if (v["no-glossary"] || v["no-adr"]) patchSession(made.session, { record: { glossary: !v["no-glossary"], adr: !v["no-adr"] } });
    out({ ...made, scratch: makeScratch(readState(made.session).project) });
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
  const text = readInput(v.file || "-");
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
      markWorking(dir);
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
  const dir = needSession(v);
  const list = pending(dir);
  if (list.length) markWorking(dir);
  for (const e of list) out(e);
}

// Delivering a send means the agent is now on it: show "working" on the page at once,
// so the agent does not have to remember a separate patch for it.
function markWorking(dir) {
  try {
    const s = readState(dir);
    if (!s.finished && s.agent.status !== "working") patchSession(dir, { agent: { status: "working" } });
  } catch {
    /* the send still goes out */
  }
}

async function cmdGlossary() {
  const v = args({ session: { type: "string" }, path: { type: "string" } });
  const dir = needSession(v);
  const state = readState(dir);
  if (state.record?.glossary === false) die("the glossary is switched off for this grill");
  const r = writeGlossary(state.project, state.terms, v.path || "GLOSSARY.md");
  if (r.added.length || r.updated.length || !(state.written || []).some((w) => w.path === r.path))
    patchSession(dir, { written: [{ path: r.path, kind: "glossary", title: "Glossary", terms: state.terms.length, at: new Date().toISOString() }] });
  out({ ok: true, ...r });
}

async function cmdAdr() {
  const v = args({ session: { type: "string" }, q: { type: "string" }, file: { type: "string" }, supersedes: { type: "string" } });
  const dir = needSession(v);
  if (!v.q) die("--q is required");
  const state = readState(dir);
  if (state.record?.adr === false) die("ADRs are switched off for this grill");
  let extra = {};
  if (v.file) {
    // `--file -` reads the JSON from stdin (a heredoc); never read stdin otherwise,
    // since some agent shells leave it open and a read would hang.
    try {
      extra = JSON.parse(readInput(v.file));
    } catch (err) {
      die(`--file is not valid JSON: ${err.message}`);
    }
  }
  if (v.supersedes) extra.supersedes = v.supersedes;
  let r;
  try {
    r = writeAdr(state.project, state, v.q, extra);
  } catch (err) {
    die(err.message);
  }
  const q = state.questions.find((x) => x.id === v.q);
  patchSession(dir, { written: [{ path: r.path, kind: "adr", q: v.q, number: r.number, title: q.title, at: new Date().toISOString() }] });
  out({ ok: true, ...r });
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
  const stopped = !pidAlive(info.pid);
  // On Windows SIGTERM ends the process outright, so its own cleanup never runs.
  const now = readJson(files(dir).server, null);
  if (stopped && now?.pid === info.pid) writeJsonAtomic(files(dir).server, { ...now, pid: null });
  out({ stopped, pid: info.pid });
}

const commands = {
  new: cmdNew,
  serve: cmdServe,
  url: cmdUrl,
  patch: cmdPatch,
  wait: cmdWait,
  pending: cmdPending,
  sessions: cmdSessions,
  glossary: cmdGlossary,
  adr: cmdAdr,
  stop: cmdStop,
};

const name = process.argv[2];
if (!name || name === "help" || name === "--help") out(HELP);
else if (!commands[name]) die(`unknown command "${name}"\n\n${HELP}`);
else await commands[name]();
