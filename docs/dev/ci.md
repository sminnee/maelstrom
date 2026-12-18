# CI gates

Maelstrom's CI runs six gates: `test`, `lint`, `e2e`, `web`, `jig` and `site`. [tangier](https://github.com/sminnee/tangier)
defines them in `pipeline.toml` at the repository root. A gate whose content already has a record
does not run again in CI, so a push after a local run costs CI almost nothing. `e2e` accepts only
a record from CI.

A project with `merge: local` runs these gates in maelstrom's own build queue, not in GitHub
Actions. Maelstrom moves to that mode in a later task, which rewrites this doc. See
[the build queue](build-queue.md).

## The gates

`pipeline.toml` holds each gate's command and gate scope. `web` is a group of five members:
`web.lint`, `web.typecheck`, `web.knip`, `web.test` and `web.build`. Each member keeps its own
record, so a lint failure does not rerun the build. `jig` is a group of four members for the jig's
Vite plugin in `vite-plugin-mael-jig/`: `jig.lint`, `jig.typecheck`, `jig.test` and `jig.smoke`.

The web dev server loads the plugin's source, so `vite-plugin-mael-jig/**` is in the `web` gate
scope too. The `jig` gate scope holds the plugin alone, so a change to `orchestrator-ui/` does not
rerun the pack smoke, which installs from the network.

`site` is a group of two members for the public site in `site/`: `site.test` runs the tests of the
link check and of `lib/docs.mjs`, and `site.build` builds the site and runs the link check on
`site/dist/`. The site reads the brand's `tokens.css` and `mark.svg`, and the favicon set, from
`orchestrator-ui/`. It renders `docs/guide/`, `docs/reference/` and `CHANGELOG.md`, and a link
to a missing file fails its build. `docs/`, `CONTEXT.md` and `CHANGELOG.md` are in the `site` gate
scope with those files, so a token or doc change reruns the gate.

A **gate scope** is the set of files a gate reads. tangier hashes the commands and the gate
scope's content into a gate key. A pass is recorded under that key as a git ref under
`refs/tangier/gates/`. Content that already has a record does not run the gate again, whatever
its commit.

## How CI uses them

`.github/workflows/test.yml` has a `gates` job first. It runs
`tangier gate github-outputs` and emits `<gate>-run` for each gate. The `test`, `lint`, `web`,
`jig` and `site` jobs run only when their output is not `false`:

- A gate whose gate scope the diff does not touch is `not-needed`. Its job is skipped.
- A gate whose content has a record is `verified`. Its job is skipped.
- Any other gate is `required`. Its job runs `tangier gate run <gate> --read-only`. CI records
  nothing.

These jobs check out 20 commits and pass `--base HEAD^1`. `HEAD^1` is the PR merge commit's first
parent: the tip of the base branch. The diff from it is the PR's change.

`e2e` is a CI-only gate. Its job runs on every pull request and runs
`tangier gate run e2e --accept ci`. It counts only CI's runs, and it writes its own record, so the
job has `contents: write`. `gate run` skips the suite when the content is `not-needed`, or CI has
already passed it.

The detection fails open. When the `gates` step fails, it sets no output, and the `test`, `lint`,
`web`, `jig` and `site` jobs run. A job skipped by its `if:` reports success, so the required checks
`test`, `lint` and `web` are always satisfied. `jig` and `site` are not required checks until
branch protection names them. `e2e` always runs.

Every gate job runs its gate through `uvx tangier`, so each one needs PyPI to serve tangier. CI
installs the latest release, not a pinned version. When the fetch fails, the jobs fail red. They
do not fall back to the raw command.

## Local passes

Run the pre-PR gate on the clean tree after `/code-review`, before you open a PR. Run it again
after any rebase:

```bash
tangier gate run lint test web jig site --fail-fast
```

`e2e` runs in CI only.

`gate run` starts a background job and waits 60 seconds for it. Exit 3 means the job is still
running. An agent under the agent daemon ends its turn: the orchestrator's gate watch sends it a
`gate` External event when the job ends. Outside the daemon, run the printed `tangier gate wait
--job <n>`, and repeat it while it exits 3. Do not start `gate run` again: a second run exits 2 while the job runs. Do not edit the worktree while
the job runs: a gate whose files change under it writes no record. `tangier gate status` shows
each recent job and its gates.

Each pass is recorded locally, and `gate run` then publishes it to origin, where CI finds it. A
failed publish prints `warning: gate records stay local` and does not change the exit code. After
that warning, run `tangier gate sync`.

In CI, `gate run` runs inline and does not start a job.

A worktree on a **Remote host** runs its gates on that host. Its gate jobs and local passes are
the host's. The parent shows the host's gate jobs merged, under `cobalt:` ids.

The project sets no `pre_push_cmd`, so `mael gh create-pr` and `mael sync` push without a check.

Install tangier 0.3.5 or later, and see each gate's status:

```bash
uv tool install "tangier>=0.3.5"
tangier gate run --all --dry-run   # each gate's status, and what it would run
```

`.github/workflows/gate-sync.yaml` runs `tangier gate sync` once a month. It deletes records older
than `[gate] prune-after-days` in `pipeline.toml`, which is 30.

## Change a gate scope

When a gate command starts to read a new file, add the file to the gate scope in
`pipeline.toml`. A gate scope path is a literal path or `dir/**`. tangier rejects any other glob.

A gate scope that misses an input gives a false pass. A change to that input leaves the key the
same, so CI reuses an old record and never runs the gate on the new content. A change to
`pipeline.toml` or `test.yml` reruns every gate, because `ci-inputs` is in every gate scope.

## SHA buckets

`pipeline.toml` also holds the SHA buckets: `web`, `orchestrator`, `agent-daemon`, `cli`,
`common`, `agent`, `domain`, `python-deps` and `jig`. Its comments say how each `depends` list
is chosen. A SHA bucket named after a service gives that service its
[service version](../guide/dev-environments.md#service-versions), and each SHA bucket named
after a [component](../../CONTEXT.md) gives that component its version. `mael self setup`
restarts the host services whose components moved. Tests and READMEs are
excluded from the SHA buckets, so a test-only change restarts nothing.

The SHA buckets do not use a global `[sha] exclude`. tangier applies that list to gate scopes
too, so excluding `**/tests/**` there would let a test-only change skip the `test` gate.

The `gates` job runs `tangier changemap sha --all`, so a broken SHA bucket fails CI.
`cli/tests/test_pipeline_config.py` checks that each core service and each component has a SHA
bucket.

## The release workflow

`.github/workflows/release.yml` runs on a pushed `v[0-9]*` tag, which `bin/publish` makes. It runs
`bin/build-bundle --tag "$GITHUB_REF_NAME"`. It publishes `maelstrom.tar.gz` as a GitHub
Release, with the tag's `CHANGELOG.md` section as its notes. A tag that ends in `a`, `b` or
`rc` and a number makes a pre-release. It runs no gate: `bin/publish` ran them before it
tagged.

`.github/workflows/release-jig.yml` releases `vite-plugin-mael-jig` on its own. Someone starts it
by hand on `main`. See "The package is released on its own" in
[orchestrator-ui.md](orchestrator-ui.md).

`.github/workflows/deploy.yml` publishes the Site on each push to `main` that changes it. The
`site-deploy` tag in `pipeline.toml` says which files change it. See
"Publish it" in [`site/README.md`](../../site/README.md).

A bundle's requirements come from `uv.lock`, and its wheels install with `--no-deps`. So each CI
job runs `uv sync --locked`, and a `pyproject.toml` change without `uv lock` fails CI.

The `e2e` gate builds a bundle too, in `tests/test_release_bundle.py`, so its scope takes the
web inputs. Its CI job installs pnpm, tangier, and `typescript-language-server` with
`typescript`, at pinned versions, for `test_language_servers_e2e.py`.
