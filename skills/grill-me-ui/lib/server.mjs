// The page server. It serves the UI, the session state and the visual, and
// turns each Send into one line in events.jsonl and one line on stdout.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendSend, files, lastSeq, listenerOf, patchSession, pending, readEvents, readState } from "./session.mjs";
import { expandDocsAction, listUploads, MAX_UPLOAD, removeUpload, saveUpload } from "./uploads.mjs";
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
const OTHER_ACTIONS = new Set(["visualize", "visual-feedback", "finish", "docs", "record"]);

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
  for (const [i, a] of actions.entries()) {
    if (!a || typeof a !== "object") return `actions[${i}] must be an object`;
    if (Q_ACTIONS.has(a.type)) {
      if (!ids.has(a.q)) return `actions[${i}] names unknown question ${a.q}`;
      if (a.type === "answer" && !["accept", "option", "text"].includes(a.kind)) return `actions[${i}]: bad answer kind`;
      if (a.type === "thread" && (typeof a.text !== "string" || !a.text.trim())) return `actions[${i}]: empty thread message`;
    } else if (OTHER_ACTIONS.has(a.type)) {
      if (a.type === "visual-feedback" && (typeof a.text !== "string" || !a.text.trim())) return `actions[${i}]: empty feedback`;
      if (a.type === "record" && !["glossary", "adr"].some((k) => typeof a[k] === "boolean")) return `actions[${i}]: record needs glossary or adr`;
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
          sentUploads: [...sentUploadIds(session)],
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
        const buf = await readBody(req, MAX_UPLOAD);
        return json(res, 200, saveUpload(session, name, buf, q));
      }
      const del = pathname.match(/^\/api\/uploads\/(d\d+)$/);
      if (del && req.method === "DELETE") {
        removeUpload(session, del[1], sentUploadIds(session));
        return json(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/send") {
        const body = await readJsonBody(req);
        const state = readState(session);
        if (state.finished) return json(res, 409, { error: "this grill is finished" });
        if (pending(session).some((e) => e.actions.some((a) => a.type === "finish")))
          return json(res, 409, { error: "the agent is finishing this grill" });
        const problem = validateActions(body.actions, state, listUploads(session));
        if (problem) return json(res, 400, { error: problem });
        const actions = body.actions.map((a) => (a.type === "docs" ? expandDocsAction(session, a) : a));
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
