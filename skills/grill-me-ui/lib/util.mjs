// Small helpers shared by the CLI, the server and the tests.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

export const nowIso = () => new Date().toISOString();

export function grillHome() {
  return process.env.GRILL_ME_HOME || path.join(os.homedir(), ".grill-me-ui");
}

export function readJson(file, fallback = undefined) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (fallback !== undefined) return fallback;
    throw err;
  }
}

// Write to a temp file in the same folder, then rename over the target, so a
// reader never sees half a file.
export function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  // Windows refuses the rename while another process has the target open, and the page's
  // server reads these files all the time. Those reads are short, so try again.
  const giveUp = Date.now() + 2000;
  for (;;) {
    try {
      return fs.renameSync(tmp, file);
    } catch (err) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(err.code) || Date.now() > giveUp) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 20);
    }
  }
}

export function slugify(text, max = 48) {
  const s = String(text)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return s || "grill";
}

// Sessions are grouped by project. Inside git the key is the common root, so
// every worktree of one repo sees the same sessions; elsewhere it is the cwd.
export function projectRoot(cwd = process.cwd()) {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    if (common) return path.basename(common) === ".git" ? path.dirname(common) : common;
  } catch {
    /* not a git repo */
  }
  return path.resolve(cwd);
}

export function projectKey(root) {
  return root.replace(/^[A-Za-z]:/, (d) => d[0]).replace(/[\\/:]+/g, "-").replace(/^-+/, "") || "root";
}

export function timestampId(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
