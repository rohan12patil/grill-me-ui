// The page server. It serves the UI, the session state and the visual, and
// turns each Send into one line in events.jsonl and one line on stdout.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendSend, files, lastSeq, listenerOf, patchSession, pending, readEvents, readState, startSession } from "./session.mjs";
import { ext } from "./extract.mjs";
import { referencesFolder } from "./references.mjs";
import { expandDocsAction, keepReferences, listUploads, originalPath, removeUpload, saveUpload } from "./uploads.mjs";
import { grillHome, readJson, writeJsonAtomic } from "./util.mjs";

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ui");
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/favicon.svg": ["favicon.svg", "image/svg+xml"],
  "/fonts/noto-sans-latin.woff2": ["fonts/noto-sans-latin.woff2", "font/woff2"],
  "/fonts/noto-sans-latin-italic.woff2": ["fonts/noto-sans-latin-italic.woff2", "font/woff2"],
  "/fonts/noto-sans-latin-ext.woff2": ["fonts/noto-sans-latin-ext.woff2", "font/woff2"],
  "/fonts/roboto-mono-latin.woff2": ["fonts/roboto-mono-latin.woff2", "font/woff2"],
  "/fonts/roboto-mono-latin-italic.woff2": ["fonts/roboto-mono-latin-italic.woff2", "font/woff2"],
  "/fonts/roboto-mono-latin-ext.woff2": ["fonts/roboto-mono-latin-ext.woff2", "font/woff2"],
};
// Strict CSP: only our own files, and every HTML string must pass the page's
// Trusted Types policy (which escapes everything that came from the agent).
const PAGE_CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self'",
  "script-src 'self'",
  "frame-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types grill",
].join("; ");
export const STYLES = ["indigo", "terminal"]; // first is the default
export const MAX_BODY = 1024 * 1024;
const Q_ACTIONS = new Set(["answer", "thread", "defer", "reopen", "explore"]);
const OTHER_ACTIONS = new Set(["visualize", "visual-feedback", "finish", "docs", "record", "start"]);
// The only uploads the page can show, and the type each is served as.
const PREVIEW = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", avi: "video/x-msvideo",
};

const prefsFile = () => path.join(grillHome(), "prefs.json");

// Upload ids that a Send has already carried to the agent.
export function sentUploadIds(session) {
  const ids = new Set();
  for (const e of readEvents(session)) for (const a of e.actions) if (a.type === "docs") for (const f of a.files || []) ids.add(f.id);
  return ids;
}

export function validateActions(actions, state, uploads = []) {
  if (!Array.isArray(actions) || !actions.length) return "actions must be a non-empty array";
  const uploadIds = new Set(uploads.map((u) => u.id));
  const ids = new Set(state.questions.map((q) => q.id));
  const starts = actions.filter((a) => a?.type === "start").length;
  if (state.start && (starts !== 1 || actions.some((a) => a?.type !== "start" && a?.type !== "docs"))) return "this grill has not started yet";
  if (!state.start && starts) return "this grill has already started";
  for (const [i, a] of actions.entries()) {
    if (!a || typeof a !== "object") return `actions[${i}] must be an object`;
    if (Q_ACTIONS.has(a.type)) {
      if (!ids.has(a.q)) return `actions[${i}] names unknown question ${a.q}`;
      if (a.type === "answer" && !["accept", "option", "text"].includes(a.kind)) return `actions[${i}]: bad answer kind`;
      if (a.type === "thread" && (typeof a.text !== "string" || !a.text.trim())) return `actions[${i}]: empty thread message`;
    } else if (OTHER_ACTIONS.has(a.type)) {
      if (a.type === "visual-feedback" && (typeof a.text !== "string" || !a.text.trim())) return `actions[${i}]: empty feedback`;
      if (a.type === "record" && !["glossary", "adr"].some((k) => typeof a[k] === "boolean")) return `actions[${i}]: record needs glossary or adr`;
      if (a.type === "start") {
        if (typeof a.text !== "string" || !/[\p{L}\p{N}]/u.test(a.text)) return "say what needs to be done first";
        if ("doc" in a && typeof a.doc !== "string") return `actions[${i}]: doc must be text`;
        if ("record" in a && (!a.record || typeof a.record !== "object" || ["glossary", "adr"].some((k) => typeof a.record[k] !== "boolean")))
          return `actions[${i}]: record needs glossary and adr`;
      }
      if (a.type === "docs") {
        if (!Array.isArray(a.ids) || !a.ids.length) return `actions[${i}]: docs needs ids`;
        for (const id of a.ids) if (!uploadIds.has(id)) return `actions[${i}]: unknown upload ${id}`;
        if ("note" in a && typeof a.note !== "string") return `actions[${i}]: note must be text`;
        if ("q" in a && !ids.has(a.q)) return `actions[${i}]: unknown question ${a.q}`;
      }
    } else return `actions[${i}]: unknown type ${a.type}`;
  }
  return null;
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        if (size - c.length <= limit) reject(Object.assign(new Error(`file is larger than ${Math.round(limit / 1048576)} MB`), { status: 413 }));
        chunks.length = 0; // keep draining so the 413 reaches the page
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req);
  try {
    return JSON.parse(buf.toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("invalid JSON"), { status: 400 });
  }
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, { "content-type": type, ...SECURITY_HEADERS, ...extra });
  res.end(body);
}
// An uploaded image or video, for its preview. Videos need byte ranges to seek.
function sendPreview(req, res, file, type) {
  const { size } = fs.statSync(file);
  const headers = {
    "content-type": type,
    ...SECURITY_HEADERS,
    "accept-ranges": "bytes",
    "cross-origin-resource-policy": "same-origin",
    // An SVG opened on its own must not run scripts as this server.
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
  const m = (req.headers.range || "").match(/^bytes=(\d*)-(\d*)$/);
  let start = 0, end = size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (start > end) {
      res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers["content-range"] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(status, { ...headers, "content-length": end - start + 1 });
  const stream = fs.createReadStream(file, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}
const json = (res, status, value) => send(res, status, JSON.stringify(value), "application/json; charset=utf-8");

// Only answer requests addressed to this server by a loopback name. This stops a
// page on another site that points its own hostname at 127.0.0.1 (DNS rebinding).
export function hostAllowed(hostHeader, port) {
  if (!hostHeader) return false;
  const h = hostHeader.toLowerCase();
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(h);
}

function originAllowed(req, port) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl and other local tools
  try {
    const u = new URL(origin);
    return hostAllowed(u.host, port) && u.protocol === "http:";
  } catch {
    return false;
  }
}

export function createServer({ session, monitored = false, out = process.stdout }) {
  const f = files(session);
  let port = 0;

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostAllowed(req.headers.host, port)) return json(res, 403, { error: "host not allowed" });
      const { pathname } = new URL(req.url, "http://x");
      const write = req.method !== "GET" && req.method !== "HEAD";
      if (write && !originAllowed(req, port)) return json(res, 403, { error: "cross-origin request rejected" });

      if (req.method === "GET" && STATIC[pathname]) {
        const [file, type] = STATIC[pathname];
        let body = fs.readFileSync(path.join(UI_DIR, file));
        if (file === "index.html") {
          // Apply the saved theme in the HTML itself, so the first paint is already right.
          const { theme, style, side } = readJson(prefsFile(), {});
          body = body
            .toString("utf8")
            .replace("__COLOR_SCHEME__", theme === "light" || theme === "dark" ? theme : "light dark")
            .replace("__STYLE__", STYLES.includes(style) ? style : STYLES[0])
            .replace("__SIDE__", Number.isInteger(side) ? String(side) : "");
        }
        return send(res, 200, body, type, { "content-security-policy": PAGE_CSP });
      }

      if (req.method === "GET" && pathname === "/api/state") {
        const state = readState(session);
        return json(res, 200, {
          state,
          seq: lastSeq(session),
          listener: listenerOf(session, monitored),
          hasVisual: fs.existsSync(f.visual),
          uploads: listUploads(session),
          references: referencesFolder(state, listUploads(session)),
          sentUploads: [...sentUploadIds(session)],
          // Finish is sent and saved: the agent writes the doc whether or not this tab stays open.
          finishing: !state.finished && pending(session).some((e) => e.actions.some((a) => a.type === "finish")),
        });
      }

      if (pathname === "/api/drafts") {
        if (req.method === "GET") return json(res, 200, readJson(f.drafts, {}));
        if (req.method === "PUT") {
          const body = await readJsonBody(req);
          writeJsonAtomic(f.drafts, body);
          return json(res, 200, { ok: true });
        }
      }

      if (pathname === "/api/prefs") {
        if (req.method === "GET") return json(res, 200, readJson(prefsFile(), {}));
        if (req.method === "PUT") {
          const body = await readJsonBody(req);
          const prefs = { ...readJson(prefsFile(), {}) };
          if (body.theme === "light" || body.theme === "dark") prefs.theme = body.theme;
          else if (body.theme === null || body.theme === "system") delete prefs.theme;
          if (STYLES.includes(body.style)) prefs.style = body.style;
          if (Number.isInteger(body.side) && body.side >= 240 && body.side <= 1600) prefs.side = body.side;
          else if (body.side === null) delete prefs.side;
          fs.mkdirSync(path.dirname(prefsFile()), { recursive: true });
          writeJsonAtomic(prefsFile(), prefs);
          return json(res, 200, prefs);
        }
      }

      if (pathname === "/api/uploads" && req.method === "POST") {
        if (readState(session).finished) return json(res, 409, { error: "this grill is finished" });
        const params = new URL(req.url, "http://x").searchParams;
        const name = params.get("name") || "file";
        const q = params.get("q");
        if (q && !readState(session).questions.some((x) => x.id === q)) return json(res, 400, { error: `unknown question ${q}` });
        return json(res, 200, await saveUpload(session, name, req, q));
      }
      const del = pathname.match(/^\/api\/uploads\/(d\d+)$/);
      if (del && req.method === "DELETE") {
        removeUpload(session, del[1], sentUploadIds(session), readState(session).project);
        return json(res, 200, { ok: true });
      }
      const shown = pathname.match(/^\/api\/uploads\/(d\d+)\/file$/);
      if (shown && req.method === "GET") {
        const u = listUploads(session).find((x) => x.id === shown[1]);
        const type = u && PREVIEW[ext(u.name)];
        const file = u && originalPath(session, readState(session).project, u);
        if (!type || !fs.existsSync(file)) return json(res, 404, { error: "no preview" });
        return sendPreview(req, res, file, type);
      }

      if (req.method === "POST" && pathname === "/api/send") {
        const body = await readJsonBody(req);
        let state = readState(session);
        if (state.finished) return json(res, 409, { error: "this grill is finished" });
        if (pending(session).some((e) => e.actions.some((a) => a.type === "finish")))
          return json(res, 409, { error: "the agent is finishing this grill" });
        const problem = validateActions(body.actions, state, listUploads(session));
        if (problem) return json(res, 400, { error: problem });
        const before = state;
        const start = body.actions.find((a) => a.type === "start");
        if (start) {
          let settled;
          try {
            settled = startSession(session, start);
          } catch (err) {
            return json(res, 400, { error: err.message });
          }
          Object.assign(start, settled);
          state = readState(session);
        }
        try {
          keepReferences(session, state, body.actions.flatMap((a) => (a.type === "docs" ? a.ids : [])));
        } catch (err) {
          // Nothing was sent, so the Start screen must come back for another try.
          if (start) patchSession(session, { start: before.start, topic: before.topic, intent: before.intent, doc: before.doc });
          return json(res, 500, { error: `could not save the files in the project (${err.message})` });
        }
        const actions = body.actions.map((a) => (a.type === "docs" ? expandDocsAction(session, state.project, a) : a));
        const event = appendSend(session, actions);
        out.write(JSON.stringify(event) + "\n");
        if (monitored && state.agent.status !== "working") patchSession(session, { agent: { status: "working" } });
        return json(res, 200, { ok: true, seq: event.seq, listener: listenerOf(session, monitored) });
      }

      if (req.method === "GET" && pathname === "/visual") {
        if (!fs.existsSync(f.visual)) return json(res, 404, { error: "no visual yet" });
        // The sandbox header applies wherever the visual is opened, so its scripts never
        // get this server's origin and cannot read the session or send to the agent.
        return send(res, 200, fs.readFileSync(f.visual), "text/html; charset=utf-8", {
          "content-security-policy": "sandbox allow-scripts",
        });
      }

      return json(res, 404, { error: "not found" });
    } catch (err) {
      return json(res, err.status || 500, { error: err.message });
    }
  });

  return {
    server,
    listen(wantPort = 0, host = "127.0.0.1") {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(wantPort, host, () => {
          server.off("error", reject);
          port = server.address().port;
          resolve(port);
        });
      });
    },
    get port() {
      return port;
    },
  };
}
