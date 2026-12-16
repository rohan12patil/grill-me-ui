# grill-me-ui

An agent skill that moves a **grilling interview** out of the chat and onto a local browser
page. Your coding agent asks its questions as cards, each with lettered options, a
recommendation and a quick rating of every option. You answer in any order, discuss any one
question in its own thread, and press **Send to agent** to ship everything you staged as one
turn. When every branch is settled, the agent writes a design doc you can build from.

![A grill in progress: a question card with a recommended option, rating chips, and the discussion panel](docs/screenshot.png)

It is small on purpose: one Node CLI, one page, no dependencies and no build step. It works
with any agent that reads `SKILL.md` and has a shell, including **Claude Code** and
**GitHub Copilot**.

## Install

Put this folder where your agent looks for skills, named `grill-me-ui`. A symlink keeps
`git pull` as the way to update. Node 20 or newer is the only requirement.

```sh
git clone https://github.com/rohan12patil/grill-me-ui ~/src/grill-me-ui

mkdir -p ~/.claude/skills ~/.copilot/skills ~/.agents/skills
# Claude Code
ln -s ~/src/grill-me-ui ~/.claude/skills/grill-me-ui
# GitHub Copilot (CLI, VS Code, JetBrains)
ln -s ~/src/grill-me-ui ~/.copilot/skills/grill-me-ui
# Codex, Cursor and others that read the shared folder
ln -s ~/src/grill-me-ui ~/.agents/skills/grill-me-ui
```

On Windows (PowerShell), a junction does the same job and needs no admin rights:

```powershell
git clone https://github.com/rohan12patil/grill-me-ui $HOME\src\grill-me-ui
New-Item -ItemType Directory -Force $HOME\.claude\skills, $HOME\.copilot\skills | Out-Null
# Claude Code
New-Item -ItemType Junction -Path $HOME\.claude\skills\grill-me-ui -Target $HOME\src\grill-me-ui
# GitHub Copilot
New-Item -ItemType Junction -Path $HOME\.copilot\skills\grill-me-ui -Target $HOME\src\grill-me-ui
```

To share it with one repository instead, put it in that repo's `.claude/skills/`,
`.github/skills/` or `.agents/skills/` folder. Copilot CLI reads all three; Claude Code reads
`.claude/skills/`. In Copilot CLI, `/skills list` confirms the skill was found.

**Permissions.** The skill runs `node` on its own CLI and writes patch files into
`<project>/.grill-me-ui/`. Sessions live in `~/.grill-me-ui/`.
- Claude Code: allow `Bash(node:*)` and file edits in the project. For headless runs, use
  `claude -p "/grill-me-ui <topic>" --allowedTools "Bash(node:*)" Read Write Edit Glob Grep`.
- Copilot CLI: allow `shell(node:*)` and `write`. A headless run (`copilot -p`) also needs
  `--add-dir` for the skill folder and for `~/.grill-me-ui`. On Windows, Copilot CLI runs
  commands in PowerShell 7 (`pwsh`), not Windows PowerShell 5.1. Install it with
  `winget install --id Microsoft.PowerShell --source winget`.

| Agent | User folder | Project folder | Start a grill |
|---|---|---|---|
| Claude Code | `~/.claude/skills/` | `.claude/skills/` | `/grill-me-ui <topic>` |
| GitHub Copilot | `~/.copilot/skills/` | `.github/skills/` | `/grill-me-ui <topic>` in Copilot CLI, or "grill me ui: <topic>" in chat |
| Codex | `~/.agents/skills/` | `.agents/skills/` | `$grill-me-ui <topic>` |
| Anything else that reads `SKILL.md` | its skills folder | | "grill me ui: <topic>" |

The folder name must be exactly `grill-me-ui`, because agents match it against the `name`
in `SKILL.md`.

## Try it without an agent

```sh
npm run demo
```

This opens a sample grill in your browser with a scripted stand-in for the agent, so you can click through every feature. Press Ctrl+C to stop it.

## Use

```
/grill-me-ui <the plan, feature or workflow you want grilled>
```

The agent reads your code and docs first, then opens the page and prints its URL.

- **Answer** by clicking an option (the recommended one is outlined) or writing your own
  answer and pressing **Stage text**. Keys `A`–`D` pick an option, `J`/`K` move between
  questions.
- **Add docs** by dropping files anywhere on the page or with the **Add docs** button:
  Markdown, text, code, Word (`.docx`), PDF (text extracted when `pdftotext` is installed)
  and images, up to 25 MB each. They go to the agent with your next Send; it reads them,
  summarises each under **Sources**, and tags the questions they inform.
- **Repo docs**: as terms settle the agent adds them to `GLOSSARY.md`, and each durable
  decision (hard to reverse, surprising, a real trade-off) gets an ADR in `docs/adr/`. Both
  are written by the skill's own commands, listed on the page, and can be switched off there.
  Several grills in one project share them: ADR numbers carry on, the glossary merges, and a
  decision that overturns an earlier ADR marks that one "superseded by" the new one. ADRs use
  the [MADR](https://adr.github.io/madr/) layout, and `docs/adr/README.md` indexes them with
  their status so later agents know which decisions are binding.
- **Discuss** any question in the right-hand panel. The note goes with your next Send.
- **Defer** or **Reopen** a question at any time.
- **Explore deeper** asks the agent for a pros and cons table of that question's options,
  right away.
- **Visualize** asks for one picture of the design so far: a clickable prototype for a UI,
  a diagram for anything else. Leave feedback beside it and it is redrawn.
- **Send to agent** (Ctrl/⌘ + Enter) ships everything staged as one turn. Staged work
  survives a reload.
- **Finish grill** has the agent write the design doc (default `docs/<date>-<topic>-design.md`, so every grill keeps its own).

Each question carries an **importance level** (Skim, Check, Decide carefully, Your call) and
rating chips for user experience, correctness, risk and running cost, so you know where to
spend your attention.

Two styles, the default indigo look and **Terminal** (monospace, lime on near-black), each in light and dark. One button at the right end of the header cycles through all four: default light, default dark, Terminal light, Terminal dark. The button shows only a sun or moon; hover it to see the current style. When the scheme matches your system's, the page follows the system again. The choice is remembered across grills and applied before the first paint.

To pick an unfinished grill back up: `/grill-me-ui resume`. Anything you sent while the agent
was away is replayed.

## How it works

```
agent ── patch ──▶ state.json ──poll──▶ page
agent ◀── serve stdout / wait ── events.jsonl ◀── Send ── page
```

The agent owns `state.json` and changes it only through `grill.mjs patch`, sending just what
changed; the page owns `events.jsonl` and appends one line per Send. Nobody writes the
other's file.

- **Claude Code** runs `serve` under its persistent Monitor, so each Send wakes it.
- **Copilot and other agents** run `serve --detach` and loop on `wait`, which returns the
  moment a Send lands.

Sessions live outside your repo, in `~/.grill-me-ui/sessions/<project>/<id>/` (override with
`GRILL_ME_HOME`), so there is nothing to gitignore.

### Commands

```
node bin/grill.mjs new      --topic T [--intent I] [--doc P]
node bin/grill.mjs serve    --session DIR [--port N] [--open] [--detach]
node bin/grill.mjs url      --session DIR [--timeout S]
node bin/grill.mjs patch    --session DIR [--file P]          (patch on stdin by default)
node bin/grill.mjs wait     --session DIR [--after N] [--timeout S]   (exit 3 on timeout)
node bin/grill.mjs pending  --session DIR
node bin/grill.mjs glossary --session DIR [--path P]
node bin/grill.mjs adr      --session DIR --q ID [--file P|-]   (JSON: context, why, rejected, consequences)
node bin/grill.mjs sessions [--all]
node bin/grill.mjs stop     --session DIR
```

### Security

The server listens on `127.0.0.1` only and answers only requests whose `Host` is a loopback
name with its port, which blocks DNS rebinding. Writes from another origin are refused. The
page runs under a strict Content Security Policy, and the agent's visual is served with
`sandbox allow-scripts`, so its scripts cannot read the session or send to the agent.

## Development

```sh
npm test            # unit and CLI tests, no dependencies
npm run test:e2e    # drives the page in Chromium; needs the playwright package
```

## License

MIT. The bundled Noto Sans and Roboto Mono fonts in `ui/fonts/` are under the SIL Open Font
License 1.1 (`ui/fonts/OFL-*.txt`).
