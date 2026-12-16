// Lasting records in the user's repo, in the spirit of grill-with-docs:
//   GLOSSARY.md   settled vocabulary, written as soon as a term settles
//   docs/adr/     one Architecture Decision Record per durable decision
// Written by `grill.mjs glossary` and `grill.mjs adr`, so every agent produces
// the same format and nothing is lost to a silently failed file write.
import fs from "node:fs";
import path from "node:path";
import { axesOf } from "./state.mjs";
import { slugify } from "./util.mjs";

export const START = "<!-- grill-me-ui:glossary:start -->";
export const END = "<!-- grill-me-ui:glossary:end -->";
const today = () => new Date().toISOString().slice(0, 10);

// Two grills in one project may write records at the same moment. A lock file in
// <project>/.grill-me-ui/ keeps ADR numbering and the glossary merge one at a time.
// A lock older than 30 s is taken to be left over from a crash.
export function withRecordsLock(projectRoot, fn) {
  const dir = path.join(projectRoot, ".grill-me-ui");
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, ".gitignore"))) fs.writeFileSync(path.join(dir, ".gitignore"), "*\n");
  const lock = path.join(dir, "records.lock");
  const until = Date.now() + 10_000;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 30_000) fs.rmSync(lock, { force: true });
      } catch {
        /* removed meanwhile */
      }
      if (Date.now() > until) throw new Error(`another grill is writing records (${lock}); try again`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function termBlock(t) {
  let out = `### ${t.term}\n\n${t.def.trim()}\n`;
  if (t.avoid?.length) out += `\n_Avoid_: ${t.avoid.join(", ")}\n`;
  return out;
}

// Terms already defined by hand outside our block are left alone.
function handDefined(text) {
  const outside = text.includes(START) ? text.slice(0, text.indexOf(START)) + text.slice(text.indexOf(END) + END.length) : text;
  return new Set([...outside.matchAll(/^#{2,4}\s+(.+?)\s*$/gm)].map((m) => m[1].toLowerCase()));
}

// Merge the grill's terms into GLOSSARY.md, touching only the managed block.
// Returns { path, added, updated, skipped } with term names.
export function writeGlossary(projectRoot, terms, file = "GLOSSARY.md") {
  return withRecordsLock(projectRoot, () => mergeGlossary(projectRoot, terms, file));
}

function mergeGlossary(projectRoot, terms, file) {
  const abs = path.resolve(projectRoot, file);
  const existing = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
  const skipSet = handDefined(existing);

  // Terms already in our block (from earlier grills) stay unless redefined now.
  const kept = new Map();
  if (existing.includes(START)) {
    const block = existing.slice(existing.indexOf(START) + START.length, existing.indexOf(END));
    for (const part of block.split(/^### /m).slice(1)) {
      const nl = part.indexOf("\n");
      const name = (nl === -1 ? part : part.slice(0, nl)).trim();
      if (name) kept.set(name.toLowerCase(), { name, body: nl === -1 ? "" : part.slice(nl).trim() });
    }
  }
  const added = [], updated = [], skipped = [];
  for (const t of terms) {
    const key = t.term.toLowerCase();
    if (skipSet.has(key)) {
      skipped.push(t.term);
      continue;
    }
    const body = termBlock(t).split("\n").slice(2).join("\n").trim();
    if (!kept.has(key)) added.push(t.term);
    else if (kept.get(key).body !== body) updated.push(t.term);
    kept.set(key, { name: t.term, body });
  }
  const entries = [...kept.values()].sort((a, b) => a.name.localeCompare(b.name));
  const block = `${START}\n${entries.map((e) => `### ${e.name}\n\n${e.body}\n`).join("\n")}${END}`;

  let text;
  if (existing.includes(START)) text = existing.slice(0, existing.indexOf(START)) + block + existing.slice(existing.indexOf(END) + END.length);
  else if (existing.trim()) text = `${existing.trimEnd()}\n\n## Terms from design grills\n\n${block}\n`;
  else text = `# Glossary\n\nThe words this project uses, and the words it avoids. Definitions only; how things work lives in the code and docs.\n\n${block}\n`;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  if (text !== existing) fs.writeFileSync(abs, text);
  return { path: path.relative(projectRoot, abs) || file, added, updated, skipped };
}

function nextAdrNumber(dir) {
  if (!fs.existsSync(dir)) return 1;
  const nums = fs.readdirSync(dir).map((n) => Number(n.match(/^(\d{4})-/)?.[1] || 0));
  return Math.max(0, ...nums) + 1;
}

const word = (r) => (r === "good" || r === "mixed" || r === "poor" ? r : "-");

// Build the ADR text for one answered question. `extra` lets the agent add the
// prose a question does not hold: context, consequences, supersedes.
export function adrMarkdown(state, q, number, extra = {}) {
  const picks = q.answer?.options || (q.answer?.option ? [q.answer.option] : []);
  const chosen = q.options.filter((o) => picks.includes(o.k));
  const decision =
    extra.decision ||
    (q.answer?.kind === "text" ? q.answer.text : chosen.map((o) => o.text).join("; ")) ||
    q.rec?.text ||
    "";
  const axes = axesOf(state);
  const rated = q.options.some((o) => o.ratings);
  let md = `# ${String(number).padStart(4, "0")}. ${q.title.replace(/\?$/, "")}\n\n`;
  md += `- Status: ${extra.status || "Accepted"}\n- Date: ${extra.date || today()}\n- Source: design grill "${state.topic}", question ${q.id}\n`;
  if (extra.supersedes) md += `- Supersedes: ${extra.supersedes}\n`;
  if (extra.supersededBy) md += `- Superseded by: ${extra.supersededBy}\n`;
  md += `\n## Context\n\n${(extra.context || q.body || "").trim()}\n\n## Decision\n\n**${decision.trim()}**\n`;
  if (q.rec?.why && (q.answer?.kind === "accept" || extra.why)) md += `\n${(extra.why || q.rec.why).trim()}\n`;
  else if (extra.why) md += `\n${extra.why.trim()}\n`;
  if (q.options.length) {
    md += `\n## Options considered\n\n`;
    if (rated) {
      md += `| Option | ${axes.map((a) => a.name).join(" | ")} |\n|---|${axes.map(() => "---").join("|")}|\n`;
      for (const o of q.options) {
        const name = picks.includes(o.k) ? `**${o.k}. ${o.text}**` : `${o.k}. ${o.text}`;
        md += `| ${name.replace(/\|/g, "\\|")} | ${axes.map((a) => word(o.ratings?.[a.key])).join(" | ")} |\n`;
      }
    } else for (const o of q.options) md += `- ${picks.includes(o.k) ? "**" : ""}${o.k}. ${o.text}${picks.includes(o.k) ? "** (chosen)" : ""}\n`;
    const explore = new Map((q.explore?.rows || []).map((r) => [r.option, r]));
    const rejected = q.options.filter((o) => !picks.includes(o.k));
    if (rejected.length && (extra.rejected || explore.size)) {
      md += `\nWhy the others lost:\n\n`;
      for (const o of rejected) {
        const why = extra.rejected?.[o.k] || explore.get(o.k)?.cons?.join("; ");
        if (why) md += `- ${o.k}. ${o.text}: ${why}\n`;
      }
    }
  }
  if (extra.consequences) md += `\n## Consequences\n\n${extra.consequences.trim()}\n`;
  return md;
}

const adrLink = (file) => `[ADR ${file.slice(0, 4)}](${file})`;

// Find ADR files by number in dir ("3", "0003", 3).
function adrFiles(absDir, numbers) {
  const names = fs.existsSync(absDir) ? fs.readdirSync(absDir) : [];
  return numbers.map((n) => {
    const want = String(Number(n)).padStart(4, "0");
    const name = names.find((x) => x.startsWith(`${want}-`) && x.endsWith(".md"));
    if (!name) throw new Error(`no ADR ${want} in ${absDir}`);
    return name;
  });
}

// Mark an older ADR as replaced: its Status line becomes "Superseded by …".
function markSuperseded(absDir, oldName, newName) {
  const file = path.join(absDir, oldName);
  const text = fs.readFileSync(file, "utf8");
  const line = `- Status: Superseded by ${adrLink(newName)}`;
  const next = /^- Status: .*$/m.test(text) ? text.replace(/^- Status: .*$/m, line) : text.replace(/^(# .*\n)/, `$1\n${line}\n`);
  if (next !== text) fs.writeFileSync(file, next);
}

// Write (or rewrite, when the question was reopened and decided again) the ADR
// for question q. Returns { path, number, created }.
export function writeAdr(projectRoot, state, qid, extra = {}, dir = "docs/adr") {
  return withRecordsLock(projectRoot, () => saveAdr(projectRoot, state, qid, extra, dir));
}

// `extra.supersedes` may name earlier ADRs by number (3, "0003", or a list): they are
// linked from the new ADR and their Status becomes "Superseded by" the new one.
function saveAdr(projectRoot, state, qid, extra, dir) {
  const q = state.questions.find((x) => x.id === qid);
  if (!q) throw new Error(`no question ${qid}`);
  if (q.status !== "answered" || !q.answer) throw new Error(`${qid} is not answered yet`);
  const absDir = path.resolve(projectRoot, dir);
  const prior = (state.written || []).find((w) => w.kind === "adr" && w.q === qid);
  let number, rel;
  if (prior && fs.existsSync(path.resolve(projectRoot, prior.path))) {
    rel = prior.path;
    number = prior.number;
  } else {
    number = nextAdrNumber(absDir);
    rel = path.join(dir, `${String(number).padStart(4, "0")}-${slugify(q.title, 60)}.md`);
  }
  fs.mkdirSync(absDir, { recursive: true });
  const newName = path.basename(rel);
  const nums = [].concat(extra.supersedes ?? []).flatMap((x) => String(x).split(",")).map((x) => x.trim()).filter((x) => /^\d+$/.test(x));
  const old = adrFiles(absDir, nums).filter((n) => n !== newName);
  const text = { ...extra, ...(old.length ? { supersedes: old.map(adrLink).join(", ") } : {}) };
  fs.writeFileSync(path.resolve(projectRoot, rel), adrMarkdown(state, q, number, text));
  for (const name of old) markSuperseded(absDir, name, newName);
  return { path: rel.split(path.sep).join("/"), number, created: !prior, superseded: old.map((n) => Number(n.slice(0, 4))) };
}
