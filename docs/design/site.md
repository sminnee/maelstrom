# The Maelstrom site brief

This brief sets the message and the look of the public site at `maelstrom.sminn.ee`. Each site
task follows it.

The site has one job: a developer who runs Claude Code learns what Maelstrom is, sees it, and
installs it. `docs/design/product.md` holds the product brief, and `docs/design/brand-guide.md`
holds the look. This brief applies both to a public page. Where this brief and the brand guide
disagree, the brand guide wins.

## Reader

The reader is an experienced developer who already runs Claude Code. The reader knows git and
has tried two or three agents at once. The reader does not know the Maelstrom vocabulary.

The reader arrives from the GitHub repository, a link in a post, or a search. The reader gives
the page about ten seconds before a decision to read on.

## Message

### The one idea

**Many agents turn round you. You stay still and decide.**

The brand guide opens with this idea, and the mark draws it: rings in motion round a dot.
The site says it in words, then shows it with the desk.

### Headline and support

| Part       | Words                                                                              |
| ---------- | ---------------------------------------------------------------------------------- |
| Headline   | Run many agents. Stay at the centre.                                               |
| Support    | Maelstrom runs several Claude Code agents at once, each in its own worktree, and shows every one on a single canvas. You see what works, what waits on you, and what comes next. |
| Action     | The install command, in a code block with a copy button                             |
| Second     | Read the guide · GitHub                                                             |

The problem statement comes directly below the hero, in the README's words: "One agent on one
branch is easy. Several at once is not."

### Five pillars

Each pillar is one section of the home page: a heading, two or three sentences, and one picture
of the real UI.

| # | Heading                         | Claim                                                                                         | Picture                                  |
| - | ------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 1 | Every agent on one canvas       | The canvas draws each task as a node on its project's lane. The shape of a node is its state. | One lane of the desk                     |
| 2 | Answer where you are            | A question, a permission or a plan review shows as a Decision on the node. You answer it there. | An expanded node with a Decision         |
| 3 | Work in the right order         | The Task tracker knows which task follows which, and which tasks share one pull request.      | A Follows row of a chain                 |
| 4 | Each agent in its own worktree  | Each worktree has its own branch, ports and services. Two agents never collide.               | A terminal: `mael add`, `mael env start` |
| 5 | From plan to merged pull request | The agent plans with you, builds, reviews, pushes the PR and takes CI to green.               | The strip: plan → build → review → PR → merged, in HTML |

A short list follows the pillars, with one line each: the phone layout, remote hosts, the jig,
and the Linear, Sentry and GitHub integrations. Each line links to its guide.

### Honest facts

The page states these plainly, in one section near the foot:

- Maelstrom is open source, under the MIT licence.
- It runs on macOS and Ubuntu Server 24.04.
- It needs Claude Code, and it is opinionated.
- One developer builds it and uses it each day.

### Voice

- Write as the UI writes: short, exact and dry. State what the tool does.
- Use the terms of `CONTEXT.md`. Explain desk, Decision and worktree the first time each shows.
- Use no superlative, no "AI-powered", no "10x", and no "factory" or "swarm".
- Invent nothing. The product has no testimonials, no benchmarks, no user counts and no
  pricing, so the site shows none.
- "Agent" means a Claude Code session. The site does not claim support for another agent.

## Look

The site is a page of the same world as the app. It uses the app's tokens, faces, mark and
shapes. A reader who installs Maelstrom after the site sees no change of look.

### What carries over unchanged

| Part    | Rule on the site                                                                       |
| ------- | -------------------------------------------------------------------------------------- |
| Schemes | Light is the default: Porcelain ground, Prussian ink. Dark follows the operating system. |
| Faces   | Schibsted Grotesk for text and headings, Martian Mono for labels and code. Self-hosted.  |
| Shape   | 12 px blocks with a hairline, no shadow. Pills for buttons. No gradient, blur or glow.   |
| Labels  | Mono, upper case, Slate: the eyebrow above each section heading.                         |
| Mark    | The lockup in the top bar. The four-ring cut, large, in the hero.                        |
| Code    | A ground-colour block with the code colours. The install command sits on the ground, so its block is panel-colour. |

### Rules the site adds

1. **Seal stays for the user.** The install action is the Ink button, not a Seal button. Seal
   shows only in the mark and in a picture of an attention item. The page then teaches the
   app's one rule of colour: red means "this needs you".
2. **Pictures are the real UI.** Each product picture is a capture of the app on its fake
   server, in the light and the dark scheme. `pnpm --dir site capture` makes them again from
   the fake mode. Pillar 4's terminal and pillar 5's strip are HTML, as no one view of
   the app shows them. The site has no stock art, no 3D and no mascot.
3. **The hero is the desk.** The mark sits beside the headline. Below them, a capture of the
   desk spans the page width in a 24 px box. Lane colours show there and nowhere else.
4. **A larger display size.** The headline uses "Site display", a size the brand guide adds for
   the site.
5. **One measure.** Text holds a 68ch measure. Pictures break out to 1120 px. Sections are
   96 px apart on a wide screen: eight units.
6. **The mark stays still.** The brand guide calls motion "an idea, not a rule yet". The site
   has no scroll effects and no animation, apart from a hover state.
7. **No reading face on the home page.** Source Serif 4 is for plans and documents. The docs
   pages use it for body text. The home page does not.

### What the site avoids

The brand guide names two looks to avoid, and both tempt a public page. A dark hero with a glow
is a third: the site is light by day.

### Home page layout

![Wireframe of the home page](site-home.svg)

## Pages

| Path            | Content                                                          | Source                   |
| --------------- | ---------------------------------------------------------------- | ------------------------ |
| `/`             | The home page: hero, problem, five pillars, facts, install       | New copy, from this brief |
| `/guide/…`      | The user guides                                                  | `docs/guide/*.md`        |
| `/reference/…`  | The CLI, configuration and environment reference                 | `docs/reference/*.md`    |
| `/changelog/`   | The changelog                                                    | `CHANGELOG.md`           |
| `/404.html`     | Not found                                                        | New                      |

The guide and reference pages render the repository's markdown. The docs keep one source, and
the site never forks them.

## Build

- **The site lives in this repository, in `site/`.** It imports
  `orchestrator-ui/brand/tokens.css` and `mark.svg`, so the brand has one source. It renders
  `docs/`, so the docs have one source.
- **Eleventy builds it.** The author's other static sites use Eleventy. It renders markdown
  with no client framework, and the pages ship no JavaScript apart from the copy button.
- **The output is `site/dist/`**: plain files that suit S3 and CloudFront. Each page is a
  directory with an `index.html`. Asset file names carry a content hash.
- **A `site` service** serves it in a worktree: `mael env start site`.
- **A `site` gate** builds the site, checks that the social card, `sitemap.xml` and `robots.txt`
  are in it, and checks each internal link, picture source and fragment.
- **A relative link in a doc to a file that does not exist fails the build.** See
  `site/README.md`, "The docs pages".
- **Each push to `main` publishes it.** See `site/README.md`, "Publish it". The `aws-infra`
  project owns the bucket, CloudFront, the certificate and DNS.

## Out of scope

- Analytics, a blog, a newsletter form and search.
- Motion of the mark.
