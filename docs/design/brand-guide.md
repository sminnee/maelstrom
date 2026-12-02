# The Maelstrom brand guide

Maelstrom is the calm at the centre. Many agents turn round the user, and the user stays still and
decides. The tool is for a person who thinks: it is light by day, flat and exact, and it is not a
dark factory. This document has the rules of the look. Follow it for all work on the orchestrator
UI.

The app does not have this look yet. Four redesign tasks apply it, and until then
`orchestrator-ui/src/styles/tokens.css` holds the provisional look.

The kit has five parts:

| Part           | Path                               | Use                                                            |
| -------------- | ---------------------------------- | -------------------------------------------------------------- |
| Tokens         | `orchestrator-ui/brand/tokens.css` | The colours, faces, rhythm and shape, as CSS custom properties |
| Mark           | `orchestrator-ui/brand/mark.svg`   | The three cuts of the mark, as one SVG sprite                  |
| Live reference | `orchestrator-ui/brand/index.html` | A static page that shows each rule in use, in both schemes     |
| Mockups        | `orchestrator-ui/brand/mockups/`   | Static pages that show the brand on a full app view            |
| Product brief  | `docs/design/product.md`           | The users, the purpose and the product principles              |

To see the live reference, run `mael env start web` and open `/brand/index.html` on the app URL.
The `web-fake` service does not serve the page, and the production build does not include it. The
page has no pickers: it shows the choices that were made.

The desk mockup is at `/brand/mockups/desk.html`. It draws one copy of a real desk two ways:
the graph and the kanban. Each choice it makes that this guide does not cover is in a
table below the app frame. Such a choice is a proposal, not a rule.

Two more pages are beside it. `/brand/mockups/views.html` draws the task list, a plan in review, a
changeset and the About box. `/brand/mockups/mobile.html` draws four screens of a phone: the list
by zone, the mobile graph, the things that need the user, and a session. Each has its own table of choices.

## Principles

When a choice is not in this guide, decide it with these six rules.

1. **A light ground that is not white.** Porcelain has a temperature. The dark scheme is deep
   Prussian, not black.
2. **Flat colour in exact doses.** No glow and no glass. A colour is a button, a line or a block,
   and each has one job.
3. **Plain geometry carries the meaning.** Circle, square, triangle and the 45° line. A shape is a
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
- **Tilt.** Do not turn the mark, and do not remove its tilt.

The 16 px cut is soft on a screen with one device pixel for each pixel: the inner ring and the dot
lose their edge. The live reference shows the true 16 px raster.

**Motion** is an idea, not a rule yet. The mark stays still, and code glyphs enter at the rim,
follow the rings and get small as they come to the centre. A user who sets reduced motion gets the
still mark.

## Colour

Use the token, not the hex value. No file outside a token file names a hex colour. The one
exception is the Seal fallback in `mark.svg`, for a page that does not load the tokens.

Light is the default scheme. The dark scheme follows the operating system. The primary user sees
both on the same day, so each rule holds in both.

### Grounds and inks

| Token         | Light                    | Dark                     | Use                             |
| ------------- | ------------------------ | ------------------------ | ------------------------------- |
| `--ground`    | Porcelain `#EAECEB`      | Night `#101E33`          | The page, a field, a code block |
| `--panel`     | `#F5F6F5`                | `#182B47`                | A block on the ground           |
| `--ink`       | Prussian `#14325A`       | Enamel `#ECEAE4`         | Text, outlines, the ink button  |
| `--slate`     | `#586A82`                | `#9FB0C6`                | Secondary text and labels       |
| `--hairline`  | Prussian at 13%          | White at 13%             | A rule between two parts        |
| `--seal`      | `#D63F2B`                | `#D63F2B`                | A fill, an outline, the red arc |
| `--seal-text` | `#C2331F`                | `#FF8A75`                | Red text                        |
| `--highlight` | Lamp at 45% on the panel | Lamp at 30% on the panel | The span that a comment is on   |

Black is not used. Text is Ink or Slate.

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

- **A lane colour is illustration.** It is never text, and never the ground behind text. Lamp and
  Spray are below 3:1 as lines on the light panel, and they stay for this reason.
- **A lane colour is never the only sign of a project.** Each lane has a label, and each node has
  an Ink outline.
- **A label on a lane colour is in Prussian, and only on Lamp or Spray** (7.07:1 and 7.68:1).
  White text on Moss or Clay is 3.3:1.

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

## Type

Three faces, each with one job. All three are open source. The app serves them from its own
origin. Only the live reference loads them from Google Fonts: a page that signs in with a passkey
does not call a third party for a style sheet.

| Role    | Token            | Face              | Weights            | Job                           |
| ------- | ---------------- | ----------------- | ------------------ | ----------------------------- |
| UI      | `--font-ui`      | Schibsted Grotesk | 400, 500, 700, 800 | All UI text, and each heading |
| Mono    | `--font-mono`    | Martian Mono      | 400, 500, 700      | Labels and code               |
| Reading | `--font-reading` | Source Serif 4    | 400, 600, 700      | Plans and documents only      |

| Size            | Face and weight | Size / line        | Notes                                             |
| --------------- | --------------- | ------------------ | ------------------------------------------------- |
| Display         | UI 800          | 46/48              | -0.03em tracking                                  |
| Title           | UI 800          | 28/36              | -0.03em tracking                                  |
| Section heading | UI 700          | 18/24              |                                                   |
| UI text         | UI 400          | 15/24              | Bold is 700                                       |
| Small UI text   | UI 400          | 13/18              | Rows, buttons at 700, the low rank of agent prose |
| Reading         | Reading 400     | 16.5/24            | A measure of 78ch, spaced paragraphs              |
| Block code      | Mono 400        | 12.5/18            |                                                   |
| Inline code     | Mono 400        | 0.86em             | On a ground-colour chip                           |
| Label           | Mono 500        | 10.5 to 12 px / 18 | Upper case, 0.08 to 0.12em tracking, Slate        |

- A heading in a plan or a document is in the UI face, not the reading face.
- A label is never a sentence. It names the thing beside it.
- A number that changes, such as a timer or a count, uses `font-variant-numeric: tabular-nums`.
- Italic is rare. Use it for a comment in code.

### Rhythm

The line is 24 px (`--line`) and the vertical unit is 12 px (`--unit`). A gap is one or two units:
12 px between paragraphs and round a code block, 24 px above a heading. Each block of a document
starts on the unit.

A table or a code block has a height that is off the unit. `orchestrator-ui/brand/rhythm.js` adds
the missing pixels below such a block.

## Shape and depth

| Part       | Rule                                                                             |
| ---------- | -------------------------------------------------------------------------------- |
| Block      | A radius of 12 px (`--radius-panel`), a hairline border, no shadow               |
| Code block | A radius of 8 px (`--radius-code`), in the ground colour                         |
| Pill       | Buttons, tags and the toggle (`--radius-pill`)                                   |
| Node       | 20 px across, with a 4.5 px outline (`--node-stroke`) and a panel-colour fill    |
| Lane line  | 9 px (`--lane-width`), with round ends and 45° turns                             |
| Shadow     | One: `--shadow-float`, for a block that floats above the canvas                  |
| Knob       | A 42 px circle in the ground colour with `--shadow-knob` and one line as pointer |

- The one shadow is `0 6px 18px` of Prussian at 15%. In the dark scheme it is black at 35%,
  because a Prussian shadow does not show on Night.
- A block that does not float has no shadow. A hairline separates it from the ground.
- No gradient, no blur and no glow.

## Elements

The live reference shows each of these in both schemes. The terms are those of `CONTEXT.md`.

### Canvas

- The canvas is in the panel colour, with a grid of faint dots, 40 px apart.
- **The colour of a lane is the project.** A lane is one line in its lane colour, with a mono label
  that names the project.
- **The shape of a node is its state.**

  | Shape                           | State             |
  | ------------------------------- | ----------------- |
  | Circle                          | Queued            |
  | Circle with a dot at its centre | An agent works    |
  | Square                          | Built             |
  | Triangle with a Seal outline    | An attention item |

- A node that is not an attention item has an Ink outline. The title is in the UI face at 700, beside the node.
- **The phase is a mono label** below the title, with the PR when there is one: `LAND · PR 412`.
- A worktree box is a dashed Slate outline with a mono label.
- An expanded node is a block that floats, with the one shadow. When it holds an attention item, it
  has a Seal outline and a label in Seal text.

### Decision

- A decision is a block with a Seal outline and a label in Seal text that names the wait kind.
- The last three things the agent said or did come first: small UI text in Slate, each with a
  Spray rule on its left.
- The prompt is in the UI face at 700, 16/24.
- The action that answers is the primary button. A second action is a ghost button. Deny is a
  danger button.
- A permission shows its command in a mono block. The deny reason is a field below the actions.

### Panel and reading

- The tab strip is a row of small UI text at 500. The open tab is Ink at 700 with a 3 px Ink rule below
  it. Each other tab is Slate.
- A plan or a document follows the Reading size and the rhythm. Its title is the Title size, and a
  mono line of Slate below it gives the kind, the task, the version and the reading time.
- A table has mono upper-case headers above a 1.5 px Ink rule, and hairlines between rows.
- A quote has a Spray rule on its left, and Slate text.
- The span that a comment is on has the `--highlight` fill and a 2 px Lamp rule below it. The
  comment is a block with a Lamp rule on its left.
- The review dock is at the foot of the panel: a label on the left, then a ghost button and the
  primary button on the right.

### Transcript

- Agent prose has two ranks. The high rank is for the user to read: UI text in Ink. The low rank is
  working detail: small UI text in Slate.
- A tool call is one mono row between two hairlines: a label for the tool, the command, then a
  label for the result. A failed result is in Seal text.
- A code block is in the ground colour. A file name above the code is a mono line of Slate with a
  hairline below it.

### Task list

- A row has the task id in mono Slate, the title, the project with its lane colour, a status chip
  and the desk toggle. Hairlines separate the rows.
- The title of a task on the desk is 700. The title of a task off the desk is 400.
- A status chip is a tag: mono, in a pill with a hairline border. The chip of an attention item
  has a Seal outline and Seal text.
- A filter chip that is on has an Ink fill and ground-colour text.
- The desk toggle is a pill with an Ink outline and a small knob. When it is on, the pill has an
  Ink fill.

### Controls

| Control       | Rule                                                                                  |
| ------------- | ------------------------------------------------------------------------------------- |
| Primary       | A Seal fill with white text. Only for the action that answers an attention item       |
| Ink button    | An Ink fill with ground-colour text. The main action of a view with no attention item |
| Ghost button  | An Ink outline with Ink text. A second action                                         |
| Danger button | A Seal outline with Seal text. An action that removes or denies                       |
| Field, select | The ground colour inside a panel, a hairline border, a mono label above               |
| Checkbox      | The Ink colour when it is on                                                          |
| Tag           | Mono 11 px in a pill with a hairline border                                           |
| Keyboard hint | Mono 11 px in a chip with a 4 px radius and a heavier lower border                    |
| Focus         | A 2 px Ink outline, 2 px from the control                                             |

A view has one primary button at most. The top bar has the mark in the three-ring cut, the name,
the count of agents as a tag, and the count of attention items as a tag with a Seal outline.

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
