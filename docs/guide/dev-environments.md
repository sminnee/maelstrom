# Dev environments

Each worktree gets its own services and its own ports, so agents never collide.

## The problem

Two agents, two worktrees, two dev servers — both hardcoded to port 3000. The second one
fails to bind, or worse, the first one serves the second one's requests.

Maelstrom gives each worktree a **port base** and derives every service port from it. You
declare services once; maelstrom allocates, starts, tracks and stops them per worktree.

## Ports

Each NATO worktree gets a `PORT_BASE`: a **floating base**, a 3-digit number the allocator
picks from the range **300-999**. Every named port is `PORT_BASE * 10 + index`.

The `_main` worktree is the exception. It takes a **reserved base**, declared by
`main_port_base:` — see [the fixed environment](worktrees.md#the-fixed-environment).

With `PORT_BASE=300` and ports `[FRONTEND, SERVER, DB]`:

```bash
PORT_BASE=300
FRONTEND_PORT=3000
SERVER_PORT=3001
DB_PORT=3002
```

Bravo gets 300, charlie 301, and their frontends land on 3000 and 3010. No collisions.

Maelstrom checks that the whole range is free before assigning it, and records the
allocation in `~/.maelstrom/port_allocations.json`. The allocation survives `mael close`, so
a recycled worktree keeps its ports.

The first **web-facing** port becomes the app URL that `mael list` and `mael env start` show.
A port name is web-facing when one of its `_`-separated segments is `APP` or `FRONTEND`, so
`LADLE_APP` and `FRONTEND_HMR` count while `APPLE` does not. With no web-facing port, a
worktree has no app URL.

Shared ports are allocated off a separate per-project base, exposed as `SHARED_PORT_BASE`, so
they do not consume slots from the worktree's own base.

> **Ceiling.** Because ports are `PORT_BASE * 10 + index`, there are only **10 slots per
> base** (index 0-9). A worktree needing more than 10 named ports in one scope would collide
> across bases. Shared ports come off a separate shared base, so they do not count against
> the local ten.

## Declaring services

Put a `services:` map in `.maelstrom.yaml`. Each service either runs a shell `command`, or
declares an `engine` and becomes a container maelstrom owns end to end.

```yaml
install_cmd: "uv sync"

services:
  frontend:
    ports: [FRONTEND, FRONTEND_HMR]      # -> ${FRONTEND_PORT}, ${FRONTEND_HMR_PORT}
    dir: frontend
    command: env PORT=${FRONTEND_PORT} node server-dev.ts

  server:
    ports: [SERVER]
    command: env PORT=${SERVER_PORT} uv run serve-dev

  worker:
    command: uv run serve-dev worker       # no ports, no dir
```

Each service lists the **named ports it owns**. Maelstrom allocates them and exposes
`${NAME_PORT}` for use in commands, container mappings and service `env:` blocks.

Service type is inferred: an `engine:` makes it a container, otherwise it is a command
service. There is no `type:` key.

## Containers

Both `docker` and `apple-container` are supported. Maelstrom synthesises the
`rm -f … ; run …` boilerplate, so you declare the shape and it owns the lifecycle.

```yaml
services:
  db-shared:
    shared: true
    engine: apple-container                # or "docker"
    image: pgvector/pgvector:pg16
    ports: [DB]
    publish: ["${DB_PORT}:5432"]           # host:container
    volume: /var/lib/postgresql/data       # named volume from the container name
    host_var: DB_HOST                      # apple-container: receives the VM's IP address
    args: ["-c", "max_locks_per_transaction=1024"]   # appended after the image
    env:
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
```

### Apple `container` and `host_var`

Apple `container` runs each container as its own virtual machine (VM) on a private
`192.168.64.x` network, so `localhost` does not reach it. Set `host_var:` and maelstrom polls
`container inspect` for the VM's IP address at start time. Maelstrom then injects the address
into the **process environment of sibling services**, so a command service's `env:` can
reference `${DB_HOST}`.

The IP flows into the spawn environment only, never into `.env`, because it changes between
starts. If the IP never resolves (about a 10s poll), the start **fails loudly** rather than
leaving services pointed at the wrong host.

`host_var` is only meaningful for shared apple-container services. Maelstrom rejects it
elsewhere.

## Shared services

Some services should not be duplicated per worktree — a database is the usual case. Mark
them `shared: true`:

```yaml
  db-shared:
    shared: true
    engine: docker
    image: postgres:16
    ports: [DB]
    publish: ["${DB_PORT}:5432"]
```

A worktree that finds a shared service already up **subscribes** to it, and reuses the
already-discovered `host_var` IP rather than inspecting again. Stopping one worktree's
environment leaves a shared service running while another worktree still uses it.

`mael env start` starts the shared services that are not running, and subscribes you to the
rest — see [CONTEXT.md](../../CONTEXT.md). Add a shared service to `.maelstrom.yaml` while
another one runs, and the next start brings it up beside its sibling.

## Optional services

Some services do not belong in every environment — a component catalogue is the usual case.
Mark them `optional: true`:

```yaml
  ladle:
    optional: true
    ports: [LADLE_APP]
    command: env PORT=${LADLE_APP_PORT} npx ladle serve
```

A second usual case is a copy of the app on fake data. Maelstrom's own `web-fake` service is one:
it serves the orchestrator UI on a fake server, so a layout can be checked with no orchestrator.

`mael env start` skips an optional service. Start it by name, and stop it by name again:

```bash
mael env start ladle           # start 'ladle' alone; the rest keep running
mael env stop ladle            # stop it again; the rest keep running
mael env restart ladle         # cycle it alone
```

An optional service still owns its declared ports — see [CONTEXT.md](../../CONTEXT.md).

A named start:

- starts only that service, not its siblings;
- runs `install_cmd` only when the last install did not pass. It waits for a running install
  first. Use `--skip-install` to skip it, or `mael env restart <name> --install` to reinstall;
- subscribes to the project's shared services, so the named service reaches the database
  whether or not the rest of the environment is up;
- starts that service only if it is not already running; the shared subscription above
  happens either way.

A named stop leaves the other services running.

A service cannot be both `optional` and `shared`.

Named services need a `services:` block. `mael env start ladle` in a Procfile project reports an
error instead. `mael env logs <name>` is the exception: logs come from files on disk, so it works
whichever way the project declares its services.

`env start`, `env stop` and `env restart` refuse a name that `services:` does not declare.
`env stop` accepts a running service even after a pull renames it.

The argument to `env start`, `env stop`, `env restart` and `env logs` names a **service**. The
worktree comes from `--worktree`, or from the current directory:

```bash
mael env start ladle -w askastro.b     # the service 'ladle', in askastro bravo
mael env start -w askastro.b           # the whole environment, in askastro bravo
```

The other `env` commands — `status`, `reset`, `open`, `list` — take a worktree in that
position instead.

`mael env status` tags a stopped service `(optional)` or `(shared)` to match its declaration.

## When an environment stops

An environment runs until one of these:

- You run `mael env stop`, or stop it in the orchestrator.
- The worktree closes.
- The worktree loses its last live card. This is the **Desk stop**.

A live card is the card of a free agent, or of a task that is not done or cancelled. So three
things can cause a Desk stop: you take the card Off desk, you Dismiss it, or its task moves to done
or cancelled. When two live cards share a worktree, the environment runs until the second one goes.
Off desk does not stop the agent, so an agent that works on off the desk loses its services.
A task with post-merge work is not done at the merge, so its services run until that work ends.

The console shows the stop as "Desk stop: stopped the environment of alpha". It stops the optional
services too. A shared service runs on while another worktree uses it.

A Desk stop follows a change on the desk, so it never stops these:

- **An environment you start by hand in a worktree with no live card.** It runs until you stop it. To
  use the services after a task ends, run `mael env start` again.
- **The environment of `_main`**, or of a build worktree.
- **An environment on a remote host.**

The orchestrator server makes the stop. A card that goes while the server is down causes none.

## The environment in the orchestrator

A node card shows a blue "dev env" pill while services run in its worktree. The pill has the count
of running web-facing services when more than one runs. On the graph, a click on it opens the first
web-facing service. A gold pill beside it shows a gate job.


The worktree table in the Project dialog and the Worktree card show the same environment control.
The expanded node has the same commands in the Env group of its menu, and its Dev env tool reads
"Start the env" when the env is stopped.
Its button does what
the env state asks for: Stop when every core service runs, Start when some or none do. Its menu
adds Stop when the env is partial, then Restart, then a Start or Stop for each optional service.
A whole stop or restart also stops the optional services, and a whole start leaves them down.

Each running web-facing service gets a link. One link reads "Dev env". More than one read
"Dev env: web · ladle", one link per service. Only a [web-facing](#ports) port gets a link, so name an
optional catalogue's port `LADLE_APP`, not `LADLE`.

On a wide or medium screen the link opens the service in a panel tab, framed in the
orchestrator, and the tab keeps the app loaded while you read another tab. Its toolbar links to
the same URL in a new browser tab. When an agent is in the worktree, the toolbar also has
a switch for each param the service's Live feedback client exposes, such as "Jig", which shows or
hides the jig. [The jig](jig.md) says how to add the jig to a project. On a phone the link opens a
new browser tab.

To see the dev env beside the agent's session, shift-click the dev env tab in the panel's tab
strip. That
tab shows in the right half of the panel, beside the tab you have open. Each worktree keeps its
own split. A second shift-click on the tab ends the split.

A service that refuses to be framed shows its error inside the tab. A Vite dev server allows a
frame, but it refuses an unknown host with "Blocked request". List the dev host in its
`server.allowedHosts`. If the config reads `DEV_HOST` and the worktree's `.env` has none, run
`mael env reset`, then `mael env restart`.

## An agent daemon per environment

The agent daemon holds driven agents and serves the control socket `mael agent` talks to.
One daemon serves one daemon root: the directory holding its socket, log and spawn records.

**Every environment has its own daemon, and its own root.** A worktree that changes the agent
protocol drives agents running that change. A worktree that does not keeps its agents away from
the production ones. maelstrom declares the daemon as an ordinary service:

```yaml
services:
  agent-daemon:
    command: uv run mael-agent-daemon serve
```

The root comes from `MAEL_AGENT_ROOT` in the worktree's `.env`. Put it in the project root's
`.env`, which every worktree's `.env` is substituted from:

```bash
MAEL_AGENT_ROOT=~/.maelstrom/daemons/${WORKTREE}
```

`${WORKTREE}` resolves per worktree, so one line gives each environment its own root. The daemon
takes no `--root` flag, so it cannot be started on a root its environment does not own.

```bash
mael env start                    # this worktree's services, the daemon among them
uv run mael-agent-daemon status   # names the daemon on this worktree's root
mael env stop                     # takes the daemon and its agents with it
```

**The production daemon is a host service.** The OS supervisor runs it on
`~/.maelstrom/state/daemon`, from the current release. See
[host services](../dev/host-services.md). `_main` is a worktree name like any other, so the same
line gives `_main`'s environment its own root, `~/.maelstrom/daemons/_main`. That root is not the
production one.

**Two things start a daemon, and nothing else does.** The `agent-daemon` host service runs the
production one; `mael env start` runs this worktree's. No `mael agent` command, session launch or
orchestrator poll ever starts one. A daemon that is not running is an error naming the root and
the command that starts one.

**Your shell reaches the daemon its directory names.** `uv run mael` in a worktree reads that
worktree's `.env` through `UV_ENV_FILE=.env`, a convention you set in your shell rather than one
maelstrom sets. So `uv run mael agent list` in a worktree lists that worktree's agents. A plain
`mael` reaches the production daemon, because the `mael` on your PATH sets the production root.
`mael self setup` writes that file.

**A session reaches the daemon that runs it.** The daemon passes its own root to every agent it
starts, so `mael agent` inside a driven session talks to the daemon holding that session.

**The root holds the spawn records too.** A daemon resumes the agents whose records it finds under
its root. With records and socket under one directory, two daemons cannot share the records that
make them spawn, so one environment's daemon never starts a second `claude` on a session another
holds.

`uv run mael-agent-daemon status` names the daemon answering and the tree its code came from, which is
the question a long-lived daemon makes worth asking. `mael self restart agent-daemon` replaces the
production daemon when it holds stale code.

## Running

```bash
mael env start                 # install_cmd, then start every non-optional service
mael env start --skip-install  # skip the install step
mael env status                # PIDs, status, log paths
mael env status -w askastro.b  # ...of another worktree
mael env logs                  # recent logs
mael env logs -f               # follow
mael env logs web -n 50        # one service, 50 lines
mael env restart               # stop then start
mael env restart --install     # ...running install_cmd first
mael env stop                  # SIGTERM, then SIGKILL after 10s
```

Across worktrees and projects:

```bash
mael env list          # running environments in this project
mael env list-all      # every running environment
mael env stop-all      # stop them all
```

**Stop environments during heavy editing.** File watchers rebuild on every save, which is
wasted work when an agent is rewriting many files. Start again when you want to test.

## Service versions

A project with a `pipeline.toml` at its root gets service versions. When `mael env start`
starts a service, it runs `tangier changemap sha --all` and records the hash of the
[tangier](https://github.com/sminnee/tangier) SHA bucket named after the service. A SHA bucket
is a tag with `sha = true` in `pipeline.toml`. The hash covers committed files only, so an
uncommitted edit does not move it.

```toml
# The `orchestrator` service's version
[orchestrator]
paths = "orchestrator-api/**"
exclude = ["**/tests/**"]
sha = true
```

`mael env restart --changed` then restarts only the running services whose service version
moved:

```bash
mael env restart --changed     # orchestrator: a6e1031a02 → 0c3f9e21d4
```

A service with no SHA bucket of its name has no version, and `--changed` never restarts it. A
stopped service stays stopped. A service started without a version counts as changed, so the
first `--changed` restart records one. At start, a missing `tangier` or a failed call records no
version, and the start still succeeds. The same failure stops `--changed` with an error, so it
never reads as "nothing changed".

The host services use the same hashes. A release bundle's [component](../../CONTEXT.md) version is
the hash of the SHA bucket of its name, and `mael self setup` restarts only the host services whose
components changed.

## The `.env` file

`mael add` writes `.env` in the worktree. It merges the **project root's** `.env` — used as
a template, with `$VAR` substitution — with the generated variables:

```
# Maelstrom port allocations
DEV_HOST=localhost
DEV_SCHEME=http
FRONTEND_PORT=3000
PORT_BASE=300
WORKTREE=bravo
WORKTREE_NUM=1
# End Maelstrom port allocations
```

The marked block is maelstrom's; anything outside it is yours and survives regeneration.
Add `.env` to `.gitignore` — it is per-worktree and generated.

Each open of an existing worktree rebuilds its `.env`: `mael add`, `mael task run`, and a
launch from the orchestrator. The rebuild keeps `PORT_BASE`. Vars that only the worktree has
go to the project root's `.env` first, so the rebuild loses none of them. A worktree value
that differs from the project root's is overwritten, with a warning. Use a blank value
(`KEY=`) in the project root's `.env` for a var each worktree keeps for itself. Running services
restart only when the `.env` changed. A new worktree is skipped: its `.env` is already fresh.
`_main` is skipped too, because its `.env` is yours.

A worktree that stays open does not see a change to the template or to `.maelstrom.yaml`.
Rebuild its `.env` by hand:

```bash
mael env reset
```

`mael env reset` always restarts running services.

## Secrets

A value in `.env` is plaintext, and each worktree has a copy of it. The **Secret store** holds
one encrypted copy of each **Secret** for the host.

```bash
mael secret unlock                    # the first run sets the passphrase
mael secret set STRIPE_KEY            # for this project; prompts for the value
mael secret set SENTRY_DSN --global   # for every project
mael secret list                      # names, scopes and dates: never a value
```

The store is locked each time the orchestrator server starts, for example after
`mael self update`. Run `mael secret unlock` again. A lost passphrase loses the store: delete
`~/.maelstrom/state/secrets/` and set each Secret again.

### Declare the secrets a Service needs

A Service names the Secrets it needs under `secrets:`. It gets each value as an environment
variable at start. No other Service gets the name, and no worktree `.env` holds it.

```yaml
services:
  api:
    command: uv run serve
    secrets: [STRIPE_KEY]
```

**The orchestrator server starts the environment.** Only the server opens the store, so
`mael env start`, `restart` and `reset` send an environment with a declared secret to it, and
print its step log. A start refuses before any Service starts:

- When a secret has no value, the refusal names each missing secret.
- When the store is locked, the refusal names `mael secret unlock`, and the UI raises an
  **Unlock prompt**.

### Unlock and manage secrets in the UI

An **Unlock prompt** shows in Needs you, in the attention tag, and as a push notification. It
lists each start that waits. Type the passphrase and click **Unlock and start**: the store
unlocks, and each waiting start runs again. With no store yet, the prompt creates one, and asks
for the passphrase twice. An unlock from `mael secret unlock` clears the prompt and starts
nothing.

The Project dialog's **Secrets** tab lists the project's and the global Secrets. It sets,
replaces and removes them. A worktree names its **Missing secrets**, with a link to the tab.

**Passkey unlock** opens the store with one touch of a passkey, in place of the passphrase.
Give a passkey a **Secret grant** on the host, with the store's passphrase:

```bash
mael auth verify K7QF-2M9D --secrets   # admit a new passkey, and grant it
mael auth grant <id>                   # grant a passkey that is verified already
```

The browser of that passkey then shows a card: "Touch your passkey to let it unlock the Secret
store". Click **Touch passkey** and touch the device. From then on, the Unlock prompt and the
Secrets tab show **Unlock with passkey** beside the passphrase field. The grant waits in the
server's memory until that touch: after a restart before it, run `mael auth grant <id>` again.

A device with no PRF support shows "This passkey cannot unlock the Secret store. Use the
passphrase." A security key registered on an older server may lack PRF: register it again.
`mael auth list` shows `granted` or `unlocks` under SECRETS. `mael auth revoke` ends the grant and the passkey's unlock.

**Reveal** shows one value, after a passkey prompt for that one Secret. The device must check
you by touch, face or PIN. The value hides after 30 seconds.

### Claude Code and the store's files

`mael self setup` adds two deny rules to `~/.claude/settings.json`: `Read` and `Edit` below
`~/.maelstrom/state/secrets/`. They stop Claude Code's file tools. With Claude Code's sandbox off,
which is its default, a script can still read the encrypted files. With the sandbox on, the rules
cover scripts too. On Linux the sandbox needs `socat`: install it, and set `sandbox.enabled` to
`true`. Some paths stay open: see [ADR 0007](../adr/0007-dev-env-secrets-in-a-brokered-store.md),
"The limit".

`mael env restart --changed` refuses for such an environment. Use `mael env restart`.

### Run a script that needs a Secret

A one-shot command, such as an eval or a seed, declares its Secrets under `scripts:`:

```yaml
scripts:
  eval:tutor:
    type: pnpm
    package: "@northwind/api"
    secrets: [ANTHROPIC_API_KEY]
```

```bash
mael secret set ANTHROPIC_API_KEY
mael run eval:tutor --candidate brief.md
```

The orchestrator server runs the script, and `mael run` shows its output and exits with its exit
code. The refusals are the same as for a Service. A restart of the server ends the script. See
[`scripts:`](../reference/configuration.md#scripts) for the keys, and what the script gets.

### Move a value out of `.env`

`mael secret import` moves one value in one step:

```bash
mael secret unlock
mael secret import STRIPE_KEY --service api
git add .maelstrom.yaml && git commit -m "chore: api declares STRIPE_KEY"
```

It puts the value from the project root `.env` in the store, adds `STRIPE_KEY` to the
`secrets:` of `api` in this worktree's `.maelstrom.yaml`, and removes the line from each `.env`
of the project. A worktree whose `.maelstrom.yaml` does not declare the name yet starts `api`
without the value, until the change merges and the worktree syncs.

It takes services only. For a script, run `mael secret set`, and write the name under the script's
`secrets:`. Then remove the line from the project root `.env` and from each worktree's `.env`. A
worktree that does not declare the name yet copies a line that you leave back to the root `.env`.

### The roots of a Service the server starts

A Service that the server starts does not inherit `MAEL_NOTEBOOK_ROOT`, `MAEL_AGENT_ROOT` or
`MAEL_PRODUCTION` from the server. Else a dev orchestrator would use the production notebook,
and so the production store. A worktree's orchestrator and agent daemon must name their roots in
the `.env`. Put them in the project root `.env`, then run `mael env reset`:

```bash
MAEL_NOTEBOOK_ROOT=~/.maelstrom/notebooks/${WORKTREE}
MAEL_AGENT_ROOT=~/.maelstrom/daemons/${WORKTREE}
```

See [ADR 0007](../adr/0007-dev-env-secrets-in-a-brokered-store.md) for the design and its rollout.

## Open an environment from another device

By default, maelstrom reports each dev environment at `http://localhost:<port>`. A phone or a second
computer cannot open that address. The **dev host** replaces `localhost` in every URL that
maelstrom reports: the CLI output, the agent's app URL, and the dev env links in the
orchestrator.

Set the dev host once for the machine, in `~/.maelstrom/config.yaml`. A Tailscale MagicDNS
name is the usual value:

```yaml
dev_host: desk.tailnet.ts.net
```

Then run `mael env reset` in each open worktree. The command rewrites `.env` and the agent's
app URL. A new worktree gets the dev host without this step.

Maelstrom changes only the URLs that it reports. Each app must also accept a request from
the other device:

| The app must | Reason | Vite example |
|---|---|---|
| Listen on every interface | A server bound to `127.0.0.1` refuses a remote connection. | `server.host: true` |
| Allow the dev host | Vite refuses a `Host` header that it does not know, with a 403. | `server.allowedHosts: [devHost]` |
| Give HMR no host | The client then dials the host the page came from. | `server.hmr: { port }` |

`DEV_HOST` is in every worktree's `.env`, so a service reads it from its environment. The
value is `localhost` when `dev_host:` is unset, and Vite always allows that name. The
variable is absent outside maelstrom, so the entry has a guard:

```ts
const devHost = process.env.DEV_HOST;

export default defineConfig({
  server: {
    host: true,
    allowedHosts: devHost ? [devHost] : undefined,
  },
});
```

An app that holds an absolute URL to itself needs the dev host too. Use `$DEV_HOST` in the
project root's `.env` template:

```
PUBLIC_URL=$DEV_SCHEME://$DEV_HOST:$FRONTEND_PORT
```

A URL that one service uses to reach another, such as a proxy target, also uses the dev host,
with `$DEV_SCHEME`. The same line then works with HTTPS on or off: see
[Serve over HTTPS](#serve-over-https).

A server that listens on every interface also serves each other network the machine joins.
Close the dev ports to those networks at the firewall.

## Serve over HTTPS

A page at `http://desk.tailnet.ts.net:3010` is not a secure context. The browser then gives it
no `crypto.randomUUID`, no clipboard API and no service workers. Tailscale issues a free Let's
Encrypt certificate for the machine's `*.ts.net` name. Maelstrom gets this **dev certificate**
for the dev host and tells each app where it is. Each app ends TLS itself, on its own port.

Set it up once:

1. In the Tailscale admin console, on the DNS page, enable **MagicDNS** and **HTTPS
   Certificates**. The machine name and the tailnet name go into the public Certificate
   Transparency log.
2. Add the key to `~/.maelstrom/config.yaml`, beside the dev host:

   ```yaml
   dev_host: desk.tailnet.ts.net
   dev_https: true
   ```

3. In each open worktree, run `mael env reset`, then restart its services.

Every reported URL then starts with `https://`. The ports do not change.

`mael env start` runs `tailscale cert` before it starts a service. The command does nothing
while the certificate has 30 or more days left, so the certificate renews itself. If Tailscale
refuses, the start stops and names the console setting.

Each worktree's `.env` gets three variables:

| Variable | Value |
|---|---|
| `DEV_SCHEME` | `https`, or `http` when `dev_https:` is off. Always present. |
| `DEV_TLS_CERT` | The certificate file, in `~/.maelstrom/certs`. Present only under HTTPS. |
| `DEV_TLS_KEY` | The private key file, mode 0600. Present only under HTTPS. |

An app serves HTTPS when the two paths are set. For Vite:

```ts
import { readFileSync } from 'node:fs';

const cert = process.env.DEV_TLS_CERT;
const key = process.env.DEV_TLS_KEY;

export default defineConfig({
  server: {
    https: cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined,
  },
});
```

HMR on its own port follows to `wss://`. Ladle reads the same `server.https` setting. Any
other server takes the two files the same way, for example
`uvicorn --ssl-certfile "$DEV_TLS_CERT" --ssl-keyfile "$DEV_TLS_KEY"`.

A port serves one scheme. Once an app serves TLS, `http://localhost:<port>` stops working,
and so does `https://localhost:<port>`, because the certificate names only the dev host. A
URL that one service uses to reach another must use the dev host, with `$DEV_SCHEME`:

```yaml
env:
  ORCHESTRATOR_URL: ${DEV_SCHEME}://${DEV_HOST}:${ORCHESTRATOR_PORT}
```

`mael env start` fills in `DEV_SCHEME` for a `.env` that predates it, so this line works
before `mael env reset`.

## Procfile fallback

With no `services:` block, maelstrom reads a `Procfile`:

```
web: npm run dev
worker: python manage.py worker
redis: redis-server --port $REDIS_PORT
```

On this path, a service whose name ends in `-shared` is shared across worktrees. Ports come
from the flat `port_names` and `shared_port_names` lists.

With neither, maelstrom falls back to `start_cmd`.

Precedence is **`services:` → Procfile → `start_cmd`**. All three paths stay supported, so
migrate projects one at a time.

## See also

- [Configuration reference](../reference/configuration.md) — every key.
- [Environment variables](../reference/environment.md) — what is set and read.
