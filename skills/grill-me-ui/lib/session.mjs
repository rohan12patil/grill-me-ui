// A session is one grill: a folder under ~/.grill-me-ui/sessions/<project>/<id>/
//   state.json     the agent's file, changed only through patch
//   events.jsonl   the page's file, one line per Send
//   drafts.json    the page's staged work, so a reload loses nothing
//   server.json    url, port and pid of the running server
//   listener.json  heartbeat of a running `wait`
import fs from "node:fs";
import path from "node:path";
import { applyPatch, emptyState, summarize, validateState } from "./state.mjs";
import {
  grillHome,
  nowIso,
  pidAlive,
  projectKey,
  projectRoot,
  readJson,
  slugify,
  timestampId,
  writeJsonAtomic,
} from "./util.mjs";

export const files = (dir) => ({
  state: path.join(dir, "state.json"),
  events: path.join(dir, "events.jsonl"),
  drafts: path.join(dir, "drafts.json"),
  server: path.join(dir, "server.json"),
  listener: path.join(dir, "listener.json"),
  visual: path.join(dir, "visual.html"),
  log: path.join(dir, "serve.log"),
});

export function sessionsRoot(project = projectRoot()) {
  return path.join(grillHome(), "sessions", projectKey(project));
}

// docs/<date>-<slug>-design.md, with -2, -3… when a file or another grill already
// claims that path, so two grills on one topic never write over each other's doc.
function freeDocPath(project, root, slug) {
  const date = new Date().toISOString().slice(0, 10);
  const claimed = new Set();
  if (fs.existsSync(root))
    for (const name of fs.readdirSync(root)) {
      const s = readJson(path.join(root, name, "state.json"), null);
      if (s?.doc) claimed.add(s.doc);
    }
  for (let n = 1; ; n++) {
    const rel = `docs/${date}-${slug}${n > 1 ? `-${n}` : ""}-design.md`;
    if (!claimed.has(rel) && !fs.existsSync(path.join(project, rel))) return rel;
  }
}

export function createSession({ topic, intent = "", doc, cwd = process.cwd() }) {
  if (!topic || !String(topic).trim()) throw new Error("--topic is required");
  const project = projectRoot(cwd);
  const slug = slugify(topic);
  const root = sessionsRoot(project);
  let dir = path.join(root, `${timestampId()}-${slug}`);
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(root, `${timestampId()}-${slug}-${n}`);
  const docPath = doc || freeDocPath(project, root, slug);
  fs.mkdirSync(dir, { recursive: true });
  const state = emptyState({ topic: String(topic).trim(), intent, doc: docPath, project });
  validateState(state);
  writeJsonAtomic(files(dir).state, state);
  fs.writeFileSync(files(dir).events, "");
  return { session: dir, project, doc: state.doc };
}

export function listSessions({ all = false, project = projectRoot() } = {}) {
  const root = sessionsRoot(project);
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const name of fs.readdirSync(root).sort().reverse()) {
    const dir = path.join(root, name);
    const state = readJson(files(dir).state, null);
    if (!state) continue;
    if (state.finished && !all) continue;
    const answered = state.questions.filter((q) => q.status === "answered").length;
    const open = state.questions.filter((q) => q.status === "open" || q.status === "reopened").length;
    out.push({ session: dir, topic: state.topic, intent: state.intent, created: state.created, answered, open, finished: !!state.finished });
  }
  return out;
}

export function readState(dir) {
  return readJson(files(dir).state);
}

export function patchSession(dir, patch) {
  const f = files(dir);
  const next = applyPatch(readState(dir), patch);
  writeJsonAtomic(f.state, next);
  return summarize(next, fs.statSync(f.state).size);
}

// ---- events ----

export function readEvents(dir) {
  const f = files(dir).events;
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export function lastSeq(dir) {
  const ev = readEvents(dir);
  return ev.length ? ev[ev.length - 1].seq : 0;
}

export function appendSend(dir, actions) {
  const event = { type: "send", seq: lastSeq(dir) + 1, at: nowIso(), session: dir, actions };
  fs.appendFileSync(files(dir).events, JSON.stringify(event) + "\n");
  return event;
}

export function pending(dir) {
  const handled = readState(dir).agent.handled || 0;
  return readEvents(dir).filter((e) => e.seq > handled);
}

// ---- server and listener bookkeeping ----

export function runningServer(dir) {
  const info = readJson(files(dir).server, null);
  if (!info || !pidAlive(info.pid)) return null;
  return info;
}

export const LISTENER_FRESH_MS = 20_000;

export function touchListener(dir, extra = {}) {
  writeJsonAtomic(files(dir).listener, { pid: process.pid, at: nowIso(), ...extra });
}

// Is an agent likely to see a Send right now? A foreground `serve` (a Monitor)
// counts by itself; otherwise a fresh `wait` heartbeat or a recent patch does.
export function listenerOf(dir, serveIsMonitored) {
  if (serveIsMonitored) return { listening: true, via: "monitor" };
  const signs = [];
  const l = readJson(files(dir).listener, null);
  if (l && pidAlive(l.pid)) signs.push({ via: "wait", t: Date.parse(l.at) });
  try {
    signs.push({ via: "patch", t: fs.statSync(files(dir).state).mtimeMs });
  } catch {
    /* no state */
  }
  const last = signs.filter((s) => Number.isFinite(s.t)).sort((a, b) => b.t - a.t)[0];
  if (!last) return { listening: false, via: null };
  return { listening: Date.now() - last.t <= LISTENER_FRESH_MS, via: last.via, at: new Date(last.t).toISOString() };
}
