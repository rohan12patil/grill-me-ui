# grill-me-ui

A grilling interview is when your coding agent questions you about a plan, one decision at a
time, until nothing is left vague. This skill moves that interview out of the chat and onto a
page in your browser. Each question arrives as a card with lettered options, the agent's
recommendation and a rating for every option. You can answer in any order and talk through
any question in its own thread. **Send to agent** sends everything you've staged in one go.
At the end, the agent writes a design doc you can build from.

![A grill in progress in the light theme: a question card with a recommended option, rating chips, and the discussion panel](docs/screenshot.png)

![The same grill in the dark theme](docs/screenshot-dark.png)

The skill is one Node CLI and one page, with no dependencies and no build step. Any agent
that reads `SKILL.md` and has a shell can run it. It has been tested in Claude Code and
GitHub Copilot CLI.

## Install

You need Node 20 or newer. One command installs the skill for your user account, so it
works in every project and adds nothing to your repos:

```sh
npx skills add rohan12patil/grill-me-ui -g
```

It asks which agents to install for and copies only the skill's own files. To skip the
question, name the agents: `-a claude-code -a github-copilot -a codex -a gemini-cli -a cursor
-a opencode`. This installer needs Node 22.20 or newer. To update or remove the skill later,
run `npx skills update grill-me-ui` or `npx skills remove grill-me-ui`.

With the GitHub CLI instead:

```sh
gh skill install rohan12patil/grill-me-ui grill-me-ui --agent claude-code --scope user
gh skill install rohan12patil/grill-me-ui grill-me-ui --agent github-copilot --scope user
```

`--agent` also takes `codex`, `gemini-cli`, `cursor`, `opencode` and many others.

The first time the skill runs, your agent asks permission to run `node` (see Permissions
below). Then start a grill with `/grill-me-ui <topic>`.

### Install by hand

The skill is the `skills/grill-me-ui/` folder of this repo. Clone the repo and link that
folder into your agent's skills folder, under the name `grill-me-ui`. With a link,
`git pull` updates the skill.

```sh
git clone https://github.com/rohan12patil/grill-me-ui ~/src/grill-me-ui
mkdir -p ~/.claude/skills ~/.agents/skills
ln -s ~/src/grill-me-ui/skills/grill-me-ui ~/.claude/skills/grill-me-ui   # Claude Code
ln -s ~/src/grill-me-ui/skills/grill-me-ui ~/.agents/skills/grill-me-ui   # Copilot, Codex, Gemini CLI, Cursor, OpenCode
```

Most agents other than Claude Code read the shared `~/.agents/skills/` folder, so those two
links cover every agent listed under Agents below.

On Windows, use a junction in PowerShell. It works like a link and needs no admin rights:

```powershell
git clone https://github.com/rohan12patil/grill-me-ui $HOME\src\grill-me-ui
New-Item -ItemType Directory -Force $HOME\.claude\skills, $HOME\.agents\skills | Out-Null
New-Item -ItemType Junction -Path $HOME\.claude\skills\grill-me-ui -Target $HOME\src\grill-me-ui\skills\grill-me-ui
New-Item -ItemType Junction -Path $HOME\.agents\skills\grill-me-ui -Target $HOME\src\grill-me-ui\skills\grill-me-ui
```

To use it in one repository only, put the folder in that repo's skills folder from the Agents
table below. `.agents/skills/` works for every agent except Claude Code, which reads
`.claude/skills/`.

### Permissions

The skill runs `node` on its own CLI and writes small patch files to `<project>/.grill-me-ui/`.
Sessions are stored in `~/.grill-me-ui/`.

- Claude Code: allow `Bash(node:*)` and file edits in the project. A headless run looks like
  `claude -p "/grill-me-ui <topic>" --allowedTools "Bash(node:*)" Read Write Edit Glob Grep`.
- Copilot CLI: allow `shell(node:*)` and `write`. A headless run (`copilot -p`) also needs
  `--add-dir` for the skill folder and for `~/.grill-me-ui`. On Windows, Copilot CLI runs
  commands in PowerShell 7 (`pwsh`), not Windows PowerShell 5.1. You can install it with
  `winget install --id Microsoft.PowerShell --source winget`.

## Agents

Where each agent looks for skills, and how to start a grill in it.

| Agent | User folder | Project folder | Start a grill | Check it installed |
|---|---|---|---|---|
| Claude Code | `~/.claude/skills/` | `.claude/skills/` | `/grill-me-ui <topic>` | `/skills` |
| GitHub Copilot (CLI, VS Code, JetBrains) | `~/.copilot/skills/` or `~/.agents/skills/` | `.github/skills/`, `.claude/skills/` or `.agents/skills/` | `/grill-me-ui <topic>` in Copilot CLI, or "grill me ui: <topic>" in chat | `/skills list` |
| Codex (CLI, IDE) | `~/.agents/skills/` | `.agents/skills/` | `$grill-me-ui <topic>` | `/skills` |
| Gemini CLI | `~/.gemini/skills/` or `~/.agents/skills/` | `.gemini/skills/` or `.agents/skills/` | "grill me ui: <topic>", then allow the skill when Gemini asks | `/skills list` |
| Cursor | `~/.cursor/skills/` or `~/.agents/skills/` | `.cursor/skills/` or `.agents/skills/` | `/grill-me-ui <topic>` in Agent chat | the skills list in settings |
| OpenCode | `~/.config/opencode/skills/`, `~/.claude/skills/` or `~/.agents/skills/` | `.opencode/skills/`, `.claude/skills/` or `.agents/skills/` | `@grill-me-ui <topic>` or "grill me ui: <topic>" | |
| Anything else that reads `SKILL.md` | its skills folder | | "grill me ui: <topic>" | |

Every agent needs a shell tool and Node 20 or newer to run the skill. Claude Code listens for
Sends with its Monitor tool. The others start the page server in the background and wait for
each Send with `grill.mjs wait`, which `SKILL.md` explains.

If you install by hand, name the folder exactly `grill-me-ui`. Agents match it against the
`name` in `SKILL.md`.

## Try it without an agent

```sh
npm run demo
```

This opens a sample grill in your browser, with a script playing the agent, so you can try the
page without one. The script answers, discusses, explores and writes a sample glossary and ADR,
but it doesn't draw visuals. Press Ctrl+C to stop it.

## Use

```
/grill-me-ui <the plan, feature or workflow you want grilled>
```

The agent reads your code and docs before it asks anything. Then it opens the page and prints
its URL.

- **Answer:** click an option, or type your own answer and press **Stage text**. The
  recommended option has an outline. Keys `A` to `D` pick an option, and `J`/`K` move between
  questions.
- **Add docs:** drop files anywhere on the page, or use the **Add docs** button. It takes
  Markdown, text, code, Word (`.docx`), PDF and images, up to 25 MB each. PDF text needs
  `pdftotext` installed. The files go to the agent with your next Send. It summarises each one
  under **Sources** and tags the questions it affects. You can also attach a file to one
  question from its discussion panel, or paste a screenshot straight into its discussion or
  answer box: it is attached to that question as `screenshot-<date>-<time>.png`.
- **Discuss:** the right-hand panel holds a thread for each question. Your note goes with the
  next Send. Drag the divider to make the panel wider.
- **Defer** or **Reopen** a question at any time.
- **Explore deeper:** the agent replies right away with pros and cons for each option.
- **Visualize:** the agent draws one picture of the design so far. For a UI that's a clickable
  prototype, and for anything else a diagram. Leave feedback beside it and the agent redraws it.
- **Send to agent** (Ctrl/⌘ + Enter) sends everything you've staged. Staged work survives a
  reload.
- **Finish grill:** the agent writes the design doc, by default
  `docs/<date>-<topic>-design.md`, so each grill keeps its own.

Each question has an importance level (Skim, Check, Decide carefully or Your call) and a rating
for user experience, correctness, risk and running cost, so you can see where your attention matters most.

To pick up an unfinished grill, run `/grill-me-ui resume`. Anything you sent while the agent
was away gets replayed.

### Glossary and decision records

As terms settle, the agent adds them to `GLOSSARY.md`. When you settle a decision that is hard
to reverse or a real trade-off, it writes an Architecture Decision Record (ADR) in
`docs/adr/`, in the [MADR](https://adr.github.io/madr/) layout. `docs/adr/README.md` lists
every ADR with its status, so later grills and coding agents know which decisions still hold.
You can switch either record off under **Repo docs** on the page.

When you run several grills in one project, they share these files. ADR numbers carry on from
the last one and new terms merge into the glossary. If a later decision overturns an earlier
ADR, the old ADR is marked "superseded by" the new one, with a link both ways.

### Looks

There are two styles, each in light and dark: the default indigo one in Noto Sans, and
Terminal, which uses Roboto Mono with lime on near-black. The button at the right end of the
header cycles through all four, and hovering over it shows the current one. The page
remembers your choice. If the light or dark setting matches your system's, the page follows
the system again.

## How it works

```
agent ── patch ──▶ state.json ──poll──▶ page
agent ◀── serve stdout / wait ── events.jsonl ◀── Send ── page
```

The agent owns `state.json` and changes it only through `grill.mjs patch`, which sends just
what changed. The page owns `events.jsonl` and adds one line per Send. Neither writes to the
other's file.

- Claude Code runs `serve` under its persistent Monitor, so each Send wakes it.
- Copilot and other agents run `serve --detach` and loop on `wait`, which returns as soon as a
  Send arrives.

Sessions are stored outside your repo, in `~/.grill-me-ui/sessions/<project>/<id>/`. Set
`GRILL_ME_HOME` to move them. Inside the project, the skill only uses `.grill-me-ui/` for
short-lived patch files, and that folder ignores itself in git.

### Commands

The CLI is `bin/grill.mjs` inside the skill folder. The agent runs it; you rarely need to.

```
node bin/grill.mjs new      --topic T [--intent I] [--doc P] [--no-glossary] [--no-adr]
node bin/grill.mjs serve    --session DIR [--port N] [--open] [--detach]
node bin/grill.mjs url      --session DIR [--timeout S]
node bin/grill.mjs patch    --session DIR [--file P]          (stdin when --file is left out)
node bin/grill.mjs wait     --session DIR [--after N] [--timeout S]   (exit 3 on timeout)
node bin/grill.mjs pending  --session DIR
node bin/grill.mjs glossary --session DIR [--path P]
node bin/grill.mjs adr      --session DIR --q ID [--file P|-] [--supersedes N[,N]]
node bin/grill.mjs sessions [--all]
node bin/grill.mjs stop     --session DIR
```

### Security

The server listens on `127.0.0.1` only. It answers a request only when its `Host` is a
loopback name with the server's port, which blocks DNS rebinding, and it refuses writes from
other origins. The page runs under a strict Content Security Policy. The agent's visual is
served with `sandbox allow-scripts`, so its scripts can't read the session or send anything to
the agent. Fonts are bundled, so the page makes no outside requests.

## Development

```sh
npm test            # unit and CLI tests, no dependencies
npm run test:e2e    # drives the page in Chromium; needs the playwright package
```

## License

MIT. The bundled Noto Sans and Roboto Mono fonts in `ui/fonts/` are under the SIL Open Font
License 1.1 (`ui/fonts/OFL-*.txt`).
