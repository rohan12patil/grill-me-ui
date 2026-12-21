// Still frames from a video, so an agent that cannot watch it can look at it.
// Uses ffmpeg when it is installed; without it the video is kept but not read.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

export const MAX_FRAMES = 12;

// An uploaded playlist renamed to .mp4 must not make ffmpeg open a URL.
const INPUT = ["-hide_banner", "-nostdin", "-protocol_whitelist", "file,pipe"];

const ffmpeg = (args, timeout = 60_000) =>
  new Promise((resolve) => {
    execFile("ffmpeg", args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, _out, stderr) =>
      resolve({ missing: err?.code === "ENOENT", stderr: String(stderr || "") }),
    );
  });

export function parseDuration(stderr) {
  const m = stderr.match(/Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

// The middle of each of n equal slices: one every 5 s, at least 1, at most MAX_FRAMES.
export function frameTimes(seconds) {
  const n = Math.min(MAX_FRAMES, Math.max(1, Math.ceil(seconds / 5)));
  return Array.from({ length: n }, (_, i) => Number((((i + 0.5) * seconds) / n).toFixed(2)));
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// Returns { frames: [file names in dir], note }.
export async function videoFrames(file, dir) {
  const probe = await ffmpeg([...INPUT, "-i", file]);
  if (probe.missing) return { frames: [], note: "video kept but not read: ffmpeg is not installed" };
  fs.mkdirSync(dir, { recursive: true });
  const seconds = parseDuration(probe.stderr);
  const scale = "scale=min(1280\\,iw):-2";
  if (seconds) {
    for (const [i, t] of frameTimes(seconds).entries()) {
      const out = path.join(dir, `${String(i + 1).padStart(2, "0")}-at-${clock(t).replace(":", "m")}s.jpg`);
      await ffmpeg([...INPUT, "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", scale, "-q:v", "4", "-y", out]);
    }
  } else {
    // Some browser recordings carry no duration: take a frame every five seconds.
    await ffmpeg([...INPUT, "-i", file, "-vf", `fps=1/5,${scale}`, "-frames:v", String(MAX_FRAMES), "-q:v", "4", "-y", path.join(dir, "%02d.jpg")]);
  }
  const frames = fs.readdirSync(dir).filter((f) => f.endsWith(".jpg")).sort();
  if (!frames.length) {
    fs.rmSync(dir, { recursive: true, force: true });
    return { frames, note: "video kept but not read: ffmpeg found no frames in it" };
  }
  const length = seconds ? ` from a ${clock(seconds)} video` : "";
  return { frames, note: `${frames.length} still frame${frames.length > 1 ? "s" : ""}${length}; the sound was not read` };
}
