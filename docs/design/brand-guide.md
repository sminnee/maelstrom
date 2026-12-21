# The Maelstrom brand guide

Maelstrom is the calm at the centre. Many agents turn round the user, and the user stays still and
decides. The tool is for a person who thinks: it is light by day, flat and exact, and it is not a
dark factory. This document has the rules of the look. Follow it for all work on the orchestrator
UI.

The app imports the brand tokens, and each component names them directly. A source gate,
`orchestrator-ui/src/styles/retiredTokens.test.ts`, refuses the older names.

The kit has six parts:

| Part           | Path                               | Use                                                            |
| -------------- | ---------------------------------- | -------------------------------------------------------------- |
| Tokens         | `orchestrator-ui/brand/tokens.css` | The colours, faces, rhythm and shape, as CSS custom properties |
| Mark           | `orchestrator-ui/brand/mark.svg`   | The three cuts of the mark, as one SVG sprite                  |
| Live reference | `orchestrator-ui/brand/index.html` | A static page of the foundations: colour, type and the mark    |
| Mockups        | `orchestrator-ui/brand/mockups/`   | Static pages that show the brand on a full app view            |
| App library    | `orchestrator-ui/src/ui/`          | The brand parts as React components, each with a Ladle story   |
| Product brief  | `docs/design/product.md`           | The users, the purpose and the product principles              |

To see the live reference, run `mael env start web` and open `/brand/index.html` on the app URL.
The `web-fake` service does not serve the page, and the production build does not include it. The
page has no pickers: it shows the choices that were made.

The live reference of the app library is its Ladle stories: run `mael env start ladle`. The theme control shows each story in the light and the dark scheme.

The desk mockup is at `/brand/mockups/desk.html`. It draws one copy of a real desk two ways:
the graph and the kanban. `/brand/mockups/views.html` draws the task list, a plan in review, a
changeset and the About box. `/brand/mockups/mobile.html` draws four screens of a phone.

Each mockup page has a table of choices below the app frame. The choices of those tables are now
rules in this guide. A new mockup choice is a proposal until it is in this guide. Where a mockup's
CSS and this guide disagree, this guide wins.

## Principles

When a choice is not in this guide, decide it with these six rules.

1. **A light ground that is not white.** Porcelain has a temperature. The dark scheme is deep
   Prussian, not black.
2. **Flat colour in exact doses.** No glow and no glass. A colour is a button, a line or a block,
   and each has one job.
3. **Plain geometry carries the meaning.** Circle, square, ring and the 45° line. A shape is a
   state.
4. **One hand-made counterpoint.** The vortex is the one thing drawn with feeling. It is the mark.
5. **A small world with something small in it.** A dot at the centre of the rings, and a dot in a
   node. The scale of the small thing says who is in charge.
6. **Labels as on a faceplate.** Small, exact, mono and upper case, in the place where the control
   is.

## The mark

The mark is a vortex of broken rings round a dot, with a tilt. The rings are the agents in motion.
The dot is the user. One arc of the outer ring is Seal: the one thing that needs a person.

The mark has three cuts. A small cut is not the large cut made small: it has fewer rings and a
heavier line.

| Symbol     | Size         | Drawing               | Line weight, in a 100-unit box |
| ---------- | ------------ | --------------------- | ------------------------------ |
| `#mark`    | 48 px and up | Four rings and a dot  | 5.83                           |
| `#mark-32` | 20 to 47 px  | Three rings and a dot | 7                              |
| `#mark-16` | Below 20 px  | Two rings and a dot   | 11, and 9.5 for the inner ring |

- **Colour.** The ink of the mark is `currentColor`, so the mark takes the text colour. The red arc
  takes `--seal`. Do not give the mark any other colour.
- **Lockup.** The name is "maelstrom" in lower case, in the UI face at weight 800 with -0.03em
  tracking. The mark is 1.4 times the type size, and the gap is 0.3 times the type size.
- **Clear space.** Keep a quarter of the mark's width clear on each side.
- **Tiles.** An app icon is the four-ring cut on a tile with a corner radius of a quarter of its
  width. The light tile is `--tile-light` (`#F5F6F5`, the light panel colour) with Prussian ink. The dark
  tile is `--prussian` with `--tile-light` ink, and its red arc is `--seal-on-prussian` (`#FF6A55`, 4.56:1 on the tile).
  Only the live reference uses these two tokens; the app draws no tile.
- **Tilt.** Do not turn the mark, and do not remove its tilt.

The 16 px cut is soft on a screen with one device pixel for each pixel: the inner ring and the dot
lose their edge. The live reference shows the true 16 px raster.

**Motion** is an idea, not a rule yet. The mark stays still, and code glyphs enter at the rim,
follow the rings and get small as they come to the centre. A user who sets reduced motion gets the
still mark.

## Colour

Use the token, not the hex value. No file outside a token file names a hex colour. There are two
exceptions. The Seal fallback in `mark.svg` is for a page that does not load the tokens.
`orchestrator-ui/public/logo.svg`, the favicon, names Prussian and Enamel, because a browser
tab does not load the tokens. `orchestrator-ui/bin/render-icons` writes it.

Light is the default scheme. The dark scheme follows the operating system. The primary user sees
both on the same day, so each rule holds in both.

### Grounds and inks

| Token            | Light                    | Dark                     | Use                             |
| ---------------- | ------------------------ | ------------------------ | ------------------------------- |
| `--ground`       | Porcelain `#EAECEB`      | Night `#101E33`          | The page, a field, a code block |
| `--panel`        | `#F5F6F5`                | `#182B47`                | A block on the ground           |
| `--ink`          | Prussian `#14325A`       | Enamel `#ECEAE4`         | Text, outlines, the ink button  |
| `--slate`        | `#586A82`                | `#9FB0C6`                | Secondary text and labels       |
| `--hairline`     | Prussian at 13%          | White at 13%             | A rule between two parts        |
| `--seal`         | `#D63F2B`                | `#D63F2B`                | A fill, an outline, the red arc |
| `--seal-text`    | `#C2331F`                | `#FF8A75`                | Red text                        |
| `--lamp-text`    | `#81600F`                | Lamp `#EDB84A`           | Gold text: a PR whose CI works  |
| `--heather-text` | `#6E4A9E`                | `#C4A8EB`                | Purple text: a merged PR        |
| `--tone-gate`    | `--lamp-text`            | `--lamp-text`            | A Gate job                      |
| `--tone-env`     | `--code-keyword`         | `--code-keyword`         | A running dev env               |
| `--comm`         | `--code-string`          | `--code-string`          | A Comm codename                 |
| `--highlight`    | Lamp at 45% on the panel | Lamp at 30% on the panel | The line that a comment is on   |

Black is not used. Text is Ink or Slate.

`--comm` is the code-string colour, a text colour that the contrast table measures. A lane colour
is never text, so a comm cannot take one.

`--panel` is the colour of a block on the ground. It is not the **Panel** of `CONTEXT.md`, which is
the slot for the tabs.

### Contrast

`tokens.css` is the source of these figures. Text needs 4.5:1. An outline or an icon needs 3:1.
Measure each pair again after a change to a token.

| Pair                | Light, on ground | Light, on panel | Dark, on ground | Dark, on panel |
| ------------------- | ---------------- | --------------- | --------------- | -------------- |
| Ink                 | 10.8:1           | 11.9:1          | 13.9:1          | 11.8:1         |
| Slate               | 4.66:1           | 5.10:1          | 7.57:1          | 6.44:1         |
| Seal text           | 4.67:1           | 5.12:1          | 7.28:1          | 6.20:1         |
| Seal, as an outline | 3.84:1           | 4.21:1          | 3.67:1          | 3.12:1         |
| Code keyword        | 5.53:1           | 6.06:1          | 8.10:1          | 6.89:1         |
| Code string         | 4.62:1           | 5.06:1          | 8.92:1          | 7.59:1         |
| Code number         | 4.59:1           | 5.03:1          | 7.74:1          | 6.59:1         |
| Lamp text           | 4.90:1           | 5.36:1          | 9.20:1          | 7.83:1         |
| Heather text        | 5.64:1           | 6.18:1          | 8.08:1          | 6.88:1         |

| Pair                               | Light  | Dark   |
| ---------------------------------- | ------ | ------ |
| White on Seal (the primary button) | 4.56:1 | 4.56:1 |
| Ground on Ink (the ink button)     | 10.8:1 | 13.9:1 |
| Ink on the comment highlight       | 9.39:1 | 6.22:1 |
| Ink on a diff line, added          | 9.07:1 | 10.4:1 |
| Ink on a diff line, removed        | 8.88:1 | 12.5:1 |

### Seal

Seal is for the user only. It marks an attention item, and the one action that answers it.

- Seal is a fill, an outline and the red arc of the mark. It is never small text: red text uses
  `--seal-text`.
- Text on a Seal fill is white.
- No lane uses Seal, and no decoration uses it. A view with no attention item has no Seal in it,
  apart from the mark.

### Lane colours

Each project has one lane colour. The desk gives the colours in this order.

| Order | Token     | Name  | Light     | Dark      | As a line on the panel, light and dark |
| ----- | --------- | ----- | --------- | --------- | -------------------------------------- |
| 1     | `--swell` | Swell | `#4776A6` | `#5687BA` | 4.40:1 and 3.78:1                      |
| 2     | `--lamp`  | Lamp  | `#EDB84A` | the same  | 1.68:1 and 7.83:1                      |
| 3     | `--moss`  | Moss  | `#5F9A77` | the same  | 3.04:1 and 4.32:1                      |
| 4     | `--clay`  | Clay  | `#C77B58` | the same  | 3.03:1 and 4.34:1                      |
| 5     | `--spray` | Spray | `#B8CBD5` | the same  | 1.55:1 and 8.50:1                      |

`--lane-1` to `--lane-5` name the same colours by their order. A sixth project starts again at the
first colour, with a dashed line.

- **A lane colour is illustration.** It is never text. It is the ground behind text only in a lane
  head. Lamp and Spray are below 3:1 as lines on the light panel, and they stay for this reason.
- **A lane colour is never the only sign of a project.** Each lane has a label, and each node has
  an Ink outline.
- **A lane head puts the project name on its lane colour, in the lane's ink.**
  `--lane-ink-1` to `--lane-ink-5` hold the ink of each lane:

  | Lane  | Ink      | Contrast                         |
  | ----- | -------- | -------------------------------- |
  | Swell | white    | 4.76:1 light, 3.77:1 dark        |
  | Lamp  | Prussian | 7.07:1                           |
  | Moss  | Prussian | 3.90:1                           |
  | Clay  | Prussian | 3.92:1                           |
  | Spray | Prussian | 7.68:1                           |

  Moss, Clay and dark Swell are below 4.5:1. The lane head accepts this, so that every lane head
  has one look. A lane head name is short, bold and uppercase.

### Code colours

| Token            | Light       | Dark        |
| ---------------- | ----------- | ----------- |
| `--code-keyword` | `#2F5F96`   | `#8FB8E6`   |
| `--code-string`  | `#39754F`   | `#8CCBA4`   |
| `--code-number`  | `#A4532E`   | `#E7A07C`   |
| `--diff-added`   | Moss at 20% | Moss at 20% |
| `--diff-removed` | Seal at 15% | Seal at 15% |

A comment in code is Slate, in italic. A changed line of a diff is in Ink, with no syntax colour
and no Slate: in the light scheme these are below 4.5:1 on a tint. The tint and the `+` or `-` sign
show the change.

- The status letter of a changed file is plain mono text. Added, modified and removed have no
  colour of their own.
- The counts of lines are in `--code-string` for added lines and `--seal-text` for removed lines.
- A chart line is Ink, 1.5 px. A chart never takes a lane colour: a lane colour is a project.

## Type

Three faces, each with one job. All three are open source. The app serves them from its own
origin. Only the live reference loads them from Google Fonts: a page that signs in with a passkey
does not call a third party for a style sheet.

| Role    | Token            | Face              | Weights            | Job                           |
| ------- | ---------------- | ----------------- | ------------------ | ----------------------------- |
| UI      | `--font-ui`      | Schibsted Grotesk | 400, 500, 700, 800 | All UI text, and each heading |
| Mono    | `--font-mono`    | Martian Mono      | 400, 500, 700      | Labels and code               |
| Reading | `--font-reading` | Source Serif 4    | 400, 700           | Plans and documents only      |

| Size            | Token                | Face and weight | Size / line        | Phone  | Notes                                             |
| --------------- | -------------------- | --------------- | ------------------ | ------ | ------------------------------------------------- |
| Display         | none                 | UI 800          | 46/48              |        | -0.03em tracking                                  |
| Site display    | none                 | UI 800          | 64/64              | 40/44  | -0.03em tracking. The site's headline only        |
| Title           | `--text-title`       | UI 800          | 28/36              | 28     | -0.03em tracking                                  |
| Section heading | `--text-heading`     | UI 700          | 18/24              | 24     |                                                   |
| UI text         | `--text-ui`          | UI 400          | 15/24              | 20     | Bold is 700                                       |
| Small UI text   | `--text-small`       | UI 400          | 13/18              | 16     | Rows, buttons at 700, the low rank of agent prose |
| Row title       | `--text-row-title`   | UI 400 or 700   | 13/18              | 18     | A deck row's title: on a phone, a rank above its facts |
| Reading         | `--text-reading`     | Reading 400     | 16.5/24            | 20     | A measure of 78ch, spaced paragraphs              |
| Prompt          | `--text-prompt`      | UI 700          | 16/24              | 20     | The question of a Decision                        |
| Block code      | `--text-code`        | Mono 400        | 12.5/18            | 13     |                                                   |
| Inline code     | `--text-code-inline` | Mono 400        | 0.86em             | 0.86em | On a ground-colour chip                           |
| Label           | `--text-label`       | Mono 500        | 10.5 to 12 px / 18 | 16     | Upper case, 0.08 to 0.12em tracking, Slate        |
| Caption         | `--text-caption`     | UI 500          | 11                 | 11     | The word under an icon                            |

The Phone Type Rule: on a phone each size but the caption and code is 16 px or more. A quiet
button stacks its icon over an 11 px caption. Each other button keeps its word on one line. A
line height beside a size that grows is a ratio or a `--leading-*` token, so the line grows with
the text. `styles/lineHeight.test.ts` holds this.

The app adds `--text-meta`, 12 px, for the facts of the Metadata table. A button takes
`--text-control`: Small UI text on the wide layout, larger on the phone.

- A heading in a plan or a document is in the UI face, not the reading face.
- A label is never a sentence. It names the thing beside it.
- A number that changes, such as a timer or a count, uses `font-variant-numeric: tabular-nums`.
- Italic is rare. Use it for a comment in code.
- Never fade text with opacity. Quiet text is Slate. A disabled or busy control, an icon and a
  stroke may take opacity.

### Rhythm

The line is 24 px (`--line`) and the vertical unit is 12 px (`--unit`). A gap is one or two units:
12 px between paragraphs and round a code block, 24 px above a heading. Each block of a document
starts on the unit.

A table or a code block has a height that is off the unit. In the live reference,
`orchestrator-ui/brand/rhythm.js` adds the missing pixels below such a block. The app loads no
rhythm fill.

## Shape and depth

| Part       | Rule                                                                             |
| ---------- | -------------------------------------------------------------------------------- |
| Block      | A radius of 12 px (`--radius-panel`), a hairline border, no shadow               |
| Code block | A radius of 8 px (`--radius-code`), in the ground colour                         |
| Pill       | Buttons, tags and the toggle (`--radius-pill`)                                   |
| Chip       | The worktree chip (`--radius-chip`)                                              |
| Node       | 20 px across, with a 4.5 px outline (`--node-stroke`) and a panel-colour fill    |
| Train line | 9 px (`--lane-width`), with round ends and 45° turns; the Trunk too              |
| Thin link  | 3 px, in the lane colour of the follower, with round ends and 45° turns          |
| Box        | A radius of 24 px (`--radius-box`) for a box that holds a control                |
| Shadow     | One: `--shadow-float`, for a block that floats above the canvas                  |
| Knob       | A 42 px circle in the ground colour with `--shadow-knob` and one line as pointer |

**The corner rule.** A box that holds a control at its corner has a 24 px radius, so the control
sits at the centre of the corner's curve. A 32 px control is 8 px (`--edge`) from each edge. A
28 px control is 10 px (`--edge-small`) from each edge. A control with an icon only is round.

**Concentric corners.** A rounded part near the corner of a rounded box has the box radius less
its inset, so the two curves share a centre. A field 16 px inside a 24 px box has an 8 px radius,
the field radius (`--radius-code`). The review dock field is 8 px inside the panel, so it has
16 px. A box that holds a control keeps the 24 px of the corner rule. A part with no box corner
near it keeps its own radius.

- The one shadow is `0 6px 18px` of Prussian at 15%. In the dark scheme it is black at 35%,
  because a Prussian shadow does not show on Night.
- A block that does not float has no shadow. A hairline separates it from the ground.
- A drawer that rises from the foot casts the same shadow upward (`--shadow-float-up`).
- No gradient, no blur and no glow.

## Elements

The Ladle stories show each of these in both schemes. The terms are those of `CONTEXT.md`.

### Canvas

- The canvas is in the panel colour, with a grid of faint dots, 40 px apart.
- **The colour of a lane is the project.** A lane is one line in its lane colour, with a mono label
  that names the project.
- **The shape of a node is its state.** `src/ui/NodeIcon.tsx` draws it on the canvas, the kanban,
  the deck row and the tab head. `src/canvas/nodeLook.ts` maps each node state to a shape.

  | Part        | Shape                     | Says                                           |
  | ----------- | ------------------------- | ---------------------------------------------- |
  | Outline     | Circle                    | The task is not built                          |
  | Outline     | Square                    | The task is built                              |
  | Inner mark  | None                      | Queued: no agent                               |
  | Inner mark  | A dot, 0.32 of the radius | An agent works                                 |
  | Inner mark  | A bar                     | The agent stopped                              |
  | Whole shape | A solid Slate square      | Done                                           |
  | Ring, Ink   | A 2 px ring, 5.5 px out   | An unanswered agent or a ready PR waits on you |
  | Ring, Seal  | A 2.5 px ring, 5.5 px out | An attention item waits on you                 |

- The outline is Ink at 4.5 px for a node of 18 px and up, and 3 px below. A live node is 20 px,
  or 16 px. Each other node is 14 px, or 12 px.
- **Three levels of prominence.** A node that works or waits on you is a card with its note. A
  built node is a small Ink title. A queued, stopped or done node is a small Slate title.
- **A conflict or a CI failure is a clean-up flag in the text, not a shape.** Many kinds of
  clean-up exist. The shape says only whether an agent works.
- **The Trunk holds no node.** Each Loose row is a branch of it, from a riser at the end of a
  zone.
- **A line between two nodes means follows.** On a Follows row, the left task follows the right
  task. The row can cross zones. A second follower sits on a row below, and a 45° branch joins it.
- **A task that no row holds hangs below a line.** It is on a short stub below a Loose row. On
  the line means an order. Below the line means no order.
- **A row passes over a branch with a gap.** A crossing must not read as a join.
- A Follows link that no row shows is a thin line in the lane colour of the follower. It is below
  the nodes, and it can cross a line.
- **A task node has a Link handle on each side.** A handle is a cap in Slate, on the line of
  the node, with a `+` at its middle. Its outer end is round. Its inner end is concave and
  follows the shape 3 px from it, so the handles and the shape read as one pill:
  `(+( o )+)`. It shows on hover or focus.
- **A drag from a handle draws a curve in Slate, as wide as a lane line.** It leaves the
  handle straight out of its side. While the drag runs, the pressed handle shows in Ink.
- **A node that can take the link shows its landing handle in Ink**, on the opposite side, and
  an Ink ring round its shape. The curve snaps into that handle from the side. A node that
  cannot take the link shows neither.
- **A hovered link draws thicker, in Ink, with a × at its middle.** The × is a 16 px quiet
  button. The link stays drawn until the world drops it.
- A worktree box is a dashed Slate outline with a label. A worktree that can close is one chip
  below its lane, in a **Can close row**.
- **An empty desk draws no graph.** A grid of faint Ink dots, 40 px apart, fills the view, with
  "Nothing on the desk." in Slate. When the filters hide every node, it reads "Nothing matches
  the filters." in place of that.
- An expanded node is a block that floats, with the one shadow. When it holds an attention item, it
  has a Seal outline and a label in Seal text. It takes the focus for its keys, and shows no
  focus ring: its border shows that it is open.
- An expanded node opens with a "Now" head: the mono label and the age of the state. Below the
  state lines, a quiet Documents line lists the documents of the node by their kind and version.
- On the kanban, a node's card opens beside the clicked card: to its right when it fits, else to
  its left. The Worktree card opens at the right edge of the desk.
- **An expanded node that waits on an agent's answer holds the Decision.** The Decision takes the
  place of the note, and the first tool is Ink. When no Decision draws, the note and a Seal first
  tool show. Answer later does not apply in the card.
- The card of a node shows the tools of its stage. The first tool is the one the user most often
  needs then, as a button. The tools beside it are quiet actions, and the rest are in the menu.
  `src/canvas/stageTools.ts` holds the table of `desk.html`, except "Squash N fixups", which
  waits for a server fact that counts the fixups. Auto-merge is the Toggle, not a quiet
  action, because it shows its state.
- In a Stage tool row, an icon is 3 px from its word, and two tools are 18 px apart. A row that
  is too long for the card wraps, and the menu button stays at the end of the first line.
- The menu of the row has its groups in two columns: Open and Env on the left; Branch, Task and
  End the work on the right. On a phone the second column is below the first, with a hairline
  between them. A hairline is between two groups. A column is at most 320 px wide; a label that
  is wider ends in an ellipsis, and a hover shows it in full. A detail line wraps. An item has an
  icon. An option of an item has an indent and no icon, at the size of the item: "and close
  golf", "and shelve the branch", "and squash". "Cancel the task" is in Seal text.
- A document in a menu reads its kind and version: "Plan · v3". Its full title is the hover
  words. Two documents of one kind and version add their title, so that they stay apart.
- On an expanded node, the status of the task is a tag: Todo, In progress, Built or Merged. The
  state of the agent follows it, with the mark of the node and the words: "No agent", "Agent
  works", "Agent idle", "Agent waits", "Agent unanswered", "Agent stopped", "Agent exited". A
  wait is in Seal text. The PR, with its state in words, has a line of its own below the
  worktree and the branch.
- An expanded node is 400 px wide. The status line is 6 px below the title. The place lines and
  the note are each 14 px below the block above them, and the tools are 18 px below.
- **No colour stands for a phase.** A node, a card, a tab and a document head are in Ink and
  Slate. The colour on the desk is the lane colour of the project, with two exceptions. Each PR
  number has the colour of its state. A Gate job and a running dev env each have one tone.
- **A Gate job is `--tone-gate`, and a running dev env is `--tone-env`, wherever the app shows one.**
  Each lozenge is a pill with a fill in its tone, ground-colour text at UI 500 and no outline. A
  link that opens a dev env, and a running gate in the Gate jobs dialog, have their text in the
  tone. A running gate throbs towards Ink.
- **The footer of a node card says only that they run.** "dev env" is at the left. When more than
  one web-facing service runs, their count is in the right end of the pill, with 2 px of margin at
  the top, the right and the bottom. The count is in the tone on the ground colour, at UI 700 9 px,
  or 16 px on a phone. "gate" or "queued" is at the right. Other places name the gate.
- **A built task whose PR is ready to merge, and not a draft, is a card.** Its state words are
  "Ready to merge".
- The wheel zooms the canvas about the pointer, as does a pinch. A drag pans it. The desk tools
  have −, the zoom, + and Fit.
- The zone heads stay at the top of the canvas. Their text keeps one size at each zoom, and each
  head keeps the width of its zone.
- **A train line is one level line**, coloured by segment as `CONTEXT.md` gives it. The project
  name of a foreign stop is in the mono label face.

### Decision

- A decision is a block with a Seal outline and a label in Seal text that names the wait kind.
- **A Decision is for the first wait.** The other waits fold into one row below it: the count and
  their kinds, in Slate. When the user answers the first wait or puts it aside, the next wait is
  the Decision.
- The last three things the agent said or did come first: small UI text in Slate, each with a
  Spray rule on its left.
- The prompt is Prompt text (`--text-prompt`).
- The action that answers is the primary button. A second action is a ghost button. Deny is a
  danger button.
- A permission shows its command in a mono block. The deny reason is a field below the actions.
- **The Decision takes the place of the composer.** The agent takes no other message while it
  waits.
- **The user can put a Decision aside with Answer later.** The composer comes back below one
  row: the wait kind as an eyebrow in Seal text, its words, then a quiet Review. The node stays
  an attention item. A plan review's dock folds the same way.
- On a phone, the Decision shows the last message of the agent, not the last three.

### Panel and reading

- **The body is one main view on the left and the panel on the right.** The panel shows when a
  tab opens, and hides with the button at the end of its tab strip. Chat is the Foreman's tab,
  first in the panel.
- The Task bar has the lane tick, the worktree, its branch and its PR, then the task id and its
  title, then the Stage tools of the node of the tab in view. It leaves out the tool that opens
  that tab.
- The session head has the node, the title and a facts row, then Stop, then a "more" menu. The
  menu holds Compact, the permission mode, the resume options and the end of the work. Resume
  takes the place of Stop once the agent exited. Stop hides while a Decision shows.
- A collapsed node that waits on the user shows its first Stage tool below its title: a 12 px
  icon and a word at 500. It is Slate on a small node, and Ink at 700 on a card. On the first
  attention item of the view it is Seal text.
- A rail on the left of the panel lists the worktrees with open tabs, under their projects. Each
  row has the lane tick and the worktree chip. A row picks the tabs of its worktree.
- The tab strip is a row of small UI text at 500. The open tab is Ink at 700 with a 3 px Ink rule below
  it. Each other tab is Slate. A tab names its task by the bare id, and a Changes or dev env tab
  names its worktree by the worktree chip. A tab's close button has its own place after the
  label. Its icon shows on the open tab, and on a tab under the pointer or in focus. It never
  covers the label.
- The "+" of the tab strip is a picker. Only the tabs the user opened are in the strip; the
  documents and the old sessions of the worktree are in the picker.
- "Full width" gives the panel the whole body, for every tab. "Show the desk", with the graph
  icon, gives the split back. Only the hide button and Full width close a side, so a panel with
  no tab stays open.
- A plan has an outline on its left, with an Ink rule at the part in view. The outline shows on a
  panel of 1000 px and up, so a medium screen at Full width keeps it.
- A plan or a document follows the Reading size and the rhythm. Its title is the Title size, and a
  mono line of Slate below it gives the kind, the task, the version menu, the status and the
  reading time.
- A table has mono upper-case headers above a 1.5 px Ink rule, and hairlines between rows. A wide
  table breaks out of the 78ch measure, up to the panel's width. While the outline shows, the
  table stops short of it.
- A quote has a Spray rule on its left, and Slate text.
- A line of a diff with a comment has the `--highlight` fill and a 2 px Lamp rule below it, while
  the comment is written and after it is added. The comment is a block below its lines with a
  Lamp rule on its left, a head that names its lines, and "You · held".
- The review dock is at the foot of the panel. Its field is wide and grows with the text. With no
  text, the primary button approves. With text, it asks for changes.
- The comment dock of a changeset has the Ink button: to post a comment answers no attention item.
- In the Changes tab, the rail lists the revs, then a Changed or All switch and a directory tree.
  The head has the branch, Prev, Next and Refresh. A file list comes before the file cards.

### Transcript

- Agent prose has two ranks. The high rank is for the user to read: UI text in Ink. The low rank is
  working detail: small UI text in Slate.
- A tool call is one mono row between two hairlines: an icon for the tool, then the command. A
  passed call shows no result. A failed result is in Seal text.
- A code block is in the ground colour. A file name above the code is a mono line of Slate with a
  hairline below it.

### Task list

- A row starts with the node of its task, in the shape of the desk. A task off the desk has the
  queued shape. On hover and on focus, a checkbox takes the place of the node.
- Then the row has the task id, the title, the project with its lane colour, the status and state
  column, the worktree column and the desk toggle. Hairlines separate the rows.
- The title of a task on the desk is 700. The title of a task off the desk is 400.
- **The status and the state are one column.** The status is a tag. The state of the agent is the
  words after it; the words of an attention item are in Seal text.
- One column has the worktree chip, or the branch when the task has no worktree. A PR follows it
  when one is open.
- An attention item's words name its wait, such as "Document review", after the "Needs you" tag.
- **One switch: Open or All.** Open is todo, in progress and built. The filter has each more
  specific choice.
- The open task is a panel beside the list, so the list stays in view. Start is the Ink button of
  the view. On any other screen the open task is a side sheet, at the right edge of the screen.
- A filter chip that is on has an Ink fill and ground-colour text.
- The desk toggle is the Toggle of the Controls table, with no label in a row. Its name stays
  "On desk".
- Ticked rows bring up the selection bar: a dock with Set status, On desk, Off desk and Clear.
- The open task's head has the task id, the project with its lane tick, the status tag, the pager
  and More, in one facts row. The title truncates first. Its facts read in words: "Mode Auto",
  "Priority Medium", "Created 31 Aug, 09:18".

### Metadata

Each kind of fact has one look, in each place it shows. `src/ui/meta/` draws each one.

| Fact             | Look                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------ |
| Task id          | Mono 500, 11/18, `--code-number`                                                           |
| Worktree         | A dashed Slate chip, UI 500 11.5 (`--text-chip`); a host first, in Slate: "cobalt / alpha" |
| Branch           | The branch icon and the name in mono 11.5 (`--text-chip`), cut at the end                  |
| PR               | The PR icon and the number, UI 500 12, tabular figures, in its state colour                |
| Comm             | The comm icon and the Comm codename, UI 500 12, `--comm`                                   |
| Clean-up flag    | The warn icon and the word ("Conflict", "CI failed"), UI 700 12, Ink                       |
| Facts row        | UI 12/18 in Slate, a 10 px gap between facts (`FactsRow`)                                  |
| Project          | The lane tick, then the name in Ink (`ProjectRef`)                                         |
| Status and state | A tag in words ("Todo", "In progress", "Built"), then the state words                      |

The graph keeps its dashed worktree box. A deck row names the worktree as plain Slate text after a
"·": the whole row is a link, so a chip there reads as a control. A deck row shows no comm: the
comm's own view lists its tasks. Each other place shows the worktree in the chip.

The state colour of a PR comes from `prTone` in `src/selectors/status.ts`. The PR number and the PR
chip use the same colours:

| PR state                          | Colour           |
| --------------------------------- | ---------------- |
| CI works                          | `--lamp-text`    |
| Ready to merge                    | `--code-string`  |
| Merged                            | `--heather-text` |
| CI failed, or a conflict          | `--seal-text`    |
| Draft, unknown, checks unreadable | Slate            |

### The About box

- The About box is a box with a 24 px radius on a scrim of the ground colour at 72 %.
- The version and the hosts come first. The paths and the passkey follow. The mark is the only
  drawn thing.
- Each host is one row: its name, its role and state words, its release, its reading and its
  figure now.
- A reading of a host is one Ink line, 1.5 px, over the last 15 minutes. A Memory or CPU switch
  in the head of the hosts picks the reading of every row. Memory is the default. A host with no
  sample yet says "No samples yet" in the place of the line and the figure.
- A Notifications block follows the hosts: a mono label, a line of words, and the Toggle that
  turns push notifications on.

### Other panes

- **Comms.** The comm list is a table, as the task list is. Its head has the Open or All switch
  and the count; New comm is the Ink button. A comm opens beside the list, as a task does, and
  as a side sheet on any other screen.
- **Projects.** The project list is a table, with Add project as the Ink button. The Project
  dialog stays in the centre, because its worktree table needs the width. Its tabs have the look
  of the panel tabs. The worktree table's head has the Open or All switch, the count, then
  Refresh on the right, as Comms. A row has the worktree chip and the branch.
- **New work.** Kind is a segmented control. The dock has Clear on the left, and Save and the Ink
  Start on the right. The close in the corner is the only way to cancel.
- **Console.** The drawer rises from the foot with the upward float shadow. Its head is 48 px
  across the whole drawer, with a hairline below: the filters on its left, and the icon button
  to close on its right. A row of its list is 40 px between hairlines. The log's title is small
  UI text at 700; a refused or failed run adds a Tag.
- **Sign-in.** A box with the box radius on the ground, the lockup, and the Ink "Sign in with a
  passkey".
- **Banners.** A banner is one 32 px row on the panel, with a hairline below. Its words are Ink,
  after the warn icon. A banner has no Seal, because it is not an attention item.

### Narrow layout

- The desk is the list only. It has one tab for each zone. An attention item has a Seal rule on
  its left.
- The desk's top bar has the mark, the usage reading, Filter and Search as icons, then the
  attention tag. Filter shows the count of filters in force as an Ink badge. Below 360 px the
  attention tag is the count alone.
- A project's head in the list is the lane tick, then the name in Ink 700. On a phone a row has
  12 px above and below, and 4 px between its title and its facts.
- A bar at the foot has Desk, Needs you, Tasks and More, then the New button. More is a menu of
  Comms, Projects, Chat, the console and About. The count on "Needs you" is the attention items
  and the unanswered agents.
- "Needs you" has three groups: attention items, unanswered agents, then the PRs that need
  clean-up. Only the first card's Review is the Seal button. An unanswered agent's card shows Last
  said, a reply field and Session. Its path works on every layout; only the phone links it.
- Each screen of a node has one head (Back, the title, the lane tick, the worktree, the branch,
  More) and one tab row: Task, Session, Plan, Changes with its count, then `+`. Back goes to the
  view.
- A session has a status row under the tabs: the node, the id, the state, the model and the
  context, then Stop. Stop hides while a Decision shows.
- The More sheet of a session or a node holds one menu, More actions: the session's actions,
  Sync, then the worktree's actions. Changes is the node tab, not an item of the sheet.
- On a phone a dialog is the screen, so a soft keyboard does not cover it. Its dock stays at the
  foot of the screen.
- A Needs you card has no outline. An attention item has the Seal rule on its left. The reply
  field is the shared inline composer.
- The foot bar's labels are captions, one line each, under an icon at `--icon`.

### Controls

| Control       | Rule                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| Primary       | A Seal fill with white text. Only for the action that answers an attention item                           |
| Ink button    | An Ink fill with ground-colour text. The main action of a view with no attention item                     |
| Ghost button  | An Ink outline with Ink text. A second action                                                             |
| Danger button | A Seal outline with Seal text. An action that removes or denies                                           |
| Quiet action  | An icon and a word in Slate, Ink on hover                                                                 |
| Icon button   | A 28 px circle with a Slate icon; at 32 px, an Ink outline and an Ink icon                                |
| Field, select | The ground colour inside a panel, a hairline border, an 8 px radius (`--radius-code`), a mono label above |
| Search field  | A field in a pill, with the search icon first                                                             |
| Text area     | A field that grows with its text, up to 38 % of the screen height                                         |
| Checkbox      | The Ink colour when it is on                                                                              |
| Tag           | Mono 11 px in a pill with a hairline border                                                               |
| Toggle        | A 34 × 18 pill with an Ink outline and a 12 px knob; on, an Ink fill                                      |
| Open or All   | Two or three labels in one pill; the chosen one is Ink 700 on a raised knob                               |
| Segmented     | A pill with a hairline border; the pressed segment has an Ink fill                                        |
| Popover       | `--panel`, `--radius-panel`, the one shadow; groups with mono headings; 6 px items                        |
| Dialog        | `--radius-box`, `--panel`, the one shadow, the close 10 px from the corner; a scrim of the ground at 72 % |
| Dock          | 48 px high at the foot of a panel: a note on the left, the actions on the right, a hairline above         |
| Keyboard hint | Mono 11 px in a chip with a 4 px radius and a heavier lower border                                        |
| Focus         | A 2 px Ink outline, 2 px from the control                                                                 |

- **A view has one primary button at most.** Only the first attention item of a view has it. Each
  other Review is a ghost button.
- A row of actions has two named actions, then a "more" menu. The actions of each day have a
  name; each other action is in the menu. A Stage tool row has its first tool as a button before
  the two.
- Filter is one button with a popout. Each field of the popout has a mono label above it and
  takes the full width. A filter that the user adds is a chip beside the button.
- The top bar has the mark in the three-ring cut and the name, then the pane links Desk, Tasks,
  Comms, Projects and Chat. A pane link is plain text; the view in front has a 3 px Ink rule
  below it.
- The top bar has one reading: the usage of the week, the reading the user watches most. The
  5-hour window, the GPT readings, the agents and the gates are in its popout. With a **budget
  quotient** above one, the figure is `--lamp-text` 700; at 1.5 and above, `--seal-text` 700. The
  popout's Week line reads the spend against the **budget schedule**, such as "45% vs 30%", and
  opens the Budget chart.
- The attention tag reads "N needs you" or "N need you". It counts the attention items and the
  unanswered agents, as the foot bar and Needs you do. It is hidden at 0.
- The **Attention toast** hangs under the attention tag, at its right edge: a Panel card with a
  3 px Seal rule on its left, the title in bold and the summary in Slate on two lines at most.
  The tag bounces once for each toast, except under reduced motion.

### The icon set

The icons are line drawings on a 24-unit grid: stroke 2, round caps and round joins, in
`currentColor`. An icon is 16 px, 13 px in metadata, and 14 px in tabs and docks.
`src/ui/icons.ts` holds the set, and `src/ui/Icon.tsx` draws one. A verb with no icon in the set
uses lucide until the set has one.

## Sources

Eight exemplars gave the six principles. A later reader can use them to judge a new choice.

| Exemplar                                     | What the brand takes from it                               |
| -------------------------------------------- | ---------------------------------------------------------- |
| Mini Metro                                   | A calm transit map of a system under load: lanes and nodes |
| Monument Valley                              | Plain geometry, and a small figure in a large world        |
| Teenage Engineering                          | Knobs, pills and faceplate labels                          |
| Braun, Dieter Rams                           | Enamel grounds and one accent colour with one job          |
| Harry Clarke, "A Descent into the Maelström" | The vortex as broken rings, cut in one ink                 |
| Hokusai, "The Great Wave"                    | Prussian blue as the one ink, and flat colour              |
| Fly.io                                       | A small world drawn with warmth, not a mascot              |
| Mistral                                      | Flat blocks of warm colour in exact doses                  |

The look also has two things to avoid. Warm paper with a serif display face is the look of the AI
labs. Light, mono and technical is the look of tools that call themselves a factory.
