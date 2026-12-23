# The orchestrator server

The server builds the world the orchestrator UI shows — tasks, worktrees, agents,
attention — from the Task tracker, `list-all` and the agent host, and serves it over HTTP:
resources by REST, change notices on one stream, and one socket per open agent transcript.
`mael-orchestrator serve` runs it.

The server owns the business model. The agent host owns the agent processes. The server only
reaches the host through the host's own client protocol, never by importing its internals, so a
host on another machine later is the same protocol over TCP.

## The layers

The server is the `mael_orchestrator` package, in the workspace member `orchestrator-api/`. The
package and the wire modules in `mael_domain` follow
[architecture-patterns.md](architecture-patterns.md). The wire types are `TypedDict`s in the wire's own camelCase, so an entity is the dict the socket
carries and nothing maps between a dataclass and the wire.

| File | Layer | Holds |
|---|---|---|
| `mael_domain/protocol.py` | pure | The wire types, `empty_world`, and `apply_event`, the one way the world changes |
| `mael_domain/normalise.py` | pure | The stream-json normaliser: the daemon's raw events to transcript items, agent upserts, documents and attention |
| `validate.py` | pure | Command validation: the rules the server applies before it asks the host |
| `world.py` | pure | `WorldState`: the tables, and `apply` as their only writer |
| `world_build.py` | pure | Entity builders from a task, a `list-all` row and an agent row; `link_agent`; `diff_kind`; `task_key` |
| `desk.py` | pure | The desk table: `add`, `remove`, `prune`, each returning a new table, and the desk id helpers |
| `notices.py` | pure | `notices_for`: which change notices a batch of events amounts to |
| `transcript_log.py` | pure | `TranscriptLog`: one agent's items, its seq, and the ring of frames a resume replays |
| `hubs.py` | adapter | `NoticeHub`: change notices to every open notice stream, coalesced per subscriber. `TranscriptHub`: transcript frames to every socket open on an agent, bounded per socket |
| `sources.py` | storage | `TaskSource` and `WorktreeSource`, over the Task tracker and `list_all.build_list_all_data`. `WorktreeOpener` opens the worktree an agent starts in. `TaskHomes` gives each agent's `TaskHome`: the Task tracker, or a `RemoteTaskSource` on its **Parent server**. See [remote-hosts.md](remote-hosts.md#the-task-seam-and-taskhomes) |
| `remote_hosts.py` | adapter | `RemoteHost`: the link to one **Remote host**, its merged slices, and the forward of a request for an id it owns |
| `linear_source.py` | storage | `cycle_issues` and `plan_fields`: the server's one door onto Linear |
| `daemon_bridge.py` | storage | `DaemonRouter`: the agent-host protocol and its reply mapping. The socket client is `agent_transport.SocketAsyncDaemonClient`, and its fake is `agent_transport.ScriptedAsyncDaemonClient` |
| `lsp_client.py` | storage | `LspClient`: one language server process, over `Content-Length` JSON-RPC on stdio. It answers the server's own requests with `null` and drops its notifications |
| `language_servers.py` | service | `LanguageServers`: one **Language server** per worktree and server name, and its **Rev overlay**. See [code-navigation.md](code-navigation.md), "Life" |
| `codex_bridge.py`, `codex_daemon.py` | storage | The Codex agent host, run in process. See [agent-daemon.md](agent-daemon.md) |
| `mael_domain/desk_store.py` | storage | `DeskStore`: the desk, as a canonical table in the state database or in memory. Each backend subclasses it. The server runs the first; see [data-architecture.md](data-architecture.md) |
| `server.py` | service | `Orchestrator`: the world, the pollers, one watch per agent, the transcript logs, the commands, and the hubs it tells |
| `auth.py` | adapter | `AuthParty`, the auth middleware, and the passkey routes. See "Authentication" |
| `errors.py` | adapter | `error_response`, the one error shape, and `read_body`. `routes.py`, `auth.py`, `secret_routes.py` and `script_routes.py` use them |
| `audit.py` | adapter | `audit_note`: a handler adds a field to its request's **Audit record** |
| `compression.py` | adapter | `compress_json`: the middleware that compresses each large JSON reply. See "Compression" |
| `secret_routes.py` | adapter | The **Secret store** routes. See "The Secret store" |
| `script_routes.py` | adapter | The route that runs a **Script** and streams its output. See "The script route" |
| `mael_domain/secrets.py`, `mael_domain/secret_store.py` | pure, storage | `SecretVault`: the Secrets, the lock and the cipher. `secret_store.py` reads and writes the sealed documents in the store's folder |
| `mael_domain/auth/` | pure, storage | The **Passkey**, **API key** and **Sign-in** records, `AuthStore` and its two backends, and the key files |
| `routes.py` | adapter | `build_app`: the aiohttp app that puts an `Orchestrator` on the network — every route, the error mapping — and `serving` / `serve_app` to run it |
| `cli.py` | CLI | `mael-orchestrator serve`, the composition root `build_orchestrator`, and the logging the server runs under |

`mael_domain.task_launch` holds the launch plan and its two guards, shared with
`mael task run`. `mael_domain.list_all` holds the rows both `mael list-all` and the server read.

## The built UI

An installed release serves the UI and the API on one origin. `build_app(orch, web_root)` adds
one GET route after every `/api` route. For each path it answers in this order:

1. A path under `/api` that no route matched is a JSON 404.
2. A path that resolves to a file inside `web_root` gets that file. A file under `/assets/` is
   named by its content hash, so it gets `Cache-Control: immutable`. Any other file, such as
   `/index.html` or `manifest.webmanifest`, can change with a release, so it gets
   `Cache-Control: no-cache`.
3. Any other path under `/assets/` is a 404. An open tab of an older release asks for its own
   chunks, and `index.html` in place of a module breaks the load.
4. Any other path gets `index.html`, with `Cache-Control: no-cache`.

`vite build` writes a `.br` and a `.gz` file beside each text file of 1 KiB or more, public files
included. The `mael-compress-build` plugin in `orchestrator-ui/vite.config.ts` does this.
`FileResponse` sends the `.br` sibling when `Accept-Encoding` names `br`, else the `.gz` sibling
when it names `gzip`, else the plain file. Each file carries `Vary: Accept-Encoding`, so a cache
keeps one copy for each coding.

The router keeps the app path in history, so a reload asks the server for `/desk/...`. A task
id can end in `.1`, so a suffix does not mark an asset: only a file that exists is one. The path
is resolved before the containment check, so `..` cannot leave `web_root`.

`mael-orchestrator serve --web-root PATH`, or `MAEL_WEB_ROOT`, names the directory. Without
either, the server reads the manifest beside its own venv, `sys.prefix`, and serves that
release's `web` component. A worktree's `.venv` has no manifest, so a worktree serves the API
alone, and its Vite dev server serves the UI. See
[the ADR](../adr/0002-host-install.md).

## Compression

The `compress_json` middleware, in `compression.py`, compresses each JSON reply of 1 KiB or more
when the request's `Accept-Encoding` names `deflate` or `gzip`. It is the outermost middleware,
so it also sees the JSON errors. A smaller body gains less than the coding costs.

- aiohttp picks the coding. It picks `deflate` when the client offers both, as browsers do. The
  size is the same as `gzip`.
- aiohttp compresses a body above 4 KiB in its thread pool, so a large list does not hold the
  event loop.
- Each JSON reply of 1 KiB or more carries `Vary: Accept-Encoding`, also when the client
  accepts no coding.

The middleware skips these replies:

| Reply | Why |
|---|---|
| The event stream and the sockets | They are prepared before the handler returns. A coder would buffer each notice |
| A forwarded reply from a **Remote host** | `RemoteHost.forward` prepares it |
| A file, and a reply with a `Content-Encoding` already | The body is not plain JSON bytes |
| A text reply, such as task markdown | Only JSON is in scope |

## Authentication

Each `/api` request carries a credential. A browser carries a **Sign-in** cookie. Any other
client carries an **API key** as `Authorization: Bearer <key>`. The built UI and the ceremony
routes under `/api/auth/` need no credential, because a browser with no sign-in must load them.
The **Live feedback** socket needs none either: it checks its own signed URL (see
[live-feedback.md](live-feedback.md)). `auth_middleware` in `auth.py` applies the rules, after
`_audit` and `_json_errors`, so the audit log records each refusal.

| Refusal | Status | When |
|---|---|---|
| `auth_required` | 401 | No credential, an unknown key, or no live sign-in |
| `forbidden` | 403 | A key whose scope does not permit the route, a sign-in on a passkey admin route, or a cookie from an origin that is not a **UI origin** |
| `passkey_pending` | 403 | The sign-in names a **Pending passkey** |

**Two origin checks.** `_same_origin` refuses a cross-site write that carries any credential. The
**UI origin** check in `auth_middleware` covers only the cookie, and adds WebSocket upgrades and
the scheme.

**Scopes.** `scope_permits` in `mael_domain.auth.model` decides what each key opens. The
**Host key** opens each route, and only it opens the passkey admin routes, `/api/auth/passkeys`
(with `/api/auth/passkeys/{id}/grant`) and `/api/auth/verify`. A **Delegate key** opens only the routes of a delegated agent's `mael` commands: see "Auth" in
[remote-hosts.md](remote-hosts.md#auth). A key
in the query is not a credential: a key in a URL reaches logs.

**The server mints the keys.** At start, `ensure_keys` checks the file of each scope under
`<notebook root>/auth/`. A missing file, or a key whose hash is not in the state database, gets a
new key. The new key replaces the old key of its scope, so deleting a key file and restarting
the server rotates it. Each file is mode 0600, in a directory of mode 0700. The CLI reads
`host.key`.

**A passkey is pending until the host verifies it.** `POST /api/auth/register` stores the
passkey as pending, with a **Verify code**, and sets the cookie at once. The browser polls
`GET /api/auth/status`, which reads `pending` with the code. `mael auth verify <code>` calls
`POST /api/auth/verify`, and the next poll reads `signed_in`. A `passphrase` in the verify body
also gives the passkey a **Secret grant**: see "Passkey unlock" under "The Secret store". A sign-in with a known passkey sets
the cookie and updates its sign count. A sign-in lasts 30 days. A revoked passkey deletes its
sign-ins.

**The cookie name holds the port**, such as `mael_login_2772`. A cookie is scoped to the host,
not the port. The production server and each dev orchestrator share one host, so one name
would let each sign-in overwrite the others. The cookie is `HttpOnly`, `SameSite=Lax`, and
`Secure` on TLS.

**The origin check stops other dev servers.** A dev server on another port of the same host is
same-site, so `SameSite=Lax` sends it the cookie. A request that carries the cookie, and is
unsafe or a WebSocket upgrade, must send an `Origin` that is a **UI origin**: the server's own
(`scheme://Host`), or one named by `--ui-origin`. A GET such as an `<img>` of `/api/files/{id}`
needs no origin. WebAuthn checks `clientDataJSON.origin` against the same list. The dev
orchestrator names the Vite dev server with `--ui-origin` in `.maelstrom.yaml`.

**Anyone may sign up, so sign-up is bounded.** At most 5 passkeys wait at once: a sixth
replaces the oldest pending one. At most 100 challenges wait at once. At start, `sweep` drops
each sign-in past its expiry, and each passkey pending for more than a day. A label loses its
non-printable characters, because `mael auth list` prints it on the host's terminal.

**The WebAuthn party.** `AuthParty` holds the store, the UI origins and the open challenges.
The RP ID is the host name of the request, so a browser at `localhost` and one at the tailnet
name each get a passkey for the name they see. A browser offers passkeys only on HTTPS or at
`localhost`, so `serve` warns when `--public-host` has no TLS. The user name is
`maelstrom (<notebook root name>)`, or `maelstrom` in production, so a passkey picker tells each
dev orchestrator apart. The user handle is a hash of that name: a shared handle would make an
authenticator replace one server's passkey with the next. User verification is preferred, not
required. Challenges stay in memory for 5 minutes. A restart only cancels a ceremony in
progress.

**What the gate does not stop.** It stops a browser page on another origin. It does not stop a
process on the host: each dev service gets the cookie of every port, and can read the key
files. Authorisation is checked when a stream opens, so a revoked passkey keeps its open
streams until they reconnect.

## The Secret store

The server is the only process that opens the **Secret store**.
[ADR 0007](../adr/0007-dev-env-secrets-in-a-brokered-store.md) gives the reasons. `build_app`
makes one `SecretVault` over `<notebook root>/secrets/`. The vault holds the unlocked store key
in memory, and writes it to no file. A new vault is locked, so each server start locks the store.

| Route | Body | Returns |
|---|---|---|
| `GET /api/secret-store` | | `{exists, locked, passkeyUnlock, thisPasskey}`. `passkeyUnlock` says whether any passkey can unlock. `thisPasskey` is `granted`, `unlocks` or `null` for the signed-in passkey |
| `POST /api/secret-store/unlock` | `{passphrase, create?}` | The state, as `GET` gives it. `create` makes the store and sets its passphrase. Without it, a server with no store refuses. Each unlock clears the **Unlock prompt** |
| `POST /api/secret-store/passkey/finish/options` | | Assertion options for the signed-in passkey, with the PRF salt. `no_grant` when it has no **Secret grant** |
| `POST /api/secret-store/passkey/finish` | `{credential, prf}` | The state. Stores the passkey's copy of the store key |
| `POST /api/secret-store/passkey/unlock/options` | | Assertion options limited to the passkeys that can unlock, with the PRF salt. `invalid` when none can |
| `POST /api/secret-store/passkey/unlock` | `{credential, prf}` | The state. Clears the **Unlock prompt** |
| `POST /api/auth/passkeys/{id}/grant` | `{passphrase}` | The passkey row. Host key only. Gives a verified passkey a **Secret grant** |
| `GET /api/secrets` | | `{locked, secrets: [{name, project, setAt}]}`. `project` is `null` for the global scope. Works on a locked store |
| `PUT /api/secrets/{name}` | `{value, project?}` | `{name, project, setAt}` |
| `DELETE /api/secrets/{name}?project=` | | `{}` |
| `POST /api/secrets/{name}/reveal/options` | `{project?}` | WebAuthn assertion options, on a challenge issued for that name and scope |
| `POST /api/secrets/{name}/reveal` | `{project?, credential}` | `{name, project, value}`, with `Cache-Control: no-store` |

**Only a Reveal returns a value.** Do not add another route that does. The reveal routes refuse
each request with an `Authorization` header as `forbidden`, the Host key too: an agent holds it.
The cookie of a signed-in passkey is not enough either. The answer must be an assertion by a
verified passkey, with user verification, on a challenge that `AuthParty.issue` gave for that
name and scope. A challenge works once, for 5 minutes, and a sign-in challenge does not answer
for a reveal. `SecretVault.reveal` gives the value at exactly the scope named: a global value
does not answer for a project. The **Audit record** names the Secret by its route params and
holds no value. A **Delegate key** opens none of these routes: `scope_permits` lists what it
opens, and they are not in the list.

**Passkey unlock.** A passkey with a **Secret grant** unlocks the store with one touch. The flow
has three steps:

1. The host grants on the CLI: `mael auth verify <code> --secrets`, or `mael auth grant <id>`.
   Each sends the passphrase. `SecretVault.grant_passkey` unlocks the store with it, and keeps
   the grant in memory. The first grant makes the store's PRF salt.
2. The browser finishes with one touch. The finish options carry the salt in
   `extensions.prf.eval.first`. The authenticator gives `HMAC(hidden credential key, salt)`, 32
   bytes. The browser sends them as `prf`, and `finish_grant` stores a copy of the store key that
   HKDF of those bytes wraps.
3. After each restart, the browser unlocks with one touch on the same salt:
   `unlock_with_passkey` opens that copy.

The grant waits in memory because the finish needs the store key, and a restart drops both.
After a restart between steps 1 and 2, the host grants again. Nothing on disk can add a grant.
ADR 0007 says why a grant needs the passphrase.

The four browser routes refuse an `Authorization` header as `forbidden`, as a Reveal does. Each
needs a verified passkey, with user verification, on a challenge issued for that route:
`secret-store:finish` or `secret-store:unlock`. The PRF output is not signed: the signature
proves the passkey, and the PRF output opens the copy. A revoke deletes the passkey's grant and
copy.

**The Unlock prompt.** `env_runner` in `cli.py` notes a `StoreLocked` from the resolver, and
raises `EnvNeedsUnlock` in place of `CloseBlocked`. The `worktree.env` operation then raises the
one **Unlock prompt**, or adds the start to the open one. The raise runs on the loop and checks
`store_locked` first, so a refusal that lands after an unlock leaves no open prompt. A refusal for
missing secrets raises none. A launch does not raise it: its `write_env` step only warns on a
locked store. See "Server prompts".

| Refusal | Status | When |
|---|---|---|
| `secret_store_locked` | 409 | A set or a remove on a locked store. The message names `mael secret unlock` |
| `wrong_passphrase` | 403 | The passphrase does not open the store, on an unlock, a verify or a grant |
| `wrong_passkey` | 403 | A passkey unlock whose passkey has no copy, or whose PRF output does not open it |
| `no_grant` | 409 | A finish by a passkey with no **Secret grant** in this server's memory |
| `forbidden` | 403 | A reveal or passkey-unlock request with an API key |
| `auth_required` | 401 | A reveal or passkey-unlock assertion that does not verify, or has no user verification |
| `passkey_pending` | 403 | A reveal or passkey-unlock assertion signed by a passkey that the host has not verified, or a grant of a pending passkey |
| `unknown_id` | 404 | A remove of a Secret that the scope does not hold, or a grant of an unknown passkey |
| `invalid` | 400 | A bad name, an empty value, an unlock with no store, a create over a store, a header that this build cannot read, or a passkey body with no `prf` |

**The files.** `store.json` holds the scrypt salt and cost, and the store key wrapped by the key
that scrypt makes from the passphrase. Under `passkeys`, it holds the PRF salt and one wrapped
copy of the store key for each passkey that can unlock. The wrapping key is
`HKDF-SHA256(prf, info="mael-secret-store-passkey-v1")`, and the copy's associated data holds the
credential id, so a copy moved to another id does not open. No file holds a PRF output. The
header version stays 1: an older build ignores `passkeys`. `global.json` and `projects/<project>.json` hold the
sealed values of one scope each, with each name and set date in plaintext. AES-256-GCM seals a
value with its scope and name as associated data. A sealed value that someone moves to another
name does not open. Each file is mode 0600, in a directory of mode 0700. A write goes to a
temporary file, synced to disk, that then replaces the old one.

**The calls run on a worker thread.** scrypt is slow by design, and must not stop the event
loop. One unlock runs at a time, so a caller that guesses cannot fill the worker pool.

**The server's memory.** `run_server` calls `deny_memory_reads` before the first unlock. On macOS
it does nothing, and the server logs that.

**The audit log holds no value.** An **Audit record** has the path and the route parameters,
never the body. A Secret's name is in the path, and names are not secret.

## The script route

`POST /api/worktrees/{id}/script`, with `{project, name, args}`, runs a **Script** of the worktree
for `mael run`. `prepare_script` in `mael_domain/scripts.py` reads the command from the worktree's
`.maelstrom.yaml`, and gets the values from the vault. The body never carries a command or an
environment variable. The route runs any declared Script: `mael run` chooses to send only one with
secrets.

`project` guards `_main`. Each project's `_main` has the same id, and the world keeps one of them.
The route refuses a `project` that is not the worktree's, so a script never runs in another project.

A refusal is an ordinary error reply, before the script starts: `unknown_id` for the worktree,
`secret_store_locked`, else `invalid`. For a `pnpm` script with a `package:`, the server first runs
`pnpm list` to find the folder, for at most 20 s. Else the reply is `application/x-ndjson`, one
object on each line:

| Line | Meaning |
|---|---|
| `{"out": <base64>}`, `{"err": <base64>}` | A piece of stdout or stderr. Base64 keeps bytes that are not UTF-8 |
| `{"ping": true}` | 10 s passed with no other line. The client's timeout is 30 s, and a forward's is 60 s |
| `{"exit": <code>}` | The last line. 128 plus the signal number when a signal ended the script |

A reply with no `exit` line was cut, so the result is unknown.

**The script lives as long as the request.** It runs in its own process group, with no stdin. A
caller that goes away, or a server stop, cancels the handler. The group then gets SIGTERM, and
SIGKILL after 5 s. The app's cleanup waits for that. A script that ends normally leaves no process
behind either: the rest of its group gets the same stop before the `exit` line. A process that moved
to its own session escapes the stop. It does not hold the reply open: the reply ends with the bytes
that the pipes hold when the script ends.

**A slow caller slows the script**, as a full pipe does. The server holds a few pieces of output and
never the whole.

It is not an **Operation**: the world has no record of it, and its output must not be stored. It
takes no worktree lock, so a sync can run at the same time. The **Audit record** gets the script's
name, not its arguments.

## The normaliser and its goldens

The Python normaliser is the one the wire carries. `lib/domain/tests/test_orchestrator_normalise.py`
replays every recorded daemon stream under `agent-daemon/fixtures/agent_events/` into one seed agent
and holds the result to a golden under `lib/domain/fixtures/normalised/`. That test owns the goldens:
`UPDATE_GOLDEN=1 uv run pytest lib/domain/tests/test_orchestrator_normalise.py` re-records them, so a
normaliser change is a deliberate re-record and never a silent drift.

Codex app-server notifications use the same normaliser paths and transcript surfaces. A milestone,
an end-session request and a compaction request wait for `Normalised.turn_end`, which a Claude
`result` and a Codex `turn/completed` both set, so every marker works for both. See
[codex-app-server-events.md](codex-app-server-events.md).

The tool cards run the other way. `classify_tool_call` and `tool_call_title` in `agent_view.py` are
a hand port of `orchestrator-ui/src/session/toolCards.ts`, which renders in the browser and stays
the reference. `orchestrator-ui/fixtures/tool-cards.json` records what it makes of each tool;
`UPDATE_GOLDEN=1 pnpm test` in `orchestrator-ui/` re-records it, and the Python test replays it.

## A loaded skill

Loading a skill injects the whole skill file as a user turn, so it becomes a `skill` item and
not a message: the web UI folds it behind the skill's name, and the TUI prints that name alone.
The turn opens with `Base directory for this skill:`, and that line is the only mark the stream
carries — the transcript file marks such a turn `isMeta`, but the daemon stream does not. The
skill's name is the last part of the path on that line. A harness that reworded that line would
silently return the body to the transcript as an ordinary message.

## A shell command

A `!` line in the composer runs a shell command on the agent host. When the command ends, the
host injects the command and its output as one user turn of two blocks. The normaliser folds the
pair into one `shell` item, which the web UI draws with the same card a `Bash` tool call gets.
Folding here is the same mechanism as a loaded skill: the tags on the turn are the only mark the
stream carries.

The input block appends the item and the output block updates it, the way a `tool_call` and its
`tool_result` already work. Older transcripts hold the pair as two turns, and the same rule reads
them. An output block whose input the ring dropped still renders, so a gap never swallows output.

A shell command does not move the agent to `processing`: its turn carries no request. An
assistant event that follows moves the state on its own. See
[agent-daemon.md](agent-daemon.md#running-a-shell-command) for the wire format.

## A turn that ends while a subagent runs

The world takes a top-level agent's state from its stream, not from the row poll. So the
normaliser follows the same rule as the row: `NormaliseContext.running_subagents` holds the
`tool_use_id` of each subagent that `task_started` (`local_agent`) opened and no
`task_notification` has ended. A `result` sets `delegating` while that set holds an id, else
`idle`. The last notification sets `idle` again. See
[agent-daemon.md](agent-daemon.md#a-turn-that-ends-while-a-subagent-runs).

A subagent's ask arrives on the parent's stream as the parent's own wait. When it is answered,
`NormaliseContext.turn_ended` decides what comes back: `delegating` if the `result` came first,
else `processing`.

A server that attaches after the ring lost the `task_started` does not know the subagent runs.
The adopt reads `delegating` from the row, but the replayed `result` then writes `idle` over it.
The agent reads `idle` until its next turn.

## A turn that ends while a background shell runs

Background shells follow the same pattern with one more flag.
`NormaliseContext.shells_running` holds whether the last `background_tasks_changed` listed a
shell. Each such event also writes the list to the agent's `backgroundShells`, subagents left out.
After a turn, the state is `delegating` if a subagent runs, else `background` if a shell runs,
else `idle`. The `result`, the last subagent's notification and an answered ask use this rule. A
snapshot uses it when the agent reads `idle` or `background`, whatever order the events came in,
as the row does. An exit empties `backgroundShells`. See
[agent-daemon.md](agent-daemon.md#a-turn-that-ends-while-a-background-shell-runs).

The adopt maps the row's `background` to `backgroundShells`. The poll does not refresh it: the
stream does.

A server that attaches after the ring lost the last `background_tasks_changed` starts with
`shells_running` false, and the replayed `result` writes `idle`. The detail frame that follows the
backlog carries the row's `background`, and `apply_agent_detail` takes it as a snapshot. So the
agent reads `background` again once the attach is done.

## A task notification

Two wire shapes say background work finished, and they are deliberately not symmetric.

A **subagent** reports through `system`/`task_notification`. `agent_model._end_subagent` consumes
it to end the subagent, and its status and summary land on the subagent's own row, so the
normaliser draws no transcript item for it — unrecognised `system` subtypes are dropped by
omission.

A **background `Bash`** reports through a `user` turn whose content is one `<task-notification>`
tag. The lookup that ends a subagent cannot match it: its `tool_use_id` was never given a dotted
id. That turn folds rather than dropping, because a normaliser drop is irreversible — the server
keeps no transcript, so no UI toggle recovers it.

The fold keeps `status` and `summary`, read from the notification's own body so that a `<summary>`
nested in another child cannot win over the real one. Roughly one turn in fifteen names no
`status`; one naming neither field is not worth a row, and falls back to a message. The turn still
moves the agent to `processing`, unlike a shell pair — the agent acts on a notification.

## External events

An **External event** is a turn the server writes to an agent from outside its conversation. One
envelope carries every one, so neither the agent nor the transcript reads it as the user typing:

```
<external-event source="github" type="pr.checks_failed" pr="118" head="abc1234">
CI failed on PR #118 at abc1234. Investigate with `mael gh read-pr` and ...
</external-event>
```

Claude already reads an XML block such as `<task-notification>` as injected by the harness. The
tag says the turn is from outside, the attributes are its facts, and the body is one instruction.
`mael_domain/external_event.py` holds `render`, `parse` and every source and type.

| Source | Types | Sent by |
|---|---|---|
| `orchestrator-ui` | `document.approved`, `document.changes_requested`, `changes.commented` | The document and change-comment commands |
| `jig` | `jig.monkeypatch`, `jig.pick`, `jig.controls`, `jig.param_set` | The live feedback socket and the params route |
| `github` | `pr.watching`, `pr.checks_failed`, `pr.checks_passed`, `pr.conflict`, `pr.merged` | The PR watch |
| `gate` | `gate.passed`, `gate.failed`, `gate.cancelled` | The gate watch |
| `orchestrator` | `session.compacted`, `session.not_compacted` | A compaction request |
| `orchestrator` | `task.updated`, `task.queued` | A task edit |
| `orchestrator` | `document.not_stored` | A delegated agent's presentation the parent did not store |
| `orchestrator` | `sync.succeeded`, `sync.failed` | A **Merged sync**, the UI's Sync, or an open that left a conflict |

**One delivery path.** `Orchestrator._tell` renders the event and sends it as a `say` to each
agent in turn, and answers who took it and who refused. `_tell_worktree` wraps it for the
commands that reach every agent in a worktree. Each call site keeps its own refusal policy:

- Approval logs the refusal.
- A param set undoes its change.
- Changes requested refuses before it settles the group.
- Change comments and monkeypatch return the worktree reply.

A jig instruction is the one turn that stays a plain message, because the agent prompt keys on its
"From the jig for" opening.

**Redelivery.** A PR event or a gate event that no agent took stays due. The usual cause is an
agent daemon restart: the tell is refused, and the agents are back a few seconds later.
`_redeliver` sends each due event again at each agent poll that the host answers, until an agent
takes it. One watch runs at a time for each due PR, on what the cache holds then. A PR's ledger
and a job's told mark move only after an agent took the event, so an event is told once. A PR or a
job whose agents have all exited has no recipient, and is dropped. A repeated refusal is logged
once.

**The transcript.** The normaliser tests a user turn with `parse` before it tests for a task
notification. A match is one `external_event` item carrying `source`, `eventType`, `attrs` and the
body as `markdown`, and it starts the turn. `parse` takes only a turn that is one envelope and
nothing else, so prose that quotes the envelope stays a message.

### The PR watch

The PR watch tells an agent about each of its task's **Registered PRs**. Registering the PR is
the opt-in. The recipients are the live top-level agents of each task that links the PR, so a
free agent hears nothing.

`PrStateCache` has one listener, `on_change`. `_read_into` calls it for each branch whose
`PrStatus` the read moved, with the entries before and after. A failed, timed-out or stood-off read
changes no entry, so **Stale PR state** never sends an event. The server sets the listener in
`start`, because `cli.py` builds the cache before the `Orchestrator` exists. A later outside
source follows the same shape: a callback on the source, and a pure "change to events" function.

`pr_events` is that function for GitHub. It reads the `PrStatus` (state, head commit, conflict, and
whether a check answered) against the ledger, and returns the events and the next ledger:

| Event | When |
|---|---|
| `pr.watching` | The PR is first seen. A PR first seen red or conflicting also gets that news, because the cache calls back on a change only |
| `pr.checks_failed` | `ci-failed` on a head commit not yet told failed |
| `pr.checks_passed` | Checks green, a check answered, and a head commit not yet told green. A repo with no CI never gets it |
| `pr.conflict` | `conflicting` turns true. It is apart from `state`, which names a red build first |
| `pr.merged` | The PR merges. It suppresses every other event |

`checks_seen` stops a false pass. `_pr_state` reads a missing rollup as `ready`, and a read just
after a push sees no checks yet.

**The ledger** is the `pr_events` table in the state database, keyed by PR URL, behind
`PrLedgerStore`. It moves after an agent took each event of the read. A tell that no agent took
stops the read there: `ledger_without` moves the ledger past the events before it only, and the
PR is due: see "Redelivery". The cost: a server that stops
between the tell and the write tells the same news once more at its next start. A restart
repeats nothing else, and still tells a change made while it was down: the cache
starts empty, so the first read reports every branch as new, and the ledger decides what is news.

**The poll stops for a PR that is done.** A merged PR has no more news. The read asks for open
and merged PRs only, so a PR closed without a merge leaves the cache; `_pr_changed` sees `after`
go to `None` and records it closed. Either way `_worktree_read_wanted` stops counting it. `stop`
drops the listener first, because a shielded read outlives its cancelled caller.

**Two triggers.** The listener checks a PR that a read moved. A world change checks a PR that
just gained a recipient, against what the cache already holds: `create-pr` registers its PR in the
Task tracker after its own read, and at start the agents are read after the worktrees. Both schedule
`_pr_watch` off the read, so a slow `say` never holds a read in flight. One lock serialises the
checks, so two reads cannot tell the same news.

**Fast acknowledgement.** A live `<link rel="gh-pr">` tag reads its branch's PR at once, as
`POST /api/worktrees/refresh` does. Every maelstrom push re-reads too; see "A write reads straight
away".

### The merged sync

When a PR merges, each open local worktree with its branch checked out gets one **Merged sync**.
`_pr_changed` starts `_merged_sync` on a merge that is news: the PR was in the cache before,
and not merged. A PR first read as merged, as at a server start, syncs nothing.

`_merged_sync` waits for the PR watch first. An agent armed with `<end-session on="pr.merged">`
has its stop queued by then, so the sync comes after the stop.

| Step | What happens |
| --- | --- |
| Wait | When a live top-level agent in the worktree is working, a gated `Sync` step goes on its Agent queue. Else the sync runs now |
| Rebase | `merged_sync` in `worktree.py`: `git rebase --autostash --onto origin/main <PR head>`. With the head not in the branch, a plain rebase onto `origin/main` |
| Tell | `_sync_outcome` tells the worktree's live agents `sync.succeeded` or `sync.failed` |
| Start | A `sync.failed` that no agent took starts a free agent on the branch, in `auto` mode, with the event as its prompt |

The rebase drops the PR's commits by the head SHA. A squash merge does not match the branch's
commits by patch, so a plain rebase replays them onto `main` and conflicts with itself. The
sync never pushes: the PR is merged, and GitHub may have deleted the branch.

A conflict stays in progress. The event body tells the agent to run
`/resolve-rebase-conflicts`. The free agent's open finds the worktree by the branch the rebase
names, and does not rebase it again. A merged sync does not touch a worktree that is already
mid-rebase.

The wait holds the sync, not the agent. While the git work runs, a new turn can still reach the
agent. A merged sync that does not start, such as on a fetch failure, is logged and not tried
again.

**Who hears it.** The recipients go by worktree, not by task, so a free agent hears the outcome.
An agent that is stopping is not a recipient: one whose stop ran and whose exit has not come
(`_stopping`), or one with a stop in its queue. The armed agent's stop and the sync race
otherwise, and a conflict told to an agent that is ending is lost.

A worktree on a **Remote host** gets no merged sync. Its row names the host's paths.

The UI's Sync uses the same `_sync_outcome`, with `trigger="user"`. See "Closing a worktree".

### A launch onto a conflict

The open before an agent start rebases the branch. A conflict stays in progress, and
`WorktreeSetup.conflict` holds git's message and the short `HEAD`. `check_synced` lets the
launch go ahead. Only an open whose rebase did not run, such as on a fetch failure, refuses.

`start_agent` in `_agent_start_steps` then swaps the start's prompt for the `sync.failed`
event, with `trigger="open"`. The start's own prompt becomes a gated `say` step on the agent's
queue, so it goes after the first turn ends. A plan-mode start runs its first turn in `auto`
mode, because plan mode cannot edit files. Its `say` step carries `mode="plan"`, and
`_run_step` sends `set-mode` before the turn.

### Task edits

An edit of a task tells the task's live top-level agents, so an agent does not work from stale
content. `_apply` finds the edit, so every write path counts: the UI, the API, and a direct Task
tracker write that the poll publishes.

`_task_edits` pairs each task upsert with the task as the world holds it before the apply. A new
task is not an edit. After the apply, `_schedule_task_tells` reads each followed task's new
status, and `task_edit_event` makes the event. It reads each followed task's status through a
lookup, so the whole rule is in the domain module:

| Edit | Event |
|---|---|
| `follows` gains a task that is not **Done**, or that the world does not hold | `task.queued`: commit, write `<end-session>`, and end the turn |
| Another change to `title`, `content`, `status`, `follows`, `branch` or `postMerge` | `task.updated`: the `fields` attribute names the changed fields, and the body reports the edit |
| A move to a **Done** status or `cancelled` | None. The move ends the work, and `pr.merged` covers a merge |
| A change to other fields only | None. Fields such as `sessions` and `actionable` move without an edit. An edit of the priority or the model does not change the work in progress |

**The edit report.** The body shows the change, so the agent does not compare two versions of the
task:

- The content and the post-merge work are each a unified diff in a code block.
- Each other field is one `- <field>: <before> → <after>` line. An empty value reads `none`.
- The changed fields in `REPORTED_TASK_FIELDS`, such as `priority` and `model`, are in the report
  too. They send no event by themselves.
- A diff over `TASK_DIFF_LIMIT`, 20,000 characters, becomes a count of lines added and removed. A
  rewrite of a long task would fill the agent's context with both versions.
- `task.queued` ends with the same report when the edit changed a field other than `follows`.

The server makes the event only when the task has a live agent, because the diff runs on the loop.

The new follow makes the task a **Parked task**, and `task.queued` tells its agent to stop.
"Unfinished" is what `is_actionable` counts: any task that is not **Done**, so a follow on a `cancelled`
task parks the task too. The event goes by the new follow, not by `actionable`: a task that is
parked already can gain a second follow, and its agent must still stop.

**Sender suppression.** The agent that made the edit knows about it, so `task.updated` leaves it
out. `mael task status`, `update`, `edit`, `follow` and `unfollow` send `session`, from
`CLAUDE_CODE_SESSION_ID`. `_write_task` keeps it in `_task_edit_senders`, by task, until its
forced refresh ends, because the poll can publish the write first. An agent whose `session` is
the sender hears nothing. `task.queued` ignores the sender: the agent must stop even when it
added the follow itself.

The suppression is keyed by task, not by write. An edit by someone else that the same forced
refresh publishes, such as a direct write the poll has not read yet, is not told to the
sender's agent either. Two writes to one task at once share one entry. Both cases are rare, and
the cost is one missed `task.updated`.

**No redelivery.** The tell runs off the loop, as the gate tell does. A refusal or a failure is
logged and dropped. The task is the source of truth, so a missed `task.updated` costs little.

### The gate watch

The **Gate watch** keeps the world's gate jobs, and tells an agent when a **Gate job** in its
worktree ends. The watch needs tangier 0.3.1 or later. Only tangier 0.3.5 or later prints
`usage` lines. With an older tangier, usage moves only on a `job` or `gate` line.

`gate_source.watch_gates` runs one `tangier gate status --watch --json --all` process for the
server's life, whether or not a client watches. It yields one object per line: a `status`
snapshot first, then a `job` or `gate` line per change, and a `usage` line per unfinished
job every 5 s, tangier's default. A cancel kills tangier's process group.
The watch reads stderr all the time, because a full pipe would stop tangier with no error.
A missing tangier, an exit, or a line that is not a JSON object raises `GateSourceError`. A
tangier older than 0.3.1 exits at once, and the tail of its stderr is in the error.

`gate_table.GateTable` holds the unfinished jobs by id, in memory only. `apply` takes one line and
returns the jobs that line ended:

| Line | Table | Ended |
|---|---|---|
| `status` | Replaced by `running` and `queued` | Each job the table held that `recent` shows finished. This covers a restarted watch |
| `job`, unfinished | The job is upserted | — |
| `job`, finished | The job is removed | The job. A finished job never changes state again, but a restarted watch can repeat it |
| `gate` | The gate is replaced by name in its job | — |
| `usage` | The job's `usage` is replaced, when the table holds the job | — |

The unfinished states are `queued`, `running`, `stopping` and `orphaned`. A finished job's gate
lines come before its job line, so the table holds the last gate states when the job ends.
Each gate job's worktree is the world's worktree with the same real path, or `null`: tangier
lists the jobs of every project on the machine.

**The worktree overlay.** Each worktree carries `gate`, the one gate job it shows, or `null`.
`world_build.worktree_gates` picks it: a job out of the queue wins over a queued one, then the
oldest. The UI reads it for the gate lozenge. Each gate line writes the overlay. A worktree poll
writes it too, because `list-all` knows nothing of gates. The poll re-links the gate jobs to its
new rows first, so a job that ran before its worktree appeared gets its worktree at once.

`gate_event` makes the event from the finished job. `passed` is `gate.passed`. `cancelled` with
no failed gate is `gate.cancelled`. Every other end is `gate.failed`. This includes a
`cancelled` job with a failed gate: tangier ends a fail-fast job `cancelled` when a gate fails,
and cancels the gates it did not start. A failed gate is one whose state is not a pass, `pending`,
`running` or `cancelled`.

The failure body names each gate that failed, with its exit code, and the job's log. Two lines
follow the failed gates: `Passed:` names the gates that passed, and `Not run:` names the gates
that are pending, running or cancelled. The cancel body has the same two lines. A line with no
gates is left out.

**The recipients** are `agents_in_worktree` for the job's worktree: the live top-level agents.
A free agent hears it too, because a gate job belongs to a worktree, not to a PR. A job in a
worktree the server does not know tells nobody. A set of told job ids makes a repeated end tell
once. Each `status` line drops the ids that are not in its `recent` list. The tell runs off the
watch, so a slow `say` never holds the next line. Two tells are not ordered. A refusal is logged.
A job whose event no agent took is not told: it is due, as "Redelivery" says.

**A failed watch** keeps the last jobs, and logs on the first failure only. It starts again after
5 s, then 10 s, up to 60 s. A `job`, `gate` or `usage` line resets the wait, but a `status` line does
not: a tangier that prints its snapshot and exits stays one failure. A watch that ends with no
error counts as a failure. A line the table cannot read fails the watch too.

**One gap.** A job that ends while the server is down is not told: the table and
the told set start empty at each start.

**The Build queue hook.** Each ended job also goes to `build_queue.job_ended`, by job id. A
**Queue build** that waits on that job ends with it; any other job is ignored. A job in a
**Build worktree** tells no agent through the worktree, because a Build worktree is not in the
world. See [the build queue](build-queue.md).

### The Build queue

`build_queue.BuildQueue` runs each **Merge request**'s **Queue builds**. The server owns one and
is the one writer of both records. `Orchestrator.start` starts it after the agents are read,
because a re-tell may resume an agent. At start it cancels the Queue builds the last server life
left running. It then re-tells each linked Queue build and each merge whose tell lags. It
fetches, in the background, each project with a `passed` request, and kicks the queue. Each running
Queue build is one `build` **Operation**.

The routes are on the task, as its PR's are:

| Route | Command | Answer |
|---|---|---|
| `PUT /api/tasks/{project}/{id}/merge-request` `{branch, sha, base, description?}` | `mergeRequest.submit` | The request, its `status`, and its Queue builds |
| `GET /api/tasks/{project}/{id}/merge-request` | — | The same; `?all=1` adds `earlier`, the task's earlier requests |
| `DELETE /api/tasks/{project}/{id}/merge-request` | `mergeRequest.withdraw` | The request, `withdrawn` |
| `POST /api/tasks/{project}/{id}/merge-request/merge` `{sha}` | `mergeRequest.merge` | `202` and the `merge` operation's id |
| `POST /api/tasks/{project}/{id}/merge-request/rebase` | `mergeRequest.rebase` | The request. The chaperone hears `build.rebase` |
| `POST /api/tasks/{project}/{id}/merge-request/retry` | `mergeRequest.retry` | The request, with a new queued Queue build |

`validate.py` refuses an unknown task, a missing branch, and a `sha` or `base` that is not 40
hex digits. The handler refuses a project that is not `merge: local`, and a withdraw with no
open request: neither fact is in the world. A merge refuses a `sha` that is not the request's,
or a request that has not passed. A rebase refuses a request that is not `stale`, and a retry
one that is not `failed`.

The Retry of a failed `build` Operation cannot run its command again. `_retry` sends it to
`BuildQueue.rebuild_build`, which refuses when a newer Queue build replaced that one. The Retry
of a `merge` Operation starts a new Merge.

`_tell_chaperone` tells the task's live top-level agents. With none, it resumes the task's
latest exited top-level agent with the rendered event as its first turn. A delegated agent is
left out, as for the PR watch.

Each worktree carries `mergeRequest`, the current Merge request of its project and branch, or
`null`. The queue keeps `current` in memory and calls the server on each change; the server
overlays it on each worktree poll, each gate line, and each queue change. While a Queue build
runs, `mergeRequest.gate` is the gate job in its Build worktree, found by path.

## A tagged document

An agent puts a document in front of the user by writing a marker in the text of an ordinary
assistant message. The normaliser reads that marker and mints a document, exactly as it mints a
plan document from `ExitPlanMode`. **The agent host does not change**: it relays assistant
messages untouched already, so it carries no document payload and learns nothing new.

One document tag, read by `document_tags.read_tags`:

```
<doc-file kind="tasks" filename=".drafts/1.md, .drafts/2.md" title="Task set">
```

Every document is a file. `<doc-file>` names files the server reads, comma-separated, and each
file becomes **one document** with a `draft_file` source: its registry id and its path. The files
of one tag form a **review group** — `group: {id, title, position}` on each member — and the order
is kept: a task set is one chain, and approving it promotes in that order. The tag's `title` names
the group, and defaults to the first filename. A member's own title is its draft's `title:` for a
`tasks` file, the tag title when the tag names one file, and the path otherwise. `kind` is one of
`tasks`, `pr`, `review`, `verification` and `other`; an unrecognised kind reads as `other`, so a typo
shows a document rather than dropping it. A tag may not name `plan`: a task's one plan comes only
from `ExitPlanMode`. One message may carry several tags.

There is no inline form. A `<doc-content>` is left in the text as written: a document with no path
cannot be presented again, so it cannot be versioned.

The tag names are **frontend-agnostic**: another frontend may render these its own way, so
nothing in a tag name is maelstrom's. Only a `kind` value may be.

Every tag is cut out of the message the transcript shows. The user reads a document in its own
tab, so raw tag syntax on the transcript would only be noise.

Another marker mints no document at all:

```
<note>Rebasing onto main, then re-running the failing port test</note>
```

The note is what the agent says it is doing now, and it lands on the agent as `lastNote` rather
than in the transcript. It replaces: the latest note wins, and a message carrying none leaves the
standing one alone, because a note describes work in progress and silence is not the end of that
work. It is cut like a document tag, being a field rather than prose. A subagent writes none, for
the reason it mints no document.

Both readers cut the tag. The daemon cuts it in `agent_model` so the note never also stands as the
agent's last message, and the orchestrator cuts it here so the transcript shows no raw syntax. Both
import the pattern from `mael_agent.tags`, which sits below the two of them, so the spelling has one
copy. What each reader does with a match stays with the reader.

Another mints no document either:

```
<milestone>built</milestone>
```

A milestone names a stage of the work the agent has just reached, from the vocabulary in
`CONTEXT.md`. The latest one in a message wins, as a note's does, and a subagent writes none.

Unlike every other tag, a milestone changes no world entity, so it mints no `upsert`: adding one
for a write that moves nothing would put a ledger row in the client's reducer. It rides out on
`Normalised.milestone` instead, and `server._record_milestone` does the write. That keeps
`normalise` a pure function, which is what the goldens rest on.

The figures come off the world rather than off the raw event, and the snapshot waits for the
declaring turn's `result`. The agent writes the marker on an `assistant` event, but that turn's
tokens only reach the world when its `result` lands — and that turn is usually the stage's most
expensive one, so a snapshot taken at the tag would push it onto the next stage. An agent the
world does not know writes nothing: there would be no totals to record.

The write also appends a `milestone` transcript item, the bar the session panel draws. A
`transcript.append` is not a world event — `apply_event` returns the state untouched for the three
transcript kinds, because each agent's `TranscriptLog` keeps them — so the bar still puts nothing
in the reducer. `MilestoneStore.record` returns the row it wrote, and `normalise_milestone` turns
that row into the item. The delta the bar reports is therefore the one `agent_store._snapshot`
computed, so the panel and `mael agent cost` cannot disagree.

The bar lands on the `result` for the same reason the snapshot does: the item is minted where the
figures are. A bar drawn where the marker was read would sit above the turn it is pricing.

A PR link rides out the same way, on `Normalised.pr_link`:

```
<link rel="gh-pr">118</link>
```

`server._register_pr` writes it to the agent's task through the agent's `TaskHome.register_pr`. A bare
number takes its URL from the `origin` remote of the agent's worktree. A live tag always
registers: it adds the PR to the task's list. A replayed tag registers only on a task with no
Registered PR: a tag the agent wrote while the server was down must still land, but an older tag
must not link again a PR that a later `withdraw-pr` unlinked.

A bare `withdrawn` attribute sets `Normalised.pr_withdrawn`, and `server._withdraw_pr` unlinks the
PR through `TaskHome.withdraw_pr`:

```
<link rel="gh-pr" withdrawn>118</link>
```

Only a live tag withdraws. A replayed withdrawal is history: a later push may have linked the PR
again. A tag that names a PR the task does not link withdraws nothing, and logs a warning. A free agent withdraws nothing.

One milestone does not wait, and the asymmetry is deliberate rather than an oversight. `planned`
is Maelstrom's own marker, not an agent's: the normaliser mints it when a plan approval is
allowed, and `_normalise` records it the moment it reads it. Approving a plan interrupts the
agent and clears its context, so no `result` for the planning turn is ever coming — and the next
`result` belongs to the build turn, which would price the planning stage at the build turn's
tokens. Recording at once is safe because the world's totals are poll-fed every 2s, so they are
already current when the approval lands. The `caught_up` guard matters more here than for an
agent's own marker: a re-attach replays the `control_response` verbatim, so without it every
reconnect would append a second `planned` row.

One row comes from no marker at all. An agent goes on spending after its last stage — `/present`,
the PR push, the CI watch — and `_exit` closes the ledger with a **closing row** named `<final>`
for that spend, before the exit is applied and while the world still holds the totals the agent
finished with. It is a real ledger row rather than a synthesis on read, so `mael agent cost` stays
a printer over the table and a stopped agent reports the same figures a live one did. An agent
that spent nothing since its last stage gets none: an empty row would report a stage that cost
nothing. The bar needs a watch to append to, and an agent whose watch has already gone still gets
the row — the ledger outlives the transcript.

A `<doc-file>` resolves against the agent's own `cwd` — the worktree the agent row already
carries — **and nothing outside it**. `document_tags.stays_within` refuses a path that escapes,
before anything is read, so a tag can never show a file elsewhere on the machine. A file that
cannot be read yields a document whose body says so, rather than no document at all: silence
would leave the agent believing it showed something.

Reading that file is the normaliser's one piece of I/O, and it is injected as `read_file`, so a
golden does not depend on a directory this machine has.

A `tasks` document is rendered rather than shown raw, by `normalise._as_plan`: each draft becomes
its title, its recipe, and its plan. Every other kind is shown as written. Only a task file has a
recipe to read off, and a changelog opening with a horizontal rule would lose its newest entry to
a blind frontmatter strip.

A tagged document opens at `draft`, not `awaiting-review`: a plan review is `awaiting-review`
because a real wait blocks behind it, and a tag blocks nothing. A changelog the user was asked to
read must not present as a decision. `review="true"` is how an agent asks for a verdict, and only
that raises an attention item, of kind `document_review` — one per group, on its first member.
A re-present clears the group's open item before it raises the next, so items do not stack.

The path is the identity. A path presented again, in the same scope, becomes the **next version
of the same document** whatever its status, so a revision replaces its card entry rather than
adding one. The scope is the agent's task, or the agent when it has none: `.drafts/pr.md` is a
new pull request for each task. The re-present joins the group of the first path that matched,
and a member of that group the new tag leaves out becomes `superseded`. A plan is a group of one.

A task agent's document takes the id its **Task document** is stored under,
`attachment_id(taskId, path)`. The world task id is the task key, so the normaliser needs no I/O
for it. On a server with an **Id prefix**, the id takes the prefix of the agent, as every id the
server makes does, so a parent routes a request for the document to that server. The server
builds the same id from the store at start, so a later present finds that entry. A task has one
plan document, `attachment_id(taskId, "plan")`: each plan is its next
version, whatever the last verdict was.

A free agent's document has a minted id and is not stored. Its plan keeps the rule in
`_Emitter.previous_version`: a plan re-sent after `changes-requested` is its next version.

### The agent queue

Three requests act on one agent in order: a compaction, an end-session, and a resume. Each agent
with such work has one **Agent queue**: `Orchestrator._queues`, by agent id, and
`agent_queue.AgentQueue`. The queue is on the orchestrator, not on `AgentWatch`. A resume
replaces the watch, and an agent daemon restart ends the stream, but the queue must outlive both.

A queue holds steps, and one runner task runs them in order:

| Step | Runs | Done when |
| --- | --- | --- |
| `say` | One turn, through `_tell_now`. With a `mode`, a `set-mode` goes first | The host takes it |
| `compact` | `/compact`, unless it was already sent | The boundary or the refusal comes, or the backstop |
| `resume` | The host's `resume`, with a `compact` or `say` step at the head as the child's first turn | The host accepts the spawn |
| `stop` | `agent.stop` through `handle_command`: a **Terminate** | The operation starts |
| `sync` | A **Merged sync** of the agent's worktree; see "The merged sync" | The sync is told |

A **gated** step waits for the agent's current turn to end. The compaction request and the
end-session request are gated, because the agent may still be writing the turn. A merged sync is
gated on a working agent, because the rebase moves files under it. The prompt of a launch onto
a conflict is gated, because the agent must finish the rebase first. A live turn end
opens the gates. A turn end in replay drops the gated steps, because the run that read it live
acted on them.

Each step kind is its own dataclass in `agent_queue.py`: `Say`, `Compact`, `Resume`, `Stop` and `Sync`,
joined as `AgentStep`. The rules are pure functions over the step list:

- The end wins. When a live turn end opens the gates with a stop queued, each compact not yet
  sent is dropped: no `/compact` goes to an agent that is stopping. A stop taken out before the
  turn end, such as a merge's stop that a user message cancels, lets the compact run.
- A gated compact replaces the gated compact already queued: the last request of a turn wins.
- A queue holds one stop. A second stop is not added, and its waiting caller is told it went:
  the stop already queued covers it.
- Only a `compact` or a `say` step holds turns. `_tell` says a turn now to an agent whose queue
  holds only a gated stop or a resume, and a `say` step goes ahead of a gated stop. Before it
  stops, the agent hears what it was told. A tell to an agent not yet resumed is refused.
- A sync goes at the end, after a gated stop. The step is only a gate: a turn end or a drop
  releases it, and the caller runs the git work outside the queue. So an armed agent's exit,
  which drops its queue, cannot cancel the sync halfway.
- A failed resume drops the rest of the queue. A failed or refused compact keeps the rest, so the
  turns behind it are still delivered.

Each step that leaves the queue without running is logged, and its waiting caller gets a refusal.
An agent exit drops the queue: the host refuses a turn to an exited agent. A resume drops the
queue of the exited life first. A queue with no steps left removes itself.

Queues are kept in memory only. A restart loses the queued turns, and an agent that asked to
compact gets no reply.

### A compaction request

A compaction request rides out on `Normalised.compact_request`:

```
<compact-session min-tokens="200k">Keep the PR number</compact-session>
```

`_follow_compact` puts a gated `compact` step on the queue at the marker. The step runs at the
turn end, as a milestone waits for it. At that point `contextTokens` holds the turn's last
reading, and the agent is idle and can take a `say`. The step then acts:

| Condition | What the orchestrator says |
| --- | --- |
| `min-tokens` does not read as a count | `session.not_compacted`, `reason="invalid-threshold"` |
| `contextTokens` below `min-tokens` | `session.not_compacted`, `reason="below-threshold"`: `Session only 123k tokens (minimum 200k), …` |
| Otherwise | `/compact`, with the body after it, and the step is marked sent |

`/compact` is a plain turn, not an External event: the harness runs a slash command only when it
is the whole turn. The replies are External events from the `orchestrator` source.

While a compact step is marked sent, the next of two events settles it:

- A `compact_boundary`, which `Normalised.compacted` reports as (pre, post). The reply is
  `session.compacted`, `pre="312k" post="41k"`. A boundary with no counts gets no figures.
- A `status` event with `compact_result: "failed"`, which `Normalised.compact_refused` reports
  with the reason, such as "Not enough messages to compact." The reply is
  `session.not_compacted`, `reason="refused"`. See `docs/dev/agent-daemon.md`, "A compact".

A `result` does not settle it. The harness queues turns, so the turn that ends next may be one
queued ahead of `/compact`, such as a PR watch event.

Every outcome sends a reply, because an unattended agent ends its turn after the marker and
waits. A boundary that comes while no compact step is marked sent, such as an autocompact, gets
no reply: the agent did not ask.

A request is queued even in replay, as a milestone is parked. The turn may end live after a
restart, and the agent then waits for a reply.

A live turn end with a compact not yet sent waits until the runner sends it. Else the stream
could read the outcome before the step that waits for it runs. The turns behind the compact do
not stop the stream.

#### The compaction hold

An External event told to an agent between its marker and the compact's outcome would break the
compact. Told before the turn ends, the event is queued in the harness ahead of `/compact`.
Told in the same turn, it joins `/compact`, and the harness then does not run the command. So a
compact step at the head of the queue is a **Compaction hold**: the steps behind it wait.

`_tell` adds each turn for an agent whose queue holds turns as a `say` step, and reports the
agent as delivered. Its callers (the gate watch, the PR watch, document verdicts) treat a refusal
as an error, and the queue will deliver the turn. `_tell_now` skips the queue. The compaction's
own replies use it, so the agent hears the outcome before the queued turns.

Four paths queue a compact step:

| Path | When | Reply on the outcome |
| --- | --- | --- |
| A compaction request | At the marker, gated on the turn end | Yes |
| `agent.say` with `/compact` or `/compact <instructions>` | On an agent with no queue. The step sends the relay. On an agent with a queue, the relay goes now, with no step | No: the user asked, not the agent |
| `agent.say` with `compact: true` (**Compact first**) | A relay step, then a `say` step with the message. The reply comes once `/compact` is sent. When the host refuses the `/compact`, the message goes at once, and the reply is the message's | No: the message is the next turn |
| `agent.resume` with `compact: true` | Behind the `resume` step. The child gets `/compact` as its first turn. A `say` step follows when the resume has text or attachments | Only when no `say` follows |

A turn told during a Compact first waits behind its message, because the `say` step was queued
first. A resume's text is a spawn's first turn only when it has no attachments: the spawn takes
text only. A resume with attachments spawns with no text, and its `say` step follows.

The runner waits for the outcome off the watch, so a long compaction never stops the agent's
stream. These events end a compact step:

- The boundary or the refusal, with the reply.
- A request that ends invalid or below threshold, with its `session.not_compacted` reply.
- A host that refuses the `/compact` or the say.
- The backstop: `COMPACT_BACKSTOP_SECS`, five minutes after `/compact` is sent.

A host that refuses the resume drops the whole queue.

The boundary of a resume and compact normally arrives on the new watch after `caught_up`. The old
life's boundaries replay before `caught_up`, and `_follow_compact` ignores them. Two cases fall
to the backstop. An outcome that reaches the host's backlog before the new watch attaches is
replayed and ignored. A child that dies before a poll sees it alive never reaches `_exit`.

### An end-session request

An end-session request rides out on `Normalised.end_session`:

```
<end-session>
```

`_follow` puts a gated `stop` step on the queue at the marker, because the agent may still be
writing that turn. At the turn end the step sends `agent.stop` through
`handle_command`, as the UI's button does. The stop is an ordinary **Terminate**, so the UI shows
its operation. A refusal is logged.

The turn end opens the gates last on the `result`. The stop cancels the watch, so the turn's
milestone is recorded first.

The request wins over a compaction request in the same turn: the queue drops the compact, and no
`/compact` goes out.

A request is queued in replay too, and a turn end in replay drops it, as for a compaction request.
The run that read it live terminated the agent, so a resumed agent is not stopped again.

#### The conditional end

A **Conditional end** rides out on `Normalised.end_on`:

```
<end-session on="pr.merged">
```

Only `pr.merged` is a condition. A marker is plain only when it has no attributes. A marker with
any other attribute text, such as `on="pr.merge"` or `on='pr.merged'`, is cut and ignored, and
the server logs it for a live event. So a misspelt condition does not end the agent at once. A
plain marker in the same message wins and clears the condition.

The server stores the condition as `end_on` in the agent's orchestrator data, through
`OrchestratorDataStore`. See `data-architecture.md`, "Orchestrator data". A PR can wait for
hours, across many restarts, and the transcript replay is a ring of frames that cannot rebuild
it. Only a live marker saves it. A replayed marker does nothing, because a stop or a user
message may have cleared it since.

These events clear the condition:

| Event | Where |
| --- | --- |
| The agent exits, after a stop or by itself | `_exit` |
| The user sends a message from the UI | `_say`, at once |
| The user sends a message from the TUI or `mael agent say` | `_normalise`, on `Normalised.user_said` |
| The agent writes a plain `<end-session>` | `_normalise` |
| The merge stops the agent | `_merge_end` |

An External event goes through `_tell`, shows as an `external_event` item, and keeps the
condition.

At start, `_drop_stale_conditional_ends` clears the condition of each agent that is exited. An exit
while the server was down cleared nothing. An agent the world does not hold keeps its condition,
because the first agent read may have failed.

The PR watch tells `pr.merged` through `_tell_pr_event`. An agent with no condition gets the
neutral body "PR #N has merged. No action needed." An armed agent whose task links another PR
that the PR cache reads as open gets the neutral body too, and stays armed. The cache holds one
PR per branch, so an older PR it does not hold does not count as open.

Any other armed agent is not told. `_merge_end` queues a `Stop` step with `merge=True` and
clears the stored condition:

| Agent state | Stop |
| --- | --- |
| `idle` or `background`: no turn end will come | Ungated: it runs now |
| Any other: a turn runs, or waits on the user | Gated: it runs at that turn's end |

A turn told to wake the agent would rewrite its whole cache only to stop it, so the merge sends
none. A refused ungated stop takes the step out and keeps the condition, for a redelivery.

A user message through `_say` before a gated stop runs cancels it: `merge` or `idle` marks the
stop as not the agent's own (`Stop.own`). A TUI message shows in the stream only when its turn starts, which is
after the stop. An agent's own `<end-session>` makes the stop its own, and a user message then
does not cancel it.

The merge counts as told when any agent took it or stopped.

Compaction and a conditional end can share a message. The conditional end does not end the
turn's session, so the "end wins" rule above applies only to the plain marker.

#### The idle stop

An idle agent holds its process and its MCP servers in memory until something stops it. The
**Idle stop** frees that memory. `stop_idle_agents` runs every `IDLE_SWEEP_SECS` (10 minutes),
and queues a `Stop` with `idle=True` on each agent that qualifies. `cli.py` gives the limit,
`idle_stop`, from `agent_idle_stop_hours`. With `0`, the limit is `None` and the poll does not
start.

An agent qualifies when all of these are true:

| Rule | Why |
| --- | --- |
| Its state is `idle` | A `background` agent still runs work |
| It is top-level, not the Foreman, not delegated, and this host's own | The Foreman is the user's long-lived chat; another host owns a remote agent's memory |
| It is not stopping, and has no Agent queue | A queued step is work still to come, or a stop already on its way |
| The newest of `lastRequestAt`, `lastMessageAt`, `startedAt` and its last resume is older than the limit | A resume with no turn moves none of the daemon row's times, so `_run_resume` records it |
| `_will_wake` is false | A stopped agent misses the event that would wake it |

`_will_wake` is true for an open attention item of the agent or its task, a Gate job in its
worktree, an armed Conditional end, or a PR of its task that the PR cache reads as not merged.
A PR event to a task with no live agent stays undelivered, so these agents must stay.

The stop is not gated, because an idle agent has no turn end to come. It goes through
`agent.stop` with `reason: "idle"`, so the Terminate operation reads "Idle stop after 2 h:", with the default limit. A
user message cancels it as it cancels a merge's stop.

#### The desk stop

A forgotten environment holds memory until something stops it. The **Desk stop** ends an
environment when its worktree loses its last **Live card**. `desk.live_cards` places each live card
on a worktree, by the rule `worktreeHolders` uses in the UI. `_apply` reads the live cards again
after each change to the desk, the tasks, the agents or the worktrees. A worktree that had a live
card and now has none gets a `_desk_stop` task.

The stop fires on a change, not on a state. `start` records the live cards after the first read of
every source, so a start stops nothing, and an environment in a worktree with no live card runs on.

`_desk_stop` waits until no operation holds the worktree, then reads the worktrees, then checks
these rules:

| Rule | Why |
| --- | --- |
| The worktree still has no live card | A card can come back during the wait |
| It is open, and is not `_main` or a build worktree | A close stops the services itself; the other two belong to no card |
| One of its own services runs | The **Env state** leaves out the optional services, and counts a shared one that another worktree uses |
| No live **Delegated agent** is in it | The agent's card is on its parent's desk, which this server cannot see |
| No launch into it runs | A launch puts its card on the desk only at its end |

A worktree of a remote host gets no task at all: that host owns its services.

Two facts make the wait and the read necessary. A merge from the UI holds the worktree while its
task moves to done, so a stop that gave up on a busy worktree would miss the usual end of a task. No
worktree read runs while no client watches, so the world can miss an environment started in a shell.

A card can lose its place for a moment with its work still open. A rebase that waits on a conflict
detaches the branch, and a project that cannot be read takes its tasks out of the world. Such a card
keeps its last worktree.

A stop that a rule skips is not tried again: the next one needs another card to go.

The stop goes through `worktree.env` with `reason: "desk"`, so the operation reads "Desk stop:
stopped the environment of alpha".

### Approving a task set

A draft's inertness is the approval gate — see `docs/specs/tasks/CONTEXT.md`, "Task draft". A session in a terminal gates on
the user saying yes in the chat. The orchestrator UI has no chat, so the document's Approve button is
what runs the promote; otherwise approval would be advice the agent may ignore rather than a gate.

A verdict names the document the user clicked, and settles every current member of its review
group. So approving a member of a group whose members are all `tasks` documents with a
`draft_file` source promotes every member, in `group.position` order, in one call. Every other
group stays the verdict alone. A `source` names a registry id, so the paths come back from the
registry that validated them when the tag was read — see "The file registry". A member with no id
was unreadable, and refuses the promote with its path.
The set **splices** in after the planning task — see `docs/specs/tasks/CONTEXT.md`, "Splice". The document's
`taskId` names the planning task in the world. Its notebook id plays the part `$MAEL_TASK_ID`
plays for `mael task promote`. A free agent has no task, so its set follows nothing. The reply carries the created ids,
because an approve that reports nothing reads as an approve that did nothing.

The head is **not** launched: the task list and node cards already offer Launch. The agent is
told what was created, so a session that planned the chain does not promote it a second time.

`NotebookTaskSource.promote` is the storage-layer step, over `task.promote_chain`.
`task.promote`, which `mael task promote` sends, runs the same step. `promote_chain` takes each
draft as `(name, text)`, so it needs no path. The approve reads the files from the agent's
worktree, and `mael task promote` reads them from the caller's tree. Three things make the
failure path safe:

- **One transaction.** Several drafts are several task writes, and a failure part-way would
  leave some tasks created and some not. `TaskTable.transact` gives the set a true rollback, so
  an invalid draft leaves the Task tracker untouched and the document still `awaiting-review`. The
  refusal names the file, since the user is looking at the document and needs to know which one
  to fix.
- **One store.** A task's prose is in its row, so there is no second place a rolled-back write
  can survive in. That is what the cache beside the Task tracker used to cost, and why promote had
  to work around it.
- **Deferred deletion.** The caller deletes the files only once `promote_chain` has committed:
  the approve after its promote, and `mael task promote` after a `2xx` reply. A rollback restores the rows but cannot restore a deleted
  file, so deleting as it went would leave the user a half-deleted plan.

The task refresh is forced afterwards, as every other Task tracker write forces it: the poll is 2 s
away, and the user who approved would otherwise see nothing until it came round.

## A shown image

An agent shows the user a picture with another tag, which mints no document:

```
<image src="docs/shot.png" alt="The failing dialog">
```

The tag becomes a markdown image ref **in place**, so the picture sits where the agent wrote it. A
document tag is cut out because the user reads a document in its own tab. An image is read in the
flow of the message, so cutting it out would lose the point of it. `attachments.markdown_ref` mints
the ref, so an image an agent showed and one the user pasted cannot drift apart.

An image is not a document. A document is versioned, reviewed and commented on; a picture is none
of those. More to the point, a document's body **is** world data: `Document.markdown` holds the
whole file, and the world goes to every connected client and stays in memory for the session. A
screenshot cannot go there — see the base64 comment in `normalise.py`. So an image's bytes stay on
disk and only a pointer goes in the world.

### The file registry

The pointer is an **id**, never a path.

One rule covers every file an agent names, whichever tag or tool named it: the path is validated
once, and the registry is the only way that file's bytes reach the client. `<doc-file>` and an image
`Read` register their files too. One place answers "may this file be shown", so a later fix to that
answer cannot reach one tag and miss the other.

A URL that carried a path would be a capability to read any file, and its safety would rest on
re-deriving the guard correctly on every fetch — for every `..`, symlink and absolute path, now and
later. An id inverts that. A file nobody registered is unreachable because it is **absent**, not
because a check caught it on the way out.

`FileRegistry.register` validates with `document_tags.stays_within` and requires the file to be
there, so an escaping path, an unwalkable one and a typo all yield no id. The message then says so
in place of the picture.

An id is the item id and the filename — `ag1-3-shot.png` — so a URL in a log says which file it
was. `resolve` is a dict lookup and **never a path join**. That is the property the design protects.

The registry is keyed on the **resolved path**, so registering one file twice returns the id it
already has. A replayed transcript would otherwise add an entry per replay, and the same picture
would change id under a re-attach.

Ids are guessable on purpose. An id is a counter and a name, not a secret. A guessed id names a file
some agent already chose to show, and no id can name a file nobody registered. Do not make ids
random and then rely on them being unguessable.

The registry is not persisted. It dies with a server restart, and a re-normalised transcript
registers its files again. An image URL from before a restart is a 404. A **Task document** does
not depend on the registry: its media are served from the Task tracker.

| Route | Serves |
| --- | --- |
| `GET /api/files/{id}` | The bytes of one registered file, or `unknown_id` |

The lookup is the whole authorisation step: the handler parses no path and joins no string. A file
since deleted reads as `unknown_id` too — the id was real, the bytes are not.

## A read image

When an agent `Read`s an image, the `tool_result` holds the picture as a base64 `image` block. The
normaliser does not keep the bytes, for the reason in "A shown image". It keeps two things on the
tool call item, as `image`:

- `url`: the path the `Read` named, registered in the file registry as `/api/files/{id}`. A path
  the registry refuses gives `null`. That is a path outside the worktree, or a file that is gone
  when a replay registers it again.
- `sha256`: the hex SHA-256 of the bytes the agent saw. This is the only trace of those bytes.

Claude Code resizes or re-encodes a large image before the agent sees it. The event's
`tool_use_result.file` then shows display dimensions or an `originalSize` that differ from the
bytes. Those bytes cannot hash to the file, so `sha256` is `null`, and the card gives no verdict.

The card fetches `url` only when the user opens it. A folded card fetches nothing. `useReadImage`
in `api/files.ts` fetches the file, hashes it with `crypto.subtle` and returns it as a data URL, so
the bytes it hashes are the bytes the card shows. When the hash is not `sha256`, the card says
"Changed since the agent read it." and still shows the file: the use is a quick look at work in
progress, not an exact record.

A data URL drops the `sandbox` policy that `/api/files` serves with, so the hook accepts only PNG,
JPEG, GIF and WebP. An SVG could run script.

| Case | The card shows |
| --- | --- |
| `url` is `null` | "This image is outside the worktree or no longer on disk, so it cannot be shown." |
| The route answers `unknown_id` | "This image is no longer on disk." |
| Any other failure | "This image could not be shown." |

## A link card

A **Link card** is a marker that the server replaces in place, as it does an `<image>`:

```
<link uri="mael:task/maelstrom/j8zh">
<link uri="mael:doc/maelstrom/j8zh/.drafts/pr.md?v=2">The PR draft</link>
```

`read_tags` replaces it with a markdown link, in the same pass that replaces an `<image>`. The
label is the body, or the URI when there is no body. The card stays where the agent wrote it, for
example in a list item. An agent's `lastMessage` holds the label, not the link, because the desk
shows it as text. The protocol has no new field.

`link_cards.card_href` gives the link's target. It changes the URI in three cases only:

| Written | Held |
| --- | --- |
| `mael:doc/<project>/<task>/<name>[?v=<n>]` | `mael:doc/<docId>[?v=<n>]` |
| `mael:plan/<project>/<task>` | `mael:doc/<docId>` of the task's plan |
| A `mael:` URI that is not a form | `mael:missing?uri=<encoded>` |

The client cannot compute a document id from a name, so the server does it. The id has the
agent's **Id prefix**, as a tagged document's id does. The other forms pass through, and the
client resolves each one against its live world. A card in an old message then shows the item as
it is now.

A card registers nothing, even for a PR URI: registration writes to the task store, and stays with
`rel="gh-pr"`. A card in a code span or a fence stays as text, so a prompt example does not turn
into a card. A `<link>` whose `uri` is not `mael:` stays as text too. A partial message shows a
card's label alone, and a bare card not at all, until the message is whole.

## Media in a document

A document body names an image or a video as a markdown image ref with a worktree-relative
target:

```
![The login flow](test-results/login/video.webm)
```

`document_tags.media_refs` finds these refs. `tagged_document` registers each target with the file
registry and points the ref at `/api/files/{id}`, exactly as `show_image` does for an `<image>`
tag. A target the registry refuses becomes the same "could not be shown" prose. This applies to
every `<doc-file>` kind.

The target resolves against the worktree root, as `<image src>` does. It does not resolve against
the document's directory.

`media_refs` reads the markdown with two regular expressions, not with a markdown parser. It
skips a URL, an absolute path, a ref inside a closed fence that starts at column 0, and a ref
inside a single-backtick code span. It does not know an indented fence, an indented code block or
a double-backtick span, and it does not match a target that holds a space or a `)`.

Video takes image syntax, so no new marker is needed. See `docs/dev/orchestrator-ui.md` for how
the UI draws it.

A stored **Task document** copies each target into the attachments with `save_media`. It keeps
an image, a video, or an SVG: text whose root element is `<svg>`, after an optional XML
declaration, comments and a doctype. `inline_media_type` serves a `.svg` inline as
`image/svg+xml`, for a Task document and an upload alike. An SVG can carry script, but both
attachment routes send the sandbox CSP in `_RAW_HEADERS`, so an SVG opened on its own runs no
script and loads nothing. In an `<img>`, the browser runs no script in any case.

## Storing a Task document

A document lives in the server's memory, and the media it names live in a worktree. A
**Task document** outlives both. The server stores every document a task agent shows, and
builds the world's document from the store.

```
agent                 normaliser              server                  store
  | <doc-file> or plan   |                       |                        |
  |--------------------->| upsert document ----->| home.store_document -->| version, or its status
  |                      |                       |<-- needs-body ---------|
  |                      |                       | read the file, digest->| same digest: no version
  |                      |                       |<-- needs-body ---------|
  |                      |                       | media into the bucket->| the next version
  |                      |                       |<-- stored version -----|
  |                      |                       | upsert the document    |
  |                      |                       | built from the store   |
  |          (server restart, or the agent ends) |                        |
  |                      |                       |<-- every row, at start-|
```

`_store_document` reads each document upsert of a task. It sends a `Presented` record to the
agent's **Task home**: the local store, or the parent's for a **Delegated agent**. The home calls
`task_documents.store_presented`, which applies this table:

| Upsert | Live event | Replayed event |
| --- | --- | --- |
| The task has no such document | Add version 1 | Add version 1 |
| `version` is past the stored latest | Add the next version | Write nothing |
| Any other upsert | Write the latest version's status | Write nothing |

The second row is a new presentation. The third is a verdict: an approve, a request for changes,
a denied plan, `superseded` or `stale`. `_settle_group` sends its upserts through the same step
as verdicts only, so a verdict from the UI writes the store's status and never adds a version. A
member whose `version` is past the stored latest is skipped: the user settled a placeholder for a
file that could not be read, not the file's text.

| Document | Body | Name |
| --- | --- | --- |
| A `<doc-file>` file | Read from the worktree file | The file's worktree-relative path |
| A plan | The document's markdown | `plan` |

`store_presented` asks for the body only when it must add a version. The first call carries no
body, and a draft file's call carries no digest either. When the answer is `needs-body`, the server
reads the file and sends the digest. When the digest and title match the latest version, no version
is added and no media is copied. That version's agent and group move, and the status is written.
Otherwise the server sends the body as well. So a restart replays every document without reading
every file, and a delegated replay sends no bodies to the parent.

A plan's text is in its event, so its first call carries the digest. See "A replay only repairs".

The document row stores the **Document role**, the document's kind. Each version stores its
review status, its agent and its **Review group**. A restart then rebuilds the whole document:
the approve can tell the agent, and the group still settles as one.

The body step has three parts:

1. `task_documents.prepare` reads the file and takes a digest of the text and of the bytes of each
   media file the text names. A recording made again under the same name changes the digest, so it
   is a new version.
2. `with_attached_media` copies each media file into the bucket with `attachments.save_media`,
   which accepts an image or a video up to 50 MB. The bucket filename carries a digest of the
   bytes, so an unchanged file is stored once and two files of one name do not collide.
3. It rewrites each ref to a `{{MAEL_TASK_DIR}}` token. A file that is refused becomes "could not
   be shown" prose, and the log holds the reason. A delegated agent's body goes to the parent
   through `without_media`, which makes every ref that prose.

`prepare` returns `None` only when the document's file cannot be read. Nothing is stored, and the
world's document keeps the "could not be read" prose the normaliser gave it.

The document's id is a digest of `(task_key, name)`. Every version is kept, and no code removes a
document. See `docs/adr/0001-task-documents.md`.

### A delegated agent's document on the parent

The parent holds the only record of a delegated agent's document. The remote host stores nothing.
It keeps its world's document for versions, review groups and a pending plan, and sends each
change to the parent through `store_document`.

While the presenting agent lives, the file in its worktree wins. The parent shows the remote
host's live copy and hides its stored row. Once the agent is gone, the parent shows its stored
row, and drops the host's copy from its merge. One rule decides both, in `_host_shows` and
`_live_documents`: is the last presenting agent a live agent of a host in `hosts:`?

The last presenting agent is the agent of the latest version that has one. A version added by
hand with `mael doc add` has no agent, so it does not show the document twice. The parent checks
again when its merged `agent` slice changes, in `_presenters_changed`.

The remote host sends a document to the parent at three moments:

| Moment | What the parent stores |
|---|---|
| Each presented version | The next version, as "Storing a Task document" says. |
| Each verdict | The status of the stored version. |
| The agent exits | Nothing, when the file matches the stored version. Otherwise a new `draft` version: the user never saw that text, so it takes no verdict. |

A host numbers a document from 1 until its first store. So a delegated agent's first presentation
of a document sends no `version`, and `store_presented` tells a new version by its digest. After
the store, `_show_presented` gives the host's document the parent's version and status.

A store that fails is never silent:

- A presented version that does not reach the parent: the agent gets a `document.not_stored`
  External event, and presents again. Its session goes on.
- A verdict that does not reach the store: the approve or the request-changes is refused,
  `unreachable` for a parent that does not answer. Nothing changes in the world, and the user can
  try again. This holds for a local store too. A delegated verdict on a document the parent holds
  no version of is refused the same way.
- The final store when the agent exits: logged, because no agent is left to tell.

A parent document call times out after 5 s, so a parent that hangs holds the agent's stream only
briefly.

### A replay only repairs

After a restart the server attaches to each agent again and the backlog replays, so the same tag
reaches the server a second time.
A file is read from the worktree as it stands at that moment, which is not what the agent showed
when the event first ran. So a replayed document is stored only when the task has no document of
that name.

A replay writes no status either. The backlog can end in an old denial of a plan whose later
version the user approved. Writing it would overwrite that approval.

A plan is the exception to "stored only when missing". Its text travels in the event, so the server
can tell a plan it missed from one it stored. A replayed plan whose text matches no stored version
is stored as the next version. This covers a plan the agent submitted while the server was down.

A replayed `review="true"` tag raises its review item again. When the store holds the document as
settled, the server clears that item, because no verdict can reach a settled document.

A plan approved in a terminal while the server is down reaches the store only on replay. Its
stored status then stays `awaiting-review`.

### The store is the authority

After each store step, the server upserts the world's document again, built by
`world_build.document_entity` from the stored row, its latest version and its links:

- **`version` and `status`.** The normaliser counts a new presentation as one past the world's
  version. A same-text present adds no version, so the server writes the stored number back. A
  replay takes the store's version and status.
- **`markdown`.** The body reads its media from `/api/attachments/…`, not from `/api/files/…`. The
  document then stays readable when the worktree closes while the server runs.
- **`archived` and `links`.** The task card reads them from the world. The add, link, unlink and
  archive routes upsert the document after they write.

The live `source` stays, because a task set's promote reads the file id it carries. A document
built at start has the `stored` source, which names it and no file.

This second upsert follows the normaliser's by one `await`, which can copy tens of megabytes. In
that interval a client holds the normaliser's version.

A SARIF document is not a world document. A document that fails to store is logged, and the
stream continues. The document is still in the world.

The UI refuses a verdict on any `plan` document. A plan with a wait is answered on the agent. A
stored plan has no wait, and its review is over.

`GET /api/attachments/{project}/{bucket}/{name}` returns a `web.FileResponse`, which answers a
range request with `206`, so a browser can seek a video. The **Attachments** section below says
which files it serves inline.

The 50 MB cap limits one file and not the total, and a superseded version's media stay in the
bucket, so video grows the **Attachments directory**.

## Keeping the world fresh

The server holds one `WorldState`. Every change to the world is an event applied through
`apply_event`, then turned into the change notices and transcript frames the clients hear.
Nothing mutates the world directly. The apply, the notices and the frames are one synchronous
step on the loop, so no client sees a half-applied batch or misses a frame between a socket's
snapshot and its first live one.

| Source | How | Interval |
|---|---|---|
| Tasks | Poll the task table's revision. On change, read every project's tasks and diff | 2 s |
| Worktrees and projects | Re-read `build_list_all_data`, one read in flight at a time, and only while a client is watching or an agent waits on PR news | 60 s |
| Agents | Reconcile the host's `list` against the world | 2 s |
| Landings | `refresh_landings`, under its own lock: refresh each tracked task's PR, then record each **Landing** step it reached, and move each task to `merged` or `published`. Each done tracked task is then read again, and the ones whose landing moved are pushed | 300 s (`LANDING_POLL_SECS`) while a desk task can still move, else 1 hour (`LANDING_IDLE_SECS`); whether or not a client watches |
| Comms | Read the `comms` rows written since the last read. A comm's `taskIds` are derived from the world's tasks | 2 s, on the task tick |
| Desk | Read once at start, pruned on every task refresh, joined by every live agent, and written through on change | — |
| Host | One entity, `agent-host`, saying whether the agent host answers. Set by every agent poll; published only when it changes | with the agent poll |
| Gate jobs | Pushed by the gate watch. See "The gate watch" | on each change |
| Merge requests | Pushed by the Build queue on each change. See "The Build queue" | on each change |

Blocking reads run on one worker thread. The SQLite index behind the Task tracker is bound to the
thread that opens it, so a pool of one keeps every read on the same connection.

Worktree operations run on a second, wider pool. They touch git, ports and the process table and
never the Task tracker, so they have no reason to queue behind a task read — and a fetch would stall
one for seconds.

The pool is handed to each operation's sequence rather than applied at the call site: an operation
is a coroutine that awaits its steps, and it is each blocking step that needs a thread. Its width
is for overlap, not for correctness — what must not run at once is named by each step's own scope
and held with a cross-process lock. See `docs/dev/worktree-steps.md`.

`diff_kind` turns two readings of one table into upserts and removes. An unchanged entity yields
nothing, so a poll that finds no change is silent.

### What the worktree poll costs

The worktree read asks GitHub for the pull request on each branch. GitHub charges GraphQL by the
number of nodes a query asks for, not by the number of calls, and the budget is 5000 points an
hour. The query asks for 20 pull requests per branch, so a wide project costs many times a narrow
one. Four rules keep that cost inside the budget, one spends a read where it is worth it, and a
last one reads the PR state the query cannot.

**The poll asks only about the branches on the desk.** `desk.active_branches` joins each desk
entry to its branch: a `task:` entry through the Task tracker, an `agent:` entry through its
worktree. `worktreeId` carries that join, and the agent poll relinks it; between a worktree
appearing and that relink the id is empty, so the agent's `cwd` answers instead.

A `task:` entry contributes two names: the branch the Task tracker records, and the branch its agent
is really on. A task that recorded none is given a generated name, so the Task tracker's answer is a
guess, while the node draws the worktree its agent runs in. Ask about the guess alone and a row
draws a branch nobody looked up, so its pull request never appears. The agent is reached through
`taskId`, because the world keys agents by their own id.

A branch off the desk is *not asked about*, which is not the same as *having no pull request*.
`PrStateCache` keeps the last pull request it saw, by project and then by branch, and answers
from it. A read changes only the branches it asked about: one with an answer takes it, and one
with none loses its entry. Read the two the same way and a live pull request would vanish from
its row the moment the poll stopped asking about its branch. The key holds the project because
branch names are not unique across projects — every project's `_main` sits on `main`.

**The PR read comes before the rows, and is bounded.** `ListAllWorktreeSource.read` lists each
project's branches, awaits `PrStateCache.refresh` for each project, then calls
`build_list_all_data` with the cache's snapshot. `build_list_all_data` reads only local state.
The PR read goes first so that `pushedCommits` sees the current PR. Each project's read has a
30 s timeout. A caller may first wait out a read in flight, so a hung `gh` delays the rows by one
or two timeouts. `run_cmd_async` kills the child when the await is cancelled, so a timed-out
`gh` does not outlive the read.

A read that fails, times out or stands off keeps the last known state and marks the branches it
asked about stale. Their rows then carry `prStale: true`. Stale is per branch, so a merge's
one-branch read does not vouch for branches an earlier failed read left old.

One read per project is in flight at a time. A caller that finds one covering its branches
awaits it. A caller that has just changed a pull request passes `after_write`: a read that began
before the write cannot hold its result, so the caller waits it out and reads again.

**The poll idles while nobody watches.** The UI never polls; it is told what changed. A read with
no client subscribed therefore buys nothing. A client that subscribes triggers the read at once,
so the first paint is current rather than up to a minute old. The PR watch is the exception: while
a live agent's task has a **Registered PR** that has not merged, the poll ticks with no client, so
the agent hears CI news without a browser open. See "External events".

Only a browser counts as a watcher. The web client dials `GET /api/events` directly rather than
through the dev server's `/api` proxy, which would otherwise hold a stream open with no page —
see [orchestrator-ui.md](orchestrator-ui.md).

**An arrival inside one interval of the last arrival read is served what that read found.** Every
subscriber that arrives to an empty hub is a first subscriber, so a stream that drops and returns
would read on each return: a second poll running at the reconnect rate rather than at
`WORKTREE_POLL_SECS`. Only a read an arrival triggered counts, so the first client still reads at
once — `start` reads before it serves anyone, and the poll reads for whoever is already watching.
The floor therefore bounds the cost of a flapping stream at one read per client turnover, not at
one per interval.

**A write reads straight away.** `POST /api/worktrees/refresh` is how a command says the world
moved. The rule: every maelstrom path that changes a PR's branch on GitHub, or merges it, re-reads
that branch with `after_write`. The pull request it changed is in no world until something looks
it up, and the next poll is up to `WORKTREE_POLL_SECS` away. With the PR watch, that re-read is
also what tells the agent. These paths follow the rule:

| Path | How it re-reads |
|---|---|
| `mael gh create-pr`, `mael git merge`, `mael close --trash` | `tell_pr_changed` posts `{project, branch}` |
| `mael sync`, `mael sync-all`, `mael tidy-branches` | `tell_pr_changed`, for each branch the command pushed |
| The server's sync operation | `refresh_prs` after the sync. A sync with no conflict pushes |
| The server's merge and trash | `ListAllWorktreeSource._merge` and `_trash_and_refresh` |
| The server's auto-merge | `ListAllWorktreeSource._auto_merge` |

A raw `git push` an agent runs is not covered; the poll picks it up.

**Each project costs one more git read.** The poll counts `main..origin/main` with
`git rev-list --count` for each project. A count above 0 is a **Project warning** on the project
row (`project_warnings` in `list_all.py`). Every maelstrom fetch moves local `main`, so a `main`
still behind means the move failed or nothing fetched through maelstrom. The reason text is in
the output of the command that fetched, and in `mael project check`, which the warning names.

On a post, the server first reads the named branch's pull request with `after_write`, then the
worktrees. `refresh_now` skips the freshness floor above: that floor guards against a flapping
stream, and a write is not a reconnect. The
stand-off below still holds, because it lives in `PrStateCache`, which every caller goes
through.

The read is scheduled, not awaited, so the route answers at once. It shells out per worktree
across every project and takes seconds; the caller is a command holding a terminal open, and the
UI hears the result on its own notice stream. A read already scheduled absorbs a second write
rather than replacing it, which would leave a task nothing can cancel at stop. A write that names
a branch is not absorbed. It replaces the scheduled task, reads its pull request, then awaits the
task it replaced. A stop that cancels it cancels the replaced task too.

A read already *in flight* is waited out rather than skipped. That read chose its branches, and
may have asked GitHub, before the event happened, so returning there would drop the news — in
exactly the case the event exists for, a poll tick landing while `create-pr` finishes.

**A refused read stands off for 10 minutes.** GitHub reports a spent budget with HTTP 200 and an
error in the body, so `parse_open_prs` reads the payload and raises `RateLimited`.
`PrStateCache` then holds one stand-off deadline. `refresh` checks it before anything else, so no
caller reaches GitHub during it: not the poll, not an arriving client, and not an event. The web
client retries a dropped notice stream every 30 seconds, and without the shared deadline each
retry would ask GitHub again.

The local rows cost no GitHub budget, so the worktree poll keeps reading them through a
stand-off. Only the PR state goes stale. The cooldown is fixed rather than read from the reset
header: `gh` does not pass that header back, and an exhausted hourly window has been seen
reporting a reset 84 seconds away.

**A refused check rollup falls back to Actions.** `statusCheckRollup` needs the `checks=read`
token permission, which GitHub no longer offers in the fine-grained PAT UI, so some repositories
refuse it and answer `null` — the same answer a repository with no CI gives. `rollup_refused`
tells the two apart from the per-field errors beside the data.

Where the rollup was refused, `get_open_prs` spends one REST call on
`GET /actions/runs?event=pull_request`, which the grantable `Actions` permission covers.
`parse_run_states` reduces the runs to one state per head commit, and `_pr_state` matches on the
pull request's own head: a run against an earlier push is no answer, or a replaced commit would
draw a green tick. One page per repository covers every branch — 100 runs reached 30 branches over
nine days on one repository here, and 50 over six days on another — and REST is metered apart from
the GraphQL budget. A repository that grants the rollup never pays for this.

Each workflow answers with its newest run on the commit. The page lists newest first, so the
first run of a workflow wins. A "Re-run jobs" adds an attempt to the same run, and the page lists
only its latest attempt. A second run of one workflow on one commit comes from a reopened or
relabelled pull request.

A run that reached no verdict answers for nothing. `skipped`, `neutral`, `action_required` and
`stale` are skipped rather than ranked, so a sibling run that did reach one still answers and a
commit whose every run ended that way stays absent. Calling those green would put a tick on a
commit nothing finished checking — the false green the head-commit match exists to prevent, by
another door.

A `cancelled` run reads `ci-failed`. A run that a later push superseded is on an older commit, so
the head-commit match never consults it. On a head commit, `cancelled` is a fast-fail gate that
cancelled the run when one job failed, or a manual stop: both need attention. A fast-fail
workflow's cancel is a red build even when another workflow on that commit passed.

The page is also a window in time, not a set of branches. So four cases read `checks-unreadable`:
a commit whose build has fallen off the end of the page, a commit nothing has run yet, a commit
whose runs all reached no verdict, and a repository that grants neither permission. All four are
the same honest answer — nothing looked these checks up — and `mael project check` names the last, which
is the one a user can fix.

### What a landing read costs

The landing sync runs on its own poll, with no watcher gate: a task reaches `published` with
no UI open, and Linear and comms read it. The poll ticks every 300 seconds
(`LANDING_POLL_SECS`). A tick syncs while a task on the desk can still move: a `built` task
with a PR or a merged Merge request, or a `merged` task whose project deploys to `live` and
that has no **Post-merge work**. The user waits for that task. With no such task, a tick syncs
only when the last successful sync is an hour old (`LANDING_IDLE_SECS`), so a task off the desk
still moves. The server also runs it once at
start, and at once when the PR cache sees a PR merge, so the move to `merged` does not wait for
the next tick. The sync is skipped while `PrStateCache` stands off, because it spends the same GraphQL
budget. A `RateLimited` from the sync's merge read stands the cache off. Any other failure is
logged.

The sync reads only the pull requests that can still move. A PR is settled when it was closed
unmerged, or when it is merged and `landed` in every environment the project's `deploy:` block
names. `landed` is final. For each
project with an unsettled PR, one tick costs:

| Read | Calls | When |
|---|---|---|
| Merge: `gh api graphql`, one alias per PR | 1 | Some PR is not merged |
| Deploy: `deployments?environment=<env>&ref=main`, then each deployment's newest status until one is `success` | 2 per environment, usually; at most 6 | Some merged PR or Merge request is not `landed` there |

One sync reads each environment once per project. The deploy check compares times, not SHAs:
see **Landing** in `CONTEXT.md`. For the token the deploy reads need, see `deploy:` in
`docs/reference/configuration.md`.

A `merge: local` task has no PR row. Its landing is one entry built from the Merge request's
merge time and the task's recorded steps. A landed deploy step is recorded once, at the landing
deploy's success time, so the steps hold all the state the next deploy check needs. A step
recorded before the newest merge belongs to an earlier merge, and does not count.

### The landing on a task

A wire task carries `landing`: `None` until the task is `built`, then `{status, envs}`.
`Landings.landing_of` builds it from the cached `pull_requests` row, and reads nothing from
GitHub. `status` is the highest step reached, through the same rule as `mael comms landings`.
`envs` names each deploy step the project deploys to, with its state. A task with no
Registered PR and no merged Merge request has empty `envs`, because it has nothing to land.

The sync moves each `built` task whose landing has reached `merged` to Status `merged`, and each
`built` or `merged` task whose landing has reached `live` to `published`, through
`move_with_actions`. A task with **Post-merge work** stops at `merged`. Each move reads the task
row again, and keeps a task that a user moved during the sync. The check reads the state, as the
step recording does, so a task that landed during a missed poll moves on the next one. A failed
move is logged, and the other tasks still sync.

A landing step that moves no Status writes no task row, so the task poll would never see it. So after each sync
`refresh_landings` reads every done tracked task again through `TaskSource.read_some`, and
pushes the ones whose entity moved. That covers an env state that changes with no new step, such
as `unknown` to `not_yet`. The read is the table and the cached PR rows; it asks GitHub nothing.

`landing_of` asks each project's config once per done task. The composition root caches that
read for one worktree poll, so a whole task read parses each `.maelstrom.yaml` once. The sync
shares the cache, so an edit to `deploy:` reaches it on the next landing sync.

### Comms

The server holds a `CommStore` over the canonical `comms` table, and polls it on the task tick
with `changed_since`. A comm written by `mael comms` in another process reaches the world on the
next tick, and a comm command reads it at once.

A comm's `taskIds` are not stored: each task names its comms in its own `comms` field. So
`_apply` checks every task event before it applies. When a task's `comms` change, the comms on
both sides — the old list and the new — are derived again from the world's tasks, and their
upserts join the same batch. A link change is therefore one task write that sends a task notice
and a comm notice together.

A link is `PATCH /api/tasks/{project}/{id}` with `comms`. The list replaces the task's own, and
each id must name a comm the world holds. `task.create` takes `comms` too, so a task made from
a comm is linked in the same write. Without `comms`, a new task inherits comms as **Comm** in docs/specs/tasks/CONTEXT.md describes.

A comm's `category` and `project` are plain fields of `comm.create` and `comm.update`. `project`
is `""` or a project the world holds. The **Default project** of a category is derived in the
client, in `selectors/comms.ts`, which mirrors `comms.default_project`.

#### Comm updates

A comm also carries `queued` and `updates`, and neither is a comm row. `queued` is the comm's
queue (see **Comm update**), and `comms.queue` derives it. `updates` are the comm's rows in
the canonical `comm_updates` table.

`_apply` cannot await a read, but it derives a comm again when a task link moves. So the server
keeps three things in memory beside the world's tasks: the comm rows, every task step, and every
comm update. The first comm read loads all three. After that the server keeps them current
itself, because it is the one writer of steps and updates:

| Write | What the server does |
| --- | --- |
| A landing sync records steps | Adds them, then publishes the comms of their tasks |
| A landing sync fails | Reads every step again, because it may have written some before it failed |
| **Draft updates** (`comm.draftUpdates`) | Adds the updates `comms.draft_updates` wrote, then publishes their comms |
| An edit or Mark sent (`comm.updateUpdate`) | Replaces the update, then publishes its comm |

So `queued` moves on the landing sync that records a step, not on a later comm poll.
`comm.updateUpdate` takes `content`, `sent: true`, or both. With both, one call saves the
content and marks the update sent. A sent update refuses either field with `invalid`.

### Agents

On start the server first reads the `agents` table and puts each ended agent of a task in the
world as `exited`. The host lists live agents only, so without this a task whose agent ended
before the restart has no Session link and no Resume. A record links to its task by its session,
as a live row does. A record with no task stays out, except the newest ended **Foreman**: no task
holds its session, and `foreman.start` resumes it. The restored agents are not in the router's
live set, so `list` does not report them. When the host lists one live again, it is revived.

Then the server lists the host's agents and attaches to every one. A new id in a later `list`
is adopted and attached. An id that is gone has exited: the host drops a stopped agent, so
`exited(0)` is the state it left in. A row reporting `exited(N)` that the stream never showed is
applied as-is.

One agent is followed once. A launch adopts the agent it started, and the poll adopts every
row the host lists, so both reach one new agent when a poll lands in the gap the launch leaves
between starting the agent and adopting it. A second watch replays the same backlog into the
same transcript under fresh ids, so every item draws twice. An attach returns early for an
agent a watch already holds. A revive drops its watch first, so it still re-attaches.

**A session that moves.** A `/clear` moves a Claude agent to a new session id, and a plan
approval sends one. The agent daemon's row then reports the new id. Three steps follow, all in
one agent poll:

1. `DaemonRouter` moves the Agent record's `task_session_id` to the new id, and keeps the id it
   left in `earlier_sessions`. The row carries both.
2. `link_agent` finds no task that stores the new id, so it finds the task through an earlier
   session, and sets `session_due`. The agent keeps its task.
3. `_follow_session` appends the new id to the task with `add_session`, and reads the tasks
   again. The link is then direct.

The rule holds at each poll, not only at the clear. A server that was down at the clear appends
at its first poll. The append changes nothing when the task holds the id already. A **Delegated
agent**'s task is on its **Parent server**, so the server sends the append to the **Task home**:
once for each session, and again after a failure. A free agent has no task, and only its record
follows. The chain of ids is in [agent-daemon.md](agent-daemon.md), "Session identity".

The host being away is not an exit. `DaemonRouter` passes the agent daemon's error through beside
its stored rows, each in its last seen state. A Codex failure is not the agent daemon's, and it
raises no banner. A `list` the host does not answer changes no agent: the
second consecutive failed poll upserts the `agent-host` entity as unreachable, with when, and the
first successful poll after upserts it reachable again. One failed poll raises nothing, because a
daemon restart costs exactly one dropped connection. So a restart shows in the UI as a banner for
a few seconds and then the same agent ids, revived, with every client's cursors intact — never as
a canvas full of exits. The daemon's shutdown ends each attach stream with no exit marker, so the
stream reads as lost, not as an exit. `GET /api/host` serves the entity; a `host` change notice names it.

The entity also carries two usage readings. `usage` comes from the Claude daemon's `list` reply.
`codexUsage` comes from the Codex adapter's, which the router passes on as `codex_usage`. The
two accounts bill apart, so neither reading stands in for the other. A poll without a reading
keeps the last one, because a reading arrives only while an agent takes a turn. See
[codex-app-server-events.md](codex-app-server-events.md#agent-state-and-usage).

**The server never starts the daemon.** It polls, and reports what it finds. A server that
started one served its own worktree's code to every session on the machine: it noticed the
production daemon was gone before anything else did, and `mael-agent-daemon serve` under `uv run`
resolved to that worktree's `.venv`. The banner is the whole response now. The OS supervisor
restarts the production daemon, and `mael self restart agent-daemon` restarts it by hand.

Each agent row carries the child's `pid` while it is alive, so a client can name the process an
agent is and `mael-agent-daemon list` can be read against the canvas.

An exited id that comes back live is the same agent again, not a new one: a resume keeps the
agent id. The server clears the exit code, clears the attention item the exit raised, and attaches
a second time. The re-attached backlog is relayed with the ids it already had, so a client that
holds those items applies nothing new.

A stop the host refuses with `no such agent` still ends the record, and the router answers ok: the
agent is gone, which is what the stop asked for. The record stays revivable, because a daemon at
another root may still hold the agent. A resume the host accepts puts the agent back in the
router's live set, and the server refreshes the world at once, so the card goes live on the reply.
A resume the host refuses as `is running` succeeds when the host's `list` names the agent live:
the router takes it back in.

What an agent waits on is not stored. Both the host and the server derive it by running the same
function over the same events: a `control_request` opens the wait, and a `control_response`, a
`control_cancel_request` or a `result` ends it. The host reads those events with no stream in
between, so the host's state is never behind the server's. Where the host disagrees with the
world, the server takes the host's answer. A `list` reply is the exception: it is a copy of that
state, and the stream can move past it while it is in transit. The reconciliation of waits below
allows for that.

Every attach opens with the host's `mael_agent_detail` frame. The frame always carries
`request_id`, empty when the agent waits on nothing, so the frame reports the whole of what the
host derived, not only the waits it can raise. The server reads it that way:

| The frame says | The world holds | The server does |
|---|---|---|
| a request | no wait | raises the wait, so a request older than the replay window is still answerable |
| a request | the same request | nothing — the backlog replayed it, and a second item would duplicate the decision |
| no request | a wait | ends the wait, and marks its transcript item stale |

Adoption waits for the host's replayed backlog to end. The server keeps a cursor per agent — the
`mael_seq` of the last event it read, and the `epoch` the host's backlog marker named — and it
outlives the watch. A re-attach after a dropped stream sends both, so the host replays only what
the server missed and no item lands twice. A revive forgets the cursor: the resumed agent is a
new life, and the host would not honour it anyway.

A `mael_truncated` marker before any item publishes `transcript.truncated`: the transcript's
start is not the agent's. Mid-stream the marker appends a `gap` item saying how many events are
gone.

Every reconciliation of a live agent compares the wait the world holds against the host's row.
A row still reporting `awaiting-` holds its wait, so only a row that has moved on ends one. A
wait the row no longer shows is over, and the server ends it as the child ends one it withdraws.
The check needs no marker, because it never asks how the events went missing. A gap ate them,
the cursor is past them, or a daemon restart took them. The row settles it either way.

The row judges only the waits the world held when the server sent `list`. The host reduces an
event before it relays it, so those waits are in the state the row was built from. A wait that the
stream raises while the reply is in transit is newer than the row. The row says `processing` for
it, and closing it would hide the prompt until the turn ends. The next poll judges that wait.

The server normalises the host's stream into transcript events and keeps one `TranscriptLog`
per agent: the items as they stand, a seq per frame, and a ring of the last 2000 frames. The
log outlives the agent's exit, because a resume keeps the agent id. "Transcript streams" below
says how a client reads it.

A subagent is an agent of its own in the world. The host lists one under a dotted id with
`parent` naming the agent it runs inside and `description` naming what it was asked to do; a
top-level agent carries `parent: ""`. The row carries the parent's session and cwd, so the links
resolve to the parent's task and worktree. A subagent joins no desk entry, and the canvas draws
none: the parent's session tab is the way to it.

A subagent is not attached at adoption. `ensure_attached` attaches it when a transcript route is
read, and waits for the backlog, so the snapshot holds it. When the last transcript socket on a
subagent closes, the watch is dropped 5 seconds later. The cursor outlives the watch, so the next
attach asks the host for what was missed, and what the host's ring dropped meanwhile lands as a
`gap` item, as for a parent. A subagent that exits raises no attention: the parent gets the
notification and reports it. A subagent whose row comes back live is revived without an attach.

On a subagent's stream the normaliser changes nothing about the agent but `lastMessage` and
`lastMessageAt`, ignores a `control_request`, and writes no document. On a parent's stream it
drops any event carrying a `parent_tool_use_id`, so a host that had not split the streams would
still yield a parent-only transcript.

Every item carries a `ts`: when its source event happened, taken from the `mael_ts` the daemon
stamped. A conversation turn therefore keeps Claude's own time, and a `system` or `result` item
keeps the daemon's, because those frames carry no clock of their own. This is what lets a
reattach replay an hour of backlog without every item reading as "just now". An item with no
source event — a gap, an exit, the detail frame — is stamped with the server's clock, because it
really is happening then.

### Links

| Field | From |
|---|---|
| `worktreeId` | The worktree whose path is the agent's `cwd`. The project follows from it |
| `taskId` | The task that stores the session the agent reports. A **Delegated agent**'s comes from its record, because its task is on its **Parent server** |

A launch pins one of the task's stored session ids on the agent, so the task lookup is exact. A
Codex agent reports its thread id, which the task stores after the start. An agent started
outside the server links to a task only if it was started with one of those ids.
Links are re-resolved on every reconciliation, so a task or worktree that arrives after the agent
still finds it.

## Launch

`agent.launch` runs as a `launch` **Operation** of three steps. It reuses the model steps `mael
task run` takes, from `task_launch.py`: the same session id, environment, permission mode, branch
and prompt, and the same two refusals — a live session already holds the task, or the worktree's
rebase failed. The server adds a third: a live top-level agent in the world holds one of the task's
session ids. The process table holds no Codex thread, so the live-session sweep alone cannot see one.

| Step | What it does |
|---|---|
| `open_worktree` | `TaskSource.claim_launch`: load the task, store a Claude session id when it has none, plan and check the task, and move it in-progress. It returns a `LaunchClaim`, which becomes the start spec. Then `WorktreeOpener.open` opens the worktree. The operation learns its `worktreeId` here. |
| `write_env` | `WorktreeOpener.write_env`: rebuild the worktree's `.env`, as `mael task run` does. A created worktree's `.env` is fresh, so the step says `.env unchanged.` |
| `start_agent` | `_start_payload` builds the `start` from the spec; the host starts the agent. The task joins the desk, the agent is adopted, and the operation learns its `agentId`. `TaskSource.started` stores a Codex agent's thread id on the task. |

The three steps are `_agent_start_steps`, the one agent start: a free agent and a delegated agent
run them too, from their own start spec. The claim comes before the open, so a failed open rolls
the task back.

A refusal of either check, or a host refusal of the `start`, ends the operation `refused`. Any
other error ends it `failed`. Either way, once the task has moved, the task goes back to the
status it had. The task's desk id is the operation's busy key, so a second launch of a task in
flight is refused with the running one's id. Nothing in the launch runs on the loop: the
live-session sweep is awaited, and the worktree opens on the worktree pool.

The server opens one worktree per project at a time, for a launch and a free agent alike.
`create_worktree` picks a NATO name and adds the worktree with no scope held, so two opens in one
project could pick the same name.

A task that has already run owns its session id, and claiming that id again is refused. So the
launch asks `has_claude_transcript` whether the worktree holds a transcript for it, and sets
`resume` on the `start` when it does. That is the same switch `mael task run` makes.

A Codex launch sends the task's current Codex thread id as `session`, and sets `resume` when
there is one. The router resumes that thread, and the thread keeps its record's start time. A
never-run task has no thread, so the router starts a fresh one. When Codex cannot resume the
thread, the router starts a fresh thread, and `started` appends its id to the task.

### A launch on a remote host

The launch route takes a `host` that names a **Remote host** from `hosts:`. Then the launch is one
step, `start_on_host`: it claims the task here, and the remote host runs the agent start as its own
operation. See [remote-hosts.md](remote-hosts.md#delegation).

A newly adopted live agent joins the desk: `task:` when the agent has a task, `agent:` when it
does not. The canvas draws running work whether or not the desk names it, so the entry is not
what makes an agent visible — it is what keeps it visible after the agent stops, until the user
takes it **Off desk**. The join runs once, at adoption, so a later poll cannot re-add an entry the
user has taken off the desk. The **Foreman** never joins: the Foreman tab shows it, and the
canvas skips it.

An `agent:` entry is never pruned during a run: an agent stays in the world once seen, so the
entry always has an entity to draw. A restart is the exception. The world's agents are rebuilt
from the host, so `_load_desk` drops a stored `agent:` entry naming an agent the host no longer
lists — it would draw nothing, and the user could never take it off the desk. That is why the desk loads
after the first agent read.

## Creating work

Six commands write new work. Four of them can launch, and a launch ends with the launch steps
above (`open_worktree`, `write_env`, `start_agent`).

**Every task the server writes joins the desk**, in the same step as the write. So a chain an
agent creates with `mael task add`, `promote` or `load-many` is on the canvas at once, and the
user takes a task off with **Off desk**.

- **`task.infer`** names a task from its prose, through `infer_task_names` in
  `task_metadata_generator.py`. It makes one HTTP call to OpenAI's `gpt-6-luna` and falls back to
  a deterministic name. With no `OPENAI_API_KEY` it makes no call and returns the slug. The call
  blocks for up to 30 seconds — two 15-second attempts — so it runs on the executor and the UI
  shows a wait.
  `mode` comes from the inferred command through `task.mode_for_command`. Inference writes
  nothing. It is the UI's Suggest, and it is not an operation.
- **`task.create`** writes the task before it answers, so the reply carries the `taskId` and the
  desk entry exists at once. An empty title is written as the prose's first line, cut to 60
  characters. An empty branch is written as `task/<id>`, with `generate_branch=False`, so no model
  call runs before the reply. A child takes its sibling's or its parent's branch instead, and then
  there is no branch to name. When a name is empty or `launch` is set, a `create` operation runs
  on:

  | Step | When | What it does |
  |---|---|---|
  | `name_task` | a title or branch was empty | `task.infer` over the prose; writes only the fields the user left empty |
  | the launch steps | `launch` | as **Launch** |

  With every name typed and no launch there is no operation, and the reply is `200 {taskId}`.

  The body carries what `mael task add` sends, too. `parent` is a notebook id, as the task row
  holds it. Every other task reference is a wire id, which the source unqualifies:

  | Key | Effect |
  |---|---|
  | `follows` | The tasks the new task follows. Each must be in the world. |
  | `followEnds` | Each `*` or id resolves to chain leaves, as `--follow-end` does, then joins `follows`. `*` resolves against the new task's `parent`. |
  | `from` | Duplicates that task through `task.duplicate`. The fields sent override its recipe, and no title is needed. |
  | `status` | `template`, or left out for `todo`. |
  | `preAction`, `postAction`, `schedule`, `trigger` | Written as given. A `trigger` must parse. |
- **`task.promote`** creates one task per draft, as one chain, through `promote_chain` — see
  "Approving a task set". The body is `{project, drafts: [{name, text}], parent, overrides,
  follows?, followEnds?, after?}`. `parent` is the default parent, the caller's
  `$MAEL_TASK_PARENT`. `overrides` holds the recipe flags, and `''` clears a draft's value. With
  no follow key the set splices in after `after`. A draft that will not parse refuses the whole
  set and names the draft.
- **`task.loadMany`** creates every block of a marked plan file, through `parse_task_blocks` and
  `task.load_many`. The body is `{project, text, defaultParent, source, launch}`. `source` is the sending session's task: each new task inherits its comms. The reply lists each task
  as `{taskId, title}`, and the parser's `warnings`. With `launch`, each new task that waits on
  nothing starts as its own `launch` operation, and its row carries the `operationId`. A launch
  the validator refuses becomes a warning: the tasks exist either way.
- **`linear.plan`** plans a Linear issue: the equivalent of `mael linear plan`. It runs as a
  `plan` operation:

  | Step | What it does |
  |---|---|
  | `read_issue` | `linear_source.plan_fields` fetches the issue and returns the fields the CLI would write, through `integrations.linear.build_plan_task`. A missing key or an unreachable API ends the operation `refused`. |
  | `name_task` | `task.infer` over the brief names the branch, so the server spends one model call instead of two. |
  | `write_task` | writes and files the task. The operation learns its `taskId`, and keeps it on the stored command, so a retry does not write the task twice. |
  | the launch steps | with `launch`, as **Launch** |

  `parent` and `post_action` bind the task to its issue and are not in `validate.EDITABLE`, so
  they reach the Task tracker through `create`'s `extra` argument — the server's own to set, never a
  client's. The optional `command` and `mode` override the planning level, as the CLI's
  `--command` and `--mode` flags do. The `linear.plan` check refuses a null or an unknown mode, as
  `task.create`'s does. Without them, the task gets the High level that `build_plan_task` writes.
- **`agent.start`** starts an agent tied to no task, as a `start` operation: `name_branch` when
  the branch is empty, then `open_worktree`, `write_env` and `start_agent`.
  `WorktreeOpener.open` opens the branch's worktree, as a launch does, so a branch with no
  worktree gets one provisioned. The `start` payload carries no `session` and no `env`: the host
  mints its own session id, and nothing exports `MAEL_TASK_*`. Those two absences are the whole
  definition of a free agent. The operation learns its `agentId` at `start_agent`.

  A parent's delegated launch posts the same command with the task's start spec: `session`,
  `env`, `taskId` and `parentUrl`. Then the start checks the session as a launch does, and the
  agent's env gets `MAEL_PARENT_URL`. See [remote-hosts.md](remote-hosts.md#delegation).

  `investigate: true` starts an investigation. The payload names `investigation_prompt_file()`
  in place of `agent_prompt_file()`: one file that holds the markers and the no-code rules,
  because the daemon takes one file. `validate.py` refuses `investigate` with `mode: "plan"`.
  When a shared prompt file is missing, the server refuses the start before the operation
  begins: without its rules an investigation is an ordinary free agent.
- **`foreman.start`** starts the **Foreman**, and takes no fields. The server knows the foreman
  by its cwd, `foreman_dir()`: the agent entity's `foreman` flag is set when a top-level row's
  cwd is that directory. The command has three outcomes:

  | The world holds | The reply |
  | --- | --- |
  | a live foreman | `{agentId}`, and nothing starts |
  | an exited foreman, and no live one | an `agent.resume` operation of it, so its conversation goes on |
  | no foreman | a `start` operation of one step, `start_agent` |

  The new start opens no worktree and writes no `.env`: the directory is in no project. The
  payload is in `auto` mode, names `foreman_prompt_file()` in place of `agent_prompt_file()`,
  and gives a first turn, so the pane opens on a reply. When a shared prompt file is missing,
  the command is refused before the daemon is asked, as an investigation is. The resume finds
  a stopped foreman in the world, not through the daemon's `list` with `scope: "stopped"`: the
  router counts each row a `list` returns as live.

Not built: the opencode harness.

## Closing a worktree

`worktree.close` runs the whole close `mael close` runs, from `close_worktree_fully` in
`worktree_close.py`:

- stop the environment;
- stop the daemon agents;
- stop the live sessions;
- rescue new `.env` vars back to the parent;
- close the worktree;
- close the cmux workspace.

`worktree.py` does the git half — sync, verify, detach, free the ports. The sequence sits above
both adapters, as `task_launch.py` does for a launch, because `env.py` already imports
`worktree.py`.

An ordinary close never forces. A worktree with unmerged commits or a dirty tree is refused, and
the operation ends **Refused** with the model's own message, so the UI reads what the command
would have printed.

Forcing is its own command, which the UI calls **Shelve**. It writes a `wip: uncommitted changes`
commit and keeps the branch, so nothing is lost. It is a decision, not a retry, so the UI asks
before it sends. `_main` is refused by `validate.py` for every teardown, before any git call runs.

A forced close that went over unmerged work also writes a task to reopen the branch.
`add_reopen_task` in `worktree_close.py` writes it, and `mael close --force` calls the same
function. A worktree that was already detached gets no task, because it has no branch to reopen.
The operation reads the tasks again at its end, so the new task reaches the UI. A task write
that fails is logged and does not fail the close: the worktree is closed by then.

Trash is also its own command, and the UI asks before it sends.

Six commands share that shape: close, force close, trash, remove, sync and env. Each is one optional
callable on `WorktreeSource`, so a source built without one serves the world read-only for that
operation rather than half-doing it. Each is a step sequence — close and remove in
`worktree_close.py`, trash in `worktree_trash.py`, sync and env in `worktree_ops.py` — so each takes the worktree scope and
cannot reach a checkout another operation is rewriting. `sync` takes a mode, `plain` or `squash`,
because it is one operation with two settings, not two operations. A conflict is not a refusal:
the rebase stays in progress, the operation ends done, and `_sync_outcome` tells the worktree's
agent `sync.failed`, or starts a free agent. A refused push blocks the operation. `env`
takes an action, and `restart` is `stop` then `start` rather than a third code path. `env` also
takes an optional `service`, which names one service to start, stop or restart alone. The
validator refuses a `service` that is not in the worktree's `env.services`. An optional
`install`, `true` or `false`, forces the install step on or off; without it, the start decides.

`serve` builds one `SecretVault` and gives it to the app and to `build_orchestrator`, so an
unlock reaches each env start. The env start, and a launch's `.env` refresh, take its `resolve`
as the resolver of each **Declared secret**. A restart checks the secrets before its stop step,
so a missing secret leaves the environment up. A Service the server starts does not inherit the
server's `MAEL_NOTEBOOK_ROOT`, `MAEL_AGENT_ROOT` or `MAEL_PRODUCTION`.

Each blocks for tens of seconds, so each runs as an **Operation** (see "Operations" below), and its
blocking steps run on the worktree pool. The refresh runs at the end of the operation, whichever
way it ends: a close that fails partway has still stopped agents and freed ports.

`worktree.mergePr` is a seventh optional callable, `WorktreeSource.merge`. It is not a step
sequence and takes no worktree scope, because it does not touch the checkout.

- `validate.py` refuses a pull request whose **PR state** is not `ready`, a draft, and a
  worktree whose **PR match** is `differ`.
- The source takes the number and the head commit from its PR cache, not from the command. It
  checks the state again there, because a read can land after the validation. It also reads the
  local `HEAD` again and refuses when it is not the PR head, or cannot be read: a local commit
  can land after the last read.
- It runs `gh pr merge <n> --rebase --match-head-commit <oid>`. The world can be 60 s old, so
  GitHub refuses a head that moved.
- The `list-all` row carries the head commit as `pr_head_oid`, because the cache refills from
  those rows. It also carries the local `HEAD` as `head_oid`. `world_build.py` compares the two
  into `prMatch`, and does not copy either sha to the wire.
- `worktree.autoMerge` is an eighth optional callable, `WorktreeSource.auto_merge`, with the
  same shape. Its body is `{on}`. `validate.py` needs a PR that is not a draft, in a repository
  that allows **Auto-merge**. To turn it on, the **PR state** must be one that waits, and the
  **PR match** must not be `differ`. Turning it off has no state rule. It runs
  `gh pr merge <n> --auto --rebase --match-head-commit <oid>`, or `--disable-auto`.
- Auto-merge is a plain command, not an operation (see "Operations"). After the call, the
  server re-reads the worktrees with the branch named, so the re-read waits out a read in flight
  (see "A write reads straight away"). It then answers `{on}` from the new row. A refused call
  re-reads too, and answers `400` with GitHub's words. A retry of an auto-merge operation stored
  before this rule is refused.
- The PR read asks `autoMergeRequest` on each PR and `autoMergeAllowed` on the repository. The
  wire carries them as `prAutoMerge` and `prAutoMergeAllowed`.
- A sync re-reads with the synced branch added to the active branches, so GitHub is asked for
  its new head even when the branch is not on the desk. That re-read waits out a read already in
  flight, because the read in flight chose its branches without the synced one.
- The orchestrator token, when set, reaches the call as `GH_TOKEN`. The sync, close, trash and
  open ports pass it too, to each `gh` and `git push`. It is read from `config.yaml` only — see
  [configuration.md](../reference/configuration.md#api-keys).
- A refused merge logs a WARNING with the `gh` message. A refused sync push blocks the sync. A
  refused push when the UI opens a worktree logs a WARNING, and the launch goes ahead.
- The merge runs as an operation of one step, `merge_pr`, so the console reads it as it reads
  the others. It re-reads the worktrees with the branch named, whichever way the merge ends, for
  the same reason as auto-merge.

`worktree.createTerminal` runs the `ensure_terminal` port. It makes the worktree's workspace
when it is missing, and returns the `cmux://` link to its terminal. The server focuses nothing;
see [cmux.md](cmux.md#terminal-links).
It writes the link into that one row and does not re-read: a re-read asks GitHub and takes
seconds, and the UI follows the link only after the reply. When cmux is not running, or cannot
make the terminal, the command is refused `invalid`. A closed worktree is refused too.

Each worktree read also runs the `terminal_urls` port for every open worktree, and puts each link
in `Worktree.shellUrl`. A worktree with no terminal has `''`. A pane closed since the last read
leaves a dead link until the next read; cmux ignores it.

## Operations

Close, Shelve, Trash, Delete, Sync, Merge and Environment run as **Operations**
(`mael_orchestrator/operations.py`), and so do **Dismiss**, Terminate, Resume and the launch
kinds — see "Launch" and "Creating work". The route validates the command, starts the work as an
asyncio task, and answers `202` with `{operationId}` at once. Progress reaches the client as
`operation` change notices. The UI never waits on the HTTP call.

An operation is for work the user watches run. A toggle of state the user is looking at, such as
**Auto-merge**, is a plain command: the reply waits until the world holds the new state, so the
control shows the result when it stops spinning.

```mermaid
sequenceDiagram
    participant UI
    participant Route
    participant Runner as OperationRunner
    participant Source as WorktreeSource
    UI->>Route: POST /api/worktrees/alpha/close
    Route->>Runner: begin(command, plan)
    Runner-->>UI: 202 {operationId: op7}
    Runner->>Source: close(..., hook)
    Source-->>Runner: planned, started, ended per step
    Runner-->>UI: change {kind: operation, ids: [op7]}
    Runner->>Runner: refresh the world, then end op7
    Runner-->>UI: change {kind: operation, ids: [op7]}
```

**The steps are the sequence's own.** The server builds a `StepHook` per operation and passes it
to the source call, which passes it to `run_sequence`. Each `planned`, `started` and `ended` call
is an upsert of the operation entity. See `docs/dev/worktree-steps.md`, "The step hook". A merge
is not a sequence, so the server runs it as one step, `merge_pr`.

**How it ends.** A `CloseBlocked` from the source ends the operation `refused`, with the model's
words. Any other exception ends it `failed`, with words such as `Could not close the worktree:
<error>`. Otherwise it ends `done`. The world is refreshed before the end is published, so a
client that sees the end reads a world that holds the change.

**Busy keys.** An `OperationPlan` holds `keys`: `worktree:<id>`, `task:<id>`, `agent:<id>`, and a
few of their own, such as `linear:<project>/<issue>`. The task and agent keys are their desk ids.
A second operation that wants a key a running one holds is refused `invalid`. The error carries
`operationId`, the id of the running one. A Dismiss holds its desk id and its worktree, so a
Dismiss and a plain close of one worktree cannot run at once.

**What it acts on.** The entity carries `project`, `worktreeId`, `taskId` and `agentId`. A launch
knows no worktree, and a free agent's start no agent, until a step opens or starts it. The step
names it through `OperationHook.target`, which sets the field on the entity.

**Composed steps.** A Dismiss of a worktree chain runs the worktree's own sequence, then its own
`off_desk` step. The plan names `off_desk` at the start. `ChainHook` wraps the operation's hook:
when the inner sequence names its steps, they go in front of `off_desk`. The server's own steps —
`stop_agent`, `off_desk`, `open_worktree` and the rest — are async `worktree_steps.Step`s that
close over the `Orchestrator`, and one `run_sequence` runs them.

| Dismiss chain | Steps |
|---|---|
| `terminate` | `stop_agent`, `off_desk` |
| `close`, `shelve`, `trash`, `delete` | the worktree command's own steps, then `off_desk` |

A worktree chain sends no stop of its own: the teardown stops every agent in the worktree. A
refusal of the worktree end — a close on a dirty tree or unmerged commits, a trash on an existing
`trash/<branch>` — ends the operation before `off_desk`, so the node stays
on the desk. `off_desk` says `Not on the desk.` when the unit has no entry: a live node draws
without one.

A dismiss of a worktree that a **Remote host** owns runs `end_on_host`, then `off_desk`. See
[remote-hosts.md](remote-hosts.md#dispatch).

**The record.** `OperationRecord` holds the entity, its log lines by step, and the command. The
`operations` table in the state database keeps the newest 500, by id: `op<n>`, or
`<host_name>:op<n>` on a server with an **Id prefix**. Each change is saved in the order it was
made. The entity is in the world, so `GET /api/operations` reads
memory. The log is a separate read, so a long sync does not swell the world.

**A restart.** At start, the server marks every row still `running` as `failed`, with the words
`Server stopped during the operation`. The step that ran is `failed` too. `stop` cancels what
runs and leaves its rows `running`, so the next start finds them.

**Retry.** `POST /api/operations/{id}/retry` takes a `refused` or `failed` operation and runs its
stored command again under the same id. Each step that is `done` is skipped, so the run starts
from the first step that did not finish. Running the whole chain again would stop an agent that
the user resumed meanwhile. A step that holds what it learned in memory runs again though it is
done (`OperationPlan.replay`): the launch steps, and a Linear plan's `read_issue` and
`name_task`. The command is validated against the world as it is now, as a new
command would be.

**Merged operations.** A parent server merges each remote host's operations into its world, as
it merges the host's agents. `GET /api/operations` sorts by `startedAt`, newest first, because
the numbers of two servers do not compare. The number breaks a tie. See
[remote-hosts.md](remote-hosts.md#merge).

**Seen.** An operation that ended badly has `seen: false` until `POST /api/operations/{id}/seen`.
A `done` operation is seen when it ends. See `CONTEXT.md`, "Unseen".

## Task ids on the wire

A notebook id such as `2026-06-11.1` is unique inside its project and repeats across projects.
The wire therefore qualifies it: a task's `id` is `<project>/<notebook id>`, built by `task_key`
and split back by `split_task_key`. The bare id travels beside it as `notebookId`, because the
launch and the agent link both need the Task tracker's own id.

The Task tracker stores a `follows` entry bare when the followed task is in the task's own project,
and as a **Qualified id** when it is in another project. `is_safe_id` forbids `/` in an id, so the
two forms cannot collide. `split_follow_ref` and `follow_ref` convert between the two. `world_build`
qualifies every entry on the way out, so the wire `follows` holds only qualified ids. A task's
`parent` is left bare: nothing in the UI resolves a parent, and a parent is often virtual, naming
no real task.

A desk id names what its entry stands for — see `CONTEXT.md`, "Desk". `desk_id_for_task`,
`desk_id_for_agent` and `split_desk_id` build and split one, mirrored in
`orchestrator-ui/src/protocol/deskId.ts`. The task half carries the wire id, so two projects may
each keep their own `2026-06-11.1`. A desk written before ids carried a kind held bare task ids; the
desk ladder's import rung rewrites those to `task:` ids as it reads `desk.json`.

## Reading the world

The world is served over REST, from memory, once the first source reads have finished. Every
route is under `/api` and answers JSON, compressed when large (see "Compression"). A task id is
two path segments, because the wire id is `<project>/<notebookId>`.

The two task reads, and a task status move, first re-read the tasks when the Task tracker moved. Some
`mael task` commands still write the Task tracker directly, and the next command must see that write
without waiting for the poll.

| Route | Returns |
|---|---|
| `GET /api/projects` | `{projects: [Project]}` |
| `GET /api/projects/{id}/docs` | `ProjectDocs`: `{sections: [{label, layout, docs: [{path, title}]}]}`, the **Doc sections** of the project's `_main` at HEAD. Read from git on each request. A config that does not load gives no sections. A project the world lacks, or one with no `_main` folder, is `unknown_id` |
| `GET /api/projects/{id}/docs/file?path=` | `{path, text, truncated}`: one file of `_main` at HEAD, whole. `text` is `null` for a binary file, and when `truncated`. A path HEAD lacks is `unknown_id`; a path out of the repo is `invalid` |
| `GET /api/projects/{id}/docs/raw?path=` | One file of `_main` at HEAD, as its bytes, with the sandbox headers of `/api/worktrees/{id}/raw`: an image a doc draws |
| `GET /api/linear/issues?project=` | `{issues: [{id, title, status}]}` — the project's current Linear cycle. Refused unless the project sets `linear.team_id` |
| `GET /api/worktrees?max_age=` | `{projects: [Project], worktrees: [Worktree]}`. With `max_age` (seconds), the route first reads every branch on disk, unless such a read finished within `max_age`. A poll's desk-only read does not count. `mael list` uses it. A `max_age` that is not a finite, non-negative number is `invalid`. `prStale` is true when the PR fields are the last known state. `appUrl` and `appRunning` are the first web port and a port probe on it. A worktree's `env` is `{state, services}`: its env state, and its per-worktree services as `{name, optional, running, url}` — declared ones in config order, or for a Procfile project its tracked services and a synthetic `app`. `running` reads the tracked pid, not a port probe |
| `GET /api/worktrees/{id}/changes` | `WorktreeChanges`: `{dirtyFiles: [{path, status}], commits: [BranchCommit]}`. Read from git on each request. See "A worktree's changes" |
| `GET /api/worktrees/{id}/diff?rev=` | `{rev, groups: [FileGroup], files: [FileDiff]}`: the diff one rev names, as files, hunks and numbered lines, each hunk with its new-side `range`, with the files sorted into **Diff groups**. A file is `navigable` when a **Language server** reads it |
| `GET /api/worktrees/{id}/tree?rev=` | `FileList`: `{rev, paths}`, every file path on the rev's new side, sorted. The working tree lists untracked files and drops ignored ones |
| `GET /api/worktrees/{id}/excerpt?rev=&path=&start=&end=` | `FileExcerpt`: `{rev, path, navigable, total, truncated, span}`, lines of one file on the rev's new side, every line `context`. No range is the whole file. The range is clipped to the file and to 5000 lines. A path the rev lacks is `unknown_id`; a range that is not a number is `invalid` |
| `GET /api/worktrees/{id}/definition?rev=&path=&line=&character=` | `Definition`: `{rev, targets, references, moreReferences?, reason}`, where the name at 1-based `line` and UTF-16 `character` of `path` is defined. Each target is a `CodeTarget` `{path, range, inRev, anchor?, symbol?}`: `range` is its **Fragment**, else a window round it. For a click on the definition, `references` lists the uses in the rev, at most 100; else it is `null`. The worktree's **Language server** answers, through the **Rev overlay**. `reason` is `ok`, `no_server` (no server reads the file), `no_definition` or `no_references`. A target `path` is relative to the worktree, or absolute outside it. A path the rev lacks is `unknown_id`; a bad line or path is `invalid`. A server that does not start, crashes or times out is `language_server_failed` (502), with its stderr tail. See [code-navigation.md](code-navigation.md), "The language server" |
| `GET /api/worktrees/{id}/file?rev=&path=&oldPath=` | `FileVersions`: `{rev, path, old, new, truncated}`, one file whole on each side of a rev, for the **Rendered view** |
| `GET /api/worktrees/{id}/raw?rev=&path=&side=&oldPath=` | One side, `old` or `new`, of one file of a rev, as its bytes, with a `Content-Type` from the path. The reply is a sandbox (`Content-Security-Policy: sandbox`, `nosniff`), so an SVG opened on its own runs no script. A missing side is `unknown_id`; a side over 20 MB is `invalid` |
| `GET /api/tasks` | `{tasks: [TaskRow], version}`. A row is a task without `content` and `log`. The `ETag` changes with every task change; `If-None-Match` answers 304 |
| `GET /api/tasks/search?q=` | `{tasks: [TaskRow]}`: the tasks, in every project, whose title or content holds `q`, ignoring case. A blank `q` is `invalid`. The rows carry no content, so the search runs on the server |
| `GET /api/tasks/{project}/{id}` | `TaskDetail`: the whole `Task`, prose included, plus `displayContent`. See "Attachments" |
| `GET /api/tasks/next?project=` | `{taskId}`: the wire id of the next task to work on in the project, or `null`. `branch` names the branch whose task comes first, and `strict=1` takes no task of another branch. `parent` keeps to the children of one task. `mael task next` prints it |
| `GET /api/tasks/{project}/{id}/markdown` | `{markdown, updated}`: the task as the Task tracker renders it, read from the Task tracker, and its updated time. `mael task read` prints it, and `mael task edit` opens it |
| `GET /api/tasks/{project}/{id}/prompt` | `{prompt}`: the first prompt of the task's session. `mael task prompt` prints it |
| `GET /api/tasks/{project}/{id}/session-logs` | `{sessionLogs}`: one entry per session on the task, oldest first. Each is `{sessionId, harness, archived}`, and an archived one adds `path`, `size` and `archivedAt`. `mael task sessions` prints it |
| `GET /api/tasks/{project}/{id}/documents` | `{owned, linked}`: the **Task documents** the task owns and links. Each is `{id, uri, taskId, name, kind, archived, title, version, updatedAt}`, from its latest version |
| `GET /api/task-documents?ref=` | `{document, versions, version, links, findings}` for one full reference, `<project>:<task-id>:<name>[@v<n>]`. `versions` has no bodies. `version` is the selected one, with `body`. `links` maps each fragment to the linking task ids; `""` is the whole document. `findings` lists a SARIF document's findings, each with the `key` a link names. The ref is a query parameter because a name can hold `/` |
| `GET /api/comms` | `{comms: [Comm]}`, open and closed. A comm is `{id, title, content, recipients, createdAt, closedAt, category, project, codename, taskIds, queued, updates}`. A queued item is `{taskId, step}`; an update is `{id, commId, createdAt, items, content, state, sentAt}`. The `ETag` changes with every comm change; `If-None-Match` answers 304 |
| `GET /api/comms/{id}` | The `Comm` |
| `GET /api/comms/landings` | `{columns, rows}`: the table `mael comms landings` prints, one row for each task with a **Landing**. With `?since=<ISO time>`, one row for each step recorded after it |
| `GET /api/wiki` | `{pages: [{path, description}]}`: each page of the Wiki, sorted by path |
| `GET /api/wiki/{page}` | `{content}`: the raw text of one page. An unknown page is `unknown_id` |
| `GET /api/agents/cost` | `{agents: [AgentCost]}`: the report `mael agent cost` prints, for each agent in the ledger. `?agent=<id>` keeps one agent |
| `GET /api/agents` | `{agents: [Agent]}` |
| `GET /api/agents/{id}` | The `Agent`, plus `pendingRequests`: the question, permission request and plan review items it waits on, oldest first, empty when it waits on none. A decision renders from this alone |
| `GET /api/agents/{id}/milestones` | The agent's `AgentCost`: its totals, and a `stages` list saying what each stage cost. Served through `agent_cost.build_cost_report`, the report `mael agent cost` prints. An agent that reached no stage gets that report with `stages: []`, not a 404 |
| `GET /api/attention?open=1` | `{attention: [Attention]}`; `open` keeps only items not yet cleared |
| `GET /api/waiting` | `{attention, unanswered, awaitingMerge}`: what waits on the user, in every project, for `mael attention`. `attention` is each open item with its `project`, `taskTitle` and `documentTitle`. `unanswered` is each **Unanswered agent** as `{agentId, taskId, project, taskTitle, lastMessage, lastMessageAt}`. `awaitingMerge` is each task **Awaiting merge** as `{taskId, project, title, prs}`. The order and the rules are in `waiting.py` |
| `GET /api/documents` | `{documents: [Document]}` without `markdown` |
| `GET /api/documents/{id}` | The `Document`, `markdown` included. `?version=<n>` reads that stored version, with its media URLs and plan transform; an unknown version is `unknown_id`. A stored document adds `ref`, `versions` (no bodies) and `fragments`, the latest version's. A free agent's document has `ref: null`, no versions and no fragments. The id route forwards to a **Remote host**, which the `task-documents` routes do not |
| `GET /api/desk` | `{desk: [DeskEntry]}` |
| `GET /api/gate-jobs` | `{gateJobs: GateJob[]}`: every queued or running **Gate job** on the machine, as the gate watch last saw them, each with its `usage` (CPU, memory, process count), or `null` when tangier's last sample found no live process. Empty on a server with no tangier |
| `GET /api/system` | `{version: {tag, commit, dirty} \| null, home, configDir, projectsDir, skillsDir, skills, practices, update, updateChannel, canUpdate}`: the install, for the **About box**. `version` is the running release's manifest, `null` with none. `skillsDir` is the **Core plugin**'s `skills/` dir, and `skills` names each skill in it. `practices` says whether Claude Code has **minnstack** installed. `update` is the last **Update job**'s record, `null` with none (see [host services](host-services.md#the-update-record)). `updateChannel` is the stored channel. `canUpdate` is true only for an installed release that runs as a host service. Read on each request |
| `GET /api/hosts/{name}/system` | The same body, from the named **Remote host**. See [dispatch by name](remote-hosts.md#by-name) |
| `GET /api/host` | `{host: Host \| null, loop: {maxGapMs, lastStallAt}, perfLog}`: whether the agent host answers, since when, and on which socket. `null` until the first agent poll has settled. `loop` is the longest gap between two event-loop ticks, and the time of the last stall; see "Loop stalls". `perfLog` is whether the server keeps a **Perf log**. `host.cmux` is whether a cmux app answers on this machine, as of the last worktree read, and `null` before it. `host.ssh` is whether `dev_host:` is set. `host.remoteHosts` holds each **Remote host** in `hosts:` as `{name, online, since, reason, cmux, ssh}`: see "Offline is not dead" in `remote-hosts.md` |
| `GET /api/client` | `{local, host}`: whether the browser is on this machine, and the host it is on: this server's id prefix, a **Remote host**'s name, or `""` for neither. See [Remote clients](cmux.md#remote-clients) |
| `GET /api/operations?limit=` | `{operations: [Operation]}`, newest first. `limit` keeps the newest that many; without it, every operation the server keeps, at most 500 |
| `GET /api/operations/{id}/log` | `{operationId, steps: [{name, lines}]}`: the log lines grouped by step, in step order. `unknown_id` for an operation that is no longer kept |

### A worktree's changes

The three changes routes are **Pass-through** (see [data-architecture.md](data-architecture.md)).
Each request runs git in the worktree, with `--no-optional-locks`, so a read never takes the
index lock from an agent's commit. `mael_domain.worktree_changes` holds the reads and the diff
parser. `mael_domain.git_status` reads the **Dirty files**, and a failed `git status` reads as none.

A rev is one of three values:

| Rev | The diff |
|---|---|
| `uncommitted` | The working tree against `HEAD`, with each untracked file as an addition |
| `branch` | The merge-base with `origin/main` to `HEAD`: every commit on the branch as one diff |
| A commit sha | That commit against its first parent |

`dirtyFiles` and
the uncommitted diff hold **Dirty files** only. `commits` is oldest first, the order the work was
done in.

The routes answer 404 `unknown_id` for a worktree the world does not hold, and for a **Closed**
worktree, which has a detached HEAD and so no branch. The diff and file routes also answer 404 for a sha
that is not in `commits`, so the route cannot read arbitrary history, and 400 `invalid` with no
`rev`. A git read that fails answers 400 `invalid` with git's message, never an empty diff.

A file keeps its first 5,000 lines. A longer file is marked `truncated: true`, and its
`additions` and `deletions` still count every line. A binary file is marked `binary: true` and
has no hunks.

A text file whose name has no extension (no dot, or a dotfile such as `.bashrc`) carries
`shebang`: its first line when that line starts with `#!`, else `null`. A script names its language there, and a hunk deep in the file does not hold line
1. The new side is read, or the old side for a deleted file. Every other file has `null`.

The file route reads one file whole, so the **Rendered view** can draw more than a hunk's
context. Each rev names an old side and a new side:

| Rev | Old side | New side |
|---|---|---|
| `uncommitted` | `HEAD:<oldPath>` | The file in the working tree |
| `branch` | `<merge-base>:<oldPath>` | `HEAD:<path>` |
| A commit sha | `<sha>^:<oldPath>` | `<sha>:<path>` |

`oldPath` names the old side of a rename, and defaults to `path`. A side the rev does not hold
is `null`: the old side of an added file, the new side of a deleted one. A side with a NUL byte
is binary and is `null`. A side past 1 MB is `null`, and the reply sets `truncated: true`. The
route answers 400 `invalid` with no `rev` or no `path`, and for a path that is absolute or holds
`..`.

The task list ships every task as a slim row and the client filters. The list already filters in
memory, and a server-side filter would fragment the client's cache.

Every error is `{"error": {"code", "message"}}`. The codes are the command codes below plus
`not_implemented`, and each has one status: `unknown_id` 404, `invalid` 400, the five conflict
codes 409, `not_implemented` 501. A route that does not exist is 404 `unknown_id`; a body that
is not JSON is 400 `invalid`. `POST /api/shaping` answers 501: the UI keeps its control,
and the button shows the refusal.

## Change notices

`GET /api/events` is a `text/event-stream`. It opens with `retry: 500` and a `reset`, then sends
one `change` per kind that changed, and a `: ping` comment every 15 s. `retry: 500` makes the
browser redial a dropped stream after 0.5 s, not after WebKit's own 3 s. iOS cuts the stream of a
Home Screen app in the background, so each return to the app is a drop:

```
retry: 500
event: reset
data: {"epoch": "5f1c2a9e", "idPrefix": "cobalt"}

event: change
data: {"kind": "task", "ids": ["northwind/NORT-7"]}
```

The kinds are `project`, `worktree`, `task`, `agent`, `attention`, `document`, `desk`, `host`,
`comm`, `operation` and `gateJob`. A
worktree's changes have no kind of their own; see orchestrator-ui.md, "The Changes tab". A
notice names what changed and nothing else: no entity travels on it. A remove and an upsert both
put the id in `ids`, and the client refetches and finds the entity present or gone. Transcript
events raise no notice; they have their own stream.

Notices coalesce for 50 ms per subscriber, so one poll that changes ten tasks is one `change`
with ten ids. Each subscriber holds a pending set per kind, bounded by the number of entities,
never a queue: a slow reader cannot fall behind and be dropped.

There is no `id:` field and no `Last-Event-ID`. REST is the source of truth, so the answer to
"you may have missed notices" is the one `reset` a fresh connection gets. `epoch` is minted at
server start, so a client can tell a restart from a reconnect. `idPrefix` is the server's
`host_name:`, or `""`. A parent checks it against its `hosts:` key.

## Transcript streams

A transcript never travels with the world. `GET /api/agents/{id}/transcript` answers
`{agentId, items, truncatedBefore, seq}`, and `GET /api/agents/{id}/stream?from=<seq>` is a
WebSocket on the same log: an opening frame, then one frame per event.

```json
{"type": "transcript.snapshot", "seq": 4183, "items": [...], "truncatedBefore": false}
{"type": "transcript.replay",   "seq": 4183, "frames": [{"seq": 4181, "event": {...}}]}
{"seq": 4184, "event": {"type": "transcript.append", "agentId": "…", "item": {...}}}
{"seq": 4185, "event": {"type": "transcript.update", "agentId": "…", "itemId": "…", "patch": {...}}}
{"seq": 4186, "event": {"type": "transcript.truncated", "agentId": "…"}}
{"type": "transcript.partial", "agentId": "…", "itemId": "…", "markdown": "…"}
```

The cursor is the agent's transcript seq, not an item index, because `transcript.update` patches
an earlier item. With `from` inside the ring the opening frame is a `replay` of what was missed;
without `from`, or with one too old, it is a `snapshot`. The subscribe and the snapshot are one
synchronous step on the loop, so no frame lands between them.

Agent state, attention and documents never travel on this socket: they change through an
upsert, a notice, and a GET. The socket stays open across an exit and a revive. An unknown agent
closes it `4404`. Opening the transcript of a subagent, by GET or by socket, is what makes the
server attach to it; see "Agents" above. A reader that falls 500 frames behind is closed
`4409 lagging` and comes back with `from`; nothing is lost, because the ring holds what it
missed. The socket pings every 20 s.

### A partial message

The daemon sends a message in chunks while the agent writes it; see "A partial message" in
[agent-daemon.md](agent-daemon.md). The normaliser turns the chunks into one transcript item that
grows. The append and the close are seq'd frames. The growth between them is a top-level
`transcript.partial` frame with no seq:

```json
{"seq": 4190, "event": {"type": "transcript.append", "agentId": "…",
                        "item": {"id": "ag1-9", "type": "message", "role": "assistant",
                                 "markdown": "All true", "partial": true}}}
{"type": "transcript.partial", "agentId": "…", "itemId": "ag1-9",
 "markdown": "All true tea comes from one plant"}
{"seq": 4191, "event": {"type": "transcript.update", "agentId": "…", "itemId": "ag1-9",
                        "patch": {"markdown": "…", "partial": false, "ts": "…"}}}
```

Six rules hold it:

1. **The whole text so far, never a chunk.** Each partial replaces `markdown`. A partial that is
   skipped, or dropped between the server and a browser, loses nothing.
2. **No seq, no ring slot, no replay.** `TranscriptLog.record` sets the item's text in place, so a
   snapshot is current. A replay is not: the next partial, or the close, brings the text up to
   date. The log and the browser apply a partial only to an item that still has `partial: true`,
   so a partial that follows the close does nothing.
3. **Only the newest partial waits for a slow socket.** `TranscriptSubscriber` keeps seq'd frames
   in its queue and one partial beside it. A newer partial takes the place of the older one. A
   partial never fills the queue, so it never makes a socket `4409 lagging`.
4. **One partial per chunk that changes the text.** Claude Code sends its chunks in bursts, about
   400 ms apart, so each chunk goes out at once and the card is current when a burst ends. A
   chunk inside a held-back tag changes nothing on screen, and sends nothing.
5. **The whole message takes the same item id.** `NormaliseContext.partial` holds the id the
   first text was appended under, keyed by the message's own id. The `assistant` branch then
   updates that item and appends nothing. With nothing held it appends, as it does for a stream
   with no chunks. The closing update carries `ts`, so the item ends equal to the appended one.

6. **A tag has no effect before the message is complete.** `document_tags.partial_text` cuts each
   complete marker and holds back a half-written one, with everything after it. A `<note>`, a
   `<milestone>` or a `<link>` shows nothing until it closes. A chunk emits transcript events only: documents,
   the note, the milestone and the PR link come from the `assistant` event. A marker in a code span or a fence
   is not held back, so a message that quotes `<note>` keeps growing.

A turn that ends with no whole message closes the item with `partial: false` and keeps its text.
So does an agent that exits, and so does an attach stream that stops with no exit marker
(`close_partial_message`): a daemon restart replays no chunk, and the next attach has a new
context that does not know the item. A chunk with no `message_start` before it is ignored: an attach that
began in the middle of a message cannot say which message the text belongs to.

A subagent's stream carries no partial message. A Codex agent's partial message grows from
`item/agentMessage/delta`, keyed by item id. See
[codex-app-server-events.md](codex-app-server-events.md#agent-message-deltas).

## Machine metrics

`machine_metrics.py` holds the one psutil caller. `hubs.MetricsHub` holds the ring. When the
`Orchestrator` gets a `read_machine`, `start` adds the sampler to its pollers. The sampler runs every 15 s:

1. `read_machine` runs on a thread. It reads CPU %, the core count, memory and the CPU
   temperature.
2. The sampler adds each running **Gate job** that has a usage, from the world's `gateJobs`.
3. `MetricsHub.add` keeps the sample in a ring of 60, and puts it on each subscriber's queue.

A read that raises is logged once, and the next tick reads again.

The CPU figure is the mean since the previous read: `psutil.cpu_percent(interval=None)`. The
first read has no previous one, so it waits 0.5 s. A gate job's `cpuPercent` stays per core, as
tangier gives it. The temperature is the first group of `CPU_SENSORS` present, its package entry
over the hottest core. macOS has no sensor API, so there the temperature is `null`.

`GET /api/machine/metrics/stream` is a WebSocket on the ring. Only an open About box opens
it. Machine metrics are not a world entity: a notice every 15 s to every client would serve one
dialog. The dialog opens `GET /api/hosts/{name}/machine/metrics/stream` for each online **Remote host**,
and the parent joins it to the host's own socket.

```json
{"type": "metrics.snapshot", "samples": [{"at": "…", "cpuPercent": 34.5, "cpuCount": 8, ...}]}
{"type": "metrics.sample", "sample": {"at": "…", "gates": [{"jobId": "898", "usage": {...}}], ...}}
```

The snapshot lists the samples oldest first. The subscribe and the snapshot are one synchronous
step, so no sample is lost or sent twice between them. A reader 8 samples behind is closed
`4409 lagging`, and its next connect gets a fresh snapshot. The transcript socket and this one
share the pump in `routes._pump`. The ring is in memory only: a server
restart starts it empty.

## The live feedback socket

`GET /api/live-feedback` is a WebSocket that makes this server a **Live feedback provider**.
[live-feedback.md](live-feedback.md) documents the protocol: the URL, the frames, the params and
the rules. This section covers the server's side.

**The URL names the client.** The socket reads `path` and `service` from its query.
No `path` or no `service` closes the socket `4404`. Then a `sig` that
`live_feedback_key.verify` refuses closes it `4403`. Then `live_feedback_worktree` finds the
worktree whose real path matches, and an unknown path closes it `4404`.

| Frame in | What the server does |
|---|---|
| `{type: "exposeParams", params}` | Stores the declarations, and answers `setParams` with the stored values. |
| `{type: "setParams", params}` | Runs `worktree.setFeedbackParams`. A refusal answers `setParams` with the stored values. |
| `{type: "feedback", id, feedback}` | Runs `worktree.feedback`, then answers `{type: "reply", id, ok, body}`. `body` is `{agentIds, refused}`, or `{error}`. |

**A change goes through one method.** `_set_feedback_params` serves the route and the page. It
sets the hub, then tells one `jig.param_set` External event, its body built by
`format_param_set`, to each agent in the worktree. It undoes
a change no agent takes with `revert`, which writes the stored value even when the service has
closed in the meantime.

**An agent sets a param with a marker.** `read_tags` cuts `<live-feedback>` from the transcript,
as it cuts a milestone, and returns a `ParamSet` for each param. All of them apply, in order. A
marker with no `service` calls `set_everywhere`. The agent set it, so nobody is told.

**The last agent turns every param off.** `_exit` calls `live_feedback.clear` when the worktree has
no agent left.

**The state is held in memory.** `LiveFeedbackHub` in `live_feedback.py` keys its state by
worktree and service: the subscribers, the newest declarations, and the values. The values outlive
the socket. Its `on_change` writes `liveFeedback` into the worktree's row, and a worktree read
lays the same state over each row it reads. A restart turns every param off. A marker in a
replayed backlog changes nothing, so the restart does not turn one on again. The socket pings
every 20 s, as a transcript socket does.

## Commands

A command is one POST, PATCH or DELETE under `/api`. Each route builds the command dict the
world socket carried and runs it through `handle_command`, so `validate_command` and the
host-refusal mapping apply unchanged. The reply is the command's result as JSON, or the error
shape above at the code's status. A body that is not JSON, and a field the validator did not
check being missing, both answer 400 `invalid`.

| Route | Body | Command | Returns |
|---|---|---|---|
| `POST /api/agents/{id}/approve` | `{requestId, remember?}` | `agent.approve` | `{}` |
| `POST /api/agents/{id}/deny` | `{requestId, reason}` | `agent.deny` | `{}` |
| `POST /api/agents/{id}/answer` | `{requestId, answers}` | `agent.answer` | `{}` |
| `POST /api/agents/{id}/say` | `{text, attachments?, compact?}` | `agent.say` | `{}` |
| `POST /api/agents/{id}/set-mode` | `{mode}` | `agent.setMode` | `{}` |
| `POST /api/agents/{id}/interrupt` | | `agent.interrupt` | `{}` |
| `POST /api/agents/{id}/stop` | | `agent.stop` | `202 {operationId}` |
| `POST /api/agents/{id}/resume` | `{text?, attachments?, compact?}` | `agent.resume` | `202 {operationId}` |
| `POST /api/tasks/{project}/{id}/launch` | `{model?, host?, newSession?}` | `agent.launch` | `202 {operationId}`. `host` names a **Remote host** to delegate to. A **Sensitive task** with a `host` is `invalid`. `newSession` starts a **New session**, which may reopen a done task |
| `POST /api/tasks/infer` | `{project, draft}` | `task.infer` | `{title, branch, command, mode}` |
| `POST /api/tasks` | `{project, title?, content?, branch?, command?, mode?, priority?, model?, executeModel?, comms?, sensitive?, parent?, follows?, followEnds?, preAction?, postAction?, status?, schedule?, trigger?, from?, source?, launch?, host?}` | `task.create` | `202 {taskId, operationId}`, or `{taskId}` when every name is typed and there is no launch. `host` names a **Remote host** to delegate the launch to, and needs `launch`. A **Sensitive task** with a `host` is `invalid` |
| `POST /api/tasks/promote` | `{project, drafts: [{name, text}], parent?, overrides?, follows?, followEnds?, after?}` | `task.promote` | `{taskIds}` |
| `POST /api/tasks/load-many` | `{project, text, defaultParent?, source?, launch?}` | `task.loadMany` | `{tasks: [{taskId, title, operationId?}], warnings}`; `202` when a task launched |
| `POST /api/agents` | `{project, branch?, prompt, mode, model?}`; a delegated launch adds `executeModel, session, env, taskId, parentUrl` | `agent.start` | `202 {operationId}` |
| `POST /api/foreman` | | `foreman.start` | `202 {operationId}` for a start or a resume; `200 {agentId}` when the foreman is live |
| `POST /api/linear/tasks` | `{project, issueId, command?, mode?, launch?, host?}` | `linear.plan` | `202 {operationId}`. `host` names a **Remote host** to delegate the launch to, and needs `launch` |
| `POST /api/projects` | `{gitUrl}` | `project.add` | `202 {operationId}`. A name the world holds is refused before the clone. The operation ends once the next read holds the project |
| `POST /api/self/update` | | `self.update` | `202 {}` once the OS supervisor has the **Update job**. `409 cannot_update` on a development build, or with the stderr of a refused `mael self update --detach` |
| `POST /api/hosts/{name}/self/update` | | | The same, on the named **Remote host**. See [dispatch by name](remote-hosts.md#by-name) |
| `POST /api/tasks/{project}/{id}/status` | `{status}` | `task.setStatus` | `StatusMoved`: `status`, the status the task moved to (the `done` verb resolves to one); `actionLines`, the lines the status actions reported; and, when the move makes the task **Done**, the `follower`, with its `state`: `running`, `resume`, `waiting` or `next` (see `FollowerState` in `protocol.py`). The source reports an in-progress follower as `running`; the server makes it `resume` or `waiting` when no agent is live on it. `actionLines` and `follower` are absent when empty |
| `PATCH /api/tasks/{project}/{id}` | the fields to write, `preAction`, `postAction`, `schedule` and `trigger` among them | `task.update` | `{}` |
| `PUT /api/tasks/{project}/{id}/markdown` | `{markdown, updated?}`: the whole task as text, and the updated time it was read at | `task.writeMarkdown` | `{changed}`. A task that changed after `updated` is `stale_version` |
| `POST /api/tasks/{project}/{id}/log` | `{message}` | `task.log` | `{}` |
| `POST /api/tasks/{project}/{id}/rename` | `{id}`, the new bare id | `task.rename` | `{taskId}`, the new wire id. Refused for an in-progress task and a task with a live session: an agent the world holds, or a `claude` process with one of its sessions. The desk entry moves to the new id |
| `DELETE /api/tasks/{project}/{id}` | | `task.delete` | `{}` |
| `POST /api/tasks/{project}/{id}/documents` | `{name, kind?, title?, body}` | `taskDocument.add` | `{uri, version}` |
| `POST /api/tasks/{project}/{id}/documents/presented` | A `Presented` record (`Presented.to_json`), with `replay` and `verdict` | — | `{state: stored\|needs-body\|none, version?, reviewStatus?}`. A **Remote host**'s `store_document`: see "A delegated agent's document on the parent". An unknown task is `unknown_id`, and a body for another task is `invalid` |
| `POST /api/task-documents/link` | `{ref, taskId}` | `taskDocument.link` | `{}` |
| `POST /api/task-documents/unlink` | `{ref, taskId}` | `taskDocument.unlink` | `{}` |
| `POST /api/task-documents/archive` | `{ref, by?}` | `taskDocument.archive` | `{archived}` |
| `POST /api/task-documents/unarchive` | `{ref, by?}` | `taskDocument.archive` | `{archived}` |
| `PUT /api/tasks/{project}/{id}/pr` | `{number, url}` | `task.registerPr` | `{}`. A delegated agent's `gh-pr` link, from its remote host |
| `DELETE /api/tasks/{project}/{id}/pr` | `{number}`, optional: the newest PR without it | `task.withdrawPr` | `{}` |
| `POST /api/tasks/{project}/{id}/sessions` | `{sessionId}` | `task.addSession` | `{}`. A delegated agent's session after a `/clear`, from its remote host |
| `PUT /api/tasks/{project}/{id}/session-logs/{session}` | a tar of `<session>.jsonl` and `<session>/` | — | `{stored: true}`. A **Remote host**'s `store_session_log`. A key that is not the task's **Delegate key** is `forbidden`. A **Sensitive task**'s log is accepted and not stored. A session not on the task, or not the key's agent's session, is `unknown_id`. A tar with other files, or a body over 256 MiB, is `invalid`. A server that keeps no session logs is `not_implemented` |
| `POST /api/comms` | `{title, content?, recipients?, category?, project?, defaultProject?}`. With no `project`, the comm gets the category's **Default project**, else the project that `defaultProject` names | `comm.create` | `{id, codename}` |
| `PATCH /api/comms/{id}` | any of `{title, content, recipients, category, project, codename, closed}`, and `base?`: the content an edit began from | `comm.update` | `{}`. With `base`, a comm whose content is not `base` is `stale_version` |
| `POST /api/comms/{id}/links` | `{project, tasks, unlink?}`: the tasks to link to the comm, or to unlink | `comm.link` | `{}`. An unknown comm or task is `unknown_id`, and no task changes |
| `PUT /api/wiki/{page}` | `{content}`: the whole page, as text | — | `{path}`. A `content` that is not text is `invalid` |
| `POST /api/comms/updates` | `{}` | `comm.draftUpdates` | `{ids}`, the updates written |
| `PATCH /api/comms/{id}/updates/{uid}` | any of `{content, sent: true}` | `comm.updateUpdate` | `{}` |
| `POST /api/logins` | `{session?, taskId?, title, loginAs?, facts?, url, code, expiresAt}` | `login.raise` | `201 {id}`. See "Login prompts" |
| `DELETE /api/logins/{id}` | | `login.clear` | `{}`. An unknown, cleared or other-kind id changes nothing |
| `POST /api/desk` | `{id}`, a desk id | `desk.add` | `{}` |
| `DELETE /api/desk/{deskId}` | the desk id, URL-encoded | `desk.remove` | `{}` |
| `POST /api/desk/{deskId}/dismiss` | `{chain, worktreeId?}` | `desk.dismiss` | `202 {operationId}` |
| `POST /api/documents/{id}/approve` | `{version}` | `document.approve` | `{taskIds}` |
| `POST /api/documents/{id}/request-changes` | `{version, summary}` | `document.requestChanges` | `{}` |
| `POST /api/documents/{id}/dismiss-review` | | `document.dismissReview` | `{}`. **Dismiss a review**: needs no version, and tells the agent nothing. A store that refuses the `stale` status is logged, and the items clear all the same: a store failure is often why the verdict failed |
| `POST /api/documents/{id}/link` | `{taskId, fragment?}` | `taskDocument.link` with `documentId` | `{}`. A fragment the latest version lacks is `invalid` |
| `POST /api/documents/{id}/unlink` | `{taskId, fragment?}` | `taskDocument.unlink` with `documentId` | `{}` |
| `POST /api/documents/{id}/archive` | `{by?}` | `taskDocument.archive` with `documentId` | `{archived}`. With no `by`, any document may be archived: see ADR 0001 |
| `POST /api/documents/{id}/unarchive` | `{by?}` | `taskDocument.archive` with `documentId` | `{archived}` |
| `POST /api/worktrees/{id}/close` | | `worktree.close` | `202 {operationId}` |
| `POST /api/worktrees/{id}/force-close` | | `worktree.forceClose` | `202 {operationId}` |
| `POST /api/worktrees/{id}/trash` | | `worktree.trash` | `202 {operationId}` |
| `POST /api/worktrees/{id}/sync` | `mode` | `worktree.sync` | `202 {operationId}` |
| `POST /api/worktrees/{id}/merge-pr` | | `worktree.mergePr` | `202 {operationId}` |
| `POST /api/worktrees/{id}/auto-merge` | `on` | `worktree.autoMerge` | `{on}` |
| `POST /api/worktrees/{id}/env` | `action`, `service`, `install` | `worktree.env` | `202 {operationId}` |
| `POST /api/worktrees/{id}/script` | `name`, `args` | checked as `worktree.script` | A stream of the output. See [The script route](#the-script-route) |
| `POST /api/worktrees/{id}/terminal` | | `worktree.createTerminal` | `{shellUrl}`. Not forwarded for a host-owned id. The route adds `clientHost`, from the peer IP, and `worktreeHost`; see [Remote clients](cmux.md#remote-clients) |
| `POST /api/terminals` | `worktreeId`, or `name` and `sshTarget` | `worktree.createTerminal` for a `worktreeId` | `{shellUrl}`: a terminal in this machine's cmux, in its own worktree or an SSH shell on `sshTarget`. See [Remote clients](cmux.md#remote-clients) |
| `POST /api/worktrees/{id}/comments` | `comments`, a list of change comments | `worktree.comment` | `{agentIds, refused}` |
| `POST /api/worktrees/{id}/live-feedback/{service}/params` | `params`, by name | `worktree.setFeedbackParams` | `{agentIds, refused}`, or `{}` for no change |
| `DELETE /api/worktrees/{id}` | | `worktree.remove` | `202 {operationId}` |
| `POST /api/worktrees/refresh` | `project`, `branch`, both optional | `worktree.refresh` | `{}` |
| `POST /api/operations/{id}/seen` | | `operation.seen` | `{}` |
| `POST /api/operations/{id}/retry` | | `operation.retry` | `202 {operationId}` |

## Server prompts

A **Server prompt** is an **Attention item** that the server raises and clears itself.
`ServerPrompts` in `prompts.py` holds the open prompts and their expiry timers, and writes
through the orchestrator's `_apply`. It has `raise_(item, expires_in=None)`, `update`, `find`,
`clear`, `clear_kind` and `stop`. A prompt clears once: a clear of a cleared prompt, or of an
item that is no prompt, changes nothing.

- **The wire.** The item's `prompt` field is a union tagged by `kind`: a `LoginDetail` or an
  `UnlockDetail`. Only a Server prompt has the field.
- **No owner agent.** A prompt with no `agentId` is never dormant, in `_is_dormant` and in the
  UI's `isShown`. Its push and its toast open `mael:prompt/<id>`, the prompt dialog. A prompt
  with an owner agent opens that agent's session. No agent can write `mael:prompt/` as a **Link
  card**: `link_cards.py` keeps its own list of forms.
- **The pushed pattern.** A prompt lives in the world only. A restart loses it.

| Kind | Raised by | Owner agent | Expiry | Cleared by |
|---|---|---|---|---|
| `login` | `POST /api/logins` | The caller | `expiresAt` | `DELETE /api/logins/{id}`, or the expiry |
| `secret_unlock` | A start that the locked store refused | None | None | Any unlock |

An Unlock prompt is one for the server. Its `starts` lists each waiting start, `{worktreeId,
project, nato, action, service}`, oldest first, and a repeat adds no second entry. Each raise
has a new id, so a later lock toasts and pushes again.

### Login prompts

A **Login prompt** is a `login` **Server prompt**. `mael aws login` asks for it with
`POST /api/logins`, and deletes it with `DELETE /api/logins/{id}` when the AWS CLI ends.

- **The caller.** The item goes on the live top-level agent whose `session` is the body's
  `session`, else on the live agent of the body's `taskId`. A Codex agent has no session id
  variable, so its task is the only route. No match is `unknown_id`.
- **The refusals.** A missing `title`, `code`, `url` or `expiresAt`, a `url` that is not
  `https`, an `expiresAt` with no zone, and a malformed `facts` list are `invalid`. So is an
  `expiresAt` that is not after the server's clock, or is more than 15 minutes after it. The
  expiry is the one clear that a killed command leaves, so it must come.
- **The item.** Its `prompt` field is a `LoginDetail`: `kind`, `title`, `loginAs`, `facts`,
  `url`, `code` and `expiresAt`. Its summary is
  `<title>: enter code <code>`.
- **The expiry.** `ServerPrompts` clears the item at `expiresAt`, because a killed command
  cannot clear its own prompt. A clear cancels the timer.

`waiting_on_user` ranks a `login` item after the Unlock prompt and before each other kind: its
code expires. Its **Push
notification** opens the agent's session, not the task. The **Remote hosts** merge carries the
item of a **Delegated agent**, `prompt` field and all, to the parent server. A Remote host's
Unlock prompt has no agent, so the parent does not show it: unlock that store on its own host.

## Attachments

An attachment reaches an agent as a file in the **Attachments directory**, whatever brought it
in. `mael linear plan` and the orchestrator UI both use `mael_domain.attachments`, so a pasted
screenshot is not a second way to put an image in the directory.

The UI's **Attach** menu takes any file, and its Text note uploads a text block as a file.
The server treats the two kinds differently:

| Kind | Sniffed as | Cap | `markdown` | Reaches the agent as |
|---|---|---|---|---|
| `image` | PNG, JPEG, GIF or WebP bytes | 5 MB | `![name](token)` | an image block, and its path |
| `file` | anything else | 50 MB | `[File: name, 412 KB](token)` | its path only |

A file is linked, not embedded, so a long log or JSON dump does not fill the agent's context.
The size in the link's label lets the agent choose to `grep` a large file rather than read it all.

Two routes carry the bytes. Neither is a command: nothing about the world changes.

| Route | Body | Returns |
|---|---|---|
| `POST /api/attachments` | multipart: `project`, `bucket`, `file` | `{markdown, url, kind}` |
| `GET /api/attachments/{project}/{bucket}/{name}` | | the file's bytes, inline or as a download |

Multipart, because the payload is bytes. Base64 in a JSON body would inflate it by a third for
nothing.

The reply carries two refs, and they are not interchangeable:

- `markdown` holds the portable `{{MAEL_TASK_DIR}}` token. A task stores this, and
  `build_prompt` expands it to an absolute path the agent can `Read`.
- `url` points at this server. A browser can fetch only this one, so it is what the thumbnail
  and the transcript show.

**The `GET` route serves inline only the types that run no script.** It answers on the UI's
origin, so an inline HTML or SVG file would run its script with the UI's rights.
`attachments.inline_media_type` holds the rule:

- An image or a video is served inline as its own type.
- A plain text file (`.txt .md .json .jsonl .csv .tsv .log .yaml .yml .toml`) is served inline as
  `text/plain; charset=utf-8`.
- Any other file, `.html` and `.svg` included, is served with `Content-Disposition: attachment`.

Every reply carries `X-Content-Type-Options: nosniff`, so the browser does not guess a type.

**The reply never names a filesystem path.** A client that knew one could send it back on a
`say`, and the agent host would read whatever file it named. So a `say` carries attachment
URLs, and the server resolves each one to a stored file itself. A URL that does not resolve to
an attachment this server serves is dropped rather than forwarded. So is a file that is not an
image: the agent host sends each path as an image block, and refuses a turn with any other
file.

A `say` expands the `{{MAEL_TASK_DIR}}` token in its text to the agent's project directory, as
`build_prompt` does for task content. `task.expand_task_dir` does both. Without it, a file's link
reaches the agent as the raw token, and the agent cannot find the file.

A stored ref is not fetchable, so the server rewrites it before a browser sees it.
`attachments.attachment_urls` changes the prefix of each ref's target to
`/api/attachments/<project>/`. It maps two forms:

- The token, which names the project the caller passes. Task content holds this form.
- The absolute path under `attachments_root()`, which names its project itself. A task's first
  prompt and a message sent to an agent hold this form, because the server expanded the token.

Two readers use it:

- `GET /api/tasks/{project}/{id}` adds `displayContent`, the content with fetchable refs.
  `content` stays raw, because the task editor saves it back.
- The server passes it to the normaliser as `show_refs`, which rewrites each user `message`
  item with the agent's project. `mael agent attach` passes nothing, so a terminal shows the
  path the agent was given.

An upload is separate from the send. A task edit that is never saved leaves an orphan file
rather than a half-written task, and all four UI surfaces share one path.

The size cap is 5 MB, and the bytes must sniff as PNG, JPEG, GIF or WEBP. Both refusals answer
400 `invalid`.

### Purging a Sensitive task

The server **Purges** each **Sensitive task** once its work is over. It looks once a minute, because
a status moves in several places: this server, the landing sync and the CLI. `task.delete` also
runs a Purge first, and refuses to delete the task when the Purge cannot finish.

A Purge waits until no session of the task is live. A session is live when the agent host lists its
agent, or when the process table shows its id. When the process table cannot be read, the Purge
waits.

See `mael_domain.task_purge` for the order of the deletes.

## Push notifications

The server sends a **Push notification** for each new **Attention item** that a surface shows. It
uses Web Push with a Voluntary Application Server Identification (VAPID) key, through
`pywebpush`. The code is `push.py`, and the store is `mael_domain/push/store.py`.

```
_apply ──▶ PushNotifier.mark ──2 s──▶ flush: waiting_on_user, diff
   ──▶ PushSender ──▶ push service (Apple, Google, Mozilla) ──▶ sw.js ──▶ open-link, or /link?uri=…
```

`_apply` calls `mark` when its notices name an `attention`, an `agent` or a `task`. The first
mark starts a 2 s timer. At its end, `flush` reads `waiting_on_user` once. So `_apply` stays
cheap, and a burst on one task gives one notification.

`flush` pushes each item that is shown, not pushed before, and raised after the notifier
started. These rules have these results:

- A dormant item, and an item on a history task, never pushes: no surface shows it.
- A restart, or a backlog replay, does not send old items again.
- An item leaves the pushed set when it clears. When the same item opens again, it pushes again.

The items of one task, else of one agent, go as one notification. The payload is JSON:

| Field | Value |
|---|---|
| `title` | The task title, else `maelstrom` |
| `body` | The oldest item's summary, then "and N more" |
| `tag` | The task id, else the agent id. A newer notification with the tag replaces the older one |
| `uri` | The link URI: `mael:doc/<id>` for a document review, `mael:session/<agent id>` for a Server prompt with an owner agent, `mael:prompt/<id>` for one with none (no Link card), else `mael:task/<project>/<id>`, else `mael:session/<agent id>` |
| `badge` | The count of shown open items |

Each push has urgency `high`, a time to live of 1 day, and a `Topic` header: the first 32 hex
characters of the tag's SHA-256. A push service keeps one push per topic, so a queued push for the
task is replaced. Each device gets only the items of the kinds it picked. A device also keeps the kinds it was
offered. A kind added since then, such as `login`, is on when the device is read.

A push goes only to the devices that the user is at. See "Presence".

A push service answer of 404 or 410 deletes the device: the subscription is gone. Any other
failure keeps the device and logs a warning. A good push records its time on the device.

A clear sends no push. iOS shows every push, so a silent clear is not possible. The open app
updates the badge and closes old notifications. See `docs/dev/orchestrator-ui.md`.

### Presence

Each open app sends a **Presence report** to `PUT /api/push/presence/{id}`: the app is one tab,
and `device` is its browser's **Push device** id. `Presence` in `push.py` keeps the last report of
each app in memory. It stores `idleSecs` as a time on the server's clock, so clock skew between
machines does not matter. `flush` asks `Presence.route` which devices get the push:

| Reports | The push goes to |
|---|---|
| An app in use is focused | No device. The items still count as pushed, so they do not push later |
| An app on a desktop device is in use | Each such desktop device. The phone gets none |
| Else | Every device |

An app is in use when its last report is at most 90 s old, its screen is not locked, and it had
input in the last 10 min. Input counts only in the app: a browser cannot see other apps. So a
focused app left alone for 10 min stops holding back the push.

Routing runs once for each kind, among the devices that push the kind. So a desktop in use that
mutes a kind leaves that kind to the phone.

A report older than 90 s is offline. So a laptop that
sleeps hands off to the phone in at most 90 s. A desktop always wins over the phone, also when the
phone had input later.

A device with no **Device form** reads as `mobile`. An old desktop row is `mobile` until its app
opens and sends the subscription again.

The reports are not in the state database: they go stale in 90 s. After a restart, every device
gets the push until each app reports again. `send_test` does not route: a test goes to its device
whatever the reports say.

### The VAPID key

`cli.py` makes the key pair at the first start and keeps it at `<notebook root>/push/vapid.pem`,
mode 0600. Delete the file to rotate the key. A device then gets no push until its app opens
again: the app subscribes with the new key. `vapid_subject` in `push.py` gives the `sub` claim:
`https://` and the host of the server's `orchestrator_url`, with no port and no
path, because `py_vapid` refuses a push with either. It is `https://localhost` when the URL is
not `https://`, or when its host is not a dotted name or an IPv4 address, which `py_vapid` also
refuses. So no personal address goes to a push service.

### The routes

| Route | Body | Returns |
|---|---|---|
| `GET /api/push/key` | | `{key}`: the VAPID public key, base64url |
| `PUT /api/push/devices/{id}` | `{subscription: {endpoint, keys: {p256dh, auth}}, kinds, form}` | `{kinds, form}`. Replaces the device |
| `GET /api/push/devices/{id}` | | `{kinds, form}`, or `unknown_id` |
| `DELETE /api/push/devices/{id}` | | `{}` |
| `POST /api/push/devices/{id}/test` | | `{status}`: the push service's HTTP status, `0` when it could not be reached; or `unknown_id` |
| `PUT /api/push/presence/{id}` | `{device, focused, idleSecs, locked}` | `{}`. Records the app's **Presence report** |

The UI makes the device id once and keeps it in local storage. `kinds` defaults to every kind,
and `form` (`desktop` or `mobile`) to `mobile`. A presence report with a missing field, or any body with a field of the wrong type or value,
answers `invalid`, 400. A server with no notifier answers `push_unavailable`, 409. Each route
needs a sign-in.

A **Remote host**'s items reach `_apply` on the parent, so the parent pushes them. A remote host
pushes only to its own devices.

## Voice

Three routes serve **Voice mode**. They proxy OpenAI, so the key never reaches the browser.
None is a command: nothing about the world changes.

| Route | Body | Returns |
|---|---|---|
| `GET /api/voice` | | `{available}`: `true` when an OpenAI key resolves |
| `POST /api/voice/transcription` | multipart: `file`, one recorded clip | `{text}`, the transcript |
| `POST /api/voice/speech` | `{text}` | the speech, as `audio/mpeg` bytes |

The routes speak to the `Voice` port in `voice.py`. `cli.py` builds `OpenAIVoice` for it, and
the harness passes a fake. `OpenAIVoice` reads the key at each call, so a new key works without a
restart. The models are `gpt-4o-mini-transcribe` and `gpt-4o-mini-tts`.

The route passes the clip's part type to the port. `OpenAIVoice` turns it into the file
extension OpenAI reads the format from: `audio/mp4` on iOS Safari, `audio/webm` elsewhere. An
unknown type is sent as WebM. The client's file name is not used.

| Refusal | Status | When |
|---|---|---|
| `voice_unavailable` | 409 | no OpenAI key resolves |
| `too_large` | 413 | a clip over 25 MB |
| `invalid` | 400 | a transcription body that is not multipart or has no `file`; empty text, or text over 4,000 characters |
| `upstream_failed` | 502 | OpenAI refused, or could not be reached |

The 4,000-character cap is the only spend guard. It sits under OpenAI's limit of 4,096.

`agent.setMode` is a pure relay. The child announces its new mode in its own `system`/`status`
event, so the world changes when that arrives, and a mode the child refuses never reaches the
world at all.

A command that changes the world answers after the change is in it, so a GET right after the
reply is current, and the notice that follows is one more refetch. A refused command changes
nothing and raises no notice; `agent.launch` is the exception, moving its task in-progress before
it asks the host and rolling that back on a refusal. The launch reply waits for the host's start,
and the client gives that one call a longer timeout.

The desk commands and the task commands never reach the host. Both desk commands carry a desk
id, not a bare task id, and the desk is the server's own table. A task write goes to the
Task tracker. A status change moves the task through `move_with_actions`, so the status actions fire
as `mael task status` fires them. The actions run in a thread, because the Linear client is sync
HTTP. A patch writes the fields it is given. Both force a task refresh, as a launch does, so the
change is in the world before the reply.

The two document commands are the server's own too: a document lives in the world, not in the
Task tracker and not on the host. Each names one document and acts on its review group's current
members — every member not `superseded`. **Approve** moves them to `approved`, then tells the agent
with an `agent.say` that names the group title, and for a task set the created ids (see
"Approving a task set"). The agent asked for the verdict and waits on it. The message is
best-effort: a host that refuses it does not turn the approval into a refusal, because a lost
approval loses none of the user's words. The cost is an agent that still waits, so the server logs
the refusal and the user has to tell the agent. **Request changes** moves them
to `changes-requested` and relays the summary to the agent once, as an `agent.say` naming the
group title, so the agent hears what to fix. The relay comes first: a summary the host refuses
never reached the agent, so the group stays awaiting a review nobody has answered. Both retire the
attention items the members raised. Both store the status before the world changes, and a store
that fails refuses the command. For request changes the agent has then heard the summary, and
hears it again on a retry. The other order would leave a stored verdict the agent never heard.
Neither touches the Task tracker. Both **refuse a plan document**: a plan review is the agent's own
wait, ended by `agent.approve` or `agent.deny` on the request it blocks. Settling the document
instead would flip its status, retire the attention item pointing the user at it, and leave the
child blocked on a control request nobody could now answer. The UI draws no review bar on a plan
document for the same reason — its decision card answers the wait.

`worktree.comment` posts **Change comments**. `format_change_comments` builds the body of one
`changes.commented` **External event** from the list, and the server tells it to each top-level
agent in the worktree that has not exited. `agents_in_worktree` in `validate.py` selects them. The server quotes the lines the
client sent and does not read git, because the diff the user commented on can be stale.

The command refuses an empty list, a comment that lacks a field of the message, a comment with
an empty body, and a worktree with no such agent. It answers ok when one agent or more took the message. `agentIds` names those agents, and
`refused` names each agent that the host refused, with the host's message. A refusal there would
make the client keep the comments, and a retry would post twice to the agents that have them.
When every agent refuses, the reply is the first refusal.

`worktree.feedback` sends **Feedback**: the `feedback` of a jig's frame, typed by its `type`. It
has no route: the live feedback socket runs it (see "The live feedback socket"). The socket passes the body through, and `validate.py` judges it, so a new type is a row in each of two tables: a validator in `validate.py` and a formatter in
`server.py`. The formatters are in `mael_domain/feedback.py`.
The command reaches the same agents as `worktree.comment`, and answers the same reply. It refuses
a body that is not an object, a type it does not know, and a worktree with no such agent.

`worktree.setFeedbackParams` sets **Live feedback params** on one service. It refuses a service
with no client connected, a param the service does not expose, a value that is not a bool, and a
worktree with no agent. The last rule holds for off as well as on.

Any type can carry a `screenshot`: the name of a file that the jig wrote to `.drafts/jig/`. The
name must be one path segment, because the server joins it to that directory. The server sends
the file to each agent as an attachment of the `say`, and the message ends "A screenshot of the
viewport is attached." The daemon refuses a whole turn over a bad attachment, so the server first
reads the file. A file that is gone, is not an image, or is over the size cap is left off, and the
message goes without it.

| Type | Fields | Message |
|---|---|---|
| `monkeypatch` | `css`, `note` (optional) | A `jig.monkeypatch` External event. `format_monkeypatch` quotes the CSS and the note, and tells the agent to delete `.drafts/monkeypatch.css` when it has applied the change. Blank CSS is refused. |
| `instruction` | `text`, `element` (optional) | A plain message: the agent prompt keys on its "From the jig for" opening. `format_instruction` opens "From the jig for {branch}", lists the **Pick**'s fields when there is an `element`, then gives the text. Blank text is refused. An `element` must be an object with a non-blank string `selector`. Any other field of the wrong shape is left out, not refused. |
| `pick` | `scope`, `element`, `note` (optional) | A `jig.pick` External event. `format_pick` says the user asks for controls for this element, elements like this or this area, by `scope` (`element`, `similar`, `area`). It lists the **Pick**'s fields, then tells the agent to write a **Control set** and wire it in the Monkeypatch. The `element` is checked as for `instruction`, and is required. |
| `controls` | `title`, `changes`, `css` (optional), `note` (optional) | A `jig.controls` External event. `format_controls` lists each change as `--var: from → to;`, with the label when it differs from the var. A change with no `from` reads `--var: to;  (label, was unset)`. It quotes `css` as the wiring. Then it tells the agent to apply each value, decide whether each is a token or a plain number, and delete `jig-controls.json`, `jig-values.json` and the wiring in `monkeypatch.css`. Each change needs a string `var` and `to`. An empty `changes` is refused. |

A create adds its task to the desk whether or not it launches: work the user has just ordered
belongs on the canvas either way. A launch adds its task to the desk too. A second
`POST /api/desk` for an entry already on the desk answers `{}` and raises no notice. A `DELETE`
for a running agent's entry is accepted, but the canvas keeps drawing the node until the agent
stops.

### The host owns the control plane

The commands that write to the child are pure relays: `agent.approve`, `agent.deny`,
`agent.answer`, `agent.say`, the `say` a `document.requestChanges` sends, and each `say` a
`worktree.comment` or a `worktree.feedback` sends. The server validates, asks the host, and returns. It builds no
reply of its own.

This works because the host records the `control_response` it writes onto the child's event
stream, so the wait resolves when that event arrives on the attach stream, like any other. A
`say` is not recorded: the child replays a user turn itself.

Two things follow. An answer made anywhere reaches the UI, `mael agent approve` included. And the
server holds no opinion about how a wait is answered, so the reply shapes live in one place, the
daemon.

A wait can also end with no answer at all — see `CONTEXT.md`, "Stale prompt". A turn's `result`,
a `control_cancel_request` and an agent exit all end the wait, and the normaliser marks the
transcript item stale. A stale plan review also takes its plan document to the `stale` status,
because the document's review bar reads the document and not the item. Both carry that truth, so
no component has to guess whether a prompt is still live.

### Error codes

The world is validated before the host is asked.

| Code | When |
|---|---|
| `unknown_id` | No agent, task or document has that id, or no desk entry does |
| `agent_exited` | The agent has exited |
| `not_waiting` | The agent has no pending request |
| `stale_request` | The request id is not the pending one |
| `wrong_wait_kind` | An answer to a permission, or an approve of a question. A deny suits every kind |
| `stale_version` | The document version is not current, or a task or a comm changed after an edit of its text began |
| `voice_unavailable` | No OpenAI key resolves for **Voice mode**. 409. See "Voice" |
| `push_unavailable` | The server has no **Push notification** sender. 409. See "Push notifications" |
| `too_large` | A voice clip over 25 MB. 413. An attachment over its cap is still `invalid` |
| `upstream_failed` | OpenAI refused a voice call, or could not be reached. 502 |
| `cannot_update` | `self.update` on a development build, or `mael self update --detach` refused; the message carries its stderr. 409 |
| `language_server_failed` | A worktree's **Language server** did not start, crashed or did not answer. The status is 502 |
| `unreachable` | A **Remote host** is offline or did not answer, or a delegated agent's **Parent server** did not answer. 502 |
| `forbidden` | A state-changing `/api` request whose `Origin` is not this server's, a key whose scope does not permit the route, or a cookie from an origin that is not a **UI origin**. 403 |
| `auth_required` | No credential, an unknown key, or no live **Sign-in**. 401. See "Authentication" |
| `passkey_pending` | The sign-in names a **Pending passkey**. 403 |
| `secret_store_locked` | A write to the locked **Secret store**, or a **Script** that needs a value from it. 409. See "The Secret store" |
| `wrong_passphrase` | A passphrase that does not open the **Secret store**, on an unlock, a verify or a grant. 403 |
| `wrong_passkey` | A **Passkey unlock** whose passkey has no copy of the store key, or whose PRF output does not open it. 403 |
| `no_grant` | A finish by a passkey with no **Secret grant** in this server's memory. 409. See "The Secret store" |
| `invalid` | Anything else: an empty reason, a task that is not actionable, an out-of-scope command, or a driving command on a subagent (`X.1 is a subagent of X; drive X`) |

`wrong_wait_kind` reads the kind off the request the reply names, never off the agent's state —
see `CONTEXT.md`, "Wait kind". A question and a permission open together are each answerable. When
the transcript no longer holds the item, the server sends the reply and lets the host judge it.
The log is a bounded ring, so refusing would strand a wait nobody could answer.

The host's own refusals map to the same codes: "no such agent" to `unknown_id`, "has exited" to
`agent_exited`, "not waiting" to `not_waiting`, "not waiting on a question" to `wrong_wait_kind`,
anything else to `invalid`.

## Remote hosts

`cli.build_orchestrator` makes the server's `IdSpace` from `host_name:`, and one `RemoteHost` for
each entry in `hosts:`. The `Orchestrator` runs each host's `run` beside its pollers. `run` holds
the remote host's `GET /api/events` stream open. A `reset` whose `idPrefix` is the host's name
sets it online, and a drop sets it offline. Each flip publishes the `host` entity, whose
`remoteHosts` list says which host is online.

Each `reset` and `change` from the remote host runs `_remote_changed`, which merges that kind's
list into the world. These middlewares sit in front of every handler, in this order:

| Middleware | Does |
|---|---|
| `auth_middleware` (`auth.py`) | Refuses an `/api` request with no credential its route accepts. It runs before the forward, so this server admits each request it forwards. See "Authentication". |
| `_same_origin` | Refuses a state-changing `/api` request whose `Origin` is not this server's, with `forbidden`. |
| `_host_owned` | Forwards a request for an id that a remote host owns, on the routes in `HOST_OWNED_ROUTES`, to that host. Resolves a bare agent or worktree id to this server's own prefix. |

See [remote-hosts.md](remote-hosts.md) for the merge, the dispatch and the delegated launch.

## Running it

```bash
uv run mael-orchestrator serve                         # http://127.0.0.1:8765
uv run mael-orchestrator serve --port 3072 --log-level warning
mael env start                                         # in this repo: web and orchestrator together
```

The server is one aiohttp app, built by `routes.build_app`. It binds the port first, so a port
in use fails at once, then reads every source once, then serves.

The agent host is the daemon `MAEL_AGENT_ROOT` names, so a worktree's orchestrator talks to that
worktree's daemon. There is no flag for it.

The first command that needs the agent host starts one, as `mael agent` does.

## Diagnostics

The server writes timestamped logs to stderr. Under `mael env` that stream lands in
`~/.maelstrom/logs/<project>/<worktree>/orchestrator.log`, which `mael env logs` tails.

| Level | What it carries |
| --- | --- |
| `debug` | Everything below, plus aiohttp's and asyncio's own detail. Maelstrom logs nothing at this level yet |
| `info` | Every shell-out, as `mael_common.shell` records it |
| `warning` | A refused attach, a missing backlog marker, an unreachable host, a loop stall |
| `error` | A failed refresh, a failed command, and anything that escapes a task |

`--log-level` sets it; the default is `info`.

```bash
uv run mael-orchestrator serve --log-level warning     # drop the per-command trace
mael env logs orchestrator                             # tail the running server
```

Two rules keep the file worth reading:

- **The log is appended, never truncated.** A service that dies is restarted at once. A restart
  that truncated the log destroyed the record of the crash that caused it. A restart rolls the
  log over at 20 MB instead, keeping the previous file as `.log.1`, so growth stays bounded
  without losing the run before.
- **The HTTP access log stays off.** The notice stream pings every client every 15 seconds, so an
  access line per request would bury what the log is read for.

Logging is configured in `cli.setup_logging`, not in `build_app`. The test suite runs
the real app, and a global logging setup inside `build_app` would follow it into every test.

### Audit log

The server appends one **Audit record** to `<notebook root>/audit.jsonl` for each `POST`, `PUT`,
`PATCH` or `DELETE` under `/api/`. A `GET` writes none. The `_audit` middleware writes it after
the request answers. It is first in `build_app`'s middleware list, so a refusal and a forward to
a **Remote host** are recorded too.

| Field | What it holds |
| --- | --- |
| `ts` | The time, UTC, ISO 8601 |
| `source` | `http` |
| `method`, `path` | The request line |
| `route`, `params` | The route template and its path params: `/api/agents/{id}/say`, `{"id": "new1"}` |
| `peer` | The IP address of the connection. This is the trusted caller |
| `forwardedFor` | `X-Forwarded-For`, as sent. A client can forge it, so it is kept apart from `peer` |
| `userAgent`, `origin` | The `User-Agent` and `Origin` headers |
| `status` | The HTTP status of the reply. `null` when the client hung up before the reply |
| `forwardedTo` | The **Remote host** the request went to, when it was forwarded |
| `operationId` | The **Operation** the request began, when it began one |
| `script` | The name of the **Script** the request ran |

A handler adds a field with `audit.audit_note(request, **fields)`. No request body is recorded:
a message or a prompt can be large and private, and the transcript holds it.

A launch or a free agent start answers `202` before its agent exists. So the request's record
names the operation, and the operation writes a second record when it learns its agent:
`{"source": "operation", "operationId", "kind", "agentId"}`.

A forward appends the peer IP to `X-Forwarded-For`. So the Remote host's record names the
browser, and its `peer` names the parent server.

The file rolls over at 10 MB and keeps 5 old files, `audit.jsonl.1` to `audit.jsonl.5`. Its mode
is `0600`. Each record is also one `info` line in the server log. A record that cannot be written
logs a warning, and the request answers as it would without it.

To find the request that started an agent:

```bash
log=$MAEL_NOTEBOOK_ROOT/audit.jsonl
op=$(jq -r 'select(.agentId == "new1") | .operationId' "$log")
jq -c --arg op "$op" 'select(.source == "http" and .operationId == $op)' "$log"
```

### Perf log

`cli.py` reads the config's `ui_perf` once at start. When it is `true`, `build_app` gets an `AuditLog` on
`<notebook root>/ui-perf.jsonl`, and the **Perf log** is on. Otherwise it gets `None`.

| Route | Off | On |
| --- | --- | --- |
| `GET /api/host` | `perfLog: false` | `perfLog: true` |
| `POST /api/perf` | `409` `perf_unavailable`, writes nothing | Appends each object of the JSON list as one line, with the server's `ts`, and answers `204` |

A body that is not a list of objects answers `400`. A body over 256 KB answers `413`. Neither
writes. A record that cannot be written answers `204` all the same. The file rolls over at 10 MB
and keeps `ui-perf.jsonl.1` and `.2`. Its records do not go to the server log. Each batch also
gets one **Audit record**, with a `records` count. The UI side and the record fields are in
"Perf log" in `orchestrator-ui.md`.

### Loop stalls

The server has one event loop. A sync call on it — a `subprocess.run`, a `flock`, a `urllib`
request — freezes every client until it returns. `loop_watch.LoopWatch` measures this. It sleeps
100 ms in a loop and records the gap between two wake-ups.

- A gap over 250 ms is a stall. The server logs a warning with the gap and the stack of every task.
- `GET /api/host` serves `loop.maxGapMs`, the longest gap since start, and `loop.lastStallAt`. A
  gap includes the 100 ms sleep, so after the first tick `maxGapMs` is never below 100. It never
  resets, so compare it across restarts.

A change that moves work off the loop shows its effect as a lower `maxGapMs`. The stacks in the
warning show where each task waits after the stall, not the call that blocked. Read them with the
log lines just before the warning to name the blocking call.

`asyncio.to_thread` frees the loop only for Python code, which gives up the Global Interpreter
Lock (GIL) every few milliseconds. One C call keeps the GIL until it returns. `json.dumps` is such
a call, so a large dump stalls the loop from a thread too. The diff route and the transcript
socket's opening frame dump one item per call (`routes._dumps_by_item`), so the GIL can pass
between items. One very large item still stalls the loop for its own dump.

## Open risks

- A partial message can draw unclosed markdown oddly until it closes: `**`, a fence, half a table.

- A launch opens its worktree on the worktree pool. `setup_worktree_for_branch` can take tens of
  seconds, and the launch reply waits for it. Every launch pays that cost, including a reopen.
  Other clients are served meanwhile.
- The host's watcher queue drops the oldest event at 1000. The drop is marked, so the transcript
  shows a gap, but the dropped events themselves are gone. A lost answer is closed on the next
  reconciliation, whether or not the marker arrives.
- Agents started outside the server attach with a 200-event backlog, and link to a task only when
  started with the task's session id.
- A client that connects after the server started gets the transcript the server has built since
  it attached, not the agent's whole history. Reading Claude's own session transcript back through
  the normaliser would fix that, and is not built.
- A resume is a new life of the agent, so the host replays the new child's own output — Claude's
  replay of the conversation — into a transcript that already holds the last life's turns.
- `stop` removes the agent from the host. The server marks it `exited(0)` on the ok reply.
- An agent that stopped before the server started is not in the world, so its node card offers no
  Resume. `mael agent resume <id>` is the only way to bring it back.
