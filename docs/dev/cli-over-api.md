# The CLI over the orchestrator API

A `mael` command calls the orchestrator server. It does not open `state.db` itself. Then the
server is the one writer of the state it holds, and `mael_domain` belongs to the server alone.
[ADR 0008](../adr/0008-the-cli-is-a-client-of-the-orchestrator-server.md) records the decision.
This note sorts every command into a class, names what has moved, and gives the order of the
rest.

## Why two writers fail

The CLI and the server call the same `mael_domain` functions on the same database. The server
also holds state in memory, so a direct CLI write goes stale in it:

- The server reads the desk, the agent records and the task attachments once, at start. It does
  not see a CLI write to them. Its next desk save overwrites that write.
- The server polls tasks and comms every 2 s, so a CLI write shows late.
- The server polls worktrees every 60 s. `mael gh create-pr`, `mael git merge` and
  `mael close --trash` post `/api/worktrees/refresh` with the changed branch to make up for it.

When the server makes the write, it publishes the change at once, and nothing goes stale.

Until every task write moves, `task run --cli`, `task next --run --cli`, `task reconcile` and
`task add-scheduled` still write the database. So a task read, a status move and each create route
refresh the server's tasks first. That costs one revision query when nothing moved, and `mael task run`
then `mael task status done` finds the moved task.

## The Orchestrator client

`cli/src/mael_cli/orchestrator_client.py` is the **Orchestrator client**. The agent daemon has the
same shape: a wire contract and a client surface, so the CLI never imports `mael_daemon`.

| Question | Answer |
|---|---|
| Where is the server? | The `orchestrator_url:` key: in `~/.maelstrom/config.yaml` for production, and in a dev environment's own `config.yaml` beside its `state.db`. A dev environment never reads the global key, so it never reaches the production server. The client has no default. `mael self setup` writes the production value when it is unset. |
| What does it send? | Ids. The server runs on this machine, so the client resolves the cwd, `$MAEL_TASK_ID` and `--project` to the wire id `<project>/<notebook id>` itself. |
| What does it carry? | The **Host key**, as `Authorization: Bearer`, read from `<notebook root>/auth/host.key` at each call. A delegated agent carries its **Delegate key** to the parent instead. A 401 raises `OrchestratorUnauthorised`, whose message names the fix. A 403 is an `OrchestratorRefused`. |
| What if the key is unset? | `OrchestratorUnconfigured`. The message names the key. |
| What if no server answers? | `OrchestratorUnreachable`. The message names the URL and `mael self restart orchestrator`. |
| What if the server refuses? | `OrchestratorRefused`, with the `{"error": {code, message}}` the server sent. A command maps `unknown_id` to its own "not found" message. |

There is no fallback to the database.
[ADR 0008](../adr/0008-the-cli-is-a-client-of-the-orchestrator-server.md) gives the reason.

`mael secret` has no local path. Only the server may hold the unlocked key of the
**Secret store**, because an agent runs the CLI. See
[ADR 0007](../adr/0007-dev-env-secrets-in-a-brokered-store.md). `mael run` has a local path only for
a **Script** with no Declared secret.

`tell_orchestrator` is the one best-effort call. `mael gh create-pr` uses it after the push, so it
raises nothing.

The wire types are the TypedDicts in `mael_domain/protocol.py`. They move to a wire package with
no domain in the package split below.

## The two targets

A **Remote host** can keep its tasks on a **Parent server**. Then its `mael` has two servers. Two
sources name the parent, and `task_parent()` reads them in this order:

1. `MAEL_PARENT_URL`, with the **Delegate key** in `MAEL_PARENT_KEY`. Only a **Delegated agent**
   has it. It wins, because its key names its own launch.
2. `parent: {url, token}` in the global config, with the parent's **Host key**. It covers a shell
   and a direct agent on the host.

The client chooses the server by the state a command touches:

| State | Constructor | Server |
|---|---|---|
| Tasks, Task documents, Comms, the Wiki | `OrchestratorClient.for_tasks()` | The parent when `task_parent()` names one, else `orchestrator_url:` |
| Worktrees, env, scripts, agents | `OrchestratorClient.from_config()` | `orchestrator_url:`: the own server, always |

`for_tasks()` serves every `task` command that has moved, `doc *`, `comms *`, `wiki *`, the
launch, and the `gh` PR commands.
`mael list`, `list-all` and `agent cost` use `from_config()`.

A launch made with a parent names this host: `launch_host()` gives its `host_name:` as the
launch's `host`. So the agent runs on this host, and its task stays on the parent. With no
`host_name:`, `launch_host()` refuses before the command writes.

A command that still uses the local state database cannot reach the parent's task. With a parent,
`refuse_with_parent` makes it fail.
[cli.md](../reference/cli.md#tasks) lists the guarded commands.

Each guard goes when its command moves to the API and to `for_tasks()`. Then a delegated agent's
command works as a local one. See [remote-hosts.md](remote-hosts.md).

## Command classes

| Class | Commands | Why |
|---|---|---|
| **A. A client of the server** | `list`, `list-all`, `attention`, `task add/show/read/list/status/update/follow/unfollow/rm/promote/load-many/sessions`, `task log/next/get-status/current/prompt/edit`, `task run` and `task next --run` on the daemon, `doc *`, `comms *`, `wiki *`, `agent cost`, `auth *`, `secret *`, `merge *`, the PR register of `gh create-pr/link-pr/withdraw-pr`, `env start/restart/reset` with a Declared secret, `run` for a **Script** with a Declared secret | The state is the server's, and the route exists. |
| **B. Moves in a later task** | `add`, `close`, `rm`, `sync`, `sync-all`, `tidy-branches`, `project add/list/create/mv` (task 2). The push of `gh create-pr`, `git merge` and `merge submit` (task 3). `env *`, `agent *` but `cost`, `session list/info`, `task reconcile`, `task add-scheduled`, and the `--cli` launches (task 4). | Each still opens the State database, runs worktree git, or talks to the Agent daemon. The import contract lists its imports. |
| **C. Stays local: `mael self`** | `self *` | It installs and restarts the server, so it must work with the server down. |
| **D. Stays local: no server state** | `gh read-pr/check-log/download-artifact/show-code/has-pr/wait-for-pr`, `git status/squash-branch/uncommit-branch`, `linear *` but `plan`, `sentry *`, `uptimerobot *`, `slack *`, `aws *`, `ide`, `project check`, `run` for a **Script** with no Declared secret | They call git or a third-party API, or exec into the caller's shell. The server holds none of that state, so a hop gains nothing. |

## The import contract

"The mael CLI opens no State database", in `pyproject.toml`, forbids the storage modules of
`mael_domain` to `mael_cli`. Its `ignore_imports` list names each import of a class B command,
below a comment that names its task. `mael_cli.self` is excepted for good. A task is done when
its lines are gone, so the list is the progress report of the migration.

## Done

`mael list` and `mael list-all` read `GET /api/worktrees?max_age=10`. See the route table in
[orchestrator-server.md](orchestrator-server.md). The PR state they show comes from the server's
`PrStateCache` alone.

`mael task update` sends `PATCH /api/tasks/{project}/{id}`. Its `--id` then sends
`POST /api/tasks/{project}/{id}/rename`. A refused field stops the update before the id changes.

`mael task add`, `promote` and `load-many` post to `POST /api/tasks`, `POST /api/tasks/promote`
and `POST /api/tasks/load-many`. `mael linear plan` calls `task add`, so it moved with it. The
client resolves the environment and the files:

- `$MAEL_TASK_PARENT` becomes `parent`, and `$MAEL_TASK_ID` becomes the promote's `after`.
- A bare id from a flag becomes a wire id. `--follow-end '*'` stays `*`.
- `promote` reads the draft files and sends their text. It deletes the files after a `2xx`
  reply, and leaves them on a refusal.
- `--run` sets `launch`, and the server starts the agent on the daemon. `--run --cli` stays local:
  it execs into the caller's shell.

`mael task log`, `get-status`, `current` and `prompt` call `POST .../log`, the task route and
`GET .../prompt`. `current` waits at most 0.5 s, and prints an empty line when no server answers: a
prompt line runs it.

`mael task next` reads `GET /api/tasks/next`. The server applies the rule. The CLI sends the
branch of the working directory, the one fact the server cannot read. `--run` then posts to the
launch route. `--run --cli` still launches from the local table.

`mael task edit` and `task add --edit` read `GET .../markdown`, open `$EDITOR`, and send the text
to `PUT .../markdown` with the `updated` time they read. The server parses the text. A task that
changed in between answers `stale_version`, and the CLI keeps the text in a file that its error
names. `mael comms edit` with no option does the same with `PATCH /api/comms/{id}`: it sends the
content it read as `base`.

`mael comms new/list/close/edit/link/landings` call the comm routes. `link` is one
`POST /api/comms/{id}/links`, so an unknown comm or task changes nothing. `landings` prints the table that `GET /api/comms/landings` returns. `mael wiki` calls
`/api/wiki`. `mael agent cost` prints `GET /api/agents/cost`.

`mael task show`, `read`, `list`, `status` and `rm` call the task routes. `rm` keeps the server's
refusal of a task whose agent runs. `mael task run` posts to `POST /api/tasks/{p}/{id}/launch`,
with `newSession` for `--new-session`; `--cli` stays local. `mael gh create-pr`, `link-pr` and
`withdraw-pr` call `PUT` and `DELETE /api/tasks/{p}/{id}/pr`. `withdraw-pr` with no number reads
the task first, and names the PR that the reply no longer lists.

`mael env start`, `restart` and `reset` post to `POST /api/worktrees/{id}/env` for an environment
that declares a secret. `run_env_on_server` polls `GET /api/operations`, and prints each new line
of `GET /api/operations/{id}/log`, for up to 15 minutes. An environment with no Declared secret
still starts in the CLI.

`mael run` posts to `POST /api/worktrees/{id}/script` for a **Script** that declares a secret.
`OrchestratorClient.stream` yields the reply's lines as they come. See
[orchestrator-server.md](orchestrator-server.md#the-script-route). A Script with no Declared secret
replaces the `mael` process.

## API gaps

| Gap | Commands it blocks |
|---|---|
| No stream of an Operation's log | `sync`, `create-pr` and `add`. They run for minutes, and the agent reads their output. `env start` polls the log instead, and `mael run` streams its reply: see Done. The stream of `mael run` does not fit here: it ends the command when the caller goes away. Task 2 adds the stream. |
| No route that opens a worktree with no agent | `add --no-agent`, `add --cli` |
| `POST /api/worktrees/{id}/sync` lacks `--abort`, `--close`, `--no-push` and `--skip-pre-push` | `sync` |
| No push route | `gh create-pr`, `git merge`, `merge submit` |

The wire task is a projection of the Task tracker row: `branch` is the default branch when the row
has none, and `log` is a list of entries. So `task read` prints the server's own rendering,
`GET /api/tasks/{project}/{id}/markdown`, not a rebuild from the wire. `task show` prints the
default branch.

A rule the domain owns stays on the server. The status reply carries the follower that
`mael task next --run` would start, so the CLI prints it and does not apply the rule itself.
`comms new` sends `defaultProject`, and the server applies the category's **Default project**.

## UI actions with no CLI command

The **Foreman** manages work through `mael`, so a UI action with no command is an action the
Foreman cannot take. The table lists each one, and whether it needs a command.

| Area | UI action | Route | Status |
|---|---|---|---|
| Desk | On desk, Off desk, Dismiss | `POST /api/desk`, `DELETE /api/desk/{id}`, `POST /api/desk/{id}/dismiss` | Gap: needs a command |
| Worktrees | Merge the PR, toggle **Auto-merge** | `POST /api/worktrees/{id}/merge-pr`, `/auto-merge` | Gap: needs a command |
| Merge | Rebase a **Merge request** | `POST .../merge-request/rebase` | Gap: needs a command |
| Comms | Draft, edit and send updates; reopen | `POST /api/comms/updates`, `PATCH /api/comms/{id}/updates/{uid}`, `PATCH /api/comms/{id}` | Gap: needs a command |
| Tasks | Launch with a model or a host | `POST /api/tasks/{p}/{id}/launch` | Gap: needs a command |
| Changes review | Send diff comments to the agent | `POST /api/worktrees/{id}/comments` | No command: code review is not Foreman work |
| Worktrees | Open a terminal; refresh | `POST .../terminal`, `POST /api/worktrees/refresh` | No command: a terminal needs the UI host, and the CLI refreshes after each write |
| Live feedback | Set jig params | `POST .../live-feedback/{svc}/params` | No command: a dev-server page concern |
| Agents | Start the Foreman; say with attachments | `POST /api/foreman`, `POST /api/attachments` | No command: the Foreman does not start itself |
| Operations | Mark seen, retry | `POST /api/operations/{id}/seen`, `/retry` | No command: console view state |
| Tasks | Infer title and branch | `POST /api/tasks/infer` | No command: a form helper |

Some CLI writes still go past the server: the class B commands, and `agent *`, which goes to the
agent daemon. The migration order below covers them.

## The package split

After class B moves, the CLI uses `mael_domain` for three things only:

| Package | Holds | For |
|---|---|---|
| git helpers | rebase, squash, worktree reads | class D |
| integrations | GitHub, Linear, Sentry, UptimeRobot, Slack | class D |
| bootstrap | env and port allocation, install-time migrate | class C |

Then `task`, `task_table`, `task_actions`, `task_launch`, `comms`, `comm_store`, `landing*`,
`agent_store`, `agent_cost`, `worktree_close`, `worktree_trash`, `env` and `state_db` are the
server's alone.

## Migration order

Five tasks, by the kind of state a command touches. The Rollout section of
[ADR 0008](../adr/0008-the-cli-is-a-client-of-the-orchestrator-server.md#rollout) lists them and
ticks each one.

## Testing a thin command

Follow `tests/test_cli_over_api.py`: a real `build_app` on loopback, with the client pointed at
it. The fixtures are in `tests/conftest.py`, and `tests/test_task_create_over_api.py` uses the
same ones, as do `tests/test_comms_over_api.py` and `tests/test_wiki_over_api.py`.
`cli/tests/test_orchestrator_client.py` covers each failure against a stub server.
