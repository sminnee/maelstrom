# The site

The public site at `maelstrom.sminn.ee`. [Eleventy](https://www.11ty.dev/) renders the pages, and
its Vite plugin bundles the CSS, the faces and the copy script with a content hash in each name.
The brief, with the message and the look, is [`docs/design/site.md`](../docs/design/site.md).

## Run it in a worktree

```bash
mael env start site
```

The `site` service serves the pages on `SITE_APP_PORT`, at the worktree's dev host, and reloads
on an edit to a file in `site/`. It does not reload on an edit to a doc: restart it with
`mael env restart site`. It is optional, so `mael env start` alone does not start it. A worktree whose
`.env` has no `SITE_APP_PORT` needs `mael env reset` first. The dev server writes to `.dev/`.

## Build and check it

```bash
(cd site && pnpm install)   # bin/install does this in a worktree
pnpm --dir site build    # writes site/dist/
pnpm --dir site gate     # builds, checks for 404.html, the social card, sitemap.xml and robots.txt, then each internal link
pnpm --dir site test     # the tests of the link check, of lib/docs.mjs and of the Viewer-request function
```

`site/dist/` holds a directory with an `index.html` for each page, `404.html`, `favicon.ico`,
`social-card.png`, `sitemap.xml` and `robots.txt`.
Each other file is in `dist/assets/`, with a hash in its name.

## The docs pages

The site renders `docs/guide/*.md`, `docs/reference/*.md` and `CHANGELOG.md` from where they
are. `site/` holds no copy. `lib/docs.mjs` reads the markdown at build time:

- Each heading gets the id GitHub gives it, so a fragment works on GitHub and on the site.
- A link to a doc the site renders goes to its page. A link to any other repository file goes
  to GitHub. A relative link to a file that does not exist fails the build.
- Shiki colours each fenced code block with the `--syntax-*` tokens.

`src/_data/docOrder.js` gives the order of the pages, the label of each in the side list, and
its line on `/guide/` or `/reference/`. **A new guide needs a row there.** The build fails on a
doc with no row, and on a row with no doc.

## Publish it

`.github/workflows/deploy.yml` publishes the site on each push to `main` that changes it. To
publish again, use Actions → deploy → Run workflow. The workflow has three jobs:

| Job | What it does |
| --- | --- |
| `changes` | Runs `tangier changemap github-outputs` on the push. The other jobs run only when it sets `site-deploy-touched`. A manual run always sets it. |
| `build` | Runs `pnpm --dir site test` and the site gate, and keeps `site/dist/` as an artifact. |
| `publish` | Runs in the GitHub Environment `site`, which allows only `main`. Assumes the publish role, then runs `site/scripts/deploy.sh`. |

The `site-deploy` tag in `pipeline.toml` holds every input of the site, and `deploy.yml`. A push
that changes none of them publishes nothing. After a failed publish, rerun the workflow.
`site/scripts/deploy.sh` does three steps:

1. Sync `site/dist/` to the bucket, and delete each file that `dist/` does not hold.
2. Update and publish the Viewer-request function from `site/edge/viewer-request.js`.
3. Invalidate `/*` on the distribution.

Each step can repeat. Only the `publish` job has
the publish role, and it installs no dependencies.

The `aws-infra` project owns the role, the bucket, the distribution and the function's config. A
change to them is an `aws-infra` task. The GitHub Environment `site` holds four variables, which
come from `aws-infra`: `AWS_PUBLISH_ROLE_ARN`, `SITE_BUCKET`, `SITE_DISTRIBUTION_ID` and
`SITE_VIEWER_REQUEST_FUNCTION`.

## Make the captures

```bash
pnpm --dir site capture
```

Each product picture on the home page is a capture of the real UI, in the light and the dark
scheme. The script starts the worktree's `web-fake` and `site` services. It opens the `site` and
`site-decision` scenarios of the fake mode, crops each view, and writes WebP files to
`src/assets/captures/`. It writes the size of each one to `src/_data/captures.json`. Then it
captures the dev-only `/social-card/` page to `src/social/social-card.png`.

It needs `agent-browser` and ImageMagick's `magick`. CI does not run it, so nothing fails when a
capture goes stale. Run it after a change to the UI that the captures show, and before each site
release, and commit what it writes.

## Where the parts come from

| Part | Source |
| --- | --- |
| Colours, faces and radii | `orchestrator-ui/brand/tokens.css`, imported by `src/assets/site.css` |
| The mark | `orchestrator-ui/brand/mark.svg`, inlined in each page as a symbol sheet |
| The favicon set | `orchestrator-ui/public/` |
| The faces | The same Fontsource packages and versions as the app |
| The links and the install command | `src/_data/site.js` |
| The guide and reference pages | `docs/guide/`, `docs/reference/`, through `lib/docs.mjs` |
| The changelog page | `CHANGELOG.md`, through `lib/docs.mjs` |
| The order of the docs pages | `src/_data/docOrder.js` |
| The captures and the social card | `pnpm --dir site capture`, from the `site` and `site-decision` scenarios (`orchestrator-ui/src/fake/siteDesk.ts`) |

No file in `site/` names a hex colour.
