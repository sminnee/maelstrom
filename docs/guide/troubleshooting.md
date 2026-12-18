# Troubleshooting

What to run when something is wrong, and what the common failures mean. After the first two
sections, this page is organised by subsystem — find the heading that matches what broke.

## Start here

```bash
mael project check     # project health, with automatic fixes
mael self status       # are the host services, the agent daemon among them, up?
mael list              # what every worktree is doing — see listing.md
mael session list      # live Claude sessions
mael task reconcile    # do tasks and sessions agree?
```

## `mael project check`

The check runs fifteen checks in order and fixes what it safely can. Each reports **OK**,
**FIXED**, **WARNING** or **ERROR**.

| Check | Fixes |
|---|---|
| `.mael` marker | No — its absence means this is not a maelstrom project, and the check stops. |
| `core.bare = true` | Yes |
| Standard fetch refspec | Yes |
| `origin` remote configured | No |
| Something can read this repo's checks | No — names the Actions token permission. The one check that reaches the network; it reports OK when it could not find out. |
| Remote default branch exists | No — try `git fetch origin`. |
| Default branch tracks its remote | Yes — a bare clone sets no upstream, so `git pull` in `_main` fails. |
| Local main against origin | Yes — fast-forwards `main`, or rebases its local commits onto `origin/main`. A commit already upstream drops out. A conflict, or uncommitted changes in `_main`, leaves `main` as it was, and the warning names the cause. |
| Default branch is checked out in `_main` | No — moving it moves a checkout you may be working in. The check prints the commands. |
| Stale worktree registrations | Yes |
| Port allocations against worktrees | Yes |
| `.env` section markers | Reports |
| Permissions on worktree `.env` files | Yes |
| `_main`'s editable install points into `_main` | Reports — the repair reinstalls a machine-wide tool, so the check names it rather than running it. |
| The project's `host_checks:` are met | Reports — prints each unmet entry and its install command. A `check_host_cmd:` that is still set is reported too. See [`host_checks:`](../reference/configuration.md#host_checks). |

Run it against a specific project:

```bash
mael project check myproject
```

The check reads the default branch from `refs/remotes/origin/HEAD`, so a project on `develop`,
`master` or any other branch is checked against that branch. The rest of maelstrom still
assumes `main`.

---

## Sessions

### A session will not launch

A `--daemon` launch, or `mael task add --run`, starts the agent on the agent daemon. When the
daemon cannot start it, the launch prints the daemon's reason and leaves the task TODO. Check the host services:

```bash
mael self status
```

To work without the daemon for one session, run the model CLI in your shell:

```bash
mael task run <id> --cli
```

### "A session is already live for this task"

`mael task run` refuses to launch when a live session already holds the task, and names the
pid and worktree. Either attach to that session, or if it is a leftover:

```bash
mael task reconcile --fix
```

A *finished* task is deliberately not blocked — it stays re-runnable, reattaching with
`claude --resume`.

### `mael list` shows no session for a running agent

Liveness comes from live `claude` processes and their working directories, not from a
registry. A `claude` you started yourself, outside `mael`, appears with no task attached —
it carries no `--session-id`.

### A task is stuck in `in-progress/`

This is the failure that matters most, because an `in-progress` task **blocks every task
that follows it**.

```bash
mael task reconcile          # show the mismatches
mael task reconcile --fix    # apply the corrections
```

A task does not close itself. The session that was working on it moves it to `built` after its PR
push, or to done when it has no PR, so a session that crashed, or one you stopped part-way, leaves the
task behind. That is what reconcile is for.

Reconcile corrects three mismatches:

| Observed state | Evidence | Corrected to |
|---|---|---|
| `in-progress`, no live session | A transcript persists — the task ran | `built` when it links a PR, else `done` |
| `in-progress`, no live session | No transcript — the task never ran | `todo` |
| Not `in-progress` | A live session is working on it | `in-progress` |

### `Cannot connect to the agent daemon socket … permission denied`

A sandbox refused the connect, and the agent daemon is probably running. Confirm it outside the
sandbox: run `uv run mael-agent-daemon status` from a maelstrom checkout. Then run
`mael self setup`, which adds the sandbox exclusions. See "A sandbox can deny the socket" in `docs/dev/agent-daemon.md`.

---

## Tasks

### A task re-planned when it should have run its content

Plan mode is the default, and drafted tasks use it on purpose. A task whose content is already a
full plan needs `mode: auto`:

```bash
mael task update <id> --mode auto
```

### Iterations opened separate pull requests

A task set `branch:`. Tasks must inherit their parent's branch to accumulate into one PR.
Leave `branch:` unset on drafts.

### `mael task next` returns nothing

```bash
mael task list --all-todo     # includes waiting tasks and templates
```

A task is actionable only once everything it `follows` is done, and only if it is not a
`template`. If nothing is actionable, an upstream task has not closed — see "stuck in
`in-progress/`" above.

By default `next` prefers the current git branch, then falls back globally. `--branch`
removes the fallback, so it can legitimately return nothing.

### Task listings look wrong after a manual edit

A task is a row in the state database, so a listing shows what was last written through
`mael task`. Use `mael task update` or `mael task edit`.

An older install kept a markdown copy of each task in a git repo at `~/.maelstrom/state/tasks`.
Nothing reads or writes it now. `mael self setup` moves the wiki and the media out of it once. It
leaves a media bucket in place when the target already exists, and skips a wiki file whose path is
not a legal page id or is not UTF-8. Check that no `<project>/images/` or `_wiki/` file is left,
then delete the directory.

---

## Worktrees

### `close` refuses

```
Error: Worktree 'bravo' has uncommitted changes.
Error: Worktree 'bravo' has commits not merged to main.
```

Working as intended — close will not lose work. Commit and merge, or:

```bash
mael close --force
```

`--force` discards nothing: uncommitted changes are committed as `wip: uncommitted changes`,
the branch and its PR survive, and maelstrom creates a "Reopen" task.

Use `mael close --discard` only to remove tracked, staged, and non-ignored untracked files.
It keeps branch commits and ignored files such as `.env`.

### A rebase left the worktree mid-operation

A sync or an open leaves a conflict in progress for an agent. The worktree's agent runs
`/resolve-rebase-conflicts` to finish the rebase. To restore the worktree instead:

```bash
mael sync --abort      # abort and restore instead of stopping mid-rebase
```

### `mael add` recycled a worktree I wanted fresh

```bash
mael add feature/x --no-recycle
```

### "Project not found"

Every command except `project add --projects-dir` reads `projects_dir` from
`~/.maelstrom/config.yaml`:

```yaml
projects_dir: ~/Code
```

Set it before adding projects. Otherwise maelstrom looks in `~/Projects`.

### Renaming a project

Use `mael project mv OLD NEW`. Do not rename the directory with `mv`.

A project name is load-bearing. The name is not stored as a field — it *is* the directory
name. The worktree folders, task and env directories, port allocations and Claude Code state
all follow from it. A plain `mv` breaks two of these silently:

- **Git worktree pointers break.** Each worktree records an absolute path to its
  administrative directory, and the repository records an absolute path back to
  each worktree. After a `mv` both point at directories that no longer exist, so
  git commands fail inside every worktree.
- **The next `mael project check` deletes the port allocations.** Allocations are keyed
  by absolute project path. `project check` prunes allocations whose worktree folders it
  cannot find, so it garbage-collects every port base for the project. Each
  worktree then gets new ports on its next start.

`mael project mv` repairs the git pointers and moves the allocations across. Run
it with `--dry-run` first to see the full plan, and `mael project check NEW` afterwards.

Each task keeps its session ids, and the command moves Claude's transcripts to the
new paths. `mael task run` resumes a session after the move.

---

## Dev environments

### A service says `dead` right after starting

```bash
mael env logs <service>
```

The usual causes are a failed install step, a missing environment variable, or a port
already taken by something outside maelstrom.

### Ports are wrong after editing `.maelstrom.yaml`

```bash
mael env reset      # regenerate .env
```

Only the marked block in `.env` is regenerated; your own lines survive.

### A shared service will not stop

Shared services stay up while another worktree still subscribes. Stop the others, or:

```bash
mael env stop-all
```

### An apple-container service fails at start

If the VM IP never resolves within about 10 seconds, the start fails loudly rather than
leaving services pointed at the wrong host. Check the container is running, and that
`host_var:` is set on the **shared apple-container** service — it is not valid elsewhere.

### Constant rebuilds during editing

File watchers rebuild on every save. Stop the environment during heavy edits:

```bash
mael env stop
# ... make changes ...
mael env start
```

See [dev-environments.md](dev-environments.md#running) for why this is worth doing.

---

## Integrations

### A Sentry command says the integration is not configured

The keys nest under `sentry:`:

```yaml
sentry:
  org: "your-org"
  project_id: "your-project-slug"
```

Flat `sentry_org:` / `sentry_project:` keys are **not read**. This fails silently, so it is
worth checking first.

### An API key is not picked up

Resolution order is: environment variable → a `.env` file walked upward from the current
directory → `~/.maelstrom/config.yaml`. A `.env` closer to your current directory wins over
the global config.

### `gh` commands fail

```bash
gh auth status
gh auth login
```

### Add project says "could not read Username for 'https://github.com'"

git has no credentials for GitHub. A gh sign-in does not reach git by itself, and the UI's
clone cannot ask for a password. `github.orchestrator_token` does not help: the clone does not
use it. Make gh git's credential helper, then add the project again:

```bash
gh auth setup-git
git config --get-urlmatch credential.helper https://github.com   # names gh auth git-credential
```

`mael self check-host` offers the same fix.

---

## Scheduled work

### A scheduled task did not fire

```bash
mael self status
```

It reports each unit, whether the supervisor loaded it, and where its log is. The scheduler's
log is `~/.maelstrom/schedule.log` on macOS, and the journal on Linux:
`journalctl --user -u maelstrom-schedule.service`.

Common causes:

- **The scheduler is not loaded.** Run `mael self setup`, which installs it again.
- **The machine was asleep.** Maelstrom does not wake it. The job runs on the next wake, and
  there is **no backfill** — you get one catch-up run per template, not one per missed
  boundary.
- **Nothing was due.** Every run writes a dated header to the log first, so a header with no
  runs means the agent fired and found nothing due.
- **The build run did not fire.** With a `trigger`, only the newest completed run counts, and
  only a listed conclusion fires. A `cancelled` run does not fire by default. A `warning:` line
  in the log means `gh` could not read the runs, or the trigger does not parse.

---

## See also

- [CLI reference](../reference/cli.md)
- [Configuration reference](../reference/configuration.md)
