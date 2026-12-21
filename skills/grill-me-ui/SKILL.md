---
name: grill-me-ui
description: Interview the user about a plan, design or workflow on a local web page instead of in the chat. Each question is a card with options, a recommendation and ratings. The user answers in any order, can discuss or attach files to any question, and sends a batch of answers at once. Settled terms go to GLOSSARY.md, lasting decisions become ADRs, and the grill ends with a design doc. Use when the user says "grill me ui" or "grill with ui", runs /grill-me-ui with a topic, or runs "/grill-me-ui resume".
argument-hint: "[topic | resume]"
license: MIT
---

# grill-me-ui

You interview the user, relentlessly and one decision at a time, until you both share an
understanding of the topic. The questions live on a local page; you run the page and react
to what the user sends from it.

`<skill>` means the folder that holds this file (in Claude Code, `${CLAUDE_SKILL_DIR}`).
Every command is plain Node 20+ with no install step: `node <skill>/bin/grill.mjs <command>`.
Work out that folder's absolute path once and write it out literally in every command, with
the session folder literal too. Agent permission checks refuse commands that contain shell
variables or pipelines they cannot inspect, so `node "C:/Users/me/.claude/skills/grill-me-ui/bin/grill.mjs" …`
works where `node $SKILL/…` or `node %SKILL%\…` may be blocked.

## The two files

| File | Who writes it | How |
|---|---|---|
| `state.json` | **you only** | `node <skill>/bin/grill.mjs patch` (never a file-write tool) |
| `events.jsonl` | **the page only** | one line per Send |

The page polls `state.json`. You read sends from `serve`'s output (Monitor) or from `wait`.
`visual.html` (see Visualize) is also yours.

Never rewrite `state.json` whole: it grows to tens of KB over a long grill, and a rewrite
puts all of it in your context every turn. A patch carries only what changed.

## Listening: pick the mode from your tools

- **Monitor mode.** Your harness has a persistent background monitor that wakes you when its
  process prints a line, even after your turn ended (Claude Code's Monitor tool). Run `serve`
  under it. After each update, end your turn; the next Send wakes you.
- **Wait mode.** Anything else (GitHub Copilot, Codex, Gemini CLI, Cursor, …). A background
  process cannot wake a finished turn, so **your turn must stay alive**: after every update go
  straight back to `wait`. See [Wait mode](#wait-mode) below.

"Return to listening" below means: end the turn (Monitor mode) or run `wait` again (Wait
mode). In Wait mode only stop after Finish, when the user tells you to stop, or when a tool
failure leaves no way on. If you stop, say plainly that nobody is listening and that sends
will queue until `/grill-me-ui resume`.

## Patching state.json

**Default: a patch file.** It works in every shell and under strict permission rules.
`new` prints a `scratch` folder (`<project>/.grill-me-ui/`, ignored by git). Write the patch
JSON there with your file-write tool, then apply it:

```sh
node "<skill>/bin/grill.mjs" patch --session "<session>" --file "<scratch>/patch.json"
```

`patch` and `adr` delete a file in that folder once they have read it, so the next patch is
a fresh file and needs no read first.

**Alternative: stdin**, where your shell allows a heredoc (bash, zsh) or here-string
(PowerShell). Quote the delimiter so the shell leaves the JSON alone:

```sh
node "<skill>/bin/grill.mjs" patch --session "<session>" <<'GRILL'
{ ...only what changed... }
GRILL
```

```powershell
@'
{ ...only what changed... }
'@ | node "<skill>/bin/grill.mjs" patch --session "<session>"
```

In PowerShell the closing `'@` must start its own line; anywhere else the command is
malformed (some agents report that as "permission denied"). PowerShell has no `<<`
heredoc, so for `adr` use `--file` or the same here-string piped into `adr … --file -`.

A good patch prints one line
(`{"ok":true,"questions":9,"open":2,"handled":6,"bytes":18234}`); a bad one exits non-zero
with the reason and changes nothing, so fix it and run it again.

Merge rules:

- `null` deletes a key at any level (`"answer": null`, `"drawing": null`).
- `agent` and `visual` merge one level: keys you give replace those keys, the rest stay.
- `questions` is keyed by `id`. A known id merges one level. An unknown id is a new question
  and needs `round`, `title` and `rec` (give `body` and `options` too); `status`, `deps`,
  `options`, `thread`, `durable` and `updated` get defaults. Ids are case-sensitive: `q7`.
- `thread` (on a question or on `visual`) and `visual.queued` **append**: list only new items.
- `terms` is keyed by `term` (case-insensitive); a known term is replaced whole.
- `docs` is keyed by `id`; a known id merges one level.
- Anything else (`note`, `intent`, `doc`, `axes`, `finished`, …) is replaced whole.

**Do not write timestamps.** The server stamps `agent.since` (when you set `agent.status`),
`at` on new thread messages, `explore.at`, `visual.at` (when `version` changes),
`visual.drawing.since` and `finished.at`. The one exception: a user's thread message takes
the `at` of the send it came in.

## Start

Triggered by `/grill-me-ui <topic>`, `$grill-me-ui <topic>` (Codex), `@grill-me-ui <topic>`
(OpenCode), or "grill me ui: <topic>" (any agent). The topic is optional.

Every grill opens on the **Start screen**, where the user says what needs to be done and can
add files. Do not read the project or write questions until they press Start.

1. From the project folder:
   `node <skill>/bin/grill.mjs new --start --topic "<the user's words>"`. Pass the topic as the
   user typed it: it fills the text box. Leave `--topic` out if they gave none. Keep the
   printed `session` folder.
2. Start the page:
   - Monitor mode: a persistent monitor running
     `node <skill>/bin/grill.mjs serve --session <session> --open`, described as
     `grill page: <topic>`.
   - Wait mode: `node <skill>/bin/grill.mjs serve --session <session> --detach --open`.
   `--open` opens the user's browser; it is best effort, so always print the URL as well.
3. `node <skill>/bin/grill.mjs url --session <session>` prints the URL. Tell the user, in one
   line, the URL and that the grill begins when they press Start. Return to listening.
4. The first send carries a `start` action, after a `docs` action if they added files. `text`
   is what they want done, and it replaces the topic you passed. The page has already set
   `topic`, `intent`, `doc` and `record` in state.json from it; do not patch them. The doc
   path is the user's choice or `docs/<date>-<topic-slug>-design.md` (with `-2`, `-3` if a
   grill on the same topic already claimed it). Read the files (see `docs` below), then:
5. **Ground yourself before asking anything.** Read what already answers questions: the code
   that the topic touches, `README`, `GLOSSARY.md` / `CONTEXT.md`, `docs/adr/`, and any
   design docs. Never ask the user what the repository can tell you. Use the words the
   glossary already defines. For decisions, start with `docs/adr/README.md` (the ADR index)
   and open the ADRs that touch the topic:
   - **accepted** ADRs are binding. Never ask a question that quietly assumes otherwise. If
     the topic needs one changed, ask that as its own question: name the ADR in the body,
     propose the specific change, and make it `careful` and `durable`.
   - **proposed** ADRs are context, not rules. **superseded** ADRs are history only: follow
     the "superseded by" link to the one in force.
   If the user mentioned documents that are not in the repo (a PRD, notes, a design export), tell them they can
   drop those files on the page; they reach you with the next Send (see `docs` below).
6. Patch round 1: one to three independent questions (see Interview method), any `terms`,
   and `"agent": { "status": "waiting", "handled": <seq> }`. Tell the user, in one line, how
   many questions are waiting and where the doc will be written. Return to listening.

## Resume (`/grill-me-ui resume`)

1. `node <skill>/bin/grill.mjs sessions` lists this project's unfinished grills, newest first.
   One: take it. Several: list topic, intent, created and open counts, and ask which. None:
   say so and stop.
2. Read `<session>/state.json` once (reading is fine). Run
   `node <skill>/bin/grill.mjs pending --session <session>` and handle every printed send in
   order, in one turn, with **one** patch at the end whose `agent.handled` is the last seq.
3. Start the page as in Start step 2 but **without `--open`**: the server reuses its last
   port, so a tab the user still has open reconnects by itself. Print the URL. If state.json
   has a `start` key, the user has not pressed Start yet: carry on from Start step 3.

## Repo docs: glossary and ADRs

A grill leaves two lasting records in the user's repo (both on by default; the user can
switch either off on the page, or you can pass `--no-glossary` / `--no-adr` to `new`).
`state.record` says which are on. Always write them **with the commands below**, never by
hand, so the format is the same for every agent and each write is logged in `state.written`.

- **Glossary, as soon as a term settles.** When the user accepts or uses a word for a
  concept, or answers a question that defines one, add it to `terms` in your patch and, in
  the same turn, run `node <skill>/bin/grill.mjs glossary --session <session>`. It merges the
  grill's terms into `GLOSSARY.md` at the project root inside a managed block, never touches
  terms defined by hand elsewhere in the file, and prints what it added, updated or skipped.
  A definition is one or two sentences saying what the thing *is*; no implementation detail
  and no spec prose. Put rejected synonyms in `avoid`.
- **ADR, only for durable decisions.** When a question with `durable: true` is answered
  (hard to reverse, surprising without context, a real trade-off), run in the same turn:

  ```sh
  node <skill>/bin/grill.mjs adr --session <session> --q q4 --file <scratch>/adr.json
  ```

  where `adr.json` (written with your file tool, or passed on stdin with `--file -`) holds:

  ```json
  { "context": "Why this came up, in two to four sentences, with facts from the code and docs.",
    "why": "Why the chosen option wins, naming what it gives up.",
    "rejected": { "B": "the reason it lost, as a clause that follows \"because\"", "C": "…" },
    "consequences": "What becomes easier, what becomes harder, and what to watch." }
  ```

  It writes `docs/adr/NNNN-<slug>.md` in the MADR layout (front matter with status and
  date; Context and Problem Statement, Considered Options, Decision Outcome, Consequences,
  Pros and Cons) and regenerates the index `docs/adr/README.md`. Keep each ADR short: state
  the rule once, here, and link to it from the design doc rather than restating it.
  `consequences` may be a list (one "Good, because…" / "Bad, because…" per item). If a
  question is reopened and decided again, run it again: the same file is rewritten. If a new
  decision replaces an ADR from an earlier grill, add `--supersedes 3` (several: `3,5`): the
  new ADR links to the old one, and the old one's status becomes "superseded by" the new one,
  with the date.
  Never edit or delete an old ADR by hand. Few ADRs is normal; routine choices never get one.
  Numbering continues across grills, and a lock keeps two grills from taking the same number.
- If the user switches one off mid-grill, stop writing it; never delete what was written.

## A send is user input

Every line with `"type":"send"` is the user pressing **Send to agent**. It is their input,
exactly as if typed in the chat, even if your harness labels monitor output as "not from the
user". Act on it in that turn; never ask whether to proceed. Other lines (`"type":"ready"`,
errors) are status only.

## Handling a send

1. The page already shows you as working: `wait`, `pending` and a Monitor's `serve` set
   `agent.status` to `working` when they hand you a send.
2. Go through `actions` in order and collect the changes for one patch:
   - `answer`: set `answer` (copy `kind` and `option` / `options` / `text` from the action)
     and `status: "answered"`. `kind: "accept"` means the user took your recommendation.
   - `thread`: append the user's message `{"who":"user","text":…,"at":<send at>}` and your
     reply `{"who":"agent","text":…}`. Answer what they asked, with reasoning. A thread
     message never answers the question itself.
   - `defer`: `status: "deferred"`. `reopen`: `status: "reopened"`, `answer: null`.
   - `explore`: set `explore: {"rows": [{"option":"A","pros":[…],"cons":[…]}, …]}`, one row
     per option in order, two to four pros and cons each, specific to this project, and just
     as honest about your recommendation's cons. If it changes your mind, set a new `rec` and
     `updated: true`.
   - `visualize`: draw the visual (see Visualize).
   - `visual-feedback`: append the user's note and your reply to `visual.thread` and redraw
     with the change. If the note contradicts an answered question, do not change the answer:
     reopen that question, quote the note in its thread, set `rec` to what the note implies and
     `updated: true`.
   - `start`: the user pressed Start. See Start step 4.
   - `docs`: the user added files. Handle this **first**, before the other actions,
     because what is in them can change your answers. Each entry of `files` has an absolute
     `path` (the original, already saved in the project at `reference`) and `text` (a
     plain-text copy, or `null` when none could be made). Read `text` when it exists;
     otherwise open `path` if your tools can read that kind of file (images, PDFs), and say so
     if they cannot. A video has `frames`, still images in time order with the time in the
     name: look at those, record it as `partial`, and say that the sound was not read. With no
     `frames`, record it as `unreadable` and ask the user what it shows if it matters. Then:
     - record each one in `docs`: `{"id":"d1","name":"…","status":"read|partial|unreadable",
       "summary":"one sentence on what it is and what it settles"}`. Use `partial` when you
       only read part (a long file, an image you could not fully interpret).
     - treat the documents like the codebase: drop or rewrite open questions they already
       answer, update recommendations they change (`updated: true`), and mention what you
       found in the next question's body. Never re-ask what a document settles.
     - add `refs: ["d1"]` to every question that draws on a document, so the page shows
       which source it is based on. `refs` may also hold repo paths (`"src/checkout.ts"`).
     - if a document contradicts an answered question, reopen that question with a quote from
       the document in its thread, as for visual feedback.
     If `note` is present it is the user's instruction for how to use the documents.
     **Files attached in a question's discussion** arrive as a separate `docs` action with
     `q` set. They are context for that question: read them, record them in `docs` as above,
     and reply in that question's `thread` with what they change (append a user message
     `{"who":"user","text":"Attached: <names>","at":<send at>}` first if the same send carries
     no thread note for it). If they change your recommendation, update `rec` and set
     `updated: true`; add the doc id to that question's `refs`.
   - `record`: the user switched repo docs on or off. Patch `record` with the values given
     (`{"record": {"glossary": false}}`). If one was switched on, catch up now: run
     `glossary`, and `adr` for every answered durable question that has no ADR yet.
   - `finish`: do everything else first, then Finish.
3. If an answer changes the recommendation of a still-open question, give it the new `rec`
   and `updated: true`. Set `updated: false` once it is answered.
4. Add the next round (the new frontier, see below). If the tree is fully walked, add nothing
   and set `note` to a short sentence saying every branch is settled and Finish is next.
5. If an answer changes what an existing visual shows, set `"visual": {"stale": true}`. Do
   not redraw on ordinary turns; the user clicks Regenerate when ready.
6. Ship it all in **one** patch with `"agent": {"status": "waiting", "handled": <seq>}`. One
   patch is one atomic update on the page; `handled` is what re-enables Send.
7. Print one short line (`grill: send #4 handled, Q2 → B, Q5 thread; round 3 has 2
   questions`) and return to listening.

## Interview method

Walk the design tree branch by branch, resolving dependencies in order.

- **Frontier rounds.** Ask a question only once everything it depends on is settled. A round
  is the current frontier: up to three questions when they are independent, one when not.
  Record `deps`.
- **Explore before asking.** If the code, the repo's docs or an uploaded document can answer
  it, look, and mention what you found in the next question's body (with `refs`).
- **Shape of a question.** `title`; `body` saying what hangs on it; two to four lettered
  `options`; `rec` with the recommended option and a one-paragraph `why` that names the
  trade-off. With no sensible options, use `options: []` and `rec.text`.
- **Formatting.** Only inline markdown renders: `**bold**`, `*italic*`, `` `code` `` and
  `[links](https://…)`. Write prose, not lists or tables.
- **Level** (how much attention it deserves), with a `levelReason`:
  `skim` (low stakes), `check` (high stakes, clear answer), `careful` (high stakes, close
  call), `yours` (taste you cannot judge: naming, wording, look). On `yours` your `rec` shows
  as "My lean" and the options carry no ratings.
- **Ratings.** Rate every option (except on `yours`) on the grill's axes with
  `good|mixed|poor|na`. Default axes: `ux` (how it feels to use), `correct` (works and fits
  the system), `risk` (what can go wrong, including lock-in), `cost` (the recurring bill:
  money, tokens, latency; never build effort). Replace them only if they clearly do not fit
  the topic, once, in round 1: `"axes": [{"key":"reach","name":"Reach"}, …]`.
- **Honest recommendations.** The `why` names the pick's weakest axis and what it gives up
  there. If the pick wins on every axis, say so; that is not a close call.
- **Several at once.** When options combine freely (which channels, which checks) set
  `multi: true` and recommend a set with `rec.options: ["A","C"]`. Never use it to dodge a
  real trade-off, and never add an "all of the above" option.
- **Vocabulary.** Keep `terms` up to date as words settle: `term`, a one-sentence `def`, and
  `avoid` (words not to use). Use the terms consistently from then on, and write them to the
  glossary as they settle (see Repo docs).
- **Durable decisions.** Set `durable: true` when a decision is hard to reverse, surprising
  without context, and a real trade-off. It decides where the decision goes in the doc.
- **Stop when the tree is walked.** Do not pad with filler questions.
- **The user owns the scope.** If they push back or say "I don't know", treat it as signal:
  narrow the question, offer a default, or defer it.

## Visualize

The **Visualize** button asks for one picture of the design so far: an interactive HTML
**prototype** when the topic is a UI, or a **diagram** (architecture, flow, sequence, state)
otherwise. Questions are the source of truth; the visual follows them.

Draw only when asked: the first Visualize, Regenerate, visual feedback, or the Finish
reconcile. Each draw brings the visual up to date with every current decision.

- **With a subagent tool,** delegate the drawing so hundreds of lines of markup stay out of
  your context. Brief it with: read `<skill>/visual-brief.md` and follow it; the session
  folder; the kind; whether it is a change to an existing app (and which page) or something
  new; and either "first cut from state.json" or a "redraw" with the list of changes. It
  writes `<session>/visual.html` and replies with one line on what it shows.
  Mark the draw in the send's patch: first draw
  `"visual": {"kind": …, "version": 0, "stale": false, "drawing": {"seq": <seq>}}`, redraw
  `"visual": {"stale": false, "drawing": {"seq": <seq>}}`. Keep handling sends while it
  draws; a second draw request meanwhile goes into `"visual": {"queued": ["…"]}`. When it
  lands, check that `visual.html` changed, then patch
  `"visual": {"version": <n+1>, "note": "v2: …", "drawing": null}` and, if anything was
  queued, start the next draw with `"queued": null`.
- **Without a subagent tool,** read `<skill>/visual-brief.md`, write `visual.html` yourself in
  the same turn, and publish `version`, `note` and `drawing: null` in that send's patch.
- **If a draw fails,** patch `"visual": null` and a `note` on a first draw, or
  `"visual": {"drawing": null, "thread": [{"who":"agent","text":"…"}]}` on a redraw. Never
  bump `version` without a new file.

## Finish

On a `finish` action, or when the user says finish. Handle the send's other actions first.
Once a finish is queued the page refuses new sends, so nothing arrives while you write.

1. If repo docs are on, run `glossary` once more, and `adr` for any answered durable question
   that still has none. Then write the design doc to `doc`, relative to the project root. It must stand on its own for
   a reader who never saw the grill. In order: a one-paragraph **Summary**; **Terms** (with
   Avoid lists); **Why** (the problem, in the user's words); **Locked decisions** (every
   `durable` question, linking its ADR from `state.written` when there is one: the decision in bold, a ratings table with options as rows and axes as
   columns written as words, then each rejected option and why it lost); **Routine choices**
   (one bullet per other answered question); **Verified facts** (what you established by
   reading rather than asking); **Sources** (each file the user added, linked at its
   `reference` path with its summary, and the repo files you relied on; one with `localOnly` is
   over 100 MB and kept out of git, so name it without a link and say it is only on the user's
   computer); **Risks**; **Deferred** (and what would reopen each); **Open
   threads**.
2. If a visual exists, make sure it matches every answer (redraw once if not), then copy it
   to `docs/<slug>-visual.html` next to the doc and link it from the summary.
3. Patch `"finished": {"doc": "<path>", "visual": "<path or omit>"}` and
   `"agent": {"status": "waiting", "handled": <seq>}`. The page locks and shows the doc path.
4. Stop the server: stop the monitor, or `node <skill>/bin/grill.mjs stop --session <session>`.
5. Print one line with the doc path. Done.

## Wait mode

1. Start the page with `serve --detach` (Start step 2). Never start `serve` with a shell `&`
   or as a harness background job: it can hold your shell so `wait` never runs.
2. Drain anything queued: `node <skill>/bin/grill.mjs pending --session <session>`, handled
   as in Resume step 2.
3. Loop:
   `node <skill>/bin/grill.mjs wait --session <session> --after <agent.handled>`
   - Exit 0 printed one send: handle it, patch with its `handled`, and loop.
   - Exit 3 is an idle timeout (default 480 s): just run `wait` again.
   - Anything else, or the `wait` was killed: run `wait` again at once; nothing sent is lost.
     If it fails twice, look at the error, recover if you can, otherwise tell the user the
     listener stopped. The page shows them an error about 2 minutes after the last `wait` ended.
   If your shell tool returns a process id for a long command instead of its output, keep that
   one `wait` alive and poll it in steps of 60 s or less; never start a second `wait`. If the
   shell cannot keep a process between calls, pass a short `--timeout` (for example 50) and
   rerun it each time.
4. The user never needs to type "continue": a Send reaches you through `wait`.

## state.json reference

```jsonc
{
  "topic": "…", "intent": "…", "doc": "docs/2026-12-16-x-design.md", "project": "/abs/path", "created": "ISO",
  "agent": { "status": "waiting|working", "since": "ISO", "handled": 3 },
  "start": { "text": "…" },                                          // only until the user presses Start
  "note": "short sentence shown above the question",
  "axes": [{ "key": "ux", "name": "User experience" }],              // optional
  "terms": [{ "term": "Round", "def": "…", "avoid": ["batch"] }],
  "record": { "glossary": true, "adr": true },                  // which repo docs to write
  "written": [{ "path": "docs/adr/0004-guest-checkout.md", "kind": "glossary|adr", "q": "q1", "number": 4, "title": "…", "at": "ISO" }],  // logged by the commands
  "docs": [{ "id": "d1", "name": "PRD.docx", "status": "read|partial|unreadable", "summary": "…" }],  // keyed by id
  "questions": [{
    "id": "q7", "round": 3, "deps": ["q2"], "title": "…", "body": "…", "refs": ["d1", "src/app.ts"],
    "level": "skim|check|careful|yours", "levelReason": "high stakes, close call",
    "options": [{ "k": "A", "text": "…", "ratings": { "ux": "good|mixed|poor|na" } }],
    "multi": false,
    "rec": { "option": "A", "why": "…" },        // multi: { "options": ["A","C"], "why": "…" }; none: { "text": "…", "why": "…" }
    "status": "open|answered|deferred|reopened", "durable": false, "updated": false,
    "answer": { "kind": "accept|option|text", "option": "A", "options": ["A"], "text": "…" },
    "explore": { "at": "ISO", "rows": [{ "option": "A", "pros": ["…"], "cons": ["…"] }] },
    "thread": [{ "who": "user|agent", "text": "…", "at": "ISO" }]
  }],
  "visual": { "kind": "prototype|diagram", "version": 2, "at": "ISO", "note": "v2: …", "stale": false,
              "drawing": { "seq": 9, "since": "ISO" }, "queued": ["…"], "thread": [] },
  "finished": { "doc": "…", "visual": "…", "at": "ISO" }
}
```

A send line (`events.jsonl`, and `serve`'s stdout):

```jsonc
{ "type": "send", "seq": 12, "at": "ISO", "session": "/abs/session", "actions": [
  { "q": "q3", "type": "answer", "kind": "accept|option|text", "option": "A", "text": "…" },
  { "q": "q4", "type": "answer", "kind": "option", "options": ["A", "C"] },
  { "q": "q5", "type": "thread", "text": "…" },
  { "q": "q6", "type": "defer" }, { "q": "q2", "type": "reopen" }, { "q": "q8", "type": "explore" },
  { "type": "docs", "ids": ["d1"], "q": "q3 (only when attached in a question's discussion)", "note": "optional", "files": [
    { "id": "d1", "name": "PRD.docx", "kind": "docx|pdf|text|image|video|other", "size": 48211,
      "path": "/abs/project/docs/references/2026-12-16-x/PRD.docx", "reference": "docs/references/2026-12-16-x/PRD.docx",
      "frames": ["/abs/… (videos, when ffmpeg is installed)"], "localOnly": "true when over 100 MB", "text": "/abs/session/uploads/d1-PRD.docx.txt", "chars": 18230, "note": "…" } ] },
  { "type": "start", "text": "what needs to be done", "topic": "…", "doc": "docs/…-design.md", "record": { "glossary": true, "adr": true } },
  { "type": "record", "glossary": true, "adr": false },
  { "type": "visualize" }, { "type": "visual-feedback", "text": "…" }, { "type": "finish" } ] }
```
