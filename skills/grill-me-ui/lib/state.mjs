// state.json: the agent's file. It is changed only through applyPatch, which
// merges a small JSON patch, validates the result and stamps missing times.
import { nowIso } from "./util.mjs";

export const DEFAULT_AXES = [
  { key: "ux", name: "User experience" },
  { key: "correct", name: "Correctness" },
  { key: "risk", name: "Risk" },
  { key: "cost", name: "Running cost" },
];

export const STATUSES = ["open", "answered", "deferred", "reopened"];
export const LEVELS = ["skim", "check", "careful", "yours"];
export const RATINGS = ["good", "mixed", "poor", "na"];
export const AGENT_STATUSES = ["waiting", "working"];
export const VISUAL_KINDS = ["prototype", "diagram"];
export const DOC_STATUSES = ["read", "partial", "unreadable"];

export class PatchError extends Error {}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fail = (msg) => {
  throw new PatchError(msg);
};

export function emptyState({ topic, intent = "", doc, project, start = null }) {
  return {
    version: 1,
    topic,
    intent,
    doc,
    project,
    created: nowIso(),
    agent: { status: start ? "waiting" : "working", since: nowIso(), handled: 0 },
    // Set while the Start screen is up: { text } is what its text box opens with.
    ...(start ? { start } : {}),
    note: "",
    record: { glossary: true, adr: true },
    written: [],
    terms: [],
    questions: [],
  };
}

const QUESTION_DEFAULTS = () => ({
  status: "open",
  deps: [],
  options: [],
  thread: [],
  durable: false,
  updated: false,
});

// Merge a patch into a deep copy of state. Rules:
//  - null deletes a key, at any level we merge;
//  - agent, visual, finished-less objects merge one level;
//  - questions are keyed by id: known ids merge one level, unknown ids are appended;
//  - question.thread, visual.thread and visual.queued append;
//  - terms are keyed by term and replaced whole;
//  - every other key is replaced whole.
export function applyPatch(state, patch, { now = nowIso() } = {}) {
  if (!isObj(patch)) fail("patch must be a JSON object");
  const next = structuredClone(state);

  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case "agent":
        mergeOneLevel(next, "agent", value, (merged, given) => {
          if ("status" in given && given.status !== null && !("since" in given)) merged.since = now;
        });
        break;
      case "visual":
        mergeVisual(next, value, now);
        break;
      case "questions":
        mergeQuestions(next, value, now);
        break;
      case "terms":
        mergeTerms(next, value);
        break;
      case "docs":
        mergeDocs(next, value);
        break;
      case "record":
        mergeOneLevel(next, "record", value);
        break;
      case "written":
        mergeWritten(next, value);
        break;
      case "finished":
        if (value === null) delete next.finished;
        else {
          if (!isObj(value)) fail("finished must be an object");
          next.finished = { ...value, at: value.at || now };
        }
        break;
      default:
        if (value === null) delete next[key];
        else next[key] = value;
    }
  }

  validateState(next);
  return next;
}

function mergeOneLevel(target, key, value, after) {
  if (value === null) {
    delete target[key];
    return;
  }
  if (!isObj(value)) fail(`${key} must be an object`);
  const merged = { ...(target[key] || {}) };
  for (const [k, v] of Object.entries(value)) {
    if (v === null) delete merged[k];
    else merged[k] = v;
  }
  if (after) after(merged, value);
  target[key] = merged;
}

function stampMessages(list, now, where) {
  if (!Array.isArray(list)) fail(`${where} must be an array of messages`);
  return list.map((m, i) => {
    if (!isObj(m)) fail(`${where}[${i}] must be an object`);
    return { ...m, at: m.at || now };
  });
}

function mergeVisual(next, value, now) {
  if (value === null) {
    delete next.visual;
    return;
  }
  if (!isObj(value)) fail("visual must be an object");
  const before = next.visual || { thread: [] };
  const merged = { ...before };
  for (const [k, v] of Object.entries(value)) {
    if (v === null) delete merged[k];
    else if (k === "thread") merged.thread = [...(before.thread || []), ...stampMessages(v, now, "visual.thread")];
    else if (k === "queued") {
      if (!Array.isArray(v)) fail("visual.queued must be an array");
      merged.queued = [...(before.queued || []), ...v];
    } else if (k === "drawing") {
      if (!isObj(v)) fail("visual.drawing must be an object or null");
      merged.drawing = { ...v, since: v.since || now };
    } else merged[k] = v;
  }
  if ("version" in value && value.version !== before.version && !("at" in value)) merged.at = now;
  if (!merged.thread) merged.thread = [];
  next.visual = merged;
}

function mergeQuestions(next, value, now) {
  if (!Array.isArray(value)) fail("questions must be an array keyed by id");
  next.questions = next.questions || [];
  for (const [i, q] of value.entries()) {
    if (!isObj(q)) fail(`questions[${i}] must be an object`);
    if (typeof q.id !== "string" || !q.id.trim()) fail(`questions[${i}] needs an id`);
    const idx = next.questions.findIndex((x) => x.id === q.id);
    if (idx === -1) {
      if (!("title" in q)) fail(`unknown question id "${q.id}" with no title (ids are case-sensitive)`);
      for (const req of ["round", "rec"]) if (!(req in q)) fail(`new question ${q.id} needs "${req}"`);
      const fresh = { ...QUESTION_DEFAULTS() };
      for (const [k, v] of Object.entries(q)) {
        if (v === null) continue;
        if (k === "thread") fresh.thread = stampMessages(v, now, `${q.id}.thread`);
        else if (k === "explore") fresh.explore = { ...v, at: v.at || now };
        else fresh[k] = v;
      }
      next.questions.push(fresh);
    } else {
      const cur = { ...next.questions[idx] };
      for (const [k, v] of Object.entries(q)) {
        if (k === "id") continue;
        if (v === null) delete cur[k];
        else if (k === "thread") cur.thread = [...(cur.thread || []), ...stampMessages(v, now, `${q.id}.thread`)];
        else if (k === "explore") {
          if (!isObj(v)) fail(`${q.id}.explore must be an object`);
          cur.explore = { ...v, at: v.at || now };
        } else cur[k] = v;
      }
      next.questions[idx] = cur;
    }
  }
}

function mergeTerms(next, value) {
  if (value === null) {
    next.terms = [];
    return;
  }
  if (!Array.isArray(value)) fail("terms must be an array keyed by term");
  const terms = [...(next.terms || [])];
  for (const [i, t] of value.entries()) {
    if (!isObj(t) || typeof t.term !== "string" || !t.term.trim()) fail(`terms[${i}] needs a term`);
    const idx = terms.findIndex((x) => x.term.toLowerCase() === t.term.toLowerCase());
    if (idx === -1) terms.push(t);
    else terms[idx] = t;
  }
  next.terms = terms;
}

// docs: the agent's notes on uploaded documents, keyed by upload id.
function mergeDocs(next, value) {
  if (value === null) {
    delete next.docs;
    return;
  }
  if (!Array.isArray(value)) fail("docs must be an array keyed by id");
  const docs = [...(next.docs || [])];
  for (const [i, d] of value.entries()) {
    if (!isObj(d) || typeof d.id !== "string" || !d.id.trim()) fail(`docs[${i}] needs an id`);
    const idx = docs.findIndex((x) => x.id === d.id);
    if (idx === -1) docs.push(d);
    else docs[idx] = { ...docs[idx], ...d };
  }
  next.docs = docs;
}

// written: files this grill wrote into the repo, keyed by path.
function mergeWritten(next, value) {
  if (value === null) {
    next.written = [];
    return;
  }
  if (!Array.isArray(value)) fail("written must be an array keyed by path");
  const list = [...(next.written || [])];
  for (const w of value) {
    if (!isObj(w) || typeof w.path !== "string" || !w.path.trim()) fail("each written entry needs a path");
    const idx = list.findIndex((x) => x.path === w.path);
    if (idx === -1) list.push(w);
    else list[idx] = { ...list[idx], ...w };
  }
  next.written = list;
}

// ---- validation ----

export function axesOf(state) {
  return Array.isArray(state.axes) && state.axes.length ? state.axes : DEFAULT_AXES;
}

export function validateState(s) {
  if (typeof s.topic !== "string" || !s.topic.trim()) fail("topic must be a non-empty string");
  if (!isObj(s.agent)) fail("agent must be an object");
  if (!AGENT_STATUSES.includes(s.agent.status)) fail(`agent.status must be one of ${AGENT_STATUSES.join("|")}`);
  if (!Number.isInteger(s.agent.handled) || s.agent.handled < 0) fail("agent.handled must be a whole number");

  if ("axes" in s) {
    if (!Array.isArray(s.axes) || !s.axes.length) fail("axes must be a non-empty array");
    const keys = new Set();
    for (const a of s.axes) {
      if (!isObj(a) || typeof a.key !== "string" || !a.key.trim() || typeof a.name !== "string" || !a.name.trim())
        fail("each axis needs a non-blank key and name");
      if (keys.has(a.key)) fail(`duplicate axis key "${a.key}"`);
      keys.add(a.key);
    }
  }
  const axisKeys = new Set(axesOf(s).map((a) => a.key));

  if (!Array.isArray(s.terms)) fail("terms must be an array");
  for (const t of s.terms) {
    if (typeof t.def !== "string") fail(`term "${t.term}" needs a def`);
    if ("avoid" in t && !Array.isArray(t.avoid)) fail(`term "${t.term}".avoid must be an array`);
  }

  if ("record" in s && (!isObj(s.record) || Object.values(s.record).some((v) => typeof v !== "boolean")))
    fail("record must be { glossary: bool, adr: bool }");
  if ("written" in s && !Array.isArray(s.written)) fail("written must be an array");

  if ("docs" in s) {
    if (!Array.isArray(s.docs)) fail("docs must be an array");
    for (const d of s.docs) {
      if (typeof d.summary !== "string" || !d.summary.trim()) fail(`doc ${d.id} needs a one-line summary`);
      if ("status" in d && !DOC_STATUSES.includes(d.status)) fail(`doc ${d.id}: status must be ${DOC_STATUSES.join("|")}`);
    }
  }

  if (!Array.isArray(s.questions)) fail("questions must be an array");
  if ("start" in s) {
    if (!isObj(s.start) || typeof s.start.text !== "string") fail("start must be { text }");
    if (s.questions.length) fail("the user has not pressed Start yet: wait for the start action before adding questions");
  }
  const ids = new Set();
  for (const q of s.questions) {
    const where = `question ${q.id}`;
    if (ids.has(q.id)) fail(`duplicate question id ${q.id}`);
    ids.add(q.id);
    if (typeof q.title !== "string" || !q.title.trim()) fail(`${where} needs a title`);
    if (!Number.isInteger(q.round) || q.round < 1) fail(`${where}: round must be a whole number from 1`);
    if (!STATUSES.includes(q.status)) fail(`${where}: status must be one of ${STATUSES.join("|")}`);
    if (!Array.isArray(q.deps)) fail(`${where}: deps must be an array`);
    if (!Array.isArray(q.thread)) fail(`${where}: thread must be an array`);
    for (const m of q.thread) {
      if (!["user", "agent"].includes(m.who) || typeof m.text !== "string") fail(`${where}: thread messages need who (user|agent) and text`);
    }
    if ("refs" in q && (!Array.isArray(q.refs) || q.refs.some((r) => typeof r !== "string"))) fail(`${where}: refs must be an array of strings`);
    if ("level" in q) {
      if (!LEVELS.includes(q.level)) fail(`${where}: level must be one of ${LEVELS.join("|")}`);
      if (typeof q.levelReason !== "string" || !q.levelReason.trim()) fail(`${where}: a level needs a levelReason`);
    }
    if (!Array.isArray(q.options)) fail(`${where}: options must be an array`);
    const letters = new Set();
    for (const o of q.options) {
      if (!isObj(o) || typeof o.k !== "string" || typeof o.text !== "string") fail(`${where}: each option needs k and text`);
      if (letters.has(o.k)) fail(`${where}: duplicate option ${o.k}`);
      letters.add(o.k);
      if ("ratings" in o) {
        if (q.level === "yours") fail(`${where}: a "yours" question has no ratings`);
        if (!isObj(o.ratings)) fail(`${where}: option ${o.k} ratings must be an object`);
        for (const [axis, val] of Object.entries(o.ratings)) {
          if (!axisKeys.has(axis)) fail(`${where}: option ${o.k} rates unknown axis "${axis}"`);
          if (!RATINGS.includes(val)) fail(`${where}: rating must be one of ${RATINGS.join("|")}`);
        }
      }
    }
    if (!isObj(q.rec)) fail(`${where}: rec must be an object`);
    if (q.multi) {
      if (q.options.length && !Array.isArray(q.rec.options)) fail(`${where}: a multi question's rec needs options: [...]`);
      for (const k of q.rec.options || []) if (!letters.has(k)) fail(`${where}: rec names unknown option ${k}`);
    } else if (q.options.length) {
      if (!letters.has(q.rec.option)) fail(`${where}: rec.option must name one of its options`);
    }
    if ("answer" in q) {
      const a = q.answer;
      if (!isObj(a) || !["accept", "option", "text"].includes(a.kind)) fail(`${where}: answer.kind must be accept|option|text`);
    }
    if ("explore" in q) {
      if (!Array.isArray(q.explore.rows)) fail(`${where}: explore.rows must be an array`);
    }
  }
  for (const q of s.questions) for (const d of q.deps) if (!ids.has(d)) fail(`question ${q.id} depends on unknown ${d}`);

  if ("visual" in s) {
    const v = s.visual;
    if (!VISUAL_KINDS.includes(v.kind)) fail(`visual.kind must be ${VISUAL_KINDS.join("|")}`);
    if (!Number.isInteger(v.version) || v.version < 0) fail("visual.version must be a whole number");
  }
}

export function summarize(s, bytes) {
  const open = s.questions.filter((q) => q.status === "open" || q.status === "reopened").length;
  return { ok: true, questions: s.questions.length, open, handled: s.agent.handled, bytes };
}
