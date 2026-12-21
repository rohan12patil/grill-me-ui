# Add Docs screen and Start screen

## Summary

grill-me-ui gets two new screens. The **Start screen** opens at the beginning of every grill and
captures what needs to be done, in a text box, along with any references. The **Docs screen**
opens from Add docs as a large panel for dragging in documents, images and videos. Both save
references inside the project that started the grill, in `docs/references/<date>-<topic>/`.

## Terms

- **Start screen:** the first screen of a grill, where the user says what needs to be done and
  can add references before any question is asked. Avoid: landing page, intake form.
- **Docs screen:** the screen that opens from Add docs, where the user drops in and reviews
  references. Avoid: upload dialog.
- **Reference:** a document, image, video or other file the user adds to a grill and that is kept
  in the project folder. Avoid: attachment, asset.

## Why

In the user's words: "make a UI screen which opens when I click on Add Docs wherein I can drag
drop documents, images, videos etc these can be saved as a reference inside the initiating
project folder", and "if I start the project or a grilling session then at first there must be a
UI screen which captures what needs to be done ..there can be a text box & also while doing so
user can add docs as well".

Today Add docs only opens the computer's file picker, uploads are stored outside the project, and
a grill goes straight to questions.

## Locked decisions

### References are saved in `docs/references/<date>-<topic>/` (Q1)

**References go in a normal folder next to the design doc, and the user decides what to commit.**
Recorded in [ADR 0001](adr/0001-where-in-the-project-should-references-be-saved.md).

| Option | User experience | Correctness | Risk | Running cost |
|---|---|---|---|---|
| **A. `docs/references/<date>-<topic>/`** | good | good | mixed | good |
| B. `.grill-me-ui/references/`, ignored by git | mixed | mixed | good | good |
| C. Split: documents in `docs/`, large files ignored by git | mixed | good | good | good |

- B lost because links from the design doc would work only on the machine that ran the grill.
- C lost because references would be split across two folders by type.

## Routine choices

- **The Start screen always appears (Q2).** If a topic was typed with the command, the text box is
  already filled in with it. The agent starts reading only after Start is pressed.
- **Videos are accepted up to 500 MB (Q3)** and written straight to disk. If `ffmpeg` is installed,
  still frames are saved for the agent to look at. If not, the video is kept and the page says it
  wasn't read.
- **Files reach the project on Send or Start (Q4).** Until then they wait in the session folder,
  and removing one leaves no trace in the project.
- **The Docs screen is a large panel over the page (Q5).** Closing it returns to the same question.
  It has a drop area, a list with previews for images and videos, and a line saying where files
  are saved.
- **The Start screen has a folded Options section (Q6)** with the design doc path and the switches
  for the glossary and decision records. With no topic, the grill is named from the first line of
  the text.
- **The Start screen is for new grills only (Q7).** `/grill-me-ui resume` stays as it is.
- **References over 100 MB are saved, with a warning, and kept out of git (Q8)** by listing each one
  in a `.gitignore` inside `docs/references/`. The design doc marks them as kept on the user's
  machine only.

## Verified facts

- Uploads are stored in the session folder under `~/.grill-me-ui/sessions/`, in `uploads/`, and
  listed in `uploads.json` (`lib/uploads.mjs`).
- Every file is capped at 25 MB and a grill at 50 uploads (`lib/uploads.mjs`). The server holds the
  whole file in memory while it uploads (`readBody` in `lib/server.mjs`), so 500 MB videos need a
  streaming path.
- Video isn't a known kind: `kindOf` returns `other` for it (`lib/extract.mjs`).
- No route serves an uploaded file back to the page. The Content Security Policy allows images from
  the page's own server and `data:` URLs only, so previews need a new route (`lib/server.mjs`).
- The server rejects action types it doesn't know, so Start needs a new one, or a change to an
  existing one (`validateActions` in `lib/server.mjs`).
- `new` fails without `--topic`, and the topic names the session folder and the design doc
  (`createSession` in `lib/session.mjs`).
- `SKILL.md` tells the agent to post round 1 before it opens the page. That order has to be reversed.

## Sources

No documents were uploaded. The repo files used were `skills/grill-me-ui/SKILL.md`,
`bin/grill.mjs`, `lib/uploads.mjs`, `lib/extract.mjs`, `lib/server.mjs`, `lib/session.mjs`,
`lib/state.mjs`, `ui/index.html`, `ui/app.js` and `ui/app.css`.

## Risks

- A private document can be committed by accident. The Docs screen must state the save location
  clearly, before anything is sent.
- Still frames miss sound and fast changes, so the agent may only partly understand a narrated
  recording. The page should say that frames were read, so nobody assumes the whole video was.
- Frames cost tokens, so the number per video needs a cap.
- Agents without a background monitor must keep waiting while the user fills in the Start screen,
  which can take longer than one `wait` timeout.

## Deferred

No question was deferred. Listing unfinished grills on the Start screen was turned down for now
(Q7). Reopen it if people lose track of old grills.

## Open threads

These weren't asked. The first build uses these defaults:

- **Number of frames per video:** one for every 5 seconds, up to 12, spread evenly.
- **Size limit for other files:** stays at 25 MB; only videos get 500 MB.
- **Files added in a question's discussion, including pasted screenshots:** saved to
  `docs/references/` too, since the glossary counts any file added to a grill as a reference.
- **Frames and extracted text:** kept in the session folder, so only the originals reach the project.
