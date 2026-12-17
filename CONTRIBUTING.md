# Contributing

Issues and pull requests are welcome.

## Setup

```bash
git clone https://github.com/sminnee/maelstrom.git
cd maelstrom
uv sync --all-extras
uv tool install --editable ./cli
uv tool install "tangier>=0.3.5"
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

`.git-blame-ignore-revs` lists the commits that only reformat. The last line tells `git blame` to
skip them, so each line keeps its real author. GitHub does this for you.

Python 3.11 or newer, and [uv](https://docs.astral.sh/uv/). To use maelstrom on itself, install a
release: `mael self setup` puts the Claude Code skills and hooks in place.

## Before you open a PR

Run the pre-PR gate before you open a PR:

```bash
tangier gate run lint test web jig site --fail-fast
```

`pipeline.toml` defines the gates. When `gate run` exits 3, or warns `gate records stay local`,
see [CI gates](docs/dev/ci.md#local-passes).

These are the Python commands each gate runs:

```bash
uv run pytest -m 'not e2e'         # test: unit tests
uv run pytest -m e2e -v            # e2e: end-to-end tests
bin/lint                           # lint: ruff lint, ruff format check, pyright, import contracts, vulture
```

`bin/publish` runs the same three before it uploads anything.

`ruff format` decides the layout, so let it. `bin/lint` only checks; run `uv run ruff format .`
to apply it. `bin/lint` reads the same paths.

The `web` gate runs these commands for a change under `orchestrator-ui/`:

```bash
cd orchestrator-ui && pnpm lint && pnpm typecheck && pnpm test && pnpm build
bin/knip-check                     # dead code in orchestrator-ui/
```

CI runs them in the `web` job.

The `site` gate runs these commands for a change under `site/` or to the brand it reads:

```bash
pnpm --dir site test               # site.test: the link check's own tests
pnpm --dir site gate               # site.build: build to site/dist/, then the link check
```

CI runs them in the `site` job. `site/README.md` has the rest.

`bin/lint` runs vulture and `bin/knip-check` runs knip. Each finds code nothing calls. See
[dead code](docs/dev/dead-code.md) for how the two passes differ, what to do with a finding, and
where a false positive goes. `bin/publish` runs vulture but not knip: it ships the Python wheel,
and the web app is not in it.

### Tests in an agent sandbox

An agent sandbox denies `bind()` on every Unix socket path, so a test that needs a real
daemon on a real socket cannot run there. Such a test carries the `binds_socket` marker,
which `conftest.py` skips only when it finds `bind()` denied.

Write a new socket test against a `socket.socketpair()`, not a bound path. Both endpoints of a
pair are the same connected Unix socket, so the framing under test is unchanged, and the
`open_connection` seam in `agent_transport.py` is where a test hands one in.

## Commits and pull requests

Prefix commits with `feat:`, `fix:`, `refactor:` or `chore:`. Explain why the change is right,
not what the diff already shows.

Add an entry to the `Unreleased` section of `CHANGELOG.md` for anything a user would notice — a
new command, a new flag, a changed default, a removed command. Changed behaviour especially: it
is what someone upgrading is scanning for, and the changelog is where they find out. `bin/publish`
refuses to release while `Unreleased` is empty.

Keep the documentation in step with the behaviour in the same change. `docs/reference/cli.md`
covers every command and flag, `docs/reference/configuration.md` every config key, and
`docs/reference/environment.md` every environment variable.

`CONTEXT.md` is the domain glossary. Read it before you name anything or write prose, and reuse
its terms verbatim — including the words each term says to avoid. `docs/README.md` maps the
subdomains and their subsystems. A subdomain with its own glossary has it at
`docs/specs/<subdomain>/CONTEXT.md`: read that one too, and add a new term to the glossary of
the subdomain that defines it.

## Releasing

See the [Release](README.md#release) section of the README.
