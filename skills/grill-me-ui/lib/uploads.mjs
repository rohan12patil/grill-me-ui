// Files the user adds on the page. Each upload waits in the session's uploads/
// folder, with a plain-text copy or video frames next to it when they can be made,
// and is listed in uploads.json. The Send that carries it to the agent moves the
// original into the project (see references.mjs) and names it by absolute path.
import fs from "node:fs";
import path from "node:path";
import { extractText, kindOf } from "./extract.mjs";
import { GITHUB_LIMIT, ignoreReference, referencesFolder, saveReference } from "./references.mjs";
import { nowIso, readJson, writeJsonAtomic } from "./util.mjs";
import { videoFrames } from "./video.mjs";

export const MAX_UPLOAD = 25 * 1024 * 1024;
export const MAX_VIDEO = 500 * 1024 * 1024;
export const MAX_UPLOADS = 50;

export const uploadLimit = (name) => (kindOf(name) === "video" ? MAX_VIDEO : MAX_UPLOAD);
const fail = (message, status) => Object.assign(new Error(message), { status });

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

// Where the original is now: in the project once sent, in the session before that.
export function originalPath(session, project, u) {
  return u.ref ? path.join(project, u.ref) : path.join(session, u.file);
}

function checkRoom(session) {
  if (listUploads(session).length >= MAX_UPLOADS) throw fail(`at most ${MAX_UPLOADS} files per grill`, 409);
}

let tempCount = 0;

// Write a request body straight to disk, so a long video never sits in memory.
// Past the limit it keeps draining, so the 413 reaches the page.
function receive(req, file, limit) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file);
    let size = 0;
    let error = null;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) error ||= fail(`file is larger than ${Math.round(limit / 1048576)} MB`, 413);
      if (error) return;
      if (!out.write(chunk)) {
        req.pause();
        out.once("drain", () => req.resume());
      }
    });
    req.on("end", () => out.end(() => (error ? reject(error) : resolve(size))));
    req.on("aborted", () => {
      out.destroy();
      reject(fail("upload cancelled", 400));
    });
    out.on("error", (err) => {
      error ||= err;
      req.resume();
      reject(err);
    });
  });
}

export async function saveUpload(session, originalName, req, q = null) {
  checkRoom(session);
  const name = safeName(originalName);
  const kind = kindOf(name);
  fs.mkdirSync(uploadsDir(session), { recursive: true });
  const temp = path.join(uploadsDir(session), `.incoming-${process.pid}-${++tempCount}`);
  let size;
  try {
    size = await receive(req, temp, uploadLimit(name));
    if (!size) throw fail("empty file", 400);
    checkRoom(session); // others may have landed meanwhile
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }

  // No await between picking the id and listing it, so two uploads never share one.
  const list = listUploads(session);
  const id = `d${list.reduce((m, u) => Math.max(m, Number(u.id.slice(1)) || 0), 0) + 1}`;
  const file = path.join("uploads", `${id}-${name}`);
  fs.renameSync(temp, path.join(session, file));

  const { text, note } = kind === "video" ? { text: null, note: "video" } : extractText(path.join(session, file), name);
  let textFile = null;
  if (text !== null && kind !== "text") {
    textFile = path.join("uploads", `${id}-${name}.txt`);
    fs.writeFileSync(path.join(session, textFile), text);
  } else if (text !== null) textFile = file; // already plain text

  const entry = {
    id,
    name: String(originalName || name).slice(0, 200),
    file,
    text: textFile,
    size,
    kind,
    chars: text === null ? 0 : text.length,
    note,
    ...(size > GITHUB_LIMIT ? { localOnly: true } : {}),
    ...(q ? { q } : {}),
    at: nowIso(),
  };
  writeJsonAtomic(manifestPath(session), [...list, entry]);
  if (kind !== "video") return entry;

  const framesDir = path.join("uploads", `${id}-frames`);
  const shot = await videoFrames(path.join(session, file), path.join(session, framesDir));
  const done = { frames: shot.frames.map((f) => path.join(framesDir, f)), note: shot.note };
  updateUpload(session, id, done);
  return { ...entry, ...done };
}

function updateUpload(session, id, changes) {
  writeJsonAtomic(manifestPath(session), listUploads(session).map((u) => (u.id === id ? { ...u, ...changes } : u)));
}

// Move the originals a Send carries into the project. Each move is recorded at
// once, so a retry after a failure picks up where it stopped.
export function keepReferences(session, state, ids) {
  for (const id of ids) {
    const list = listUploads(session);
    const u = list.find((x) => x.id === id);
    if (u.ref) continue;
    const ref = saveReference(state.project, referencesFolder(state, list), safeName(u.name), path.join(session, u.file));
    updateUpload(session, id, { ref });
    if (u.localOnly) ignoreReference(state.project, ref);
  }
}

// Remove an upload, but only while no Send has carried it to the agent.
export function removeUpload(session, id, sentIds, project) {
  const list = listUploads(session);
  const entry = list.find((u) => u.id === id);
  if (!entry) throw fail(`no upload ${id}`, 404);
  if (sentIds.has(id)) throw fail("already sent to the agent", 409);
  for (const rel of new Set([entry.file, entry.text].filter(Boolean))) {
    fs.rmSync(path.join(session, rel), { force: true });
  }
  fs.rmSync(path.join(session, "uploads", `${id}-frames`), { recursive: true, force: true });
  if (entry.ref) fs.rmSync(path.join(project, entry.ref), { force: true }); // a Send that failed half way
  writeJsonAtomic(manifestPath(session), list.filter((u) => u.id !== id));
}

// The `docs` action as the agent receives it: absolute paths, so it can read
// the files straight away whatever its working directory is.
export function expandDocsAction(session, project, action) {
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
        path: originalPath(session, project, u),
        text: u.text === null ? null : u.text === u.file ? originalPath(session, project, u) : path.join(session, u.text),
        ...(u.ref ? { reference: u.ref } : {}),
        ...(u.localOnly ? { localOnly: true } : {}),
        ...(u.frames ? { frames: u.frames.map((f) => path.join(session, f)) } : {}),
        chars: u.chars,
        note: u.note,
        ...(u.q ? { q: u.q } : {}),
      };
    }),
  };
}
