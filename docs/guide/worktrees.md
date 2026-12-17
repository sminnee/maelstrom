# Worktrees

A worktree isolates code: one branch, one working directory, one set of ports.

## Why worktrees, not clones

Several agents need several checkouts. Full clones would duplicate history and drift apart.
Git worktrees share one object store, so a second checkout costs almost nothing and every
worktree sees the same branches and the same fetched refs.

Maelstrom uses a bare-like layout: one shared `.git`, and each worktree beside it.

```
~/Projects/myproject/
├── .git/                   # shared bare git directory
├── .mael                   # marker: this is a maelstrom project
├── _main/                  # the worktree that holds the main branch
├── myproject-alpha/        # feature worktree
│   ├── .maelstrom.yaml     # project config (checked in)
│   ├── .env                # generated ports (gitignored)
│   └── ...
├── myproject-bravo/        # feature worktree, different PORT_BASE
└── myproject-charlie/
```

## `_main`

`_main` holds the main branch. Keeping main there leaves every NATO worktree free for feature
work. Git allows one worktree per branch, so a fresh `alpha` is created detached — which makes
it a closed worktree that `mael add <branch>` recycles for the first task.

`_main` is the **unclosable worktree**. `mael close` and `mael rm` refuse it, and `mael add`
never recycles it, because the project would lose its main checkout. Every other worktree can
be closed and recycled.

By default `_main` has no ports and no `.env`, so `mael list` shows it with an empty APP
column. A project can give it both — see [the fixed environment](#the-fixed-environment).

`_main` gets `WORKTREE_NUM=26`, after zulu's 25.

## The fixed environment

A project can make `_main` a running environment on ports that never change. Set
`main_port_base:` in `.maelstrom.yaml`:

```yaml
main_port_base: 277
```

On an existing project, run `mael env reset -w myproject._main` once to write the `.env`. A
project cloned after the key was added gets it at clone time.

`_main` then answers to every `mael env` verb, addressed as `-w myproject._main` — see
[the CLI reference](../reference/cli.md).

This is a **reserved base**: it sits outside the 300-999 range the allocator draws from, so no
NATO worktree can ever be given it — see
[`main_port_base:`](../reference/configuration.md) for the accepted range. Ports come off the base as usual, so `277`
with services declaring `FRONTEND`, `FRONTEND_HMR` and `ORCHESTRATOR` gives 2770, 2771 and
2772.

Use it for one always-there instance of the app: the same address every day, separate from
whatever a NATO worktree is running.

Maelstrom's own always-there instance is not an environment: the orchestrator and the agent
daemon are [host services](../dev/host-services.md).

## Naming

Worktrees take NATO phonetic alphabet names, in order:

> alpha, bravo, charlie, delta, echo, foxtrot, golf, hotel, india, juliet, kilo, lima,
> mike, november, oscar, papa, quebec, romeo, sierra, tango, uniform, victor, whiskey,
> xray, yankee, zulu

They are **not** named after branches. A worktree is a durable **slot** that outlives the
branch it currently holds, which is why it is never named after one. The folder, the name and
the ports of `myproject-bravo` stay put while branches come and go through it.

Target one by name or shortcode:

```bash
mael env status -w myproject.bravo
mael env status -w myproject.b     # shortcode
mael env status                    # detected from the current directory
```

## Creating

```bash
mael add feature/avatar-upload    # branch + worktree, recycling a closed slot if free
mael add                          # a fresh worktree on main, never recycled
mael add feature/x --no-recycle   # force a new slot
mael add feature/x --model sonnet       # start Claude with the Sonnet model
mael add feature/x --model codex:terra  # start the Codex CLI with Terra
mael add feature/x --open         # open the editor instead of an agent
mael add feature/x --no-agent     # prepare the worktree and open a shell
```

`mael add` fetches, creates the branch from `origin/main`, allocates ports, writes `.env`,
and starts the configured installer in the background. It prints the install log's path, and
`mael env status` shows whether the install passed. It then starts an agent or a shell.
Alpha is created for you by `mael project add`.

`--model` accepts a **Model reference**. A bare value selects Claude. A qualified
value selects its CLI harness. The default is `claude:opus`. `--model` cannot
be used with `--open` or `--no-agent`. Daemon transport supports Claude model
references only. Use `--cli` for Codex or OpenCode.

Opening a worktree also rebases its branch onto `main` first, so the session always
starts on current code. This matters when the branch already exists: a branch preserved by
`mael close --force`, or one that only lives on the remote, is checked out at its own tip
and can be many commits behind. A conflict is handed to a headless Claude session that
resolves it — see [the sync section](#keeping-worktrees-current). If the rebase cannot be
completed, `mael add` reports the failure and does not start the session.

A worktree with a rebase in progress, as a merged sync leaves one on a conflict, is not rebased
again. The session starts mid-rebase.

A new worktree gets a full `mael sync`, so **opening one force-pushes the rebased branch
to origin** when the branch is already on the remote. The push uses `--force-with-lease`,
so it refuses to overwrite remote commits maelstrom has not seen. The push still rewrites
the branch history, so anyone else holding a local copy of that branch has to reset onto
it. A branch that exists only locally is not pushed. `mael add` with no branch never
rebases or pushes: there is no branch to rebase.

Reopening a worktree that is already there rebases it too, so a second `mael add` or
`mael task run` on the same branch picks up whatever landed on `main` in between. A reopen
differs from a fresh open in three ways:

- It does not push, so a force-push never rewrites history under work in progress.
- It leaves `fixup!` commits alone.
- It stashes uncommitted work, rebases, and puts the work back.

Every reopen, and every recycle, also rebuilds the worktree's `.env` from the project root's
`.env`. A new template var or a new service port reaches the worktree without
`mael env reset`. See [the `.env` file](dev-environments.md#the-env-file).

## Recycling

Recycling is why the naming works. `mael close` resets a worktree to main but keeps
everything else, so the slot is reusable. The next `mael add <branch>` prefers a closed
slot over creating a new one.

This keeps the number of directories bounded and, more usefully, **keeps ports stable**.
Bravo's frontend is on the same port this week as last week, so bookmarks and local config
keep working.

## Close vs remove

This is the distinction that matters:

| | `mael close` | `mael remove` |
|---|---|---|
| The folder | Kept | Deleted |
| The NATO name | Kept | Freed |
| The port allocation | Kept | Freed |
| The branch | Kept | Kept |
| Recyclable afterwards | Yes | Not applicable |

**Close preserves. Remove deletes.** Close is the normal end of a piece of work. Remove is
for when you want the slot gone.

### Close

```bash
mael close                # this worktree
mael close myproject.b    # a named one
mael close --wait         # wait for the PR to merge first
```

Close, in order:

1. Sync against `main` (rebase).
2. Check there are no uncommitted changes.
3. Check there are no unmerged commits.
4. Check out main.

It refuses at step 2 or 3 rather than losing work:

```
Error: Worktree 'bravo' has uncommitted changes.
Error: Worktree 'bravo' has commits not merged to main.
```

With `--wait`, close watches the worktree's pull request and only closes once it has
merged. If the PR closes unmerged, or its CI fails, close raises an error instead. Waiting
is bounded by `--timeout` (default 3600s), polling every `--interval` seconds (default 30).

### `close --force` discards nothing

`--force` frees a slot whose work is incomplete. It is **not** a destructive flag:

- An in-progress sync is aborted, not left mid-rebase.
- Uncommitted and untracked changes are **committed** onto the branch as
  `wip: uncommitted changes`, so they ride along and reappear when the branch is reopened.
- The branch and its pull request are never deleted.
- Maelstrom creates a **"Reopen `<branch>`" task**, so the work is not forgotten.

The orchestrator UI calls this close **Shelve**. It does the same thing, and asks first.

```bash
mael close --force
```

Use it when priorities change mid-task and you need the worktree back.

### `close --discard` removes files

`--discard` is destructive. It removes tracked, staged, and non-ignored untracked files.
It does not sync, rebase, push, create a WIP commit, or create a Reopen task.

The branch and its commits remain. Ignored files, including `.env`, remain.

```bash
mael close --discard
```

Use it only when the worktree files must not be kept.

### `close --trash` sets work aside

```bash
mael close --trash                # this worktree
mael close --trash myproject.b    # a named one
```

Use `--trash` for work that will never merge. It does not sync and creates no Reopen task.

- The branch moves to `trash/<branch>`, locally and on origin.
- Its open pull request closes.
- Uncommitted changes are committed as `wip: uncommitted changes` first.

See [`mael close`](../reference/cli.md) for what it refuses.

### Remove

```bash
mael remove myproject.bravo
mael remove myproject.b myproject.c
mael remove myproject.b -f        # skip the dirty-file confirmation
```

Remove deletes the worktree directory and frees its name and ports. It prompts when there
are modified or untracked files. `mael rm` is an alias.

## Keeping worktrees current

```bash
mael sync                  # rebase this worktree onto main
mael sync --squash         # autosquash fixup! commits while rebasing
mael sync --abort          # on conflict, abort and restore rather than stopping mid-rebase
mael sync --close          # if the branch is empty after rebasing, delete it and close
mael sync --autorepair     # on conflict, let a headless Claude session resolve it
mael sync-all              # every worktree in the project
```

When the branch is on the remote, `mael sync` runs the project's
[pre-push check](../reference/configuration.md#pre_push_cmd) before it pushes. A failed check
leaves the branch rebased and unpushed. `--skip-pre-push` pushes without it.

`--abort` is worth knowing: without it, a conflicting rebase leaves the worktree
mid-operation for you to resolve. With it, the worktree returns to its prior state.

`--autorepair` tries to finish the job instead. On a conflict it runs a headless Claude
session (`/resolve-rebase-conflicts`) in the worktree. That session resolves each conflict
by intent, continues the rebase to its end, and hands back. `mael sync` then checks the
result and pushes. This is the same repair the open flow uses, so you can run it by hand
after a blocked `mael add`.

One repair attempt is made. If the session fails, exits non-zero, or leaves the rebase
unfinished, `mael sync` aborts the rebase and restores the worktree. `--autorepair`
supersedes `--abort`.

One case ends differently. A session that finished the rebase but left the worktree on
another branch has nothing to abort. `mael sync` says which branch you are on, and prints
the steps to finish by hand.

The repair session loads `/resolve-rebase-conflicts` from the core plugin of the `mael` that
runs it.

The repair session runs unattended, in the same auto permission mode as a `mode: auto`
task. The session edits files in the worktree and runs the project's checks without asking.
It is told never to abort the rebase, never to push, and never to change branch. This is
the same session the open flow starts, so `mael add` on a conflicting branch also starts an
unattended agent.

Maelstrom announces the repair before the session starts, then streams the session's output
to your console as it works:

```
Syncing bravo with origin/main...
Rebase conflict on feature/work. Starting autorepair: a headless Claude session
resolves the conflicts and continues the rebase.
$ claude -p /resolve-rebase-conflicts --permission-mode auto --strict-mcp-config
...session output...
```

A repair takes up to 600 seconds. Watch the streamed output to see what the session
changed, and why a rebase that failed now passes.

Every command that rebases takes the flag:

```bash
mael sync --autorepair                    # this worktree
mael sync --squash --no-push --autorepair # tidy fixups, publish nothing
mael sync-all --autorepair                # every worktree, one session per conflict
mael gh create-pr --autorepair            # the rebase before the push
```

`--autorepair` is off by default on all four. The flag starts an unattended agent, so it
is for commands you run yourself. An agent already in a session resolves its own conflicts
instead of starting a second session to do it.

Opening a worktree is the exception: it always repairs, with no flag to ask for it. An open
runs unattended — `mael task run` starts a session nobody is watching — so a conflict that
stopped and waited would strand the task.

## After a merge

When a pull request merges, Maelstrom runs a **Merged sync** of each open worktree on its
branch. The sync rebases the branch onto `origin/main` and drops the commits the pull request
held. A worktree with nothing new ends at `origin/main`. Commits made after the merged head
stay, on top of `origin/main`. Uncommitted files stay too.

The merged sync never pushes. The pull request is merged, and a push would bring a deleted
branch back.

An agent that is working in the worktree finishes its turn first. Each live agent in the
worktree then hears a `sync.succeeded` or `sync.failed` event. On a conflict the rebase stays
in progress, and the agent resolves it with `/resolve-rebase-conflicts`. With no live agent,
Maelstrom starts a free agent on the worktree to resolve it. That agent shows on the desk.

The Sync button in the UI works the same way: a conflict goes to an agent, and nothing aborts.

## Tidying branches

```bash
mael tidy-branches
```

For each feature branch that is not checked out in a worktree: pull, rebase onto
`origin/main`, delete it if it has merged, force-push it if it has not. Branches checked out
in a worktree are skipped. A conflicting rebase aborts and skips that branch.

## Health

```bash
mael project check
```

Checks and repairs the project layout:

- The `.mael` marker and the bare repository.
- The fetch refspec, the origin remote, and local main against origin.
- Main being checked out in `_main`.
- Stale worktree registrations, port allocations and `.env` markers.
- The permissions on files holding secrets.

See [troubleshooting.md](troubleshooting.md).

## See also

- [Dev environments](dev-environments.md) — the ports each worktree gets.
- [CLI reference](../reference/cli.md) — every flag.
