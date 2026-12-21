---
status: accepted
date: 2026-12-21
source: "design grill \"Add Docs screen and start screen\", question q1"
---

# Where in the project should references be saved

## Context and Problem Statement

Files added to a grill are stored in the session folder under ~/.grill-me-ui, outside the project. They never appear in the repo, so a design doc cannot link to its sources and nobody else can open them. References should live inside the project that started the grill.

## Considered Options

* A. `docs/references/<date>-<topic>/`, a normal folder next to the design doc. You decide what to commit.
* B. `.grill-me-ui/references/<date>-<topic>/`, in the project but ignored by git.
* C. `docs/references/` for documents and images, and the git-ignored folder for videos and other large files.

## Decision Outcome

Chosen option: "A. `docs/references/<date>-<topic>/`, a normal folder next to the design doc. You decide what to commit.", because a normal folder next to the design doc lets the doc link to its sources, and teammates and later grills can open them. It gives up some safety: a private document or a large video can be committed by accident, because git sees the folder.

We rejected option "B. `.grill-me-ui/references/<date>-<topic>/`, in the project but ignored by git.", because git ignores the folder, so links from the design doc would work only on the machine that ran the grill

We rejected option "C. `docs/references/` for documents and images, and the git-ignored folder for videos and other large files.", because splitting references across two folders by type makes them harder to find, and links to the ignored half would break for everyone else

### Consequences

* Good, because design docs can link to the documents and images they were based on.
* Bad, because private files can be committed by accident; the Docs screen must say where files are saved.
* Neutral, because files over 100 MB are listed in a .gitignore inside docs/references/, since GitHub rejects them; those files stay on the user's machine.
* Neutral, because the skill never runs git add: what gets committed stays the user's choice.

## Pros and Cons of the Options

| Option | User experience | Correctness | Risk | Running cost |
|---|---|---|---|---|
| **A. `docs/references/<date>-<topic>/`, a normal folder next to the design doc. You decide what to commit.** | good | good | mixed | good |
| B. `.grill-me-ui/references/<date>-<topic>/`, in the project but ignored by git. | mixed | mixed | good | good |
| C. `docs/references/` for documents and images, and the git-ignored folder for videos and other large files. | mixed | good | good | good |

## More Information

Recorded by grill-me-ui from the design grill "Add Docs screen and start screen" (question q1); the full reasoning is in `docs/2026-12-21-add-docs-screen-and-start-screen-design.md`.
