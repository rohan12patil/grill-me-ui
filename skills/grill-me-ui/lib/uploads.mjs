// Documents the user drops on the page. Each upload is stored in the session's
// uploads/ folder with a plain-text copy next to it when one can be extracted,
// and listed in uploads.json. The agent learns about uploads through a `docs`
// action in the next Send, which carries absolute paths to both files.
import fs from "node:fs";
import path from "node:path";
import { extractText, kindOf } from "./extract.mjs";
import { nowIso, readJson, writeJsonAtomic } from "./util.mjs";

export const MAX_UPLOAD = 25 * 1024 * 1024;
export const MAX_UPLOADS = 50;

const manifestPath = (session) => path.join(session, "uploads.json");
const uploadsDir = (session) => path.join(session, "uploads");

export function listUploads(session) {
  return readJson(manifestPath(session), []);
}

export function safeName(name) {
  const base = path.basename(String(name || "file").replace(/\\/g, "/"));
  const cleaned = base.replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, "-").replace(/^\.+/, "");
  return (cleaned || "file").slice(-80);
}

export function saveUpload(session, originalName, buf, q = null) {
  if (!buf.length) throw Object.assign(new Error("empty file"), { status: 400 });
  const list = listUploads(session);
  if (list.length >= MAX_UPLOADS) throw Object.assign(new Error(`at most ${MAX_UPLOADS} uploads per grill`), { status: 409 });
  const n = list.reduce((m, u) => Math.max(m, Number(u.id.slice(1)) || 0), 0) + 1;
  const id = `d${n}`;
  const name = safeName(originalName);
  fs.mkdirSync(uploadsDir(session), { recursive: true });
  const file = path.join("uploads", `${id}-${name}`);
  fs.writeFileSync(path.join(session, file), buf);

  const { text, note } = extractText(path.join(session, file), name);
  let textFile = null;
  if (text !== null && kindOf(name) !== "text") {
    textFile = path.join("uploads", `${id}-${name}.txt`);
    fs.writeFileSync(path.join(session, textFile), text);
  } else if (text !== null) textFile = file; // already plain text

  const entry = {
    id,
    name: String(originalName || name).slice(0, 200),
    file,
    text: textFile,
    size: buf.length,
    kind: kindOf(name),
    chars: text === null ? 0 : text.length,
    note,
    ...(q ? { q } : {}),
    at: nowIso(),
  };
  writeJsonAtomic(manifestPath(session), [...list, entry]);
  return entry;
}

// Remove an upload, but only while no Send has carried it to the agent.
export function removeUpload(session, id, sentIds) {
  const list = listUploads(session);
  const entry = list.find((u) => u.id === id);
  if (!entry) throw Object.assign(new Error(`no upload ${id}`), { status: 404 });
  if (sentIds.has(id)) throw Object.assign(new Error("already sent to the agent"), { status: 409 });
  for (const rel of new Set([entry.file, entry.text].filter(Boolean))) {
    fs.rmSync(path.join(session, rel), { force: true });
  }
  writeJsonAtomic(manifestPath(session), list.filter((u) => u.id !== id));
}

// The `docs` action as the agent receives it: absolute paths, so it can read
// the files straight away whatever its working directory is.
export function expandDocsAction(session, action) {
  const byId = new Map(listUploads(session).map((u) => [u.id, u]));
  return {
    ...action,
    files: action.ids.map((id) => {
      const u = byId.get(id);
      return {
        id,
        name: u.name,
        kind: u.kind,
        size: u.size,
        path: path.join(session, u.file),
        text: u.text ? path.join(session, u.text) : null,
        chars: u.chars,
        note: u.note,
        ...(u.q ? { q: u.q } : {}),
      };
    }),
  };
}
