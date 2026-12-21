#!/usr/bin/env node
// `npm run demo`: a sample grill with a scripted stand-in for the agent, so the
// page can be tried without Claude Code or Copilot. Stop it with Ctrl+C.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createSession, patchSession, readEvents, readState, runningServer } from "../skills/grill-me-ui/lib/session.mjs";
import { sleep } from "../skills/grill-me-ui/lib/util.mjs";
import { writeAdr, writeGlossary } from "../skills/grill-me-ui/lib/records.mjs";

process.env.GRILL_ME_HOME ||= path.join(os.tmpdir(), "grill-me-ui-demo");
fs.rmSync(path.join(process.env.GRILL_ME_HOME, "sessions"), { recursive: true, force: true });
// A throwaway "project" for the demo to write GLOSSARY.md and ADRs into.
const PROJECT = path.join(process.env.GRILL_ME_HOME, "demo-project");
fs.rmSync(PROJECT, { recursive: true, force: true });
fs.mkdirSync(PROJECT, { recursive: true });

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "grill-me-ui", "bin", "grill.mjs");
const { session } = createSession({
  topic: "Checkout redesign: cut cart abandonment on mobile without losing account sign-ups",
  start: true,
  cwd: PROJECT,
});

// Round 1, posted once Start is pressed.
const ROUND_1 = {
  terms: [{ term: "Guest checkout", def: "Paying without creating an account first.", avoid: ["anonymous order"] }],
  questions: [
    {
      id: "q1", round: 1, title: "Where should guest checkout live?",
      body: "Today every shopper must sign in before paying. `CheckoutPage.tsx` shows the sign-in form as step one, and analytics show 38% of mobile carts drop there.",
      level: "careful", levelReason: "high stakes, close call", durable: true,
      options: [
        { k: "A", text: "Make guest checkout the first step, with sign-in as an option", ratings: { ux: "good", correct: "good", risk: "mixed", cost: "good" } },
        { k: "B", text: "Keep sign-in first, add a **Continue as guest** link under it", ratings: { ux: "mixed", correct: "good", risk: "good", cost: "good" } },
        { k: "C", text: "Ask for email only, and offer an account after payment", ratings: { ux: "good", correct: "mixed", risk: "mixed", cost: "good" } },
      ],
      rec: { option: "A", why: "Most drop-off happens at the sign-in wall, and A removes it for everyone. Its weakest axis is risk: fewer shoppers will create accounts, which a post-purchase prompt can win back." },
    },
    {
      id: "q2", round: 1, title: "Which payment methods at launch?", multi: true,
      level: "check", levelReason: "high stakes, clear answer",
      options: [
        { k: "A", text: "Card", ratings: { ux: "good", correct: "good", risk: "good", cost: "good" } },
        { k: "B", text: "Apple Pay and Google Pay", ratings: { ux: "good", correct: "good", risk: "good", cost: "mixed" } },
        { k: "C", text: "PayPal", ratings: { ux: "mixed", correct: "good", risk: "mixed", cost: "poor" } },
      ],
      rec: { options: ["A", "B"], why: "Card and wallets cover about 90% of orders. PayPal's fees make it the weakest on cost." },
    },
    {
      id: "q3", round: 1, title: "Primary button copy", level: "yours", levelReason: "wording",
      options: [{ k: "A", text: "Pay now" }, { k: "B", text: "Place order" }],
      rec: { option: "B", why: "It reads as the last step without sounding like a charge happens on tap." },
    },
  ],
};

const serve = spawn(process.execPath, [CLI, "serve", "--session", session, "--open"], { stdio: ["ignore", "pipe", "inherit"] });
serve.stdout.on("data", (b) => {
  for (const line of b.toString().split("\n").filter(Boolean)) {
    const ev = JSON.parse(line);
    if (ev.type === "ready")
      console.log(`\n  grill-me-ui demo: ${ev.url}\n  (a scripted agent answers; Ctrl+C to stop)\n  glossary and ADRs are written to ${PROJECT}\n`);
  }
});
const stop = () => {
  serve.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// The stand-in agent: records answers, replies in threads, explores, adds a round.
let nextId = 4;
for (;;) {
  await sleep(400);
  if (!runningServer(session) && serve.exitCode !== null) break;
  const state = readState(session);
  const ev = readEvents(session).find((e) => e.seq > state.agent.handled);
  if (!ev) continue;
  patchSession(session, { agent: { status: "working" } });
  await sleep(900);
  if (ev.actions.some((a) => a.type === "start")) patchSession(session, ROUND_1);
  const questions = [];
  const docs = [];
  let finished = null;
  for (const a of ev.actions) {
    if (a.type === "answer") questions.push({ id: a.q, status: "answered", updated: false, answer: { kind: a.kind, option: a.option, options: a.options, text: a.text } });
    else if (a.type === "thread")
      questions.push({ id: a.q, thread: [{ who: "user", text: a.text, at: ev.at }, { who: "agent", text: "This is the demo agent. A real agent answers here with reasoning about your project." }] });
    else if (a.type === "defer") questions.push({ id: a.q, status: "deferred" });
    else if (a.type === "reopen") questions.push({ id: a.q, status: "reopened", answer: null });
    else if (a.type === "explore") {
      const q = state.questions.find((x) => x.id === a.q);
      questions.push({ id: a.q, explore: { rows: q.options.map((o) => ({ option: o.k, pros: [`${o.k} is simple to explain`, "Fits the current flow"], cons: ["Demo data: a real agent is specific here"] })) } });
    } else if (a.type === "docs") {
      for (const f of a.files)
        docs.push({ id: f.id, name: f.name, status: f.text || f.frames?.length ? "read" : "unreadable", summary: f.text ? `Demo agent read ${f.chars.toLocaleString()} characters. A real agent summarises what it settles.` : f.frames?.length ? `Demo agent got ${f.note}.` : "Demo agent cannot open this kind of file." });
      const target = a.q || "q1";
      const names = a.files.map((f) => f.name).join(", ");
      questions.push({
        id: target, refs: a.files.map((f) => f.id),
        ...(a.q ? { thread: [{ who: "user", text: `Attached: ${names}`, at: ev.at }, { who: "agent", text: `Demo agent read ${names}. A real agent says here what the files change for this question.` }] } : {}),
      });
    } else if (a.type === "record") {
      patchSession(session, { record: { ...(typeof a.glossary === "boolean" ? { glossary: a.glossary } : {}), ...(typeof a.adr === "boolean" ? { adr: a.adr } : {}) } });
    } else if (a.type === "finish") finished = { doc: state.doc };
  }
  const round = Math.max(...state.questions.map((q) => q.round)) + 1;
  if (!finished && round <= 3 && ev.actions.some((a) => a.type === "answer")) {
    questions.push({
      id: `q${nextId++}`, round, title: `Round ${round}: how should we measure success?`,
      body: "Follow-up questions arrive as you answer.", level: "skim", levelReason: "low stakes",
      options: [{ k: "A", text: "Checkout completion rate", ratings: { ux: "na", correct: "good", risk: "good", cost: "good" } }, { k: "B", text: "Revenue per visit", ratings: { ux: "na", correct: "mixed", risk: "mixed", cost: "good" } }],
      rec: { option: "A", why: "It measures exactly what the change targets." },
    });
  }
  patchSession(session, { agent: { status: "waiting", handled: ev.seq }, questions, ...(docs.length ? { docs } : {}), ...(finished ? { finished } : {}) });

  // Repo docs, as a real agent would do with `grill.mjs glossary` and `grill.mjs adr`.
  const now = readState(session);
  const written = [];
  if (now.record?.glossary !== false && !(now.written || []).some((w) => w.kind === "glossary")) {
    const g = writeGlossary(now.project, now.terms);
    written.push({ path: g.path, kind: "glossary", title: "Glossary" });
  }
  if (now.record?.adr !== false)
    for (const q of now.questions.filter((x) => x.durable && x.status === "answered"))
      if (!(now.written || []).some((w) => w.q === q.id) || ev.actions.some((a) => a.q === q.id && a.type === "answer")) {
        const r = writeAdr(now.project, now, q.id, { consequences: "Demo ADR. A real agent writes the context, trade-offs and consequences." });
        written.push({ path: r.path, kind: "adr", q: q.id, number: r.number, title: q.title });
      }
  if (written.length) patchSession(session, { written });
}
