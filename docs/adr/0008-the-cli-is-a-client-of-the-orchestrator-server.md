# The `mael` CLI is a client of the orchestrator server

Status: accepted, 2026-12-21
Rollout: partial, 1 of 5

## Context

`mael` did most of its work in its own process. It imported `mael_domain`, opened the
**State database**, ran git, and talked to the Agent daemon's socket. The **Orchestrator server**
did the same work for the UI, from the same functions. Three faults follow:

- There are two writers. The server holds state in memory, so a CLI write shows in the UI up to
  2 s late, or up to 60 s for a worktree. A desk save can overwrite a CLI write.
- A command that opens the State database fails on a **Remote host** with a **Parent server**.
  The tasks are on the parent, so the local database is the wrong one.
- The UI and the CLI each have a code path for one action, such as a sync, and the two drift.

## Decision

**The server is the one writer, with no fallback.** A `mael` command sends a request through the
**Orchestrator client** and prints the reply. A fallback to the database brings back the second
writer. A read fallback answers from a different copy than the next write uses.

**`mael self` stays in `mael`.** It installs and restarts the server, so it cannot depend on the
server. It is the one group that works with the server down. An import contract already fences
it. What it imports becomes small: install, host services and the migration.

**Worktree git work runs on the server, as Operations.** `add`, `close`, `rm`, `sync`,
`gh create-pr` and `git merge` each become one **Operation**. The UI and the CLI then use one
code path, and one lock for each worktree. The CLI follows the Operation's log and prints it.

**Stateless commands stay local.** `gh read-pr`, `gh check-log`, `gh show-code`, `git status`,
`git squash-branch`, `linear`, `sentry`, `uptimerobot`, `slack` and `aws` touch no server state.
A hop through the server adds routes and no value.

**A command that needs the terminal keeps the terminal part only.** `task edit` reads the text
from the server, opens `$EDITOR`, and sends the result. A `--cli` launch asks the server to
prepare the launch, then execs the line that the server returns.

**An import contract is the ratchet.** The contract "The mael CLI opens no State database"
forbids the storage modules of `mael_domain` to `mael_cli`. Its exception list names each import
of a command that has not moved. A task is done when its lines are gone.

## Rollout

Done for a task means: `uv run lint-imports` passes, and `ignore_imports` of "The mael CLI opens
no State database" has no line below that task's comment. Tasks 3 and 5 have no lines: task 3 is
done when `mael_cli` runs no push, and task 5 when `ignore_imports` holds `mael_cli.self` alone.

- [x] 1. The State database alone: this record, the contract, `comms`, `wiki`,
  `task log/next/get-status/current/prompt/edit`, `agent cost`
- [ ] 2. Worktrees: `add`, `close`, `rm`, `sync`, `sync-all`, `tidy-branches`, `project *`. They run
  as Operations, and the Operation's log becomes a stream.
- [ ] 3. The push: `gh create-pr`, `git merge`, `merge submit`. It starts with a proof that the
  server's unit can push, on systemd and on launchd.
- [ ] 4. Dev environments, agents and terminal launches: `env *`, `agent *`, `session *`, the `--cli`
  launches, `task reconcile`, `task add-scheduled`. The last `refuse_with_parent` guards go.
- [ ] 5. The package split: the wire types move out of `mael_domain`, and `mael_cli`, bar
  `mael_cli.self`, imports no `mael_domain`.

## Considered options

- **`maelctl`, a second binary for `mael self`.** The import contract already keeps `mael self`
  apart from the other commands. A second binary adds an install step and a name to learn, and
  gains no isolation.
- **State on the server, git in the CLI.** The CLI would keep the rebase and the push, and only
  tell the server afterwards. Then the UI's sync and the CLI's sync stay two code paths with two
  locks, and a `mael sync` during a UI sync still races.

## Consequences

- With the server down, each command fails, bar `mael self` and the stateless commands. The
  error names `mael self restart orchestrator`.
- The server is a single point of failure for agents. `mael self status` shows it.
- Each command costs one HTTP round trip. `mael task current` runs in a prompt line, so it waits
  at most 0.5 s and prints an empty line when no server answers.
- From task 3, the server pushes. Its unit must reach the SSH agent or a token, and a
  `pre_push_cmd` runs with the unit's environment and the worktree's `.env`.
- A server restart ends a running Operation. Task 2 states what the CLI prints then.
- The Agent daemon has one client, the server, after task 4.

[`docs/dev/cli-over-api.md`](../dev/cli-over-api.md) holds the command classes, the client and
the test pattern.
