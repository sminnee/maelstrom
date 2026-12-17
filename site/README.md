# The site

The public site at `maelstrom.sminn.ee`. [Eleventy](https://www.11ty.dev/) renders the pages, and
its Vite plugin bundles the CSS, the faces and the copy script with a content hash in each name.
The brief, with the message and the look, is [`docs/design/site.md`](../docs/design/site.md).

## Run it in a worktree

```bash
mael env start site
```

The `site` service serves the pages on `SITE_APP_PORT`, at the worktree's dev host, and reloads
on an edit. It is optional, so `mael env start` alone does not start it. A worktree whose `.env`
has no `SITE_APP_PORT` needs `mael env reset` first. The dev server writes to `.dev/`.

## Build and check it

```bash
(cd site && pnpm install)   # bin/install does this in a worktree
pnpm --dir site build    # writes site/dist/
pnpm --dir site gate     # builds, checks for 404.html, then checks each internal link
pnpm --dir site test     # the link check's own tests
```

`site/dist/` holds a directory with an `index.html` for each page, `404.html` and `favicon.ico`.
Each other file is in `dist/assets/`, with a hash in its name.

## Where the parts come from

| Part | Source |
| --- | --- |
| Colours, faces and radii | `orchestrator-ui/brand/tokens.css`, imported by `src/assets/site.css` |
| The mark | `orchestrator-ui/brand/mark.svg`, inlined in each page as a symbol sheet |
| The favicon set | `orchestrator-ui/public/` |
| The faces | The same Fontsource packages and versions as the app |
| The links and the install command | `src/_data/site.js` |

No file in `site/` names a hex colour.
