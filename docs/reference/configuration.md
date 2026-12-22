# Configuration reference

Maelstrom reads two files:

| File | Scope | Checked in |
|---|---|---|
| `.maelstrom.yaml` | One project | Yes — it describes the project. |
| `~/.maelstrom/config.yaml` | One machine | No — it holds your API keys. |

Maelstrom finds `.maelstrom.yaml` by searching upward from the current directory.

`MAEL_HARNESS_TYPE` is a process environment variable, not a YAML key. Set it to `cli` or
`daemon` to select the default harness transport. Other values select `cli`. Daemon agents set
it to `daemon` for nested launches. With `daemon`, a launch refuses `--cli`: a driven agent has
no terminal to run the CLI in. `mael task add-scheduled` ignores it and always uses `daemon`.

---

## Project configuration — `.maelstrom.yaml`

Put this file in your repository root.

### Top-level keys

| Key | Type | Default | Meaning |
|---|---|---|---|
| `services` | map | `{}` | Structured service definitions. Preferred. See below. |
| `scripts` | map | `{}` | One-shot commands that [`mael run`](cli.md#scripts) runs by name. See [`scripts:`](#scripts). |
| `port_names` | list of string | `[]` | Legacy flat port names. Each gets a `<NAME>_PORT` variable. |
| `shared_port_names` | list of string | `[]` | Legacy flat port names shared across worktrees in the project. |
| `main_port_base` | int | — | Port base reserved for the `_main` worktree, making it the project's fixed environment. Must be 1-6552 and outside 300-999. See below. |
| `install_cmd` | string | `""` | Command that installs dependencies. Runs on worktree creation, in the background, with its output in `~/.maelstrom/logs/<project>/<worktree>/install.log`. Also runs on `mael env start`: see [the CLI reference](cli.md). |
| `host_checks` | list of map | `[]` | **Project host check**: the tools, packages and checks the host needs for this project. See below. |
| `pre_push_cmd` | string | — | Check that runs after the last rebase and before a push. See below. |
| `start_cmd` | string | `""` | Fallback start command when there is no `services:` block and no Procfile. |
| `linear` | map | — | Linear settings. See below. |
| `sentry` | map | — | Sentry settings. See below. |
| `uptimerobot` | map | — | UptimeRobot settings. See below. |
| `deploy` | map | — | The GitHub environments that signal each **Landing** step. See below. |
| `diff_groups` | list of map | `[]` | The **Diff groups** the Changes tab sorts a diff's files into. See below. |
| `docs` | list of map | one `Docs` section | The **Doc sections** the Docs tab lists a project's markdown files in. See below. |
| `links` | list of map | `[]` | The **Project links** the Project menu offers, such as the live site. See below. |
| `merge` | string | `github` | How a task's work merges: `github` (a PR) or `local` (the **Build queue**). See below. |
| `build_slots` | int | `2` | How many **Build worktrees** the Build queue runs at once, in a `merge: local` project. 1 or more. |
| `task_skills` | list of map | `[]` | The **Task skills** the orchestrator UI's Planning field offers after its three levels. See below. |
| `aws` | map | — | The **AWS profiles** that `mael aws login` may log in to. See below. |

When `services:` is present it supersedes `port_names`, `shared_port_names`, the Procfile
and `start_cmd`. Precedence is **`services:` → Procfile → `start_cmd`**.

The legacy flat form still works. Use it for a single-process project:

```yaml
install_cmd: "npm install"
start_cmd: "npm run dev"           # used only with no services: and no Procfile
port_names: [FRONTEND, SERVER]     # -> FRONTEND_PORT, SERVER_PORT
shared_port_names: [DB]            # -> DB_PORT, one copy for the whole project
```

`port_names` and `shared_port_names` still allocate ports and write `.env` on this path. Only
the start mechanism differs. `start_cmd` runs as one service named `app`. With no `services:`,
no Procfile and no `start_cmd`, `mael env start` fails.

### `main_port_base:`

`main_port_base` gives the `_main` worktree a port base that never changes, so the project has
one always-there environment:

```yaml
main_port_base: 277        # FRONTEND 2770, FRONTEND_HMR 2771, ORCHESTRATOR 2772
```

`_main` then gets a `.env` and answers to every `mael env` verb, addressed as
`<project>._main`. Ports come off the base as usual: `main_port_base * 10 + index`.

The base must fall from **1 to 6552**, and **outside 300-999**. Maelstrom rejects anything else
when the config loads. Inside 300-999 the allocator could hand the same base to a NATO worktree
without a word; above 6552 the derived ports pass 65535 and no service can bind.

Omit the key and `_main` keeps no ports and no `.env`. See
[the fixed environment](../guide/worktrees.md#the-fixed-environment).

### `merge:` and `build_slots:`

`merge:` chooses what `mael merge submit`, `status`, `withdraw` and `retry` do, and how
`mael git merge` and the node's **Merge** button merge:

| Value | What a submit does |
|---|---|
| `github` | Pushes and opens or updates the PR, as `mael gh create-pr` does. GitHub Actions gates it. |
| `local` | Pushes the branch and submits its head to the task's **Merge request**. The orchestrator server's **Build queue** runs every gate on it in a **Build worktree**. |

```yaml
merge: local
build_slots: 2     # _build1 and _build2
```

Each Build worktree is a detached checkout beside `_main`, made on first use. It takes its
ports from the pool, as a NATO worktree does. Maelstrom rejects an unknown `merge:` value, and
a `build_slots:` that is not an integer of 1 or more, when the config loads. See
`docs/dev/build-queue.md` in the maelstrom repository.

### `host_checks:`

The list of what the host needs for this project, such as a tool that `mael self check-host`
does not check. Each entry says how to check the item and how to install it. Maelstrom picks the
install command for the host's OS.

```yaml
host_checks:
  # A tool on PATH, with a minimum version, and a package for each OS.
  - tool: node
    min_version: "22"
    brew: node
    linux: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs
  - tool: pdftotext
    apt: poppler-utils
    brew: poppler
  - tool: kubectl
    snap: kubectl --classic
    brew: kubectl
  - tool: agent-browser
    npm: agent-browser
  # A Linux build library: dpkg checks it. It is not checked on macOS.
  - apt: [libssl-dev, pkg-config]
  # A free-form install needs tool: or check:.
  - tool: bantasy
    install: go install github.com/sminnee/bantasy/cmd/bantasy@latest
  # A sign-in: mael self check-host runs fix: after a yes.
  - name: aws sign-in
    check: aws sts get-caller-identity --profile dev
    fix: aws sso login --profile dev
```

#### Entry keys

| Key | Value | Meaning |
|---|---|---|
| `name` | text | The entry's label. Default: `tool`, else the shorthand's packages. An entry with only `check:` must set it. |
| `tool` | text | A command that must be on PATH. |
| `min_version` | dotted version, quoted | The lowest version of `tool`, such as `"3.10"`. Maelstrom reads the first number in `<tool> --version`, such as `22.4.1`. Needs `tool`. |
| `check` | command | A shell command that exits 0 when the item is met. It runs with `sh -c` in the worktree, with a 20 second timeout. |
| `os` | `linux` or `darwin` | Check the entry on this OS only. |
| `apt`, `snap`, `brew`, `cask`, `uv_tool`, `npm` | package, or list of packages | A package shorthand: it gives both the check and the install. |
| `linux`, `darwin` | command | A free-form install command for one OS. |
| `install` | command | A free-form install command for both OSes. |
| `fix` | command | A command that meets the item, such as a sign-in. `mael self check-host` runs it after a yes. |
| `hint` | text | Shown beside an unmet entry. |

Maelstrom refuses an entry with an unknown key, two entries with one label, and an entry with
no `tool`, no `check` and no shorthand. It refuses an unquoted decimal `min_version`, because
YAML reads `3.10` as `3.1`. It refuses a free-form install (`install`, `linux` or
`darwin`) without `tool` or `check`, because it cannot derive a check from a command. An entry
may not set `apt` with `snap`, `brew` with `cask`, or more than one of `uv_tool`, `npm` and
`install`. It also refuses `required` and `needs`: only maelstrom's own `shared/host-checks.yaml`
sets them, so a project cannot make `mael self check-host` fail.

#### How an entry is checked

An entry is met when its `tool` is on PATH, at `min_version` or later, and its `check` exits 0.
A version that `--version` does not show is unmet. An entry with no `tool` and no `check` asks
the package manager of its shorthand:

| Shorthand | Check | Install |
|---|---|---|
| `apt` (Linux) | `dpkg-query` shows each package as `install ok installed` | `sudo apt-get install -y <pkgs>` |
| `snap` (Linux) | `snap list` with the first word of each value | `sudo snap install <pkgs>` |
| `brew` (macOS) | `brew list --formula <pkgs>` | `brew install <pkgs>` |
| `cask` (macOS) | `brew list --cask <pkgs>` | `brew install --cask <pkgs>` |
| `uv_tool` | each package in `uv tool list` | `uv tool install <pkgs>` |
| `npm` | `npm ls -g <pkgs>` | `npm install -g <pkgs>`, with `sudo` on Linux |

Such an entry with no shorthand for this OS, such as `apt:` alone on macOS, is not checked on
this OS. The install command is the first that the entry sets, in this order: `linux:` or
`darwin:`; the OS's package shorthand; `uv_tool`, `npm` or `install:`; then `fix:`. An entry
with none shows only its `hint:`.

#### Where it runs

| Command | Config | What an unmet entry does |
|---|---|---|
| Worktree setup (`mael add`, a task launch, an open in the UI) | The worktree's | Prints the entry and its install command, and lists it under `## Host check` in `.claude/CLAUDE.local.md`. The install still runs. |
| `mael env reset`, `mael mv` | The worktree's | Lists it under `## Host check` in `.claude/CLAUDE.local.md`, which these commands write again. |
| `mael self check-host` | Each project's `_main` | Prints `✗` under **Projects**, and installs after a yes. The exit code does not change. |
| `mael project check` | `_main` | A warning, so the command exits 1. |
| `mael project add` | `_main` | Prints the entry after the clone. The exit code stays 0. |

Worktree setup checks the worktree's own config, so a branch that adds a tool is checked on that
branch. Each write of `.claude/CLAUDE.local.md` skips the check when the **Host check stamp**, `~/.maelstrom/host-check-stamps.json`,
holds the config's hash. The hash covers the entries and the OS. A check with no unmet entry
adds its hash to the stamp. An unmet entry writes no stamp, so each setup checks every entry
again until all of them pass. The other three commands always check, so a tool removed after a
pass shows.

`mael self check-host` asks once for an entry that two projects list with the same keys. Two
entries with one label and different keys, such as two `min_version` values, are two items.

`check_host_cmd:` is no longer run. `mael project check` warns a project that still sets it.

### `pre_push_cmd:`

A shell command that verifies the exact commit maelstrom is about to push. Use it when the project
records that its checks passed on a commit, and CI reuses that record. The record is only useful
when the pushed commit is the one the check saw.

```yaml
pre_push_cmd: bin/pre-push-gates
```

The command runs with `sh -c` in the worktree, after the rebase. Its output streams to the
console. A non-zero exit stops the push, and the branch stays rebased and unpushed.

| Command | When the check runs |
|---|---|
| `mael gh create-pr` | Always. When `main` moves during the check, it rebases and checks again, up to 3 times. |
| `mael sync` | When the branch is on the remote, so the sync will push. |
| `mael sync-all`, the orchestrator's sync, opening and closing a worktree | Never. These push without the check. |

`--skip-pre-push` on `mael sync` and `mael gh create-pr` pushes without the check. Keep it for an
emergency.

### `services:`

Each entry is a named service. Maelstrom infers the type: an `engine` makes it a
**container** service, otherwise it is a shell **command** service.

| Key | Type | Applies to | Meaning |
|---|---|---|---|
| `command` | string | command | The shell command to run. **Required** for a command service. |
| `dir` | string | command | Working directory, relative to the worktree root. |
| `engine` | string | container | `docker` or `apple-container`. Its presence makes the service a container. |
| `image` | string | container | Container image. **Required** for a container service. |
| `args` | list of string | container | Arguments appended after the image, e.g. `["-c", "max_locks_per_transaction=1024"]`. Each element becomes one shell word, so it must not contain a space or a shell metacharacter. |
| `publish` | list of string | container | Host-to-container port mappings, e.g. `["${DB_PORT}:5432"]`. |
| `volume` | string | container | Mount path. The named volume derives from the container name. |
| `host_var` | string | container | Variable that receives the polled VM IP. Only valid for `apple-container`, and only meaningful when `shared: true`. |
| `ports` | list of string | both | Named ports this service owns. Each becomes `${<NAME>_PORT}`. A port whose name has an `APP` or `FRONTEND` segment, such as `LADLE_APP` or `FAKE_FRONTEND_HMR`, is web-facing: the service's first one is its link in the orchestrator. |
| `env` | map | both | Extra environment variables for the service. |
| `secrets` | list of string | both | **Declared secrets**: the Secret names the service gets from the Secret store at start. See below. |
| `shared` | bool | both | Default `false`. When true, the service is shared across worktrees in the project. |
| `optional` | bool | both | Default `false`. When true, `mael env start` skips the service. Start it with `mael env start <name>`. |

Maelstrom rejects the config when any of these is true:

- A container service has no `image`, or a command service has no `command`.
- `engine` is not a known engine.
- `ports` is not a list of names.
- `args` is not a list of strings.
- `args` is set on a command service.
- `host_var` is set on a service that is not `apple-container`.
- A service is both `shared` and `optional`.
- `secrets` is not a list of Secret names: letters, digits and `_`, not starting with a digit.

```yaml
services:
  frontend:
    ports: [FRONTEND, FRONTEND_HMR]      # -> ${FRONTEND_PORT}, ${FRONTEND_HMR_PORT}
    dir: frontend
    command: env PORT=${FRONTEND_PORT} node server-dev.ts
    env:
      ORCHESTRATOR_URL: http://localhost:${ORCHESTRATOR_PORT}   # a sibling's port, expanded at start

  server:
    ports: [SERVER]
    command: env PORT=${SERVER_PORT} uv run serve-dev

  worker:
    command: uv run serve-dev worker       # no ports, no dir

  orchestrator:
    ports: [ORCHESTRATOR]
    command: uv run mael-orchestrator serve --port ${ORCHESTRATOR_PORT}

  ladle:
    optional: true                         # skipped by `mael env start`
    ports: [LADLE_APP]
    command: env PORT=${LADLE_APP_PORT} npx ladle serve

  db-shared:
    shared: true
    engine: apple-container
    image: pgvector/pgvector:pg16
    ports: [DB]
    publish: ["${DB_PORT}:5432"]
    volume: /var/lib/postgresql/data
    host_var: DB_HOST
    args: ["-c", "max_locks_per_transaction=1024"]
    env:
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
```

#### `secrets:`

A service that lists a name under `secrets:` gets that Secret's value as an environment variable
at start. The project's value wins over a global one. No other service gets the name, from the
`.env` or from the process that starts it, and no worktree `.env` holds it.

The service's `env:` can compose a secret, as in `URL: postgres://u:${DB_PASSWORD}@db`. A
container service gets a secret only through `env:`: write `DB_PASSWORD: ${DB_PASSWORD}`.

An environment that declares a secret starts on the orchestrator server, which holds the Secret
store. A service that the server starts does not inherit the server's `MAEL_NOTEBOOK_ROOT`,
`MAEL_AGENT_ROOT` or `MAEL_PRODUCTION`. See
[dev-environments.md](../guide/dev-environments.md#declare-the-secrets-a-service-needs) for the
refusals, `mael secret import`, and the roots a dev orchestrator needs.

```yaml
services:
  api:
    command: uv run serve
    secrets: [STRIPE_KEY, DB_PASSWORD]
```

### `scripts:`

Each key is the name of a one-shot command. [`mael run <name>`](cli.md#scripts) runs it. A name can
hold a colon, and cannot start with `-`.

```yaml
scripts:
  eval:tutor:                    # pnpm run eval:tutor, in the package's folder
    type: pnpm
    package: "@northwind/api"
    secrets: [ANTHROPIC_API_KEY]
  report:                        # uv run --package reports report
    type: uv
    package: reports
  seed:                          # a shell command, in the worktree root
    cmd: ./bin/seed --region eu
```

| Key | Type | For | Meaning |
|---|---|---|---|
| `type` | `shell`, `pnpm` or `uv` | all | What runs the script. Default: `shell`. |
| `cmd` | string | `shell` | The command, for `sh`. Required. The arguments of `mael run` go after its last word, so a `cmd` that ends in `done`, `fi`, `&` or a comment cannot take any. |
| `package` | string | `pnpm`, `uv` | The workspace package that has the script. For `pnpm` it must match one package. Default: the worktree root's own package. |
| `secrets` | list of string | all | **Declared secrets**: the Secret names the script gets from the Secret store. |

A `pnpm` or `uv` script runs the script of the same name: a `package.json` script, or a console
script of the uv package.

**The folder.** A `pnpm` script runs in its package's folder, and any other script runs in the
worktree root. A relative path in an argument is relative to that folder.

**The environment.** A script gets the values of the worktree's `.env` and its own secrets. A
secret wins over a `.env` line of the same name. It gets no secret that only a service or another
script declares. The next `mael env reset` removes a declared name from the worktree's `.env`, so a
service that reads the name must declare it too.

**A script with secrets runs on the orchestrator server**, which holds the Secret store. It does not
get the caller's shell variables, input or terminal: `FOO=1 mael run eval:tutor` does not pass
`FOO`. Put the value in `.env`, or pass an argument. It also does not inherit the server's
`MAEL_NOTEBOOK_ROOT`, `MAEL_AGENT_ROOT` or `MAEL_PRODUCTION`: see
[the roots](../guide/dev-environments.md#the-roots-of-a-service-the-server-starts).

A script with no secrets replaces the `mael` process, and gets all three. A `.env` value wins over a
shell variable of the same name, and a name that the project declares as a secret is removed.

### `linear:`

| Key | Type | Meaning |
|---|---|---|
| `team_id` | string | Linear team UUID. Required for Linear commands. The orchestrator UI offers its Linear kind only for a project that sets this key. |
| `workspace_labels` | list of string | Labels that map to worktree names, e.g. `[alpha, bravo, charlie]`. |
| `product_label` | string | Label assigned to tasks. `mael linear release` promotes issues carrying it. |

### `sentry:`

| Key | Type | Meaning |
|---|---|---|
| `org` | string | Sentry organisation slug. |
| `project_id` | string | Sentry project slug or id. |

> These keys are **nested under `sentry:`**. Flat `sentry_org:` / `sentry_project:` keys are
> not read and the integration stays silently unconfigured.

### `uptimerobot:`

| Key | Type | Meaning |
|---|---|---|
| `monitors` | list of string | Monitor ids this project cares about. With none set, the commands fall back to every monitor on the account. |

Run `mael uptimerobot monitors` once to discover the ids.

### `deploy:`

`deploy.environments` maps a **Landing** step to the GitHub environment whose deploys signal it.
The orchestrator server reads the deploys every 5 minutes while a task on the desk waits for
its landing to move, and every hour otherwise, whether or not a client watches.

| Key | Type | Meaning |
|---|---|---|
| `environments.uat` | string | The GitHub environment that is UAT. |
| `environments.live` | string | The GitHub environment that is production. |

```yaml
deploy:
  environments:
    live: production   # no UAT: the landing goes merged → live
```

- Any key other than `uat` or `live` is dropped, and so is a value that is not a string.
- A step is reached when the environment's newest successful deploy of `main` was created after
  the step before it ended: the merge for the first step, the `uat` deploy's success for `live`.
  The deploy's SHA is not compared.
- A step with no environment is passed over. With no `deploy:` block, a task's landing stops at
  `merged`.
- When the landing reaches `live`, the task moves to `published`, unless it has **Post-merge
  work**.
- The server's `gh` login needs `deployments: read` on the repository. Without it, every
  environment reads `unknown`.

### `diff_groups:`

`diff_groups:` names classes of files, such as tests, docs and lockfiles. The Changes tab draws
each class as a **Diff group**: a head that folds, then its files. The orchestrator server reads
the worktree's own `.maelstrom.yaml` on each diff request, so an older commit is grouped by the
current config.

| Key | Type | Meaning |
|---|---|---|
| `name` | string | The group's name. **Required.** |
| `paths` | list of string | Globs over the repo-relative path. **Required**, except for `Other`. |
| `collapsed` | bool | Default `false`. When `true`, the group starts folded. Any other value reads as `false`. |

```yaml
diff_groups:
  - name: Tests
    paths: ["**/tests/**", "test_*.py", "*.test.ts"]
  - name: Docs
    paths: ["docs/**", "*.md"]
  - name: Lockfiles
    paths: [uv.lock, pnpm-lock.yaml]
    collapsed: true
```

- The list order is the priority. A file goes to the first group with a glob that matches it.
- A file that no glob matches goes to a last group, **Other**. A group named `Other` matches at
  its place in the list and sets the fold of that group. Other always draws last.
- A glob matches the whole path. For a rename, it matches the new path.

| Glob | Matches |
|---|---|
| `**` | Any number of directories, zero included |
| `*` | Any characters but `/` |
| `?` | One character but `/` |
| A pattern with no `/` | The basename at any depth |
| A leading `/` | Nothing more: a pattern with a `/` is anchored at the root anyway |
| A trailing `/` | A directory and everything in it: `docs/` is `docs/**` |

- Character classes such as `[abc]` and negation with `!` are not supported. `[` is a literal.
- An entry with no name, with `paths` that is not a list of strings, or with the name of an
  earlier entry is dropped.
- With no `diff_groups:`, or a config that does not load, every file is in Other. Then the tab
  draws no group heads.

### `docs:`

`docs:` names the **Doc sections** of the Docs tab. Each section is a label and a list of
globs. The Docs tab lists each markdown file of `_main` at HEAD that a section's globs match.
The orchestrator server reads `docs:` from `_main`'s working tree on each request, so an edit to
the key shows at once.

| Key | Type | Meaning |
|---|---|---|
| `label` | string | The section's name in the tree. **Required.** |
| `paths` | list of string | Globs over the repo-relative path, with the `diff_groups:` glob rules. **Required.** |
| `exclude` | list of string | Globs of files the section leaves out. Default `[]`. |
| `layout` | string | `tree` (the default) shows folders. `flat` shows one list of titles. Any other value reads as `tree`. |

```yaml
docs:
  - label: Guides
    paths: [/README.md, /CONTEXT.md, docs/]
    exclude: [docs/adr/]
  - label: ADRs
    paths: [docs/adr/]
  - label: Code
    layout: flat
    paths: ["service/**/README.md", "lib/**/README.md"]
```

- Only files that end in `.md` are listed, whatever the glob says.
- A glob with no slash matches at any depth: `README.md` is each README in the repo, and
  `/README.md` is the root README only.
- A file can be in more than one section. A section with no files is not shown.
- With no `docs:` key, a project has one `tree` section, `Docs`: `/README.md` and `docs/`.
  `docs: []` gives no sections.
- In a `flat` section, a `README.md` or `index.md` takes the name of its folder. Any other file
  takes its path, less `.md`. The folder that every title of the section shares is taken off:
  `service/api/README.md` and `service/web/README.md` read `api` and `web`.
- An entry with no label, or with `paths` that is not a list of strings, is dropped. A config that
  does not load gives no sections.
- An uncommitted edit to a doc in `_main` does not show: the tab reads the docs of `main`.

### `links:`

`links:` names the **Project links**: labelled URLs, such as the live site and a test site. The
Project menu, the Projects list and the Project dialog show each one, after GitHub. Each opens
in a new browser tab.

| Key | Type | Meaning |
|---|---|---|
| `label` | string | The link's name. **Required.** |
| `url` | string | An `http://` or `https://` URL. **Required.** |

```yaml
links:
  - label: Live
    url: https://app.example.com
  - label: UAT
    url: https://uat.example.com
```

- The GitHub link comes from the project's `remote.origin.url`, with no config.
- An entry with no label, or with a URL that is not `http://` or `https://`, is dropped.

### `task_skills:`

`task_skills:` names the project's **Task skills**. Each one is a skill command and the mode a
task runs it under. The Planning field of new work and of the task editor shows one more radio
for each skill, after None. The Command combobox in Advanced offers each skill's command under
its label.

```yaml
task_skills:
  - label: Provision project
    command: provision-project
    mode: normal
```

| Key | Type | Meaning |
|---|---|---|
| `label` | string | The radio's text. Required, not empty. |
| `command` | string | The skill the task runs, as the task's `command`. Required, not empty. |
| `mode` | string | The task's `mode`: `plan`, `auto` or `normal`. Required. |

- The radios keep the list order.
- These fail the config load with an error: a value that is not a list, an entry with no `label`
  or `command`, another `mode`, and the `command` and `mode` of an earlier entry. The error stops
  each reader of that worktree's config, so the orchestrator drops the worktree's row too.
- The UI reads the first worktree config that names skills, the same way it reads `linear.team_id`.
- A skill with the `command` and `mode` of a planning level reads as that level.
- `mael task add --command` does not read `task_skills:`. With no `--mode`, an unknown command
  gets the default mode, `plan`.

### `aws:`

`aws: profiles:` lists the project's **AWS profiles**: the profiles in the host's
`~/.aws/config` that the project's agents may ask the user to log in to. `mael aws login` and
`mael aws status` read it.

```yaml
aws:
  profiles:
    - name: askastro-dev
      login_as: the agent user, in a private browser window
    - mgmt-admin
```

| Key | Type | Meaning |
|---|---|---|
| `name` | string | The profile name in `~/.aws/config`. Required, not empty. |
| `login_as` | string | Who to log in as. The **Login prompt** shows it. Optional. |

- An entry is a profile name, or a map with `name` and `login_as`.
- `mael aws login` refuses a profile that the list does not hold. List an admin profile only
  when the project's agents may ask for it.
- The sso-session, the account and the role come from `~/.aws/config`, not from this key.
- These fail the config load with an error: an `aws` value that is not a map, `profiles` that is
  not a list, an entry with no `name`, a `login_as` that is not text, an unknown key, and the
  name of an earlier entry.

### Full example

```yaml
install_cmd: "uv sync"

services:
  frontend:
    ports: [FRONTEND]
    command: npm run dev
  db-shared:
    shared: true
    engine: docker
    image: postgres:16
    ports: [DB]
    publish: ["${DB_PORT}:5432"]

diff_groups:
  - name: Tests
    paths: ["**/tests/**"]
  - name: Lockfiles
    paths: [uv.lock]
    collapsed: true

docs:
  - label: Docs
    paths: [/README.md, docs/]

links:
  - label: Live
    url: https://app.example.com

task_skills:
  - label: Provision project
    command: provision-project
    mode: normal

linear:
  team_id: "your-team-uuid"
  workspace_labels: [alpha, bravo, charlie]
  product_label: "YourProduct"

sentry:
  org: "your-org"
  project_id: "your-project-slug"

uptimerobot:
  monitors: ["796748268", "796748269"]
```

---

## Global configuration — `~/.maelstrom/config.yaml`

| Key | Type | Default | Meaning |
|---|---|---|---|
| `projects_dir` | path | `~/Projects` | Base directory for projects. `~` expands. `install.sh` writes it from `--projects-dir`, or asks for it when it is unset. Without a terminal, it writes `~/Projects`. |
| `open_command` | string | `code` | Editor command that `mael ide` and `mael add --open` run. |
| `dev_host` | string | `localhost` | The dev host: the host name in every dev environment URL that maelstrom reports. A bare host name: maelstrom ignores a value with a scheme, a port or a path. Run `mael env reset` in a worktree after a change. The installed orchestrator also listens on this host; run `mael self setup` after a change. See [Open an environment from another device](../guide/dev-environments.md#open-an-environment-from-another-device). |
| `dev_https` | bool | `false` | Report `https://` URLs and issue the dev certificate for the dev host. Has no effect without `dev_host`. Only `true` turns it on. Under it, the installed orchestrator serves TLS on the dev host, and `mael self setup` renews the certificate. Run `mael env reset` in a worktree, and `mael self setup`, after a change. See [Serve over HTTPS](../guide/dev-environments.md#serve-over-https). |
| `orchestrator_url` | string | — | The URL of a dev environment's orchestrator server, in that environment's own notebook root `config.yaml`; see below. Production does not read it from `~/.maelstrom/config.yaml`: it derives the URL from `dev_host:` and `dev_https:`, as `https://desk.tailnet.ts.net:2772` or `http://localhost:2772`. The port is 2772. `mael self setup` deletes a stored value. The installed orchestrator serves plain HTTP on `127.0.0.1:2772`, and, with `dev_host:` set, a second listener on the dev host's addresses, with TLS under `dev_https:`. Only an `http://` or `https://` URL counts. `mael task show`, `read`, `list` and `status` call it. With no server on it, these commands fail. Restart the server with `mael self restart orchestrator`. The client does not verify the TLS certificate of a server on this machine: at `localhost`, `127.0.0.1` or the dev host. It verifies any other server's, such as a delegated agent's parent. |
| `service_path` | string | set by `mael self setup` | The `PATH` of the host services and the scheduler. Read from `~/.maelstrom/config.yaml`. The first setup writes it: `~/.local/bin`, then the `PATH` setup ran with, less any venv `bin`, then the system directories. Later setups reuse it, so a setup from another shell restarts nothing. Edit it to change the units' `PATH`, then run `mael self setup`. |
| `host_check_declined` | list | `[]` | The optional `mael self check-host` items you said no to. `check-host --quiet`, which each install runs, does not offer them again. `check-host` writes it. Remove an entry to be asked again. |
| `update_channel` | string | `stable` | Where `mael self update` gets a release: `stable`, the latest GitHub Release, or `main`, a bundle built from the maelstrom project's `_main`. Any other value reads as `stable`. `mael self update --channel` writes this line and keeps the rest of the file. `install-main.sh` writes `main`. |
| `schedule_timezone` | string | host zone | The **Schedule zone**: the IANA zone every template `schedule` on this host is read in, such as `Pacific/Auckland`. With no key, the host's own zone applies. An unknown name stops `mael task add-scheduled` with an error, so nothing fires in the wrong zone. The orchestrator reads it at start: run `mael self restart orchestrator` after a change. See [When it fires](../guide/scheduled-work.md#when-it-fires). |
| `agent_idle_stop_hours` | number | `2` | The **Idle stop** limit: the orchestrator stops an agent idle longer than this, in hours, unless an open attention item of it or its task, a Gate job in its worktree, an armed Conditional end, or a PR of its task that is not merged will wake it. The stop is resumable from the agent's composer. `0` or `false` turns the idle stop off. A negative value, an infinite value or a value that is not a number reads as `2`. The orchestrator reads it at start: run `mael self restart orchestrator` after a change. |
| `ui_perf` | boolean | `false` | `true` turns on the **Perf log**: the UI posts its slow inputs and long frames to the orchestrator, which appends them to `<notebook root>/ui-perf.jsonl`. Any other value is off. The orchestrator reads it at start: run `mael self restart orchestrator` after a change. An open page starts to post with no reload. After you turn the key off, reload each open page to stop it. See [orchestrator-ui.md](../dev/orchestrator-ui.md#perf-log). |
| `linear.api_key` | string | — | Linear API key. |
| `sentry.api_key` | string | — | Sentry API key. |
| `uptimerobot.api_key` | string | — | UptimeRobot API key. |
| `openai.api_key` | string | — | OpenAI API key for task naming and **Voice mode**. With no key, names are a slug of the prose, and session views draw no Voice toggle. |
| `github.orchestrator_token` | string | — | GitHub token the orchestrator uses for UI actions that write to GitHub. Read from this file only. See [API keys](#api-keys). |
| `slack.webhooks` | map | `{}` | Named Slack webhook URLs. The first entry is the default channel for `mael slack post`. |
| `hosts` | map | `{}` | Each remote host this orchestrator server can delegate a launch to: its name and the base URL of its orchestrator server, as `name: <url>` or `name: {url: <url>, token: <host key>}`. `token` is the remote host's **Host key**: without it, the remote host refuses each call. The name must be the remote host's own `host_name:`. A name is lower-case letters, digits and `-`. An entry with a bad name or a URL that is not `http://` or `https://` is ignored. See [Remote hosts](#remote-hosts). |
| `parent` | string or map | — | The **Parent server** that holds this host's tasks, as `<url>` or `{url: <url>, token: <host key>}`. `token` is the parent's **Host key**. Each `mael` task, doc and PR command then calls the parent. A command that uses the local state database refuses. A URL that is not `http://` or `https://` is ignored. Only the CLI reads it. See [A host with a parent](#a-host-with-a-parent). |
| `host_name` | string | — | This server's name, and so its id prefix: each agent, worktree, gate job and operation id it makes starts with `<host_name>:`. Unset, ids are bare. Lower-case letters, digits and `-`; any other value is ignored. See [Remote hosts](#remote-hosts). |

```yaml
projects_dir: ~/Projects
open_command: "cursor"
dev_host: desk.tailnet.ts.net
dev_https: true
update_channel: stable
schedule_timezone: Pacific/Auckland
agent_idle_stop_hours: 2

linear:
  api_key: "lin_api_xxx"

sentry:
  api_key: "sntrys_xxx"

uptimerobot:
  api_key: "u796748-xxx"

openai:
  api_key: "sk-xxx"

github:
  orchestrator_token: "github_pat_xxx"

slack:
  webhooks:
    alerts: "https://hooks.slack.com/services/T000/B000/xxx"
    releases: "https://hooks.slack.com/services/T000/B001/yyy"
```

`slack.webhooks` preserves the order you write it in — the first entry is what
`mael slack post` uses when you pass no `--channel`.


### A dev environment's own config

`MAEL_NOTEBOOK_ROOT` names the notebook root: `~/.maelstrom/state` for production, and a
directory such as `~/.maelstrom/playpen/kilo` for a dev environment. The root holds `state.db`, the
`attachments/` directory, `audit.jsonl` and the `session-logs/` directory of **Task session logs**. Production has one config file,
`~/.maelstrom/config.yaml`. A dev environment's root can hold a `config.yaml` that overlays the
global file. Each key it sets replaces the global key, and the other keys stay.

`orchestrator_url:` is the exception. It names the server of one Task tracker. Production derives
it from `dev_host:` and `dev_https:`, and does not read the key. A dev environment reads it from
its own notebook root's `config.yaml` alone. A dev environment with no `config.yaml` of its own
has no server, and the `mael task` commands that call one fail. They never reach the production
server.

```yaml
# ~/.maelstrom/playpen/kilo/config.yaml
orchestrator_url: http://127.0.0.1:3222   # this worktree's ORCHESTRATOR_PORT
```

### Remote hosts

An orchestrator server (the parent) can launch a task on a second orchestrator server, a remote
host. The remote host runs the agent, and the task stays on the parent. The remote host is a
normal server, with its own UI, tasks and agents.

Give the remote host a name with `host_name:`. Its ids then start with that name, so the parent
can tell them from its own:

```yaml
# ~/.maelstrom/config.yaml on the remote host (cobalt)
host_name: cobalt
```

Name the remote host under `hosts:` on the parent. The key must equal the remote host's
`host_name:`. A mismatch keeps the host offline, and the parent logs it once. Restart the
parent's server after a change. The Hosts block of the About box shows each host: online or
offline, and the cause of the last failure.

Copy the remote host's **Host key** into the entry as `token`. The remote host refuses a call
with no key. The key is in `<notebook root>/auth/host.key` on the remote host, which is
`~/.maelstrom/state/auth/host.key` in production.

```yaml
# ~/.maelstrom/config.yaml on the parent (monolith)
hosts:
  cobalt:
    url: https://cobalt.tailnet.ts.net:2772
    token: mael_...   # cobalt's ~/.maelstrom/state/auth/host.key
```

The parent gives the remote host its own `orchestrator_url` with each launch, and refuses a
remote launch when it has none. The agent gets it as `MAEL_PARENT_URL`, with a **Delegate key**
of that launch alone as `MAEL_PARENT_KEY`. So a delegated agent needs no config that names the
parent. For a shell or a direct agent on the remote host, see
[A host with a parent](#a-host-with-a-parent).

Set `dev_host:` on the remote host too. The parent's UI opens the remote host's dev env URLs,
and without `dev_host` they read `localhost`, which is the user's own machine. When the parent's
UI is served over HTTPS, set `dev_https:` too, so the Dev env tab can frame the URL.
`mael self check-host` warns when `host_name:` is set and `dev_host:` is not.

When a server with live agents gets a `host_name:`, it adopts those agents again under prefixed
ids.

A dev environment takes `host_name:`, `hosts:` and `parent:` from its own notebook root's
`config.yaml` alone, as it takes `orchestrator_url:`. So a dev server never takes production's
name, remote hosts or parent.

#### A host with a parent

A `mael` command in a shell or a direct agent on the remote host has no `MAEL_PARENT_URL`. Name
the parent with `parent:`, so its task calls go to the parent too:

```yaml
# ~/.maelstrom/config.yaml on the remote host (cobalt)
host_name: cobalt
parent:
  url: https://monolith.tailnet.ts.net:2772
  token: mael_...   # monolith's ~/.maelstrom/state/auth/host.key
```

With `parent:` set:

- `mael task add`, `show`, `list`, `status`, `rm`, `mael doc` and the `mael gh` PR commands read
  and write the parent's tasks.
- `mael task add --run` and `mael task run` launch on the parent with `host: <host_name>`. The
  agent runs on this host, and its task stays on the parent. With no `host_name:`, a launch
  refuses before it writes. The parent must name this host under `hosts:`.
- `mael task run` launches on the daemon by default. `--cli` refuses.
- A command that still uses the local state database refuses, and names the parent. See the
  list in [the CLI reference](cli.md).
- `MAEL_PARENT_URL` wins over `parent:`, so a delegated agent keeps its **Delegate key**.

The token is the parent's Host key, which opens each route of the parent. An agent on this host
can read it from the config file.

#### Use cmux from another machine

The `cmux` control opens a terminal in the cmux of the machine the browser runs on. A browser on
another machine gets it only when that machine is a remote host of the server:

1. Run an orchestrator on the laptop, with `host_name:` set.
2. Name the laptop under `hosts:` on the server, and restart the server.
3. Set `dev_host:` on the server. The SSH host is that name, and the SSH user is the user the
   server runs as.
4. Let the laptop's user SSH to that user on the server. SSH keys and host-key trust are yours to
   set up.

The Hosts block of the About box helps check steps 1 to 3. It says whether cmux answers on
each host, whether each host has `dev_host:` set, and which host the browser is on.

Then open the server's UI on the laptop, and click **cmux** on a worktree. A workspace such as
`maelstrom-alpha@monolith` opens in the laptop's cmux, with an SSH shell in the worktree. A
worktree the laptop owns opens in a plain local terminal. A browser on any other machine shows no
`cmux` control.

The same works the other way. A browser on the server, on a worktree a remote host owns, gets an
SSH shell in the server's cmux. That needs `dev_host:` on the remote host, and SSH from the
server's user to the remote host's user.

### API keys

Each API key resolves in this order:

1. The environment variable — `LINEAR_API_KEY`, `SENTRY_API_KEY`, `UPTIMEROBOT_API_KEY`.
2. A `.env` file, searched upward from the current directory.
3. The matching key in `~/.maelstrom/config.yaml`.

`github.orchestrator_token` is read from `~/.maelstrom/config.yaml` only, never from an
environment variable or `.env`. Every service environment copies the `.env` values, and the
agent daemon passes its environment to every agent, so a token there would reach the agents.

- The orchestrator uses it for the UI actions that write to GitHub: Merge, Sync, Close, Force
  close, Trash, and the sync when the UI opens a worktree. It passes the token as `GH_TOKEN` to
  each `gh` and `git push` call, and never puts it in its own environment.
- `git push` reads `GH_TOKEN` only when git asks `gh` for credentials, as `gh auth setup-git`
  sets up. An SSH remote ignores the token.
- The fetches before a push, and the orchestrator's reads, still use the agent token.
- One token serves every project. A fine-grained personal access token (PAT) must list every
  repository, with `contents: write` and `pull requests: write`.
- Agent `mael` commands, such as `mael sync` and `mael gh create-pr`, never use it. They keep
  the `GITHUB_TOKEN` they inherit from `.env`.
- Unset, the UI actions also use the inherited `GITHUB_TOKEN`, or the server's `gh` login.
- Restart the orchestrator after a change: `mael self restart orchestrator`.
- An agent that reads this file can read the token. The token separates the rights of the UI
  and the agents. It does not hide them.

This file holds plaintext secrets. `mael self check-host` checks its permissions and tightens them.

---

## Procfile (legacy fallback)

With no `services:` block, maelstrom reads a `Procfile` in the repository root:

```
web: npm run dev
worker: python manage.py worker
redis: redis-server --port $REDIS_PORT
```

On this path, a service whose name ends in `-shared` is shared across worktrees. Migrate
projects to `services:` one at a time. All three paths stay supported.

---

## See also

- [Dev environments](../guide/dev-environments.md) — how services, engines and ports work.
- [Environment variables](environment.md) — what maelstrom reads and sets.
