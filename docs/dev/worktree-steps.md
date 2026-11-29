# Worktree steps

Every worktree mutation is the same small set of steps in a different subset and order. Close
stops the environment, the agents and the sessions, rescues `.env`, closes in git and closes the
cmux workspace. Remove is that list with a different git step, a dirty-file guard and no rescue.
The open path is not a sequence — see "What stays whole" — but it takes the same scopes.

`lib/domain/src/mael_domain/worktree_steps.py` holds that vocabulary once, so a sequence is a list rather than
a function each caller writes out. `worktree_close.py` builds close and remove over it,
`worktree_trash.py` builds trash, and `worktree_ops.py` builds sync and the environment — every
operation the orchestrator offers.

## Why it is shared

Spelling a sequence by hand loses a step. `mael remove` stopped the environment and deleted the
checkout, and nothing else. The pid sweep that followed signalled the `claude` process of any
driven agent, which the daemon reads as an unexpected exit and records as a crash. Every remove
over a driven agent left a phantom `exited` agent in `mael agent list --all` and on the canvas.

Close got this right. Remove never did, because nothing made the step shared.

## A step and a sequence

A step is a named unit with a call that returns its lines:

```python
@dataclass
class StepOutcome:
    messages: list[str] = field(default_factory=list)
    blocked: str | None = None
```

`run_sequence` runs the steps in order, collects their lines, and stops at the first `blocked`.
That message is what the user reads — on a button, or on stderr.

The vocabulary, each step wrapping a model function that already exists. The steps themselves are
built in `worktree_close.py`; `worktree_steps.py` holds `Step`, `StepOutcome` and `run_sequence`:

| Step | Wraps | Scope |
|---|---|---|
| `stop_env` | `env.get_env_status` + `env.stop_env` | worktree |
| `stop_agents` | `agent_stop.stop_agents_in_worktree` | worktree |
| `stop_sessions` | `session_discovery.LiveSessionSet.all_for` + `env.stop_sessions` | worktree |
| `rescue_env_vars` | `worktree.copy_back_new_env_vars` | worktree |
| `check_dirty` | `worktree.get_worktree_dirty_files` | worktree |
| `git_close` | `worktree.close_worktree` | worktree |
| `git_remove` | `worktree.remove_worktree_by_path` | repo + worktree |
| `close_workspace` | `cmux.mael_layout.WorktreeWorkspace.close` | none |
| `guard` | `worktree.trash_refusal` | none |
| `commit_wip` | `worktree.commit_wip` | worktree |
| `close_pr` | `github.find_open_pr` + `github.close_pr` | none |
| `rename_remote` | `worktree.rename_remote_branch` | repo |
| `detach` | `worktree.detach_and_free_ports` | worktree |
| `rename` | `worktree.rename_branch` | repo |
| `rebase` | `worktree.sync_worktree` / `sync_worktree_with_autorepair` | worktree |
| `start_env` | `env.start_env` | worktree |
| `stop_env` (as an operation) | `env.stop_env` | worktree |

`close_workspace` takes no scope: cmux is not git.

A restart is `stop_env` then `start_env`, not a third code path. A stop that fails blocks the
sequence, so a half-restart never happens — starting over a process that would not die hides the
fault behind a running service.

## Two ordering rules

Both are encoded in `teardown_steps` rather than remembered at each caller.

**`stop_agents` runs before `stop_sessions`.** Signalling the pids first makes the daemon record a
deliberate stop as a crash. This is the rule `mael remove` broke.

**`close_workspace` runs only after the git step succeeded.** A refused close leaves the user's
cmux workspace where it was. A refusal stops the sequence, so this holds by construction.

## Scopes

Worktree operations are concurrent. Two syncs on two worktrees share nothing, so serialising them
would make a fleet of worktrees as slow as a queue.

**Each step declares the scope it needs, and holds it only while it runs.** The lock belongs to the
step, not to the sequence: locking a whole worktree for a whole run would serialise more than the
work requires, and could not express a step needing two scopes.

| Scope | Held by | Why |
|---|---|---|
| repo | `ensure_fetched`, and anything writing shared refs | The worktrees share one bare `.git`. A fetch writes the object store and the remote refs every other worktree rebases against |
| worktree | a teardown step, a close, a remove | The index and `HEAD` belong to one checkout. A rebase and a detach at once is corruption, not slowness |

A step needing both takes **repo then worktree, always in that order**, so no two steps can
deadlock against each other.

**A step must not declare a scope the algorithm it wraps takes for itself.** `flock` is per open
file description, so a second acquire blocks against the first even inside one thread. `git_close`
therefore takes the worktree scope only: the `close_worktree` it wraps syncs, and that sync's fetch
takes the repo scope in `ensure_fetched` — which is the right granularity anyway, because the rest of the
close touches one checkout. `git_remove` takes both, because `remove_worktree_by_path` takes
nothing of its own.

The locks are `flock`, not `asyncio.Lock`. The orchestrator server is not the only writer: a user
running `mael sync` in a terminal is a peer, and so is another worktree's tooling. The lock file lives under the project's shared
`.git/mael-locks/`, which every worktree of the project reaches.

A project with no `.git` locks nothing. The lock protects real git work from real git work, and a
lock that cannot be taken must never be the reason an operation fails.

### The repo scope is easy to miss

A fetch looks worktree-local, but it is a repo-scoped write. It writes the shared object store and
the remote refs. `update_local_main` then writes the project's shared `main`. The sharp edge is
`fetch --prune`, which `tidy_branches` adds. It deletes remote refs another worktree may be
mid-rebase against.

Every fetch except `add_project`'s first and `rename_remote_branch`'s (below) goes through
`worktree.ensure_fetched`. It runs `git fetch origin` and then `update_local_main`, under the repo
scope:

1. It reads the freshness stamp. A stamp younger than `max_age` skips the fetch.
2. It takes the repo scope.
3. It reads the stamp again. A caller that queued behind another fetch uses that fetch.
4. It fetches, with a 60-second timeout, then runs `update_local_main`.

`update_local_main` brings local `main` up to `origin/main`:

| Local `main` | What it does |
|---|---|
| Behind only | `merge --ff-only` in the worktree that holds `main`, else `update-ref` |
| Ahead only | Nothing. The local commits sit on top of `origin/main` already |
| Ahead and behind, in a clean `_main` | `git rebase origin/main` in `_main`. A commit with an equal patch upstream drops out |
| Ahead and behind, and no worktree holds `main` | `update-ref` to `origin/main` when `git cherry` finds every local commit upstream |

A rebase merge lands a local commit upstream with a new SHA. Without the rebase, `main` stays
behind for good. When a row cannot complete, `main` stays as it was, and the result is a warning
that names the cause and the fix: a conflict (the rebase is aborted), a rebase already in
progress, uncommitted changes in `_main`, a local commit with no worktree on `main` to rebase it,
or git's error. `_main` is the user's own worktree, so a dirty `_main` gets no `--autostash`: a
conflicted stash would be left in it. `mael sync`, `mael sync-all` and each work start print the
result.

The rebase runs under the repo scope that the fetch holds. It does not take `_main`'s worktree
scope: a sync of `_main` already holds that scope when it fetches. `mael project check` calls
`update_local_main_locked`, which takes the repo scope itself.

The freshness stamp is the mtime of the project's own `.git/FETCH_HEAD`. The fetch runs from the
project root, because a linked worktree has its own `FETCH_HEAD` that no other caller reads.
`max_age` defaults to `FETCH_MAX_AGE`, 5 seconds, so an open's create and sync share one fetch.

| Caller | `max_age` | Why |
|---|---|---|
| `tidy_branches` | `0`, with `prune=True` | A recent fetch without `--prune` cannot tell a deleted remote branch from an unfetched one |
| `create_pr`'s retry after `main` moved | `0` | The first attempt's fetch is still fresh, and does not show the move |
| sync-all's worktree syncs, the autorepair second pass | `math.inf` | The fetch already ran |

A fetch narrowed to named refs runs with `--no-write-fetch-head`. The stamp means every ref is
fresh, and a narrow fetch must not claim that.

The timeout matters because the step holds the repo scope while it fetches. A hung fetch would
otherwise hold it until each other sync in the project gives up on its lock wait.

`recycle_worktree` does not fetch. Its one caller holds the repo scope for the claim, and a fetch
inside would block on that same lock. `setup_worktree_for_branch` fetches before the claim instead.
`rename_remote_branch` keeps its own one-ref fetch for the same reason: the `rename_remote` step
holds the repo scope. That fetch passes `--no-write-fetch-head`, so it leaves the stamp alone.

One check-then-act needs the repo scope for more than a single git call. `setup_worktree_for_branch`
reads `find_closed_worktree` and then writes with `recycle_worktree`. Two opens in one project could
otherwise claim the same closed worktree.

Nothing else needs a lock. `ports.py` does its load-modify-save through `util.locked_file`, a
cross-process `flock`, so a port allocation is already atomic across every process.

## What stays whole

`worktree.close_worktree` is **not** decomposed. It looks like the same kind of sequence — sync,
verify dirty, verify unmerged, detach, free ports. But its `force` and `discard` flags branch
*inside* its steps, and those steps share mutable local state. Threading that through a step
context is more machinery than the duplication costs. It is one `git_close` step, entire.

`sync_worktree` and `create_worktree`/`recycle_worktree` are each one step for the same reason.

`setup_worktree_for_branch` is not a sequence either. Its conditionals live *between* the steps it
would have: an early return when a worktree already holds the branch, and a recycle that falls
back to create on any exception. A flat list cannot express that. The open
path takes the scopes, not the shape.

## Where a step runs

A blocking step runs on the executor the sequence was given. `None` uses the loop's default, which
is right for the CLI: one operation, one process.

The server passes its bounded worktree pool, which is a second pool beside the Task tracker's. The
Task tracker's SQLite index is bound to the thread that opened it, so it must stay one worker — and a
fetch holding that thread would stall every task read for as long as it ran.

**The pool is handed to the sequence, not applied at the call site.** An operation is a coroutine
that awaits its steps, so offloading the operation would do nothing; it is each blocking *step*
that needs a thread. `asyncio.to_thread` would use the loop's shared default executor instead, so
the pool's width would bound nothing.

That width is for overlap, not for correctness. The scopes are what enforce correctness, so do not
reduce it to one.

An async step is awaited on the loop, but its scopes are taken in a thread first. The lock polls
for up to 120 s, so a close that waits on the loop for a peer's `mael sync` would freeze the server.
That wait uses `asyncio.to_thread`, not the worktree pool. A thread that only waits for a lock must
not take a slot from the git work, and the width of the pool bounds git work, not waits.

## The step hook

`run_sequence` takes an optional `hook: StepHook`, so a caller hears each step as it runs. The
server uses it to publish the progress of an **Operation**. The CLI passes none. Every builder
above takes `hook=` and passes it through, so no step changes.

| Call | When |
|---|---|
| `planned(names)` | Once, before the first step, with every step name in order |
| `skips(name)` | Before each step. `True` passes the step over |
| `started(name)` | Before a step runs |
| `ended(StepEnd)` | After a step, with its state, lines and words |

`StepEnd.state` is `done`, `refused` or `failed`. A `blocked` outcome is `refused`: the step said
no on purpose. An exception is `failed`, and the exception still rises, because the caller decides
what to do with a fault. `words` is the refusal or the error.

`skips` is how a retry starts from the first step that did not finish: see
[orchestrator-server.md](orchestrator-server.md#operations), "Operations". A hook never splits a
git algorithm to get a finer grain: see "What stays whole".

`announce` carries the lines live, and `SequenceResult` is the record of the whole run.

**Known limit.** A builder may read state before its sequence runs: `trash_worktree_fully` reads
the branch. A retry reads that state again, so a step after `detach` would find no branch. The
server refuses that retry first: the worktree is closed by then, and the retried command is
validated again.
