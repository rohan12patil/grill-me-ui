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

// YAML scalars in front matter: quote anything that is not a plain word or date.
const yaml = (v) => (/^[\w./-]+$/.test(String(v)) ? String(v) : JSON.stringify(String(v)));
const asList = (v) => (Array.isArray(v) ? v : String(v || "").split(/\n+/)).map((x) => String(x).trim().replace(/^[*-]\s+/, "")).filter(Boolean);

// Build the ADR text for one answered question, in the MADR 4 layout
// (https://adr.github.io/madr/): YAML front matter, then Context and Problem
// Statement, Considered Options, Decision Outcome, Consequences, Pros and Cons.
// `extra` adds the prose a question does not hold: context, why, rejected {k: why},
// consequences (text or list), decisionMakers, status, date.
export function adrMarkdown(state, q, number, extra = {}) {
  const picks = q.answer?.options || (q.answer?.option ? [q.answer.option] : []);
  const chosen = q.options.filter((o) => picks.includes(o.k));
  const label = (o) => `${o.k}. ${o.text}`;
  const decision =
    extra.decision ||
    (q.answer?.kind === "text" ? q.answer.text : chosen.map(label).join("; ")) ||
    q.rec?.text ||
    "";
  const why = (extra.why || (q.answer?.kind === "accept" ? q.rec?.why : "") || "").trim();
  const axes = axesOf(state);
  const rated = q.options.some((o) => o.ratings);
  const explore = new Map((q.explore?.rows || []).map((r) => [r.option, r]));

  let md = "---\n";
  md += `status: ${yaml(extra.status || "accepted")}\n`;
  md += `date: ${extra.date || today()}\n`;
  if (extra.decisionMakers) md += `decision-makers: ${yaml([].concat(extra.decisionMakers).join(", "))}\n`;
  if (extra.supersedes) md += `supersedes: ${yaml(extra.supersedes)}\n`;
  md += `source: ${yaml(`design grill "${state.topic}", question ${q.id}`)}\n`;
  md += "---\n\n";
  md += `# ${q.title.replace(/\?$/, "")}\n\n`;
  md += `## Context and Problem Statement\n\n${(extra.context || q.body || q.title).trim()}\n\n`;
  if (q.options.length) md += `## Considered Options\n\n${q.options.map((o) => `* ${label(o)}`).join("\n")}\n\n`;
  md += `## Decision Outcome\n\nChosen option: "${decision.trim()}"${why ? `, because ${why.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase())}` : "."}\n`;
  for (const o of q.options.filter((x) => !picks.includes(x.k))) {
    const lost = extra.rejected?.[o.k] || explore.get(o.k)?.cons?.join("; ");
    if (lost) md += `\nWe rejected option "${label(o)}", because ${lost.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase())}\n`;
  }
  const cons = asList(extra.consequences);
  if (cons.length) md += `\n### Consequences\n\n${cons.map((c) => `* ${c}`).join("\n")}\n`;
  if (rated || explore.size) {
    md += `\n## Pros and Cons of the Options\n`;
    if (rated) {
      md += `\n| Option | ${axes.map((a) => a.name).join(" | ")} |\n|---|${axes.map(() => "---").join("|")}|\n`;
      for (const o of q.options) {
        const name = picks.includes(o.k) ? `**${label(o)}**` : label(o);
        md += `| ${name.replace(/\|/g, "\\|")} | ${axes.map((a) => word(o.ratings?.[a.key])).join(" | ")} |\n`;
      }
    }
    for (const o of q.options) {
      const row = explore.get(o.k);
      if (!row) continue;
      md += `\n### ${label(o)}\n\n`;
      md += [...(row.pros || []).map((x) => `* Good, because ${x}`), ...(row.cons || []).map((x) => `* Bad, because ${x}`)].join("\n") + "\n";
    }
  }
  md += `\n## More Information\n\nRecorded by grill-me-ui from the design grill "${state.topic}" (question ${q.id})${state.doc ? `; the full reasoning is in \`${state.doc}\`` : ""}.\n`;
  if (extra.supersedesLinks) md += `This decision supersedes ${extra.supersedesLinks}.\n`;
  return md;
}

// The status of an ADR file in any common layout: MADR front matter, a
// "- Status:" bullet, or a Nygard "## Status" section.
export function adrStatus(text) {
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  const inFm = fm?.[1].match(/^status:\s*(.+)$/m);
  if (inFm) return inFm[1].trim().replace(/^"(.*)"$/, "$1");
  const bullet = text.match(/^[-*]\s*Status:\s*(.+)$/im);
  if (bullet) return bullet[1].trim();
  const section = text.match(/^##\s*Status\s*\n+([^\n#]+)/im);
  return section ? section[1].trim() : "";
}

function adrTitle(text) {
  const h = text.replace(/^---\n[\s\S]*?\n---\n/, "").match(/^#\s+(.+)$/m);
  return h ? h[1].replace(/^\d{1,4}\.\s*/, "").trim() : "";
}

// docs/adr/README.md: one line per ADR, so a reader or an agent can see what is
// binding without opening every file. Regenerated on every ADR write; a README
// that grill-me-ui did not write is left alone.
export const INDEX_MARK = "<!-- grill-me-ui:adr-index (regenerated on every ADR write) -->";
export function writeAdrIndex(absDir) {
  const file = path.join(absDir, "README.md");
  if (fs.existsSync(file) && !fs.readFileSync(file, "utf8").includes(INDEX_MARK)) return null;
  const rows = fs
    .readdirSync(absDir)
    .filter((n) => /^\d{4}-.+\.md$/.test(n))
    .sort()
    .map((n) => {
      const text = fs.readFileSync(path.join(absDir, n), "utf8");
      const status = adrStatus(text) || "unknown";
      const date = text.match(/^date:\s*(\S+)$/m)?.[1] || text.match(/^[-*]\s*Date:\s*(\S+)$/im)?.[1] || "";
      return `| [${n.slice(0, 4)}](${n}) | ${adrTitle(text).replace(/\|/g, "\\|")} | ${status.replace(/\|/g, "\\|")} | ${date} |`;
    });
  const body = `# Architecture Decision Records\n\n${INDEX_MARK}\n\nAccepted decisions are binding. Superseded ones are history: follow the link to the decision that replaced them.\n\n| ADR | Decision | Status | Date |\n|---|---|---|---|\n${rows.join("\n")}\n`;
  fs.writeFileSync(file, body);
  return file;
}

const adrLink = (file) => `[ADR-${file.slice(0, 4)}](${file})`;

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

// Mark an older ADR as replaced, in whichever layout it uses, and date it.
function markSuperseded(absDir, oldName, newName) {
  const file = path.join(absDir, oldName);
  const text = fs.readFileSync(file, "utf8");
  const by = `superseded by ${adrLink(newName)}`;
  let next;
  if (/^---\n[\s\S]*?^status:.*$/m.test(text) && text.startsWith("---\n")) {
    next = text.replace(/^status:.*$/m, `status: ${JSON.stringify(by)}`);
    next = /^superseded-on:/m.test(next) ? next.replace(/^superseded-on:.*$/m, `superseded-on: ${today()}`) : next.replace(/^(status:.*)$/m, `$1\nsuperseded-on: ${today()}`);
  } else if (/^[-*]\s*Status:.*$/im.test(text)) {
    next = text.replace(/^([-*]\s*)Status:.*$/im, `$1Status: Superseded by ${adrLink(newName)} on ${today()}`);
  } else if (/^##\s*Status\s*\n+[^\n#]+/im.test(text)) {
    next = text.replace(/^(##\s*Status\s*\n+)[^\n#]+/im, `$1Superseded by ${adrLink(newName)} on ${today()}`);
  } else {
    next = `---\nstatus: ${JSON.stringify(by)}\nsuperseded-on: ${today()}\n---\n\n${text}`;
  }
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
  const text = { ...extra, supersedes: old.map((n) => `ADR-${n.slice(0, 4)}`).join(", ") || undefined, supersedesLinks: old.map(adrLink).join(", ") || undefined };
  fs.writeFileSync(path.resolve(projectRoot, rel), adrMarkdown(state, q, number, text));
  for (const name of old) markSuperseded(absDir, name, newName);
  writeAdrIndex(absDir);
  return { path: rel.split(path.sep).join("/"), number, created: !prior, superseded: old.map((n) => Number(n.slice(0, 4))) };
}
