# grill-me-ui

Before you build something, your coding agent can grill you: question you about the plan one
decision at a time, until nothing is left vague. This skill moves that interview out of the
chat and onto a page in your browser. You answer in any order, talk through any question, and
send your answers in batches. At the end, the agent writes a design doc you can build from.

![How a grill goes: say what needs to be done and add a file, press Start, pick options, discuss a question, send, the agent replies and adds a round marked NEW, paste a screenshot, then finish and the design doc is written](docs/how-to.gif)

It works in Claude Code, GitHub Copilot CLI and any other agent that reads `SKILL.md` and can
run a shell. You need Node 20 or newer. There's nothing else to install.

## Install

```sh
npx skills add rohan12patil/grill-me-ui -g
```

This installs the skill for your user account, so it works in every project. The installer
itself needs Node 22.20 or newer. The first time the skill runs, your agent asks permission to
run `node`.

To install with the GitHub CLI, by hand, or for one repo only, see the
[reference](docs/reference.md#install).

## Use

```
/grill-me-ui <the plan, feature or workflow you want grilled>
```

The page opens on a Start screen. Say what needs to be done, add any documents, images or
videos, and press **Start**. The agent reads your files and your code, then asks its first
questions. On the page you can:

- pick an option or type your own answer (`A` to `D` pick, `J`/`K` move between questions)
- ask or push back in each question's thread, on the right
- add files or paste screenshots at any time to give the agent more context
- press **Send to agent** (Ctrl/⌘ + Enter) to send everything at once
- press **Finish grill** when you're done

Each question is marked Skim, Check, Decide carefully or Your call, so you know where your
attention matters. You can also defer a question, ask the agent to explore the options, or
have it draw the design so far.

Finish writes the design doc to `docs/<date>-<topic>-design.md`. Along the way, the agent adds
settled terms to `GLOSSARY.md` and records each hard-to-reverse decision in `docs/adr/`. You
can switch both off on the page. Files you add are kept in `docs/references/`.

To continue a grill you didn't finish, run `/grill-me-ui resume`.

## Try it without an agent

In a clone of this repo:

```sh
npm run demo
```

This opens a sample grill with a script playing the agent. Press Ctrl+C to stop it.

## More

The [reference](docs/reference.md) covers other ways to install, every supported agent,
permissions, how the page talks to the agent, the CLI, security and development.

## License

MIT. The bundled Noto Sans and Roboto Mono fonts in `ui/fonts/` are under the SIL Open Font
License 1.1 (`ui/fonts/OFL-*.txt`).
