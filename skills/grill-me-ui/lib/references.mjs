// References: files the user adds to a grill, kept in the project that started it
// under docs/references/<date>-<topic>/. An upload waits in the session folder and
// moves here only when a Send (or Start) carries it to the agent.
import fs from "node:fs";
import path from "node:path";
import { slugify } from "./util.mjs";

export const REFERENCES = "docs/references";
export const GITHUB_LIMIT = 100 * 1024 * 1024; // GitHub refuses a push with a larger file

// The folder this grill uses: the one it already wrote to, or a free name.
export function referencesFolder(state, uploads) {
  const used = uploads.find((u) => u.ref);
  if (used) return path.posix.dirname(used.ref);
  if (state.start) return REFERENCES; // the topic, and so the name, is not settled yet
  const base = `${REFERENCES}/${String(state.created).slice(0, 10)}-${slugify(state.topic)}`;
  for (let n = 1; ; n++) {
    const rel = n > 1 ? `${base}-${n}` : base;
    if (!fs.existsSync(path.join(state.project, rel))) return rel;
  }
}

function moveFile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch {
    // Another drive, or a preview still has the file open.
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    try {
      fs.rmSync(from, { force: true });
    } catch {
      /* the spare copy stays in the session folder */
    }
  }
}

// Move one file into the project. Returns its path relative to the project.
export function saveReference(project, folder, name, from) {
  const dir = path.join(project, folder);
  fs.mkdirSync(dir, { recursive: true });
  const { name: stem, ext } = path.parse(name);
  let file = name;
  for (let n = 2; fs.existsSync(path.join(dir, file)); n++) file = `${stem}-${n}${ext}`;
  moveFile(from, path.join(dir, file));
  return `${folder}/${file}`;
}

// Keep one oversized reference out of git.
export function ignoreReference(project, ref) {
  const file = path.join(project, REFERENCES, ".gitignore");
  const line = `/${path.posix.relative(REFERENCES, ref)}`;
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# Over 100 MB: GitHub rejects these, so they stay on this computer.\n";
  if (text.split(/\r?\n/).includes(line)) return;
  fs.writeFileSync(file, `${text}${text.endsWith("\n") ? "" : "\n"}${line}\n`);
}
