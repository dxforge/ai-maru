---
name: canvas-markdown
description: How to write ```mermaid and ```svg blocks in markdown shown with the canvas_put tool — charts, diagrams, shapes placed at exact positions, a slide-like page. Read before putting a document that has either block.
---

# Rich blocks in Canvas markdown

The AI Maru Canvas renders two fenced blocks as graphics instead of code. Everything else in the markdown renders as usual; raw `<svg>` or `<div>` written in the markdown body outside these blocks is removed.

| Block          | Use it for                                                                                                  | Size                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| ` ```mermaid ` | Charts and diagrams laid out automatically: flowcharts, sequences, pie, xy, quadrant, timeline, mind map, … | Drawn at its own size; zoomable                                             |
| ` ```svg `     | Shapes, arrows, boxes and labels at the positions you choose; hand-made charts; a slide-like page           | Scaled down to the card width, keeping the `viewBox` aspect ratio; zoomable |

Prefer mermaid when a diagram type fits; use svg when positions matter. Keep text-heavy content in ordinary markdown — headings, lists and tables. One document can mix both blocks with ordinary markdown.

## Theme colors

The user switches between light and dark themes, so do not hard-code black, white or grays. Inside svg blocks, use these CSS variables; they follow the theme:

| Variable                                                        | Meaning                                         |
| --------------------------------------------------------------- | ----------------------------------------------- |
| `--fg`                                                          | Body text                                       |
| `--bg`                                                          | Card background                                 |
| `--surface`                                                     | Raised surface: a card or box on the background |
| `--muted`, `--faint`                                            | Secondary text, then quieter text               |
| `--line`                                                        | Borders and rules                               |
| `--accent`                                                      | Emphasis, links                                 |
| `--red`, `--green`, `--yellow`, `--blue`, `--magenta`, `--cyan` | Series and status colors; readable on `--bg`    |

Use them in CSS — a `<style>` element or a `style` attribute — for example `style="fill: var(--accent)"` or `.box { stroke: var(--line) }`. Fixed brand or data colors are fine where the meaning needs them; check that they read on both a light and a dark background.

## Isolation and what is removed

Each svg block is isolated: a `<style>` in one block styles only that block, never the rest of the page or other blocks, and the page's CSS does not reach into the block. Text inherits the app's font and the `--fg` color.

Only SVG elements and attributes and `<style>` are kept. Removed when the block is rendered: `<script>`, `<foreignObject>` and any HTML, `<use>`, event attributes (`onclick`, …) and `javascript:` URLs. Nothing runs; CSS animations and transitions do. Images load only from `data:` URLs; remote images and web fonts are blocked. A link to a web address opens in the user's browser.

## ```svg

- Write one root `<svg>` with a `viewBox` (or a numeric `width` and `height`). Without either the block shows an error instead.
- The `viewBox` size is the 100% size. A drawing wider than the card is scaled down to fit; the user can zoom.
- Shapes and text without a `fill` are filled with `--fg`. Give lines a `stroke`, e.g. `stroke: var(--line)`.
- `<defs>`, gradients, markers (arrowheads), patterns, clip paths, masks, filters and `<style>` work. Draw text with `<text>`; it does not wrap, so break long lines yourself.

````markdown
```svg
<svg viewBox="0 0 480 160" xmlns="http://www.w3.org/2000/svg">
  <style>
    .box { fill: var(--surface); stroke: var(--line); }
    .arrow { stroke: var(--accent); stroke-width: 2; marker-end: url(#head); }
  </style>
  <defs>
    <marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">
      <path d="M0 0 L10 5 L0 10 z" style="fill: var(--accent)" />
    </marker>
  </defs>
  <rect class="box" x="20" y="50" width="160" height="60" rx="8" />
  <text x="100" y="85" text-anchor="middle">Request</text>
  <line class="arrow" x1="180" y1="80" x2="300" y2="80" />
  <rect class="box" x="300" y="50" width="160" height="60" rx="8" />
  <text x="380" y="85" text-anchor="middle">Response</text>
</svg>
```
````

## ```mermaid

Mermaid 12.4 with its built-in light or dark theme, matching the app. These types render:

`flowchart`, `sequenceDiagram`, `classDiagram`, `stateDiagram-v2`, `erDiagram`, `gantt`, `gitGraph`, `journey`, `C4Context`, `pie`, `xychart-beta`, `quadrantChart`, `radar-beta`, `treemap`, `sankey-beta`, `block-beta`, `architecture-beta`, `packet-beta`, `kanban`, `mindmap`, `timeline`, `requirementDiagram`, `wardley-beta`, `venn-beta`, `ishikawa-beta`, `treeView-beta`. A flowchart can use `look: handDrawn` in its config.

Syntax notes:

- Put non-ASCII text in double quotes in `xychart-beta` (x-axis items), `requirementDiagram` (`text`) and `wardley-beta` (component names); unquoted it fails to parse.
- `sankey-beta` names accept ASCII only, even in quotes.
- A syntax error shows the code with an error line under it. Fix the source and put the document again with the same `id`.

## When a block fails to draw

The `canvas_put` reply lists every mermaid or svg block that failed to draw: its number among the document's diagram blocks, its kind, the document line its fence starts on, and the error. Fix those blocks and put the document again with the same `id`. A reply that says the block check did not finish (`블록 검사가 끝나지 않았다`) means the document is shown but its blocks were not checked.
