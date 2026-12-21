# grill-me-ui reference

The [README](../README.md) covers installing and using the skill. This page has the rest.

## Install

The `npx skills` installer asks which agents to install for and copies only the skill's own
files. To skip the question, name the agents: `-a claude-code -a github-copilot -a codex -a
gemini-cli -a cursor -a opencode`. To update or remove the skill later, run
`npx skills update grill-me-ui` or `npx skills remove grill-me-ui`.

### With the GitHub CLI

```sh
gh skill install rohan12patil/grill-me-ui grill-me-ui --agent claude-code --scope user
gh skill install rohan12patil/grill-me-ui grill-me-ui --agent github-copilot --scope user
```

`--agent` also takes `codex`, `gemini-cli`, `cursor`, `opencode` and many others.

### By hand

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
links cover every agent in the table below.

On Windows, use a junction in PowerShell. It works like a link and needs no admin rights:

```powershell
git clone https://github.com/rohan12patil/grill-me-ui $HOME\src\grill-me-ui
New-Item -ItemType Directory -Force $HOME\.claude\skills, $HOME\.agents\skills | Out-Null
New-Item -ItemType Junction -Path $HOME\.claude\skills\grill-me-ui -Target $HOME\src\grill-me-ui\skills\grill-me-ui
New-Item -ItemType Junction -Path $HOME\.agents\skills\grill-me-ui -Target $HOME\src\grill-me-ui\skills\grill-me-ui
```

Name the folder exactly `grill-me-ui`: agents match it against the `name` in `SKILL.md`.

To use the skill in one repository only, put the folder in that repo's skills folder from the
table below. `.agents/skills/` works for every agent except Claude Code, which reads
`.claude/skills/`.

## Agents

| Agent | User folder | Project folder | Start a grill | Check it installed |
|---|---|---|---|---|
| Claude Code | `~/.claude/skills/` | `.claude/skills/` | `/grill-me-ui <topic>` | `/skills` |
| GitHub Copilot (CLI, VS Code, JetBrains) | `~/.copilot/skills/` or `~/.agents/skills/` | `.github/skills/`, `.claude/skills/` or `.agents/skills/` | `/grill-me-ui <topic>` in Copilot CLI, or "grill me ui: <topic>" in chat | `/skills list` |
| Codex (CLI, IDE) | `~/.agents/skills/` | `.agents/skills/` | `$grill-me-ui <topic>` | `/skills` |
| Gemini CLI | `~/.gemini/skills/` or `~/.agents/skills/` | `.gemini/skills/` or `.agents/skills/` | "grill me ui: <topic>", then allow the skill when Gemini asks | `/skills list` |
| Cursor | `~/.cursor/skills/` or `~/.agents/skills/` | `.cursor/skills/` or `.agents/skills/` | `/grill-me-ui <topic>` in Agent chat | the skills list in settings |
| OpenCode | `~/.config/opencode/skills/`, `~/.claude/skills/` or `~/.agents/skills/` | `.opencode/skills/`, `.claude/skills/` or `.agents/skills/` | `@grill-me-ui <topic>` or "grill me ui: <topic>" | |
| Anything else that reads `SKILL.md` | its skills folder | | "grill me ui: <topic>" | |

Every agent needs a shell tool and Node 20 or newer. Claude Code listens for Sends with its
Monitor tool. The others start the page server in the background and wait for each Send with
`grill.mjs wait`, which `SKILL.md` explains.

## Permissions

The skill runs `node` on its own CLI and writes small patch files to `<project>/.grill-me-ui/`.
Sessions are stored in `~/.grill-me-ui/`.

- Claude Code: allow `Bash(node:*)` and file edits in the project. A headless run looks like
  `claude -p "/grill-me-ui <topic>" --allowedTools "Bash(node:*)" Read Write Edit Glob Grep`.
- Copilot CLI: allow `shell(node:*)` and `write`. A headless run (`copilot -p`) also needs
  `--add-dir` for the skill folder and for `~/.grill-me-ui`. On Windows, Copilot CLI runs
  commands in PowerShell 7 (`pwsh`), not Windows PowerShell 5.1. You can install it with
  `winget install --id Microsoft.PowerShell --source winget`.

## The page

- **Start screen:** every grill begins here. The topic you typed, if any, is already in the
  text box. **Options** sets where the design doc goes and switches the glossary and decision
  records on or off. The agent starts reading when you press **Start**.
- **Docs and screenshots:** use **Add docs**, or drop files anywhere on the page. It takes
  Markdown, text, code, Word (`.docx`), PDF and images up to 25 MB each, and videos up to
  500 MB. PDF text needs `pdftotext` installed. For a video the agent looks at up to 12 still
  frames, which needs `ffmpeg` installed; the sound isn't read. The agent summarises each file under **Sources** and tags the
  questions it affects. Files attached in a question's discussion, or screenshots pasted into
  its text boxes, go to that question. A pasted screenshot is named
  `screenshot-<date>-<time>.png`.
- **Ratings:** each option is rated on user experience, correctness, risk and running cost.
- **Explore deeper:** the agent replies right away with pros and cons for each option.
- **Visualize:** the agent draws one picture of the design so far: a clickable prototype for a
  UI, a diagram for anything else. Leave feedback beside it and the agent redraws it.
- **Progress:** the bar at the top of the question list counts answered, staged and deferred
  questions. Questions that arrive while you work are marked NEW until you open them.
- **If the agent stops listening,** a red bar says so about 30 seconds later, with the time it
  was last seen and the command to run in its chat: `/grill-me-ui resume`. What you send in the
  meantime is saved. Once you press **Finish grill** there is nothing left for you to do: the
  page says you can close the tab, and the agent writes the doc whether it is open or not. The
  page also says when it loses its own server, and when a working agent
  has been silent for 10 minutes.
- Staged work survives a reload. When you resume a grill, anything you sent while the agent
  was away is replayed.
- **Looks:** there are two styles, each in light and dark: the default indigo one in Noto Sans,
  and Terminal, in Roboto Mono with lime on near-black. The button at the right end of the
  header cycles through all four and the page remembers your choice. If the light or dark
  setting matches your system's, the page follows the system again.

## References

Files you add are saved in the project, in `docs/references/<date>-<topic>/`, when you press
**Start** or **Send to agent**. Until then they wait outside the project, and removing one leaves
no trace. The skill never commits anything, but git can see this folder, so check it for private
files before you commit. GitHub rejects files over 100 MB, so larger ones are listed in
`docs/references/.gitignore` and stay on your computer.

## Glossary and decision records

Decision records are Architecture Decision Records (ADRs) in the
[MADR](https://adr.github.io/madr/) layout. `docs/adr/README.md` lists every ADR with its
status, so later grills and coding agents know which decisions still hold.

Several grills in one project share these files. ADR numbers carry on from the last one and
new terms merge into the glossary. If a later decision overturns an earlier ADR, the old one is
marked "superseded by" the new one, with links both ways.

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

## Commands

The CLI is `bin/grill.mjs` inside the skill folder. The agent runs it; you rarely need to.

```
node bin/grill.mjs new      [--start] --topic T [--intent I] [--doc P] [--no-glossary] [--no-adr]   (--topic is optional with --start)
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

## Security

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

`npm run demo` opens a sample grill with a script playing the agent. The script answers,
discusses, explores and writes a sample glossary and ADR, but it doesn't draw visuals.
