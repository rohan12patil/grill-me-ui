# Visual brief

You are drawing the **visual** for a grill-me-ui session: one self-contained HTML file that
shows the design decided so far. Read `<session>/state.json` for the questions, answers and
recommendations. Write only `<session>/visual.html`.

## What to draw

- **prototype** (the topic is a UI): a clickable mock of the screens and states the questions
  cover. If the topic changes an existing app, draw it inside that app's real page, with its
  layout, type and colours, so it looks like what will ship. Read the app's code for that.
- **diagram** (anything else): architecture, data flow, sequence or state, whichever explains
  the decisions best. Use inline SVG; label every box and arrow in plain words.

## Rules

- Answered questions are facts. Open questions use the recommendation and are marked with a
  small "assumed (Q7)" label, so the user sees what is not decided yet.
- One file, fully offline: inline all CSS, JS and images (data: URLs). No CDNs, no web fonts,
  no network requests. It is served with `sandbox allow-scripts`, so storage, cookies,
  popups and forms do not work; keep interactivity to in-page JavaScript.
- Readable in light and dark: set `color-scheme: light dark` and use `light-dark()` colours,
  or draw on an explicit background.
- Keep it under about 60 KB. Fake data is fine; make it realistic, never lorem ipsum.
- On a **redraw**, change only what the change list says and keep everything else stable, so
  the user can see the difference.

Reply with one line saying what the visual now shows, or what changed.
