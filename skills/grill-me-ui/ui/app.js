// grill-me-ui page. Reads the agent's state, stages the user's actions, and
// ships them as one Send. No framework: a small render loop over plain DOM.

const $ = (sel) => document.querySelector(sel);
const POLL_MS = 1200;
const LEVEL_ORDER = { careful: 0, yours: 1, check: 2, skim: 3 };
const LEVEL_NAMES = { skim: "Skim", check: "Check", careful: "Decide carefully", yours: "Your call" };
const RATING_WORD = { good: "good", mixed: "mixed", poor: "poor" };
const DEFAULT_AXES = [
  { key: "ux", name: "User experience" },
  { key: "correct", name: "Correctness" },
  { key: "risk", name: "Risk" },
  { key: "cost", name: "Running cost" },
];

// Every HTML string goes through this one Trusted Types policy. The CSP refuses
// any other innerHTML write, so agent text can only reach the DOM via esc()/md().
const ttPolicy = window.trustedTypes?.createPolicy("grill", { createHTML: (s) => s });
const trusted = (s) => (ttPolicy ? ttPolicy.createHTML(s) : s);

let S = null; // last state from the server
let meta = { seq: 0, listener: { listening: true }, hasVisual: false, uploads: [], sentUploads: [] };
let uploading = []; // names being uploaded right now
let uploadError = "";
let stateText = "";
let drafts = { selected: null, staged: {}, texts: {}, notes: {}, visualNote: "", view: "questions", docs: [], record: null, start: null };
let lastSent = null; // { seq, qs: Set }
let sendError = "";
let finishing = false;

// ---------- helpers ----------

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Inline markdown only: `code`, **bold**, *italic* or _italic_, and http(s) links.
export function md(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
    .replace(/(^|[\s(])_([^_\s][^_]*)_/g, "$1<i>$2</i>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

const qNum = (id) => Number(String(id).replace(/\D+/g, "")) || 0;
const axesOf = () => (Array.isArray(S?.axes) && S.axes.length ? S.axes : DEFAULT_AXES);
const isOpen = (q) => q.status === "open" || q.status === "reopened";
const byId = (id) => S?.questions.find((q) => q.id === id);

function ordered() {
  if (!S) return [];
  const anyLevel = S.questions.some((q) => q.level);
  return S.questions.toSorted((a, b) => {
    if (a.round !== b.round) return a.round - b.round;
    if (anyLevel) {
      const la = LEVEL_ORDER[a.level ?? "check"], lb = LEVEL_ORDER[b.level ?? "check"];
      if (la !== lb) return la - lb;
    }
    return qNum(a.id) - qNum(b.id);
  });
}

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, ...opts });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

let saveTimer = null;
function saveDrafts() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api("/api/drafts", { method: "PUT", body: JSON.stringify(drafts) }).catch(() => {}), 250);
}

// ---------- staging ----------

function buildActions() {
  const actions = [];
  for (const q of ordered()) {
    const st = drafts.staged[q.id];
    if (st) actions.push({ q: q.id, ...st });
  }
  for (const q of ordered()) {
    const note = (drafts.notes[q.id] || "").trim();
    if (note) actions.push({ q: q.id, type: "thread", text: note });
  }
  // Staged uploads: page-wide ones in one docs action, and one per question for
  // files attached in a question's discussion.
  const pendingDocs = (drafts.docs || []).map((id) => meta.uploads.find((u) => u.id === id)).filter((u) => u && !meta.sentUploads.includes(u.id));
  const byQ = new Map();
  for (const u of pendingDocs) byQ.set(u.q || "", [...(byQ.get(u.q || "") || []), u.id]);
  const docActions = [...byQ].map(([q, ids]) => (q ? { type: "docs", q, ids } : { type: "docs", ids }));
  actions.unshift(...docActions);
  if (drafts.record) {
    const cur = S?.record || { glossary: true, adr: true };
    if (drafts.record.glossary !== (cur.glossary !== false) || drafts.record.adr !== (cur.adr !== false))
      actions.push({ type: "record", ...drafts.record });
  }
  const vn = (drafts.visualNote || "").trim();
  if (vn && S?.visual) actions.push({ type: "visual-feedback", text: vn });
  return actions;
}

function stage(q, entry) {
  if (entry) drafts.staged[q.id] = entry;
  else delete drafts.staged[q.id];
  saveDrafts();
  render();
}

function pickOption(q, k) {
  if (S.finished) return;
  const recSet = q.rec?.options || [];
  if (q.multi) {
    const cur = drafts.staged[q.id]?.type === "answer" ? [...(drafts.staged[q.id].options || [])] : [];
    const i = cur.indexOf(k);
    if (i === -1) cur.push(k);
    else cur.splice(i, 1);
    cur.sort();
    if (!cur.length) return stage(q, null);
    const accept = cur.length === recSet.length && cur.every((x) => recSet.includes(x));
    return stage(q, { type: "answer", kind: accept ? "accept" : "option", options: cur });
  }
  stage(q, { type: "answer", kind: k === q.rec?.option ? "accept" : "option", option: k });
}

// ---------- sending ----------

async function sendActions(actions) {
  sendError = "";
  try {
    const r = await api("/api/send", { method: "POST", body: JSON.stringify({ actions }) });
    lastSent = { seq: r.seq, qs: new Set(actions.map((a) => a.q).filter(Boolean)) };
    meta.listener = r.listener || meta.listener;
    if (actions.some((a) => a.type === "finish")) meta.finishing = true; // show it now, not at the next poll
    return true;
  } catch (err) {
    sendError = `Send failed: ${err.message}. Your staged work is kept.`;
    renderFooter();
    return false;
  }
}

async function sendAll(extra = []) {
  const actions = [...buildActions(), ...extra];
  if (!actions.length) return;
  if (await sendActions(actions)) {
    drafts.staged = {};
    drafts.notes = {};
    drafts.visualNote = "";
    drafts.docs = [];
    drafts.record = null;
    saveDrafts();
    render();
  }
}

const agentBusy = () => S?.agent?.status === "working" || (lastSent && (S?.agent?.handled ?? 0) < lastSent.seq);

// ---------- rendering ----------

function render() {
  if (!S) return;
  if (drafts.fresh?.includes(drafts.selected)) {
    drafts.fresh = drafts.fresh.filter((id) => id !== drafts.selected);
    saveDrafts();
  }
  const active = document.activeElement;
  const focusKey = active?.dataset?.key;
  const sel = focusKey ? [active.selectionStart, active.selectionEnd] : null;

  renderHeader();
  renderRefs();
  renderStart();
  if (S.start) return;
  renderNav();
  renderMain();
  renderSide();
  renderSources();
  renderRecords();
  renderFooter();

  if (focusKey) {
    const el = document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
    if (el) {
      el.focus();
      if (sel && el.tagName === "TEXTAREA") el.setSelectionRange(sel[0], sel[1]);
    }
  }
}

function renderHeader() {
  $("#topic").textContent = S.topic;
  $("#intent").textContent = S.intent || "";
  $("#intent").title = S.intent || "";
  $("#intent").hidden = !S.intent;

  const working = !S.finished && S.agent.status === "working";
  if (S.finished) setPill("pill done", "Finished");
  else if (concluding()) setPill("pill done", "Grill finished");
  else if (serverDown()) setPill("pill stopped", "Page disconnected");
  else if (agentStopped()) setPill("pill stopped", "Agent not listening");
  else if (working) setPill("pill working", "Agent working", elapsed(S.agent.since));
  else setPill("pill", "Agent waiting for you");

  // An indeterminate bar under the header while the agent is on your last Send.
  // The agent reports no percentage, so the bar only shows that work is going on.
  $("#work-bar").hidden = serverDown() || !(working || (agentBusy() && !queuedOnly() && !S.finished));

  renderBanner();

  $("#btn-terms").hidden = !(S.terms && S.terms.length);
  $("#btn-terms").textContent = S.terms?.length ? `Glossary (${S.terms.length})` : "Glossary";
  $("#btn-levels").hidden = !S.questions.some((q) => q.level);

  const vb = $("#btn-visual");
  if (S.visual?.drawing && !S.visual.version) {
    vb.textContent = "Visualizing…";
    vb.disabled = true;
  } else if (S.visual?.version) {
    vb.textContent = drafts.view === "visual" ? "Show questions" : "Show visual";
    vb.disabled = false;
  } else {
    vb.textContent = "Visualize";
    vb.disabled = !!S.finished;
  }
  $("#btn-finish").hidden = !!S.finished || concluding();
  $("#btn-docs").hidden = !!S.finished || concluding() || !!S.start;
  vb.hidden = !!S.start || concluding();
}

// ---------- when the agent or the page's server stops ----------

const QUIET_MS = 10 * 60_000; // working this long without a sign of life is worth a warning
const RESUME = "/grill-me-ui resume";
let failedPolls = 0;

// Finish was pressed and saved. Nothing is left for the user to do, so no warning
// applies: the agent picks the finish up even if this tab is closed.
const concluding = () => !!S && !S.finished && !!meta.finishing;
const serverDown = () => failedPolls >= 2 && !S?.finished && !concluding();
const agentStopped = () => !!S && !S.finished && !concluding() && S.agent.status !== "working" && meta.listener?.listening === false;
const agentQuiet = () => !!S && !S.finished && !concluding() && S.agent.status === "working" && Date.now() - Date.parse(meta.listener?.at || "") > QUIET_MS;
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// What went wrong, what happens to the user's work, and how to get going again.
function trouble() {
  const how = `In your agent's chat, run <code>${RESUME}</code> <button type="button" class="small ghost" data-copy="${RESUME}">Copy</button>`;
  if (serverDown())
    return { error: true, title: "Page disconnected", html: `<b>This page has lost its connection.</b> Keep this tab open so your unsent answers stay here. ${how}` };
  if (agentStopped()) {
    const since = meta.listener.at ? ` It was last seen at ${clock(meta.listener.at)}.` : "";
    const work = (meta.seq || 0) > (S.agent.handled || 0)
      ? "Your last Send is saved, but the agent has not read it."
      : "You can still send answers. They are saved, but nobody reads them until it is back.";
    return { error: true, title: "Agent stopped", html: `<b>The agent has stopped listening.</b>${since} ${work} ${how}` };
  }
  if (agentQuiet())
    return { error: false, title: "", html: `<b>No update from the agent since ${clock(meta.listener.at)}.</b> It may still be working. If its chat shows it has stopped, your answers are saved. ${how}` };
  return null;
}

// Written only when it changes: it is a live region, and this runs on every poll.
let bannerHtml = "";
function renderBanner() {
  const t = trouble();
  const banner = $("#banner");
  document.title = `${t?.title ? `⚠ ${t.title} · ` : ""}${S ? `${S.topic} · ` : ""}grill-me-ui`;
  const html = t ? `<span class="dot" aria-hidden="true"></span>${t.html}` : "";
  if (html === bannerHtml) return;
  bannerHtml = html;
  banner.className = t?.error ? "error-banner" : "";
  banner.setAttribute("role", t?.error ? "alert" : "status");
  banner.hidden = !t;
  banner.innerHTML = trusted(html);
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  try {
    await navigator.clipboard.writeText(b.dataset.copy);
    b.textContent = "Copied";
  } catch {
    b.textContent = "Press Ctrl+C";
    getSelection().selectAllChildren(b.previousElementSibling);
  }
});

// The pill is a live region: write its label only when it changes, and keep the
// ticking timer in an aria-hidden span so screen readers are not re-told each poll.
function setPill(cls, label, time = "") {
  const pill = $("#agent-status");
  pill.className = cls;
  let l = pill.querySelector(".l"), t = pill.querySelector(".time");
  if (!l) {
    pill.replaceChildren();
    l = pill.appendChild(document.createElement("span"));
    l.className = "l";
    t = pill.appendChild(document.createElement("span"));
    t.className = "time";
    t.setAttribute("aria-hidden", "true");
  }
  if (l.textContent !== label) l.textContent = label;
  t.textContent = time ? ` · ${time}` : "";
}

// m:ss since an ISO time, or "" if there is none.
function elapsed(since) {
  const ms = Date.now() - Date.parse(since || "");
  if (!(ms >= 0)) return "";
  const s = Math.floor(ms / 1000);
  return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

// Sent, but no agent is listening to pick it up: nothing is being worked on.
const queuedOnly = () => !!lastSent && S?.agent?.status !== "working" && meta.listener?.listening === false && (S?.agent?.handled ?? 0) < lastSent.seq;

// ---------- files: the Docs screen and the Start screen share this list ----------

const fileUrl = (u) => `/api/uploads/${u.id}/file`;
const fileExt = (name) => (String(name).match(/\.([a-z0-9]{1,5})$/i)?.[1] || "file").toUpperCase();
let refsHtml = "";

function renderRefs() {
  const notes = new Map((S.docs || []).map((d) => [d.id, d]));
  const card = (name, preview, meta, extra = "") => `<li class="file"><span class="preview" data-ext="${esc(fileExt(name))}">${preview}</span>
    <span class="name" title="${esc(name)}">${esc(name)}</span><span class="meta">${meta}</span>${extra}</li>`;
  const items = meta.uploads.map((u) => {
    const sent = meta.sentUploads.includes(u.id);
    const read = notes.get(u.id);
    const label = read ? (read.status === "unreadable" ? "Could not read" : read.status === "partial" ? "Partly read" : "Read") : sent ? "Sent" : "Ready to send";
    const preview =
      u.kind === "image" ? `<img src="${fileUrl(u)}" alt="" loading="lazy">`
      : u.kind === "video" ? `<video src="${fileUrl(u)}" controls muted playsinline preload="metadata" aria-label="${esc(u.name)}"></video>` : "";
    return card(u.name, preview, `${label} · ${fmtSize(u.size)}${u.q ? ` · ${esc(u.q.toUpperCase())}` : ""}`,
      `${u.kind === "video" && u.note !== "video" ? `<span class="meta">${esc(u.note[0].toUpperCase() + u.note.slice(1))}</span>` : ""}
      ${u.localOnly ? '<span class="meta warn">Over 100 MB, which GitHub rejects: kept out of git, on this computer only</span>' : ""}
      ${sent ? "" : `<button type="button" data-remove-doc="${esc(u.id)}" aria-label="Remove ${esc(u.name)}">×</button>`}`);
  });
  for (const n of uploading) items.push(card(n.name, "", n.pct >= 100 ? "Reading…" : `Uploading ${n.pct || 0}%`));
  const html = items.join("");
  // Rebuild only on a change, so a playing video is not restarted.
  if (html !== refsHtml) {
    refsHtml = html;
    for (const el of document.querySelectorAll("[data-refs-list]")) el.innerHTML = trusted(html);
  }
  const project = String(S.project || "").split(/[\\/]/).filter(Boolean).pop() || "your project";
  const note = `Saved in <code>${esc(meta.references || "docs/references")}/</code> in <b>${esc(project)}</b> when you press ${S.start ? "Start" : "<b>Send to agent</b>"}. Nothing is committed for you.`;
  for (const el of document.querySelectorAll("[data-refs-note]"))
    el.innerHTML = trusted(note + (uploadError ? ` <span class="error" role="alert">${esc(uploadError)}</span>` : ""));
}

// A video the browser cannot play falls back to the plain file tile.
document.addEventListener("error", (e) => {
  if (e.target.closest?.(".preview")) e.target.remove();
}, true);

// ---------- Start screen ----------

let startFilled = false;
let starting = false;
const startDraft = () => (drafts.start ||= { text: S.start?.text || "", doc: "", glossary: S.record?.glossary !== false, adr: S.record?.adr !== false });

function renderStart() {
  const on = !!S.start;
  $("#start").hidden = !on;
  document.querySelector(".layout").hidden = on;
  document.querySelector(".bar").hidden = on;
  document.querySelector(".skip").href = on ? "#start-text" : "#card";
  if (!on) return;
  if (!startFilled) {
    // Fill the fields once; after that they belong to the user.
    startFilled = true;
    const d = startDraft();
    $("#start-text").value = d.text;
    $("#start-doc").value = d.doc;
    $("#start-glossary").checked = d.glossary;
    $("#start-adr").checked = d.adr;
    $("#start-options").open = drafts.fold?.["start-options"] === true;
    $("#start-key").textContent = navigator.platform.includes("Mac") ? "⌘↩ to start" : "Ctrl+↩ to start";
    $("#start-text").focus();
  }
  $("#btn-start").disabled = starting || uploading.length > 0;
  $("#btn-start").textContent = uploading.length ? "Waiting for files…" : starting ? "Starting…" : "Start";
}

function startError(message) {
  $("#start-error").textContent = message;
  $("#start-text").toggleAttribute("aria-invalid", false);
  if (message && !startDraft().text.trim()) $("#start-text").setAttribute("aria-invalid", "true");
}

async function startGrill() {
  if (starting || uploading.length) return;
  const d = startDraft();
  if (!/[\p{L}\p{N}]/u.test(d.text)) {
    startError("Say what needs to be done first.");
    $("#start-text").focus();
    return;
  }
  startError("");
  starting = true;
  render();
  const ids = (drafts.docs || []).filter((id) => meta.uploads.some((u) => u.id === id) && !meta.sentUploads.includes(id));
  const ok = await sendActions([
    ...(ids.length ? [{ type: "docs", ids }] : []),
    { type: "start", text: d.text, ...(d.doc.trim() ? { doc: d.doc.trim() } : {}), record: { glossary: d.glossary, adr: d.adr } },
  ]);
  starting = false;
  if (ok) {
    drafts.start = null;
    drafts.docs = [];
    drafts.record = null;
    saveDrafts();
    delete S.start;
  } else {
    startError(sendError.replace(" Your staged work is kept.", ""));
    sendError = "";
  }
  render();
}

$("#start-form").addEventListener("submit", (e) => {
  e.preventDefault();
  startGrill();
});

function markFor(q) {
  if (drafts.staged[q.id] || (drafts.notes[q.id] || "").trim()) return ["staged", "●", "staged"];
  if (q.status === "answered") return ["answered", "✓", "answered"];
  if (q.status === "deferred") return ["deferred", "–", "deferred"];
  return [q.status, "○", q.status];
}

// How far the grill has got: answered, staged for the next Send, and deferred,
// out of every question asked so far.
function renderProgress(qs) {
  const el = $("#progress");
  el.hidden = !qs.length;
  if (!qs.length) return;
  const total = qs.length;
  const answered = qs.filter((q) => q.status === "answered").length;
  const deferred = qs.filter((q) => q.status === "deferred").length;
  const staged = qs.filter((q) => q.status !== "answered" && q.status !== "deferred" && drafts.staged[q.id]?.type === "answer").length;
  const pct = (n) => `${((n / total) * 100).toFixed(2)}%`;
  const extra = [staged && `${staged} staged`, deferred && `${deferred} deferred`].filter(Boolean).join(" · ");
  const text = `${answered} of ${total} answered${extra ? ` · ${extra}` : ""}`;
  el.innerHTML = trusted(`<div class="progress-head"><span class="progress-label">${answered}/${total} answered</span><span class="progress-pct">${Math.round((answered / total) * 100)}%</span></div>
    <div class="progress-track" role="progressbar" aria-label="Questions answered" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${answered}" aria-valuetext="${esc(text)}" title="${esc(text)}">
      <span class="seg answered"></span><span class="seg staged"></span><span class="seg deferred"></span>
    </div>
    ${extra ? `<p class="progress-extra">${esc(extra)}</p>` : ""}`);
  // The CSP refuses inline style attributes; CSSOM writes are allowed.
  el.querySelector(".seg.answered").style.width = pct(answered);
  el.querySelector(".seg.staged").style.width = pct(staged);
  el.querySelector(".seg.deferred").style.width = pct(deferred);
}

function renderNav() {
  const nav = $("#nav");
  const qs = ordered();
  renderProgress(qs);
  if (!qs.length) {
    nav.innerHTML = trusted('<p class="hint">Questions appear here as the agent asks them.</p>');
    return;
  }
  const maxRound = Math.max(...qs.map((q) => q.round));
  const fresh = new Set(drafts.fresh || []);
  let html = "";
  let round = 0;
  for (const q of qs) {
    if (q.round !== round) {
      round = q.round;
      const n = qs.filter((x) => x.round === round && fresh.has(x.id)).length;
      html += `<h2 class="round-h${round === maxRound ? " current" : ""}">Round ${round}${n ? ` <span class="new-count">${n} new</span>` : ""}</h2>`;
    }
    const [cls, glyph, label] = markFor(q);
    const isNew = fresh.has(q.id);
    const lvl = q.level === "careful" || q.level === "yours" ? `<span class="lvl">${LEVEL_NAMES[q.level]}</span>` : "";
    html += `<button type="button" class="item${q.id === drafts.selected ? " selected" : ""}${isNew ? " new" : ""}" data-q="${esc(q.id)}" aria-current="${q.id === drafts.selected}">
      <span class="mark ${cls}" aria-label="${label}">${glyph}</span>
      <span class="n">${esc(q.id.toUpperCase())}</span>
      <span class="t">${isNew ? '<span class="new-tag">New</span>' : ""}${md(q.title)}${lvl}</span></button>`;
  }
  nav.innerHTML = trusted(html);
}

function fmtSize(n) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
}

function renderSources() {
  const el = $("#sources");
  const notes = new Map((S.docs || []).map((d) => [d.id, d]));
  const items = meta.uploads.map((u) => {
    const read = notes.get(u.id);
    const sent = meta.sentUploads.includes(u.id);
    const [cls, label] = read
      ? read.status === "unreadable" ? ["error", "Could not read"] : ["read", read.status === "partial" ? "Partly read" : "Read"]
      : sent ? ["sent", "Sent"] : ["staged", "Staged"];
    return `<div class="doc"><span class="name">${esc(u.name)}</span>
      ${!sent ? `<button type="button" data-remove-doc="${esc(u.id)}" aria-label="Remove ${esc(u.name)}">×</button>` : ""}
      <span class="meta"><span class="state ${cls}">${label}</span> · ${fmtSize(u.size)}${u.text ? "" : " · original only"}${u.q ? ` · ${esc(u.q.toUpperCase())}` : ""}</span>
      ${read?.summary ? `<span class="summary">${md(read.summary)}</span>` : ""}</div>`;
  });
  for (const n of uploading.filter((x) => !x.q)) items.push(`<div class="doc"><span class="name">${esc(n.name)}</span><span class="meta">Uploading…</span></div>`);
  el.innerHTML = trusted(fold("sources", "Sources", items.length, `
    ${items.join("") || '<p class="hint">Drop files anywhere, paste them into a text box, or use <b>Add docs</b> to give the agent your specs, notes or designs.</p>'}
    ${uploadError ? `<p class="hint warn" role="alert">${esc(uploadError)}</p>` : ""}`));
}

// What this grill writes into the repo, and what it has written so far.
function renderRecords() {
  const cur = S.record || { glossary: true, adr: true };
  const want = drafts.record || { glossary: cur.glossary !== false, adr: cur.adr !== false };
  const locked = S.finished ? "disabled" : "";
  const written = (S.written || [])
    .map((w) => `<li><span class="k">${w.kind === "adr" ? `ADR ${String(w.number ?? "").padStart(4, "0")}` : "Glossary"}</span><code>${esc(w.path)}</code></li>`)
    .join("");
  setRecords(fold("records", "Repo docs", (S.written || []).length, `
    <label class="toggle"><input type="checkbox" data-record="glossary" ${want.glossary ? "checked" : ""} ${locked}> Glossary <code>GLOSSARY.md</code></label>
    <label class="toggle"><input type="checkbox" data-record="adr" ${want.adr ? "checked" : ""} ${locked}> Decision records <code>docs/adr/</code></label>
    ${written ? `<ul class="written" aria-label="Written so far">${written}</ul>` : '<p class="hint">Settled terms and big decisions are written here as you go.</p>'}`));
}

// A collapsible rail section. Open by default; the choice is kept in drafts.fold.
function fold(name, title, count, body) {
  const open = drafts.fold?.[name] !== false;
  return `<details class="fold" data-fold="${name}" ${open ? "open" : ""}>
    <summary><h2 id="${name}-h" class="round-h">${title}${count ? ` <span class="count">${count}</span>` : ""}</h2></summary>
    <div class="fold-body">${body}</div></details>`;
}
// toggle does not bubble, so listen in the capture phase.
document.addEventListener("toggle", (e) => {
  const name = e.target.dataset?.fold;
  if (!name || (name === "start-options" ? drafts.fold?.[name] === true : drafts.fold?.[name] !== false) === e.target.open) return;
  drafts.fold = { ...drafts.fold, [name]: e.target.open };
  saveDrafts();
}, true);
const setRecords = (h) => {
  $("#records").innerHTML = trusted(h);
};

function chips(o) {
  if (!o.ratings) return "";
  const parts = axesOf()
    .filter((a) => RATING_WORD[o.ratings[a.key]])
    .map((a) => `<span class="chip ${o.ratings[a.key]}" title="${esc(a.name)}: ${o.ratings[a.key]}">${esc(a.name)}</span>`);
  return parts.length ? `<span class="chips">${parts.join("")}</span>` : "";
}

function answerText(q) {
  const a = q.answer;
  if (!a) return "";
  if (a.kind === "text") return `You answered: ${a.text}`;
  const picks = a.options || [a.option];
  return `You chose ${picks.join(", ")}${a.kind === "accept" ? " (the recommendation)" : ""}`;
}

function renderMain() {
  $("#note").hidden = !S.note;
  $("#note").innerHTML = trusted(S.note ? md(S.note) : "");

  const vv = $("#visual-view");
  const showVisual = drafts.view === "visual" && S.visual?.version;
  vv.hidden = !showVisual;
  $("#card").hidden = !!showVisual;
  if (showVisual) {
    const v = S.visual;
    const src = `/visual?v=${v.version}`;
    const frame = vv.querySelector("iframe");
    const strip = `<div class="visual-strip"><span class="kind">${esc(v.kind)} v${v.version}</span>
      <span>${md(v.note || "")}</span>
      ${v.drawing ? "<span>regenerating…</span>" : v.stale ? '<span class="stale">Out of date</span><button type="button" class="small" data-act="regen">Regenerate</button>' : ""}
      <a href="${src}" target="_blank" rel="noopener">Open in new tab</a></div>`;
    if (!frame || frame.dataset.src !== src) {
      vv.innerHTML = trusted(`${strip}<iframe id="visual-frame" title="Visual of the design so far" sandbox="allow-scripts" data-src="${src}" src="${src}"></iframe>`);
    } else {
      vv.querySelector(".visual-strip").outerHTML = trusted(strip);
    }
    return;
  }

  const card = $("#card");
  const q = byId(drafts.selected);
  if (!q) {
    card.innerHTML = trusted(`<p class="empty">${S.questions.length ? "Pick a question on the left." : "The agent is preparing the first round of questions…"}</p>`);
    return;
  }
  const st = drafts.staged[q.id];
  const picked = st?.type === "answer" ? st.options || (st.option ? [st.option] : []) : [];
  const chosen = q.status === "answered" && q.answer ? q.answer.options || (q.answer.option ? [q.answer.option] : []) : [];
  const recSet = q.multi ? q.rec?.options || [] : [q.rec?.option];
  const locked = !!S.finished;

  const level = q.level
    ? `<span class="lvl-pill ${q.level}">${LEVEL_NAMES[q.level]}</span><span class="lvl-reason">${esc(q.levelReason || "")}</span>`
    : "";
  const badges = [
    q.updated ? '<span class="badge updated">Updated</span>' : "",
    q.status === "answered" ? '<span class="badge answered">Answered</span>' : "",
    q.status === "deferred" ? '<span class="badge">Deferred</span>' : "",
    q.status === "reopened" ? '<span class="badge updated">Reopened</span>' : "",
    q.multi ? '<span class="badge">Pick one or more</span>' : "",
  ].join("");

  const inputType = q.multi ? "checkbox" : "radio";
  const opts = q.options
    .map((o) => {
      const isRec = recSet.includes(o.k);
      const recTag = isRec ? `<span class="tag">${q.level === "yours" ? "My lean" : "Recommended"}</span>` : "";
      const isPicked = picked.includes(o.k);
      const isChosen = !picked.length && chosen.includes(o.k);
      const cls = ["opt", isRec && "rec", isChosen && "chosen"].filter(Boolean).join(" ");
      return `<label class="${cls}">
        <input type="${inputType}" name="opt-${esc(q.id)}" value="${esc(o.k)}" data-opt="${esc(o.k)}" data-key="opt:${esc(q.id)}:${esc(o.k)}"
          ${isPicked ? "checked" : ""} ${locked ? "disabled" : ""}>
        <span class="k" aria-hidden="true">${esc(o.k)}</span>
        <span class="otext">${recTag}<span>${md(o.text)}</span>${chips(o)}${isChosen ? '<span class="was">Your answer</span>' : ""}</span></label>`;
    })
    .join("");

  const recText = !q.options.length && q.rec?.text ? `<p class="why"><b class="lead">Recommendation:</b> ${md(q.rec.text)}</p>` : "";
  const why = q.rec?.why ? `<p class="why"><b class="lead">Why:</b> ${md(q.rec.why)}</p>` : "";
  const docName = (r) => meta.uploads.find((u) => u.id === r)?.name;
  const refs = q.refs?.length
    ? `<p class="refs">Based on ${q.refs.map((r) => (docName(r) ? `<span class="ref">${esc(docName(r))}</span>` : `<code>${esc(r)}</code>`)).join(" ")}</p>`
    : "";
  const deps = q.deps?.length ? `<p class="deps">Builds on ${q.deps.map((d) => `<code>${esc(d)}</code>`).join(", ")}</p>` : "";
  const textStaged = st?.type === "answer" && st.kind === "text";

  card.innerHTML = trusted(`<div class="card">
    <div class="card-head"><span class="qid">${esc(q.id.toUpperCase())}</span>${level}${badges}</div>
    <h2>${md(q.title)}</h2>
    ${q.body ? `<p class="body">${md(q.body)}</p>` : ""}${refs}${deps}
    ${q.options.length ? `<fieldset class="options"><legend class="visually-hidden">${q.multi ? "Pick one or more options" : "Pick one option"}</legend>${opts}</fieldset>` : ""}
    ${recText}${why}
    ${q.status === "answered" && q.answer ? `<p class="answer-line">${esc(answerText(q))}</p>` : ""}
    ${locked ? "" : `<div class="freetext">
      <label for="ft-${esc(q.id)}">${q.options.length ? "Or answer in your own words" : "Your answer"}</label>
      <textarea id="ft-${esc(q.id)}" data-key="text:${esc(q.id)}" rows="2" placeholder="Type an answer…">${esc(textStaged ? st.text : drafts.texts[q.id] || "")}</textarea>
      <div class="row"><button type="button" class="small" data-act="stage-text">${textStaged ? "Update staged text" : "Stage text"}</button>
      ${textStaged ? '<button type="button" class="small ghost" data-act="unstage">Unstage</button>' : ""}</div></div>
    <div class="card-actions">
      ${isOpen(q) ? `<button type="button" class="small ghost" data-act="defer">${st?.type === "defer" ? "Undo defer" : "Defer"}</button>` : ""}
      ${q.status === "answered" || q.status === "deferred" ? `<button type="button" class="small ghost" data-act="reopen">${st?.type === "reopen" ? "Undo reopen" : "Reopen"}</button>` : ""}
      ${q.options.length > 1 ? `<button type="button" class="small ghost" data-act="explore" ${agentBusy() ? "disabled" : ""}>Explore deeper</button>` : ""}
    </div>`}
  </div>`);
}

function threadHtml(list) {
  return (list || [])
    .map((m) => `<div class="msg ${m.who === "user" ? "user" : "agent"}"><span class="who">${m.who === "user" ? "You" : "Agent"}</span>${md(m.text)}</div>`)
    .join("");
}

function renderSide() {
  const side = $("#side");
  if (drafts.view === "visual" && S.visual?.version) {
    side.innerHTML = trusted(`<h2 class="side-h">Visual feedback</h2>
      <div class="thread">${threadHtml(S.visual.thread)}</div>
      ${S.finished ? "" : `<div class="composer"><textarea data-key="visual-note" rows="3" placeholder="What should change in the visual?">${esc(drafts.visualNote || "")}</textarea>
      <p class="hint">Goes with your next Send and redraws the visual.</p></div>`}`);
    return;
  }
  const q = byId(drafts.selected);
  if (!q) {
    side.innerHTML = trusted('<h2 class="side-h">Discussion</h2><p class="hint">Each question has its own thread.</p>');
    return;
  }
  let explore = "";
  if (q.explore?.rows?.length) {
    const recSet = q.multi ? q.rec?.options || [] : [q.rec?.option];
    explore = `<h2 class="side-h">Pros and cons</h2><table class="procon"><thead><tr><th></th><th>Pros</th><th>Cons</th></tr></thead><tbody>
      ${q.explore.rows
        .map(
          (r) => `<tr><td class="k${recSet.includes(r.option) ? " rec" : ""}">${esc(r.option)}</td>
          <td><ul>${(r.pros || []).map((p) => `<li>${md(p)}</li>`).join("")}</ul></td>
          <td><ul>${(r.cons || []).map((c) => `<li>${md(c)}</li>`).join("")}</ul></td></tr>`,
        )
        .join("")}</tbody></table>`;
  } else if (lastSent?.qs.has(q.id) && agentBusy() && (serverDown() || agentStopped())) {
    explore = '<p class="hint">Sent. The agent has not read this yet.</p>';
  } else if (lastSent?.qs.has(q.id) && agentBusy()) {
    explore = `<div class="working-here"><p class="hint">The agent is working on this…</p>
      <div class="work-bar inline" role="progressbar" aria-label="Agent working on this question"></div></div>`;
  }
  const notes = new Map((S.docs || []).map((d) => [d.id, d]));
  const attached = meta.uploads.filter((u) => u.q === q.id);
  const sentAtt = attached.filter((u) => meta.sentUploads.includes(u.id));
  const stagedAtt = attached.filter((u) => !meta.sentUploads.includes(u.id));
  const attChip = (u, removable) =>
    `<span class="att"><span aria-hidden="true">📎</span>${esc(u.name)}${notes.get(u.id) ? ' <span class="ok">· read</span>' : ""}${removable ? `<button type="button" data-remove-doc="${esc(u.id)}" aria-label="Remove ${esc(u.name)}">×</button>` : ""}</span>`;
  const busy = uploading.filter((n) => n.q === q.id).map((n) => `<span class="att">Uploading ${esc(n.name)}…</span>`);
  side.innerHTML = trusted(`<h2 class="side-h">Discussion · ${esc(q.id.toUpperCase())}</h2>
    ${sentAtt.length ? `<div class="atts" aria-label="Files attached to this question">${sentAtt.map((u) => attChip(u, false)).join("")}</div>` : ""}
    <div class="thread">${threadHtml(q.thread) || '<p class="hint">Ask the agent anything about this question. It will not answer the question for you.</p>'}</div>
    ${S.finished ? "" : `<div class="composer" data-drop-q="${esc(q.id)}"><textarea data-key="note:${esc(q.id)}" rows="3" placeholder="Ask or push back…">${esc(drafts.notes[q.id] || "")}</textarea>
    ${stagedAtt.length || busy.length ? `<div class="atts">${stagedAtt.map((u) => attChip(u, true)).join("")}${busy.join("")}</div>` : ""}
    <div class="composer-row"><label class="btn ghost small attach">📎 Attach<input class="visually-hidden" type="file" multiple data-attach-q="${esc(q.id)}"></label>
    <p class="hint">Notes and files go with your next Send. You can also drop or paste files and screenshots here.</p></div></div>`}
    ${explore}`);
}

function renderFooter() {
  if (!S) return;
  const actions = buildActions();
  const sum = $("#staged-summary");
  const parts = actions.map((a, i) => {
    const label =
      a.type === "answer"
        ? `${a.q.toUpperCase()} → ${a.kind === "text" ? "text" : (a.options || [a.option]).join("+")}`
        : a.type === "thread"
          ? `${a.q.toUpperCase()} note`
          : a.type === "visual-feedback"
            ? "Visual note"
            : a.type === "record"
              ? "Repo docs settings"
              : a.type === "docs"
              ? `${a.q ? `${a.q.toUpperCase()} ` : ""}${a.ids.length} file${a.ids.length > 1 ? "s" : ""}`
            : `${a.q.toUpperCase()} ${a.type}`;
    return `<span class="s">${esc(label)}<button type="button" data-remove="${i}" aria-label="Remove ${esc(label)}">×</button></span>`;
  });
  const unstagedText = Object.entries(drafts.texts)
    .filter(([id, t]) => t.trim() && !(drafts.staged[id]?.kind === "text"))
    .map(([id]) => id.toUpperCase());
  if (unstagedText.length) parts.push(`<span class="warn">Text in ${unstagedText.join(", ")} is not staged yet</span>`);
  sum.innerHTML = trusted(parts.length ? parts.join("") : S.finished || concluding() ? "" : '<span class="hint">Pick answers or write notes, then send them together.</span>');

  const btn = $("#btn-send");
  btn.textContent = actions.length ? `Send ${actions.length} to agent` : "Send to agent";
  btn.disabled = !actions.length || agentBusy() || !!S.finished;
  btn.hidden = !!S.finished || concluding();

  const status = $("#send-status");
  if (sendError) status.textContent = sendError;
  else if (S.finished) status.textContent = `Done. You can close this tab. Design doc: ${S.finished.doc || S.doc}`;
  else if (concluding()) status.textContent = `Grill finished. You can close this tab. The agent is writing the design doc to ${S.doc}`;
  else if (lastSent && S.agent.handled < lastSent.seq)
    status.textContent = agentStopped() || serverDown() ? `Sent #${lastSent.seq} · queued until an agent listens` : `Sent #${lastSent.seq} · agent working…`;
  else status.textContent = navigator.platform.includes("Mac") ? "⌘↩ to send" : "Ctrl+↩ to send";
  $("#btn-finish").disabled = agentBusy();
}

function openDialog(title, bodyHtml, actionsHtml = '<button class="ghost" value="close" autofocus>Close</button>') {
  $("#dialog-title").textContent = title;
  $("#dialog-body").innerHTML = trusted(bodyHtml);
  $("#dialog-actions").innerHTML = trusted(actionsHtml);
  $("#dialog").returnValue = "";
  $("#dialog").showModal();
}

// closedby="any" gives light dismiss natively; this covers browsers without it.
if (!("closedBy" in HTMLDialogElement.prototype)) {
  for (const d of document.querySelectorAll('dialog[closedby="any"]')) {
    // Press and release must both be outside, so selecting text past the edge does not close it.
    const outside = (e) => {
      const r = d.getBoundingClientRect();
      return e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right;
    };
    let pressed = false;
    d.addEventListener("pointerdown", (e) => (pressed = outside(e)));
    d.addEventListener("pointerup", (e) => pressed && outside(e) && d.close());
  }
}

// ---------- events ----------

// Native radios and checkboxes drive option picks. Clicking the staged radio
// again unstages it (radios cannot be unchecked natively).
document.addEventListener("click", (e) => {
  const input = e.target.closest("input[data-opt]");
  if (!input || !S) return;
  const q = byId(drafts.selected);
  if (!q || S.finished) return;
  if (input.type === "radio" && drafts.staged[q.id]?.option === input.value) {
    e.preventDefault();
    stage(q, null);
  }
});
document.addEventListener("change", (e) => {
  if (S?.start && (e.target.id === "start-glossary" || e.target.id === "start-adr")) {
    startDraft()[e.target.id.slice(6)] = e.target.checked;
    return saveDrafts();
  }
  const rec = e.target.closest("input[data-record]");
  if (rec && S) {
    const cur = S.record || { glossary: true, adr: true };
    drafts.record = { glossary: cur.glossary !== false, adr: cur.adr !== false, ...drafts.record, [rec.dataset.record]: rec.checked };
    saveDrafts();
    return renderFooter();
  }
  const input = e.target.closest("input[data-opt]");
  if (!input || !S) return;
  const q = byId(drafts.selected);
  if (q && !S.finished) pickOption(q, input.value);
});

document.addEventListener("click", async (e) => {
  const t = e.target.closest("button, a");
  if (!t || !S) return;

  if (t.dataset.q) {
    drafts.selected = t.dataset.q;
    drafts.view = "questions";
    saveDrafts();
    render();
    $("#card").focus({ preventScroll: true });
    return;
  }
  const q = byId(drafts.selected);
  if (t.dataset.removeDoc) {
    const id = t.dataset.removeDoc;
    try {
      await api(`/api/uploads/${id}`, { method: "DELETE" });
    } catch (err) {
      uploadError = err.message;
    }
    drafts.docs = (drafts.docs || []).filter((x) => x !== id);
    meta.uploads = meta.uploads.filter((u) => u.id !== id);
    saveDrafts();
    return render();
  }
  if (t.dataset.remove !== undefined) {
    const a = buildActions()[Number(t.dataset.remove)];
    if (!a) return;
    if (a.type === "docs") drafts.docs = (drafts.docs || []).filter((id) => !a.ids.includes(id));
    else if (a.type === "record") drafts.record = null;
    else if (a.type === "thread") delete drafts.notes[a.q];
    else if (a.type === "visual-feedback") drafts.visualNote = "";
    else delete drafts.staged[a.q];
    saveDrafts();
    return render();
  }

  switch (t.dataset.act) {
    case "stage-text": {
      const text = (drafts.texts[q.id] ?? drafts.staged[q.id]?.text ?? "").trim();
      if (text) {
        delete drafts.texts[q.id];
        stage(q, { type: "answer", kind: "text", text });
      }
      return;
    }
    case "unstage":
      drafts.texts[q.id] = drafts.staged[q.id]?.text || "";
      return stage(q, null);
    case "defer":
      return stage(q, drafts.staged[q.id]?.type === "defer" ? null : { type: "defer" });
    case "reopen":
      return stage(q, drafts.staged[q.id]?.type === "reopen" ? null : { type: "reopen" });
    case "explore":
      if (await sendActions([{ q: q.id, type: "explore" }])) render();
      return;
    case "regen":
      if (await sendActions([{ type: "visualize" }])) render();
      return;
  }

  if (t.id === "btn-send") return sendAll();
  if (t.id === "btn-docs") return $("#docs-dialog").showModal();
  if (t.id === "btn-visual") {
    if (S.visual?.version) {
      drafts.view = drafts.view === "visual" ? "questions" : "visual";
      saveDrafts();
      return render();
    }
    if (await sendActions([{ type: "visualize" }])) render();
    return;
  }
  if (t.id === "btn-finish") {
    const n = buildActions().length;
    openDialog(
      "Finish this grill?",
      `<p>The agent will write the design doc to <code>${esc(S.doc)}</code> and stop asking questions.${n ? ` Your ${n} staged item${n > 1 ? "s" : ""} will be sent with it.` : ""}</p>`,
      '<button class="ghost" value="close" autofocus>Keep going</button><button class="primary" value="finish" id="confirm-finish">Finish and write the doc</button>',
    );
    return;
  }
  if (t.id === "btn-terms") {
    openDialog(
      "Glossary",
      `<dl>${S.terms
        .map((x) => `<div class="term"><dt>${esc(x.term)}</dt><dd>${md(x.def)}${x.avoid?.length ? `<div class="avoid">Avoid: ${x.avoid.map(esc).join(", ")}</div>` : ""}</dd></div>`)
        .join("")}</dl>`,
    );
    return;
  }
  if (t.id === "btn-levels") {
    openDialog(
      "Importance levels",
      `<dl>
        <div class="term"><dt>Decide carefully</dt><dd>High stakes and a close call. This is where your time should go.</dd></div>
        <div class="term"><dt>Your call</dt><dd>A matter of taste the agent cannot judge. It shows its lean.</dd></div>
        <div class="term"><dt>Check</dt><dd>High stakes but a clear answer. Read the why and confirm.</dd></div>
        <div class="term"><dt>Skim</dt><dd>Low stakes. Accepting the recommendation is usually fine.</dd></div>
      </dl><p class="hint">Chips under each option rate it: green is good, amber is mixed, red is poor.</p>`,
    );
    return;
  }
  if (t.id === "mode-toggle") return cycleMode();
});

$("#dialog").addEventListener("close", async () => {
  const choice = $("#dialog").returnValue;
  $("#dialog").returnValue = "";
  if (choice === "finish" && !finishing) {
    finishing = true;
    await sendAll([{ type: "finish" }]);
    finishing = false;
  }
});

document.addEventListener("input", (e) => {
  const key = e.target.dataset?.key;
  if (!key) return;
  const [kind, id] = key.split(/:(.*)/s);
  if (kind === "text") {
    if (drafts.staged[id]?.kind === "text") drafts.staged[id].text = e.target.value;
    else drafts.texts[id] = e.target.value;
  } else if (kind === "note") drafts.notes[id] = e.target.value;
  else if (kind === "visual-note") drafts.visualNote = e.target.value;
  else if (kind === "start-text" || kind === "start-doc") {
    startDraft()[kind.slice(6)] = e.target.value;
    if ($("#start-error").textContent) startError("");
    return saveDrafts();
  }
  saveDrafts();
  renderFooter();
  renderNav();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    if (S?.start) return startGrill();
    if ($("#docs-dialog").open) return;
    const key = e.target.dataset?.key || "";
    if (key.startsWith("text:")) {
      const q = byId(key.slice(5));
      const text = e.target.value.trim();
      if (q && text) {
        delete drafts.texts[q.id];
        return stage(q, { type: "answer", kind: "text", text });
      }
    }
    if (!$("#btn-send").disabled) sendAll();
    return;
  }
  if (e.target.matches("textarea, input:not([type=radio]):not([type=checkbox])") || document.querySelector("dialog[open]") || !S || S.start) return;
  if (e.key === "j" || e.key === "k") {
    const qs = ordered();
    const i = qs.findIndex((q) => q.id === drafts.selected);
    const next = qs[Math.min(qs.length - 1, Math.max(0, i + (e.key === "j" ? 1 : -1)))];
    if (next) {
      drafts.selected = next.id;
      saveDrafts();
      render();
    }
  } else if (/^[a-dA-D]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const q = byId(drafts.selected);
    const o = q?.options.find((x) => x.k.toLowerCase() === e.key.toLowerCase());
    if (o && !S.finished) pickOption(q, o.k);
  }
});

// ---------- uploads ----------

const MB = 1024 * 1024;
const maxFor = (name) => (/\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(name) ? 500 : 25);

// XMLHttpRequest rather than fetch: it reports upload progress, which a long video needs.
function putFile(f, q, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/uploads?name=${encodeURIComponent(f.name)}${q ? `&q=${encodeURIComponent(q)}` : ""}`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.floor((e.loaded / e.total) * 100));
    xhr.onerror = () => reject(new Error("the upload was interrupted"));
    xhr.onload = () => {
      let body = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* reported below */
      }
      if (xhr.status === 200) resolve(body);
      else reject(new Error(body.error || `HTTP ${xhr.status}`));
    };
    xhr.send(f);
  });
}

async function uploadFiles(fileList, q = null) {
  if (!S || S.finished) return;
  uploadError = "";
  const files = [...fileList];
  for (const f of files) {
    if (f.size > maxFor(f.name) * MB) {
      uploadError = `${f.name} is larger than ${maxFor(f.name)} MB.`;
      continue;
    }
    const job = { name: f.name, q, pct: 0 };
    uploading.push(job);
    render();
    try {
      const entry = await putFile(f, q, (pct) => {
        if (pct === job.pct) return;
        job.pct = pct;
        renderRefs();
      });
      // A poll may have listed it already, while video frames were still being made.
      meta.uploads = [...meta.uploads.filter((u) => u.id !== entry.id), entry];
      drafts.docs = [...(drafts.docs || []), entry.id];
      $("#upload-status").textContent = `${f.name} attached${q ? ` to ${q.toUpperCase()}` : ""}. It goes to the agent ${S.start ? "when you press Start" : "with your next Send"}.`;
    } catch (err) {
      uploadError = `${f.name}: ${err.message}`;
    } finally {
      uploading = uploading.filter((n) => n !== job);
    }
  }
  saveDrafts();
  render();
}

for (const input of document.querySelectorAll("[data-add-files]"))
  input.addEventListener("change", () => {
    uploadFiles(input.files);
    input.value = "";
  });
document.addEventListener("change", (e) => {
  const input = e.target.closest("input[data-attach-q]");
  if (!input) return;
  uploadFiles(input.files, input.dataset.attachQ);
  input.value = "";
});

// Paste a screenshot (or a copied file) into any text box: it is attached the
// way a dropped file is. In a question's answer or discussion box it goes to that
// question; elsewhere to the whole grill. Clipboard images arrive as
// "image.png", so each gets a timestamped name the agent can tell apart.
function pastedName(f) {
  if (f.name && f.name !== "image.png") return f.name;
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const base = `screenshot-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const ext = (f.type.split("/")[1] || "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "");
  const taken = new Set([...meta.uploads.map((u) => u.name), ...uploading.map((u) => u.name)]);
  let name = `${base}.${ext}`;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}.${ext}`;
  return name;
}
document.addEventListener("paste", (e) => {
  if (!S || S.finished) return;
  // On the Start and Docs screens a file can be pasted anywhere, not just in a box.
  const key = e.target.dataset?.key || (S.start || $("#docs-dialog").open ? "files" : "");
  if (!key) return;
  const cd = e.clipboardData;
  const files = [...(cd?.files || [])];
  // Rich copies (Word, web pages) carry text plus a picture of it: paste the text.
  if (!files.length || cd.getData("text/plain")) return;
  e.preventDefault();
  const [kind, id] = key.split(/:(.*)/s);
  const q = kind === "note" || kind === "text" || kind === "opt" ? id.split(":")[0] : null;
  const named = files.map((f) => {
    const name = pastedName(f);
    uploading.push({ name, q }); // reserve the name before the next one is picked
    return new File([f], name, { type: f.type });
  });
  uploading = uploading.filter((u) => !named.some((f) => f.name === u.name));
  uploadFiles(named, q);
});

// Drag files anywhere on the page. A counter copes with dragenter/leave firing
// for every child element the pointer crosses.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
document.addEventListener("dragenter", (e) => {
  if (!hasFiles(e) || S?.finished) return;
  dragDepth++;
  // Those screens have their own drop area, so light that up instead of the page.
  if (S?.start || $("#docs-dialog").open) document.body.classList.add("dragging-files");
  else $("#dropzone").hidden = false;
});
document.addEventListener("dragover", (e) => {
  if (hasFiles(e)) e.preventDefault();
});
document.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) endFileDrag();
});
function endFileDrag() {
  dragDepth = 0;
  $("#dropzone").hidden = true;
  document.body.classList.remove("dragging-files");
}
document.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  endFileDrag();
  // Dropped on a question's discussion: attach to that question.
  const zone = e.target.closest?.("#side");
  const q = zone && drafts.view !== "visual" ? drafts.selected : null;
  uploadFiles(e.dataTransfer.files, q);
});

// ---------- mode: style × colour scheme, one button ----------
// Follows Modern Web Guidance (dark-mode-toggle): the scheme override is written
// to <meta name="color-scheme"> and CSS maps it onto the root; when the scheme
// you pick equals the system's, the override is removed so the page follows the
// system again. The style (Indigo or Terminal) lives in <html data-style>. The
// server writes both into the HTML before the first paint.

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const schemeMeta = document.querySelector('meta[name="color-scheme"]');
const STYLE_NAMES = { indigo: "Default", terminal: "Terminal" };
const MODES = [
  ["indigo", "light"],
  ["indigo", "dark"],
  ["terminal", "light"],
  ["terminal", "dark"],
];
const renderedScheme = () => {
  const c = schemeMeta.content;
  return c === "light" || c === "dark" ? c : systemDark.matches ? "dark" : "light";
};
const currentStyle = () => (STYLE_NAMES[document.documentElement.dataset.style] ? document.documentElement.dataset.style : "indigo");

function labelModeButton() {
  const i = MODES.findIndex(([st, sc]) => st === currentStyle() && sc === renderedScheme());
  const [ns, nc] = MODES[(i + 1) % MODES.length];
  const btn = $("#mode-toggle");
  const label = `Theme: ${STYLE_NAMES[currentStyle()]}, ${renderedScheme()}. Switch to ${STYLE_NAMES[ns]}, ${nc}.`;
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

function cycleMode() {
  const i = MODES.findIndex(([st, sc]) => st === currentStyle() && sc === renderedScheme());
  const [style, scheme] = MODES[(i + 1) % MODES.length];
  const system = systemDark.matches ? "dark" : "light";
  const stored = scheme === system ? null : scheme;
  schemeMeta.content = stored ?? "light dark";
  document.documentElement.dataset.style = style;
  labelModeButton();
  api("/api/prefs", { method: "PUT", body: JSON.stringify({ theme: stored, style }) }).catch(() => {});
}
systemDark.addEventListener("change", labelModeButton);
labelModeButton();

// ---------- resizable discussion panel ----------
// Drag the divider, or focus it and use the arrow keys (Home/End for the limits).
// Double-click resets. The width is remembered across grills in prefs.

const split = $("#split");
const SIDE_DEFAULT = 360;
const SIDE_MIN = 280;
const sideMax = () => Math.max(SIDE_MIN, Math.min(900, innerWidth - 260 - 420));
let sideWidth = SIDE_DEFAULT;
function setSide(px, save = false) {
  sideWidth = Math.round(Math.min(sideMax(), Math.max(SIDE_MIN, px)));
  document.documentElement.style.setProperty("--side-w", `${sideWidth}px`);
  split.setAttribute("aria-valuenow", String(sideWidth));
  split.setAttribute("aria-valuemin", String(SIDE_MIN));
  split.setAttribute("aria-valuemax", String(sideMax()));
  split.setAttribute("aria-valuetext", `${sideWidth} pixels`);
  if (save) api("/api/prefs", { method: "PUT", body: JSON.stringify({ side: sideWidth }) }).catch(() => {});
}
setSide(Number(document.documentElement.dataset.side) || SIDE_DEFAULT);
split.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  split.setPointerCapture(e.pointerId);
  split.classList.add("dragging");
});
split.addEventListener("pointermove", (e) => {
  if (split.hasPointerCapture(e.pointerId)) setSide(split.parentElement.getBoundingClientRect().right - e.clientX);
});
const endDrag = (e) => {
  if (!split.classList.contains("dragging")) return;
  if (split.hasPointerCapture(e.pointerId)) split.releasePointerCapture(e.pointerId);
  split.classList.remove("dragging");
  setSide(sideWidth, true);
};
split.addEventListener("pointerup", endDrag);
split.addEventListener("pointercancel", endDrag);
split.addEventListener("dblclick", () => setSide(SIDE_DEFAULT, true));
split.addEventListener("keydown", (e) => {
  const step = e.shiftKey ? 80 : 24;
  const next = { ArrowLeft: sideWidth + step, ArrowRight: sideWidth - step, Home: sideMax(), End: SIDE_MIN }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  setSide(next, true);
});
addEventListener("resize", () => setSide(sideWidth));

// ---------- polling ----------

// Questions the page has not listed before are flagged New until you open them.
// The first questions of a grill, and those already there when this page first
// ran, are not flagged: only ones that arrive while you work.
function noteArrivals() {
  const ids = S.questions.map((q) => q.id);
  if (!drafts.known?.length) {
    if (ids.length) {
      drafts.known = ids;
      saveDrafts();
    }
    return;
  }
  const known = new Set(drafts.known);
  const added = ids.filter((id) => !known.has(id));
  drafts.fresh = (drafts.fresh || []).filter((id) => ids.includes(id));
  if (!added.length) return;
  drafts.known = [...drafts.known, ...added];
  drafts.fresh = [...drafts.fresh, ...added];
  $("#upload-status").textContent = `${added.length} new question${added.length > 1 ? "s" : ""} from the agent.`;
  saveDrafts();
}

let shownHealth = "";
async function poll() {
  try {
    const r = await api("/api/state");
    failedPolls = 0;
    // Asked before our last Send landed: skip it rather than show the page as it was.
    if (lastSent && r.seq < lastSent.seq) return void setTimeout(poll, POLL_MS);
    const uploadsChanged = JSON.stringify(r.uploads) + r.sentUploads !== JSON.stringify(meta.uploads) + meta.sentUploads;
    meta = { seq: r.seq, finishing: r.finishing, listener: r.listener, hasVisual: r.hasVisual, references: r.references, uploads: r.uploads || [], sentUploads: r.sentUploads || [] };
    const text = JSON.stringify(r.state) + (uploadsChanged ? Math.random() : "");
    const health = `${serverDown()}${agentStopped()}`;
    const changed = text !== stateText || health !== shownHealth;
    shownHealth = health;
    stateText = text;
    S = r.state;
    noteArrivals();
    if (!byId(drafts.selected)) {
      const first = ordered().find(isOpen) || ordered()[0];
      drafts.selected = first?.id || null;
    }
    // Once the agent has handled a staged question's new state, drop stale staging.
    for (const id of Object.keys(drafts.staged)) if (!byId(id)) delete drafts.staged[id];
    if (changed) {
      // Jump to the visual the first time it lands after the user asked for one.
      if (S.visual?.version === 1 && !drafts.sawVisual) {
        drafts.sawVisual = true;
        drafts.view = "visual";
        saveDrafts();
      }
      render();
    } else {
      renderHeader();
      renderFooter();
    }
  } catch {
    failedPolls++;
    if (S && failedPolls === 2) {
      shownHealth = "";
      render();
    } else renderBanner();
  }
  // A finished grill no longer changes, and the agent stops the server right after
  // finishing: stop polling, so the page does not then report the server offline.
  if (S?.finished) return;
  setTimeout(poll, POLL_MS);
}

// Tick the pill's timer each second; polls alone come every 1.2 s.
setInterval(() => S && !S.finished && S.agent.status === "working" && renderHeader(), 1000);

async function boot() {
  const saved = await api("/api/drafts").catch(() => ({}));
  drafts = { ...drafts, ...saved, staged: saved.staged || {}, texts: saved.texts || {}, notes: saved.notes || {}, docs: saved.docs || [], record: saved.record || null, start: saved.start || null };
  poll();
}
boot();
