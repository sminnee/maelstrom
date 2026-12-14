# Environment variables

What maelstrom reads, and what it sets.

---

## Variables maelstrom sets

### In each worktree's `.env`

`mael add` writes a `.env` file in the worktree. Each later open of the worktree regenerates
it, and so does `mael env reset`. The file
merges the project root's `.env` (as a template, with `$VAR` substitution) with the
generated variables below.

| Variable | Example | Meaning |
|---|---|---|
| `WORKTREE` | `bravo` | The worktree's NATO name, or `_main`. |
| `WORKTREE_NUM` | `1` | The name's index: alpha = 0, bravo = 1, …, zulu = 25, `_main` = 26. |
| `DEV_HOST` | `desk.tailnet.ts.net` | The dev host, from the global `dev_host:` key. The value is `localhost` when the key is unset, so the variable is always present. |
| `DEV_SCHEME` | `https` | `https` when the global `dev_https:` key is on, else `http`. Always present. |
| `DEV_TLS_CERT` | `/Users/sam/.maelstrom/certs/desk.tailnet.ts.net.crt` | The dev certificate file, as an absolute path. Present only when `DEV_SCHEME` is `https`. |
| `DEV_TLS_KEY` | `/Users/sam/.maelstrom/certs/desk.tailnet.ts.net.key` | The dev certificate's private key, as an absolute path. Present only when `DEV_SCHEME` is `https`. |
| `PORT_BASE` | `300` | The worktree's port base. A NATO worktree gets a 3-digit number from 300-999; `_main` gets the reserved `main_port_base`. Written whenever the project configures any port. See the caveat below. |
| `<NAME>_PORT` | `FRONTEND_PORT=3010` | One per named port. A local port is `<local base> * 10 + index`; a shared port is `SHARED_PORT_BASE * 10 + index`. |
| `SHARED_PORT_BASE` | `300` | The project's shared port base. Written only when shared ports are configured. |

A project with no ports at all gets neither base.

> **`PORT_BASE` is unreliable when a project has both local and shared ports.** Maelstrom
> writes the local ports first and the shared ports second, and each pass writes `PORT_BASE`.
> The shared pass therefore overwrites it, so `PORT_BASE` holds the *shared* base while the
> worktree's own `<NAME>_PORT` values still derive from the local one. Read the individual
> `<NAME>_PORT` variables rather than recomputing ports from `PORT_BASE`. With only shared
> ports configured, `PORT_BASE` and `SHARED_PORT_BASE` hold the same value.

Port names come from the `services:` block, or from the legacy `port_names` list. See
[dev-environments.md](../guide/dev-environments.md).

A generated `.env` for bravo, in a project with a `FRONTEND` and `SERVER` port and a shared
`DB` port:

```bash
# Maelstrom port allocations
DB_PORT=3000
FRONTEND_PORT=3010
PORT_BASE=300
SERVER_PORT=3011
SHARED_PORT_BASE=300
WORKTREE=bravo
WORKTREE_NUM=1
# End Maelstrom port allocations
API_URL=http://localhost:3010
```

Maelstrom owns the marked block and sorts it alphabetically. Content from the project root's
`.env` follows it, with `$VAR` substituted. Anything you add outside the markers survives
`mael env reset`.

The local base here is 301 — `FRONTEND_PORT` is `301 * 10 + 0` — but `PORT_BASE` reads 300
because the shared pass wrote last. That is the clobber described above.

### Into service processes

`mael env start` builds each service's environment in five layers. A later layer wins:

1. The environment of the `mael` process itself, less the variables in
   [Variables never passed on](#variables-never-passed-on).
2. `MAEL_FEEDBACK_URL`, which points at the Task tracker's orchestrator and names the worktree. See
   its row in [Other](#other).
3. The worktree's `.env` file.
4. The service's name and a signature, added to a non-empty `MAEL_FEEDBACK_URL` as `service`
   and `sig`.
5. The service's own `env:` block in `.maelstrom.yaml`, with `$VAR` substituted from layers 1
   to 3. An unknown `$VAR` is left as written, matching shell behaviour.

Layers 4 and 5 apply to one service only. Two services in one worktree can therefore hold different
values for the same name.

| Variable | Set by | Meaning |
|---|---|---|
| `host_var` (the name you choose) | `mael env start` | The polled VM IP of a shared `apple-container` service, e.g. `DB_HOST`. It lands in the spawn environment of sibling services only, never in `.env`. |

### Variables never passed on

`mael` drops these from its own environment before it starts a child. A child that needs one
still gets it from a later layer: the worktree's `.env` for a service, or the `env` a socket
client sends for an agent.

| Variable | Why it is dropped |
|---|---|
| `VIRTUAL_ENV` | A venv activation exports this, and `mael` runs from `_main/.venv`. Every child therefore inherits `_main`'s venv, which names the wrong venv in each other worktree and means nothing to a child that is not a Python program. |

`PATH` keeps `_main/.venv/bin` at the front. Rewriting `PATH` would change which binary every
child resolves, which is a wider change than the problem needs.

Agent sessions drop three more. `CLAUDECODE` and `CLAUDE_CODE_CHILD_SESSION` can stop the child
writing the transcript a resume depends on. `CMUX_CLAUDE_HOOKS_DISABLED` is set rather than
dropped: it tells cmux's `claude` shim to run the real binary untouched, because a driven agent
is not an editor session.

### Into launched Claude sessions

A **task-backed** launch — `mael task run` or `mael task next --run` — exports these into the
`claude` process:

| Variable | Meaning |
|---|---|
| `MAEL_TASK_ID` | The launched task's id. `mael task status done` and `mael task get-status` fall back to it, so a session can close its own task without naming it. `mael task promote` with no follow flag splices its set in after it. `mael gh create-pr` registers its PR on it, and `mael gh link-pr` and `mael gh withdraw-pr` default to it. `mael merge submit` submits on it, and `mael merge status` and `withdraw` default to it. `mael task current` reports it as `ID:STATUS`. `mael doc` defaults its task to it, and `mael doc archive` and `unarchive` send it as the asking task, so only the owner may. |
| `MAEL_TASK_PARENT` | The launching task's `parent`, or its own id when it has none. New tasks default their `--parent` to it, so a session's follow-ups continue the same chain and land in the same PR. |
| `MAEL_TASK_PROJECT` | The launched task's project. `MAEL_TASK_ID` and `MAEL_TASK_PARENT` are bare ids, so `mael task add`, `promote`, and `load-many` read them only when `-p` names this project. A task for another project gets no parent and no splice. `mael aws login` reads it with `MAEL_TASK_ID` to find the calling agent when no session matches. |
| `MAEL_PARENT_URL` | Set only for a delegated agent: a task that a parent server launched on a remote host. The parent's orchestrator URL, where the task is. Task commands (`mael task add`, `show`, `read`, `list`, `status`, `promote`, `load-many`) and every `mael doc` command call it in place of `orchestrator_url:`, and `mael gh create-pr` registers its PR there. Commands that still write the local state database refuse. See [`cli.md`](cli.md#tasks) and [Remote hosts](configuration.md#remote-hosts). |
| `MAEL_PARENT_KEY` | Set only for a delegated agent, beside `MAEL_PARENT_URL`. The **Delegate key** the parent minted for this launch. The task and `mael doc` commands send it to the parent as a bearer key, in place of the local host key. A dev service the agent starts does not get it. |

A task-backed launch is the only path that sets any of the five.

**Two variables answer two different questions.** Use the one that matches your question:

| Question | Variable | Behaviour |
|---|---|---|
| Which task is this? | `MAEL_TASK_ID` | Set by the launch. Never changes. |
| Which conversation is running now? | `CLAUDE_CODE_SESSION_ID` | Set by Claude Code. A `/clear` starts a new conversation and moves it. |

`CLAUDE_CODE_SESSION_ID` is Claude Code's own variable, not maelstrom's, and every session has it.
`mael session info` reads it to find the session you run it in. The command falls back to
`CLAUDE_PID` — also Claude Code's — because a `/clear` leaves the live id in
no command line, so the pid is the only handle that always resolves.

**`mael add` sets none of them for a plain CLI session.** It launches with
no task attached. `mael task status done` in such a session fails with "No task id given and
MAEL_TASK_ID is not set". Name the task explicitly there.

`MAEL_TASK_PARENT` is what keeps a chain together without anyone naming the parent. A session
launched for task `linear.ME-41.1` sees:

```bash
echo $MAEL_TASK_ID       # linear.ME-41.1
echo $MAEL_TASK_PARENT   # linear.ME-41

mael task add "Add the migration" --mode auto     # parent defaults to linear.ME-41
mael task status done                             # closes linear.ME-41.1
```

The new task lands under `linear.ME-41` beside its sibling, so both share one branch and one
pull request. A task with no parent exports its own id instead, so a parentless session still
roots one chain.

---

## Variables maelstrom reads

### Integration keys

Each key resolves in this order: **environment variable → a `.env` file walked upward from
the current directory → `~/.maelstrom/config.yaml`**. The walk continues past `.env` files
that lack the key.

| Variable | Config fallback | Used by |
|---|---|---|
| `LINEAR_API_KEY` | `linear.api_key` | `mael linear …` |
| `SENTRY_API_KEY` | `sentry.api_key` | `mael sentry …` |
| `UPTIMEROBOT_API_KEY` | `uptimerobot.api_key` | `mael uptimerobot …` |
| `OPENAI_API_KEY` | `openai.api_key` | Task naming (`task.infer`, and branch generation in `mael task add` and `mael linear plan`), the **Comm codename** of a new comm, and **Voice mode** |

### Other

| Variable | Default | Meaning |
|---|---|---|
| `CMUX_SOCKET_PATH` | `~/.local/state/cmux/cmux.sock` | Socket maelstrom uses to drive cmux. Set it when cmux listens elsewhere. |
| `CMUX_WORKSPACE_ID` | — | Set by cmux in each of its panes. The `cmux` skill drives cmux only when it is set. The agent daemon removes it, and the other variables of its own pane, from the agents it starts. |
| `MAEL_AGENT_ROOT` | — | The agent daemon's root: the one directory holding its socket (`agent-daemon.sock`), lock, pid file, log, `audit.jsonl` and `agents/` spawn records. There is no default. `mael-agent-daemon serve` exits 2 without it, and every `mael agent` command reports that it has no daemon to reach. Each worktree's `.env` carries it, substituted from the project root's `.env` template; a daemon exports its own root to every agent it starts; and the `mael` on your PATH, `~/.local/bin/mael`, sets the production root, `~/.maelstrom/state/daemon`, unless this variable is already set. `mael self setup` writes that file, and gives the host services the same root. Replaces `MAEL_AGENT_SOCKET`, `MAEL_AGENT_LOG` and `MAEL_AGENT_SPEC_DIR`. |
| `MAEL_FEEDBACK_URL` | — | The **Live feedback provider**'s WebSocket URL, read by a **Live feedback** client such as the jig's Vite plugin, whose `maelJig()` reads it by default (see [the jig](../guide/jig.md)). Unset or empty, Live feedback is off. `mael env start` sets it for every service to `orchestrator_url:` with a `ws` or `wss` scheme, the path `/api/live-feedback`, and a query that names the worktree's `path` and the `service`. See [configuration.md](configuration.md) and [live-feedback.md](../dev/live-feedback.md). A value in the worktree's `.env` wins, so an empty one switches Live feedback off. `mael env start` adds `service` and `sig` to that value, and keeps its query, so a non-empty value must carry `path`. `sig` signs the value's own `path` with this Task tracker's key, so a value that points at the orchestrator of another Task tracker is refused. When `orchestrator_url:` is not set, it is not set. |
| `MAEL_NOTEBOOK_ROOT` | — | The State database root. The `mael` on your PATH, which `mael self setup` writes, sets it to `~/.maelstrom/state` unless this variable is already set. A `config.yaml` in this directory overlays the global one, and `orchestrator_url:` is read from it alone. See [configuration.md](configuration.md#a-dev-environments-own-config). |
| `MAEL_UI_ORIGIN` | — | The **UI origins** besides its own that `mael-orchestrator serve` lets use a sign-in, space-separated, the same as `--ui-origin`. A dev orchestrator names its Vite dev server. See [orchestrator-server.md](../dev/orchestrator-server.md#authentication). |
| `MAEL_WEB_ROOT` | — | The built UI that `mael-orchestrator serve` serves beside its API, the same as `--web-root`. Without it, an installed release serves its own `web` component, and a worktree serves the API alone. See [orchestrator-server.md](../dev/orchestrator-server.md#the-built-ui). |
| `MAEL_INSTALL_PYTHON` | `3.13` | The Python version `install.sh` builds each release venv with. uv downloads it when the host has none. |
| `MAEL_RELEASE_URL` | `https://github.com/sminnee/maelstrom/releases` | Where `install.sh` downloads release bundles from. |
| `MAEL_REPO_URL` | `https://github.com/sminnee/maelstrom.git` | The repo `install-main.sh` clones, such as a fork. |
| `MAEL_PRODUCTION` | — | Suppresses the non-production environment warning. The PATH `mael` shim, which `mael self setup` writes, sets it, and so do the host services. Worktree `uv run mael` commands leave it unset and print their agent daemon root and State database root. It also names the passkey party `maelstrom`, not `maelstrom (<notebook root name>)`. |
| `ORCHESTRATOR_URL` | `http://localhost:8765` | Where the web dev server proxies `/api` to: the orchestrator's REST routes and its per-agent sockets. Read by `vite.config.ts`, which also passes its port to the dev bundle as `VITE_ORCHESTRATOR_PORT` for the change stream — see [orchestrator-ui.md](../dev/orchestrator-ui.md). |
| `ORCHESTRATOR_PORT` | — | The port this worktree's orchestrator serves on, allocated into its `.env`. To point `mael` at it, set `orchestrator_url:` in the worktree's notebook root `config.yaml`. See [configuration.md](configuration.md). |
| `EDITOR` | `vi` | Editor for `mael task edit` and `mael task add --edit`. |
| `TMPDIR` | system temp | Scratch directory for artifact downloads. |

`GITHUB_TOKEN` is not read directly. A `GITHUB_TOKEN` in a project's `.env` reaches every
service and agent by inheritance. `gh` reads it before its own login, and `git push` reads it
through `gh auth git-credential`. The orchestrator's token for UI actions is not an
environment variable — see `github.orchestrator_token` in
[configuration.md](configuration.md#api-keys).

---

## See also

- [Configuration](configuration.md) — both config files.
- [Dev environments](../guide/dev-environments.md) — how ports are allocated.
- [Tasks](../guide/tasks.md) — how `MAEL_TASK_PARENT` builds chains.
