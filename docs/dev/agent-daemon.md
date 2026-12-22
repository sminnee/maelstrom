# The agent daemon

How maelstrom drives a Claude Code agent from outside the terminal it runs in, and answers it
while it waits.

A session in a terminal has no way to receive an answer except through that terminal. The agent
daemon adds that missing half. It runs each agent as a `claude` child on a bidirectional NDJSON
pipe, reads what the agent is doing from its event stream, and writes answers back on the child's
stdin. `mael agent` is the client.

`mael add --daemon`, `mael task run --daemon`, and `mael task next --run --daemon`
start a driven agent, and print `mael agent attach <id>`, which opens a client of it. See
[the harness table](../reference/cli.md#sessions) for the flags and the `--cli` runner.

The daemon owns the pipe, not the terminal. Ctrl-C in `mael agent attach` detaches the client and leaves the
agent running. `mael agent start` makes an agent with no workspace at all, which is what the
orchestrator's own launches do.

## The mechanism

Each agent is a normal `claude` process with different I/O plumbing:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
       --permission-prompt-tool stdio --forward-subagent-text --replay-user-messages \
       --include-partial-messages \
       --append-system-prompt-file <shared>/agent-prompt.md \
       --plugin-dir <shared>/plugins/maelstrom \
       [--permission-mode auto]
```

Because it is the same binary, skills, `CLAUDE.md`, settings, sub-agents, MCP servers, hooks and
`--permission-mode auto` all behave as they do today.

Eight flags matter, and two of them are easy to miss:

| Flag | Why it is needed |
|---|---|
| `-p` | Headless. There is no TUI in this process, and none is wanted. |
| `--input-format stream-json` | Makes stdin a live message channel, not a one-shot prompt. |
| `--output-format stream-json --verbose` | Emits the event stream. `--verbose` is required with this output format. |
| `--permission-prompt-tool stdio` | **Load-bearing.** Tells the CLI that permission prompts reach the host over the pipe. |
| `--forward-subagent-text` | Puts a subagent's text and thinking blocks on the stream beside its tool calls. Without it a subagent's stream shows what it did and never what it said. |
| `--replay-user-messages` | **Load-bearing.** Makes the child echo every `user` turn it reads from stdin back on stdout, marked `isReplay`. Without it a `say` never reaches the transcript. Confirmed against v2.1.261. |
| `--include-partial-messages` | Makes the child send a message in chunks while it writes it, as `stream_event` lines. The session tab draws the partial message from them. See "A partial message" below. Confirmed against v2.1.287. |
| `--append-system-prompt-file` | Teaches the child the markers the orchestrator reads: `<note>`, `<doc-file>`, `<image>`, `<milestone>`, `<link rel="gh-pr">`, `<live-feedback>`, `<user-attention>`. The client names the file in `start` or `resume`. Omitted when no file is named. |
| `--plugin-dir` | One per dir in `plugin_dirs`: the core plugin, so the agent gets the skills of the code that launched it. A dir that is gone is left off. See [Skills and plugins](host-services.md#skills-and-plugins). |

The markers are taught on the launch rather than in a general skill because only a driven agent
has an orchestrator to read one. A skill that loads everywhere would teach the vocabulary to
agents that cannot use it.

The daemon does not know where maelstrom's `shared/` directory is, so the client names the file.
`shared_dir.agent_prompt_file()` finds it. The spawn record keeps the file, so a restore
respawns with it and no client is needed. A file that has gone by then is left off the argv.

`shared/agent-prompt.md` holds the marker contract beside `claude-header.md`. It is named by path
rather than inlined for two reasons: the argv appears in every `ps` line, and `process_table`
scans those command strings for the session id and the driven-agent flags. A path costs a few
characters; the prose would cost a paragraph.

Without `--permission-prompt-tool stdio` a headless agent has nobody to ask. Every "ask" decision
resolves itself, the agent never pauses, and no wait is ever observable. The flag does not appear
in `claude --help` on v2.1.252, but it works.

`--replay-user-messages` is easy to miss for the opposite reason: v2.1.252 echoed stdin user turns
without it, so a fixture recorded then shows the echo with no flag. v2.1.261 echoes nothing
without it.

The daemon holds the child's stdin open for the life of the agent. A closed stdin ends the session
after one turn, which is what a bare `claude -p` does.

## The event vocabulary

Every shape below was recorded from a live agent on v2.1.252 and saved under
`agent-daemon/fixtures/agent_events/`. `agent-daemon/tests/test_agent_model.py` replays those
transcripts through the state machine, so nothing here is designed from an assumed shape.

`mael agent tail --raw ID` records one. The rendered form of `tail` prints only what it has a
line for, which leaves out every `system` event, so a recording uses `--raw`. The daemon's own
`mael_*` markers and its `mael_seq`/`mael_ts` stamp do not appear in the output.

A recording of a parent holds none of its subagents' events, because the daemon routes a
parented event to that subagent's ring. Tail each dotted id as well to capture those.

A recording is the stream, not the child's own output. So a `control_response` the daemon wrote
appears twice: once because the daemon records what it writes, and once because the child echoes
it back. `apply_event` ignores the second, whose `request_id` is no longer the pending one.

### A turn

A turn opens with `system`/`init`, which carries the `session_id`, the model and the permission
mode. Assistant output arrives as `assistant` events. The turn closes with a `result` event
carrying `total_cost_usd`, `subtype` and a `usage` block.

The two numbers on that event mean different things. `total_cost_usd` is the session's, so the
row replaces it. `usage` is the turn's, so the row adds it: `tokens` on the agent row is the
running sum, and `agent_wire.tokens_of` is the one reader of the block. It counts cache reads
and cache writes as well as input and output. Those are billed: a total without them
under-reports a long session by most of its weight.

That sum says how much work the session has done, and it is not how full the context is. A turn
re-reads its whole prompt from cache on each request, so the same context is counted again every
time and the total runs past any window. `context_tokens` is the occupancy figure, and it comes
off `assistant` events instead, where `usage` sits under `message` and describes the one request
that event answers. `agent_wire.context_of` reads it, summing `input_tokens`,
`cache_read_input_tokens` and `cache_creation_input_tokens` — `output_tokens` is out, being what
the model wrote rather than what the prompt held. A `result`'s `usage` cannot answer this: it
sums the turn's requests, so its cache counts exceed the context the agent holds. Each reading
replaces the last, so the number advances mid-turn and falls when the agent compacts.

The daemon does the summing, so the total is its own count since it took the agent. A daemon
restart rebuilds `AgentState` and the total starts again at 0, where `total_cost_usd` comes back
from the host's own report on the next `result`. An attach does not double it: the backlog it
replays is already in the row the total was seeded from, so only a live turn adds.

A subagent's tokens are in neither of those figures. **A subagent emits no `result`**, so the
parent's `usage` covers the parent's own requests and nothing else. The subagent's spend is only
in its own `assistant` events, where `parent_tool_use_id` is set, and
`agent_model._count_subagent_usage` sums it there.

That sum is **deduplicated by `message.id`, last reading wins**. One request produces two
`assistant` events when its answer holds both a text block and a `tool_use` block, and both carry
the whole `usage`. Adding each event would count nearly every request twice. Across ids the sum is
right, because each id is one request — unlike a parent's `assistant` events, which re-read one
growing prompt and are a level rather than a total. Last-wins rather than first-wins because a
partial block reports a low `output_tokens` and the final block for that id carries the real count.

The running total lives on `AgentState.subagent_tokens`, on the parent, not on the subagents:
`SUBAGENT_LIMIT` evicts a subagent and the tokens it spent were still spent. The parent's own
total and this one are disjoint, so their sum is the tree's. There is no price table, so a
subagent's spend is reported in tokens and never in dollars — `cost` on any row is the host's
figure, which is parent-only.

The orchestrator re-reads all three numbers off the row on every poll, not only when it adopts
the agent — otherwise an agent adopted before its first turn, off a synthesised launch row that
carries none of them, reads 0 until a `result` the server itself saw. Spend and size are taken as
the larger of the row and what the world holds, because they only climb within one agent: a poll
can carry a row the host stamped before a turn the stream has already delivered, and taking it
flat would walk them backwards between polls. Occupancy is taken as it stands, because it is a
level and a compact is meant to drop it.

### A compact

A finished compaction emits `system`/`compact_boundary`. It is the only event that says a compact
finished, and `agent-daemon/fixtures/agent_events/compact.jsonl` records one:

```json
{"type": "system", "subtype": "compact_boundary",
 "session_id": "6c2d726e-…", "uuid": "5e2827bd-…",
 "compact_metadata": {"trigger": "manual", "pre_tokens": 23238, "post_tokens": 3046,
                      "cumulative_dropped_tokens": 20192, "duration_ms": 10915},
 "logical_parent_uuid": "83b8fa43-…"}
```

**The stream spells these fields in snake_case where the session transcript spells them in
camelCase.** Reading the transcript spelling off a stream event yields `None` from every field and
fails silently. The wire is camelCase, so `normalise.py` converts them.

`post_tokens` is the new occupancy. `apply_event` takes it there rather than waiting for the next
`assistant` event, because an agent may never speak again after compacting. `0` is a real
occupancy, so the guard is on the field being absent.

`trigger` is `"manual"` or `"auto"`. Both take the same path: the field is recorded on the item,
and nothing dispatches on it, so an autocompact nobody clicked for is reported like any other.

**A refusal ends its turn as a success does.** Too short a conversation is answered with
`<synthetic>` assistant text, `"Not enough messages to compact."`, and then `result`/`success`.
So nothing may read "the turn ended" as "the compact finished". Two events tell them apart:

- A real compact emits its boundary before that turn's `result`.
- Each compact first emits `system`/`status` with `"status": "compacting"`, then a second
  `status` with `compact_result`. That is `"success"`, or `"failed"` with the reason in
  `compact_error`.

### The account's budget

`rate_limit_event` carries how much of the account's budget is spent. It arrives on its own
cadence as a turn runs, not once per turn:

```json
{"type": "rate_limit_event",
 "rate_limit_info": {"status": "allowed", "rateLimitType": "five_hour",
                     "unifiedWindows": {
                       "five_hour": {"utilization": 0.07, "resetsAt": 1788241800},
                       "seven_day": {"utilization": 0.24, "resetsAt": 1788480000}}}}
```

Two things the shape does not say. `utilization` is quantised to whole percent by the source,
so a reader shows what it was given and never a finer figure. And the event fires throughout a
window, not only near its end — the recorded fixtures carry readings from 5% up. Claude Code's
own UI shows usage only from 75%, but that is a rule in that client, not a gate on the event.

`apply_event` reads it onto `AgentState.usage` and leaves `status` alone: it is a fact about
the account, not about what this agent is doing. One account spans every agent on the machine,
so `list` reports the freshest reading across them once rather than per row, and the
orchestrator publishes it on the one `Host` entity.

Maelstrom does not copy that 75% rule. Its UI colours the reading by pace, not by the spend:
the budget quotient in `CONTEXT.md`. That works because the window lengths are nominal — five
hours and seven days — so the start is read back from `resetsAt` even though the event names
only the end. A window that ever ran short would make the elapsed time over-report, which
shrinks the quotient and errs toward quiet.

### A wait

Every wait — a permission ask, a question, a plan review — arrives as one event shape:

```json
{"type": "control_request", "request_id": "bf4483ca-…",
 "request": {"subtype": "can_use_tool", "tool_name": "WebFetch",
             "input": {"url": "https://example.com"},
             "description": "https://example.com",
             "permission_suggestions": [{"type": "addRules", …}],
             "tool_use_id": "toolu_01X1…"}}
```

A permission ask can also carry `permission_suggestions`: the lasting allows the agent offers.
See "The replies".

The agent blocks until a `control_response` echoing that `request_id` arrives. The tool name says
which kind of wait it is:

| `tool_name` | State | Answer with |
|---|---|---|
| `AskUserQuestion` | `awaiting-question` | `mael agent answer <id> <choice>` / `deny <id>` |
| `ExitPlanMode` | `awaiting-plan-review` | `mael agent approve <id>` |
| anything else | `awaiting-permission` | `mael agent approve` / `deny <id>` |

`answer` works only on `awaiting-question`. A non-question wait carries no question text, so an
answer would go out as an empty map, which the agent reads as no answer at all. The daemon
refuses instead of resolving the wait wrongly.

`deny` works on every kind. A denied question reaches the agent as a refused tool call, and the
agent continues its turn without an answer.

A question and a plan review also carry `requires_user_interaction: true`. A plain permission ask
does not.

`AskUserQuestion` and `ExitPlanMode` are only in the agent's toolset when the child inherits no
parent Claude session. A `claude` spawned from inside another Claude session gets a reduced tool
list, so probe these shapes from a plain shell.

### The replies

Every reply shares one envelope. The `request_id` must match the request, and `updatedInput` is
not optional — the CLI runs the tool with whatever it carries.

Approve a call as proposed by echoing its input back:

```json
{"type": "control_response",
 "response": {"subtype": "success", "request_id": "bf4483ca-…",
              "response": {"behavior": "allow",
                           "updatedInput": {"url": "https://example.com"}}}}
```

Approve it and tell the agent not to ask again by adding `updatedPermissions`. The daemon sends
back the `permission_suggestions` that `agent_wire.remember_label` can name, and drops the rest,
so the button never grants more than its label says. This is the update the TUI's "Yes, and
don't ask again" applies, such as an `addRules` to `localSettings`:

```json
{"response": {"response": {"behavior": "allow",
   "updatedInput": {"url": "https://example.com"},
   "updatedPermissions": [{"type": "addRules", "destination": "localSettings",
                           "behavior": "allow",
                           "rules": [{"toolName": "WebFetch",
                                      "ruleContent": "domain:example.com"}]}]}}}
```

`approve` with `remember: true` sends this reply. It fails with "offers no remember" when the
wait is not a permission ask, or when the suggestions name nothing.

A `setMode` suggestion for `acceptEdits` reads "Allow edits this session". Replaying it moves
the agent to `acceptEdits`, which is not one of the three permission modes.

Deny it with a reason, which reaches the agent verbatim as the tool result:

```json
{"response": {"response": {"behavior": "deny", "message": "no network access"}}}
```

Answer a question by adding an `answers` map to `updatedInput`, keyed by each question's own
text:

```json
{"response": {"response": {"behavior": "allow",
   "updatedInput": {"questions": [...],
                    "answers": {"Which colour do you prefer?": "Green"}}}}}
```

The `answers` key is the part that is not guessable. Allowing an `AskUserQuestion` without it is
not a neutral approval — the agent reads it as "the user did not answer the questions" and moves
on.

### Interrupting

An interrupt is the one message the host sends that is not a reply. It is a `control_request` of
its own, so it carries its own `request_id`:

```json
{"type": "control_request", "request_id": "b2724f71-…",
 "request": {"subtype": "interrupt"}}
```

The child answers it, then closes the turn:

```json
{"type": "control_response", "response": {"subtype": "success",
 "request_id": "b2724f71-…", "response": {"still_queued": []}}}
{"type": "user", "message": {"role": "user",
 "content": [{"type": "text", "text": "[Request interrupted by user]"}]}}
{"type": "result", "subtype": "error_during_execution", "is_error": true, …}
```

The turn ends `idle`, and the agent is still there to take the next message. Recorded in
`agent-daemon/fixtures/agent_events/interrupt.jsonl`.

The daemon takes an interrupt while the agent's status is `processing` or a wait. It also takes
one while the child writes the first message of a turn. The status reads `idle` through that
window, because a chunk of a partial message does not move it, but the text is already on screen.
`Agent.writing` holds that fact, from the agent's first chunk to the turn's `result`. Between the
user turn and that first chunk the daemon still refuses an interrupt.

An interrupt does not answer a request the child is blocked on. So the daemon denies a pending
wait first, with the reason `Interrupted by user`, and the child returns that denial as the tool
result before the interrupt lands. Recorded in
`agent-daemon/fixtures/agent_events/interrupt-while-waiting.jsonl`.

### Changing the permission mode

A mode change is the second message the host sends that is not a reply, and the only one whose
answer the daemon reads:

```json
{"type": "control_request", "request_id": "spm-1",
 "request": {"subtype": "set_permission_mode", "mode": "acceptEdits"}}
```

The child answers, then announces the mode it is now in:

```json
{"type": "control_response", "response": {"subtype": "success",
 "request_id": "spm-1", "response": {"mode": "acceptEdits"}}}
{"type": "system", "subtype": "status", "status": null,
 "permissionMode": "acceptEdits", …}
```

A mode the child does not know comes back with `subtype: "error"` instead. So the daemon waits
for the answer: reporting a refusal as a change would leave the spawn record, the list row and
the teleport footer all naming a mode the agent is not in. The daemon waits 10 seconds, then
fails the command.

`system`/`status` is the only thing any surface reads the mode from. The child also sends one
when it changes mode by itself — approving an `ExitPlanMode` leaves plan mode with nobody asking.
Recorded in `agent-daemon/fixtures/agent_events/plan-review.jsonl`.

maelstrom's three modes are `plan`, `normal` and `auto`. `WIRE_MODE` in `agent_wire.py` maps
them to claude's words, and nothing else spells `default`.

### Sending a message

A follow-up message is a plain user turn on stdin. The opening prompt uses the same shape:

```json
{"type": "user", "message": {"role": "user",
 "content": [{"type": "text", "text": "also update the README"}]}}
```

A message can carry images. Each one is a base64 block ahead of the text:

```json
{"type": "user", "message": {"role": "user", "content": [
  {"type": "image",
   "source": {"type": "base64", "media_type": "image/png", "data": "iVBORw0…"}},
  {"type": "text", "text": "what is wrong with this screen?"}]}}
```

The model sees the image on the turn it arrives, rather than after choosing to read a file. A
very small image is refused by the API as unprocessable -- a 2 by 2 PNG was, a 200 by 200 one was
not -- so probe this shape with a realistic one rather than the smallest file you can build.

An image with no words is a message in its own right, so the text block is dropped when the text
is empty.

A task cannot use this path. `build_prompt` returns a string, so a task's images travel as
`{{MAEL_TASK_DIR}}` refs in its content, and the agent reads them with `Read`. See
[the orchestrator server](orchestrator-server.md) for where the bytes are stored.

### Running a shell command

A shell command is the user's, not the agent's: the host runs it and gives the agent the output
as context. `mael agent run`, a `!` line in teleport, and a `!` line in the orchestrator UI all
reach the same `run` command.

The daemon runs it, because the daemon is where the agent's working directory is. A surface that
ran the command itself would need to learn that directory and keep it fresh, and the orchestrator
server would run it on the wrong machine once the agent host moves.

The daemon does not hand a `!` line to Claude Code. Headless Claude Code has no `!` of its own: in
stream-json mode the line reaches the model as an ordinary prompt, and the model decides whether
to run it with its `Bash` tool. That puts the permission mode in front of the user's own command,
and costs a model round trip before the command runs.

The daemon runs the command first. Then it sends the agent **one user turn of two text blocks,
in the tags Claude Code's own `!` writes**:

```json
{"type": "user", "message": {"role": "user", "content": [
 {"type": "text", "text": "<bash-input>git status</bash-input>"},
 {"type": "text", "text": "<bash-stdout>On branch main</bash-stdout><bash-stderr></bash-stderr>"}]}}
```

It is one turn because each stdin user turn starts a model turn. Two turns would get a reply to
the bare command before the agent sees the output. The normaliser still reads the older two-turn
shape — see [orchestrator-server.md](orchestrator-server.md#a-shell-command).

Both output tags are always present, and empty when unused.

Four consequences worth knowing:

- **The UI shows no running card.** The turn arrives after the command ends, so the shell item
  appears already done. The `run` call blocks until the command ends, so the console still waits
  on it.
- **The agent replies.** The turn starts a model turn like any other, and the reply reads the
  output. Maelstrom neither suppresses that reply nor counts on it.
- **There is no exit code on the wire.** The CLI declares a `bash-exit-code` tag and emits it in
  none of the recorded transcripts, so neither does the daemon. A failing command reaches the
  agent as `<bash-stderr>` text, which is what it already reads.
- **The turn is not recorded**, for the same reason a `say` is not: the child echoes every stdin
  user turn itself. That echo needs `--replay-user-messages` — see the flag table above.

Output is capped per stream at the same bound a retained message keeps, and the command is
killed after 30 seconds — the process group, so a pipeline dies whole. A timeout reaches the
agent as `<bash-stderr>` text, and the caller still sees `{"ok": true}`: there is no exit code
on this format to say otherwise. One command runs per agent at a time, and a second is refused
rather than queued, so no client can starve the loop every agent shares.

The turn goes out after the command ends, so the daemon checks the child's stdin first. A child
that will not take a message is refused, and the command does not run. A child that closes its
stdin while the command runs gets an error that says the command ran, because its output is lost.

The command runs with the daemon's own privileges, and there is no allowlist. That is
deliberate: the feature is "run what the user typed", and a filter would break it while only
looking like safety. So the socket's mode is the whole boundary, and the daemon sets it —
`0600` on the socket, `0700` on the root. Resting it on `~/.maelstrom` happening to be `0700`
would leave the boundary one `mkdir` from gone. Every command also reaches the `mael_common.shell` logger,
so what ran stays answerable afterwards. This is not a sandbox.

## The layers

The daemon spans three packages of the uv workspace: `mael_common`, `mael_agent` and
`mael_daemon`. [architecture-patterns.md](architecture-patterns.md#the-packages) maps them, and
each follows the three layers described there.

In `mael_agent`:

- `agent_wire.py` — the wire contract. Every name a client needs to build a request or read a
  reply: the statuses and modes, the
  stream markers, the `list` scopes, the request payloads, the reply builders, the token counts,
  and the row and detail shapes as `TypedDict`s. No I/O, no clock, no subprocess.
- `agent_transport.py` — the transport trio, mirroring `cmux/client.py`: an `AsyncDaemonClient`
  Protocol, the real `SocketAsyncDaemonClient`, and two fakes: `RecordingDaemonClient` records
  commands, and `ScriptedAsyncDaemonClient` also plays scripted rows and attach streams.

In `mael_daemon`:

- `agent_model.py` — the daemon's pure model. The `apply_event` reducer, the `build_agent_row`
  and `build_agent_detail` renderers, the argv, and the spawn record. No I/O, no clock, no
  subprocess.
- `agent_server.py` — the daemon. Child processes, the control socket, and `AgentDaemon.handle`.
- `cli.py` — `mael-agent-daemon`: `serve`, `status`, `reconcile`, `gc` and `list`.

The client CLI is `cli/src/mael_cli/agent_cli.py`. It parses flags, sends one command, and prints
the reply.

The daemon drives Claude Code agents only. The Codex harness is orchestrator code:
`orchestrator-api/src/mael_orchestrator/codex_bridge.py` and `codex_daemon.py`. The orchestrator builds a
`CodexDaemonClient` as a second `AsyncDaemonClient`, beside the one for this daemon.

`CodexDaemonClient` fans the connection-wide app-server stream out by thread id.
[codex-app-server-events.md](codex-app-server-events.md) is the contract.

### The id prefix and the parent

The daemon keeps bare ids and has no part in remote hosts. The orchestrator's `DaemonRouter` adds
and removes the server's **Id prefix**, and keeps a delegated agent's `parentUrl` and `taskId` on
its record. See [remote-hosts.md](remote-hosts.md#the-id-prefix).

Import-linter contracts hold the split; see
[architecture-patterns.md](architecture-patterns.md#the-packages). The `mael` CLI meets the
daemon only at the wire contract.

`agent_model.py` holds no I/O at all, so replaying a transcript through `apply_event` gives the
same state every time, with no subprocess and no socket. `agent-daemon/tests/test_agent_model.py`
does exactly that against the recorded fixtures.

The state comes from observed events, not from hook inference. So an interrupt is visible, rather
than leaving a session stuck in `processing` until a timeout decides it is stale.

## When an agent dies

The event stream ending is the only notice the daemon gets that a child has gone. The agent then
moves to `exited`, every attached client gets the `mael_agent_exited` marker, and
`mael agent list` shows the exit code:

```
id        state      waiting_on  last_message               cwd
0efb3469  exited(1)              Running the test suite now  /private/tmp
```

Every command that writes to the agent refuses against an exited agent. Writing to a closed stdin
succeeds silently, so without that refusal `mael agent answer` would report success against a dead
process. `stop`, `show`, `tail` and `attach` send the agent nothing, so they still work — and
`show` is how you find out why it died.

`resume` is the one command that wants an exited agent. It refuses a running one: two children on
one session id would fight over one transcript.

### Ending an agent

Every child runs in its own session, so it leads a process group of its own. Ending an agent is
an escalation against that group: `stop` closes the child's stdin first, which a driven `claude`
is meant to notice; a child still there after 5 seconds gets SIGTERM to its group, and one still
there 3 seconds after that gets SIGKILL to its group. A pump that fails unexpectedly skips the
stdin step and goes straight to the signals. Signalling the group rather than the pid is what
takes the child's hooks, MCP servers and tool shells with it: a `proc.kill()` reached the child
alone and left the rest running on a dead pipe.

The daemon's own shutdown, whether from `mael env stop`'s SIGTERM, a `systemctl --user restart`
or a foreground `serve`'s Ctrl-C, stops every child this way. It leaves every record `running`,
so the next daemon resumes them. It also ends each attach stream with no `mael_agent_exited`
marker: the agent did not exit, so a follower reads a lost stream and attaches to the next daemon.

The children are outside the daemon's process group, so a signal to the group does not reach
them. Under systemd they are in the daemon's cgroup. The agent-daemon unit therefore sets
`KillMode=mixed`: a stop sends SIGTERM to the daemon only, and the daemon's handler stops each
child. systemd sends SIGKILL to what is left in the cgroup after the daemon exits. With the
default, `control-group`, the children get SIGTERM at the same time as the daemon, and a child
that exits before the handler runs is recorded as an exit. The unit also sets
`OOMPolicy=continue`: when the OOM killer kills one `claude`, the unit and the other agents keep
running. The killed agent shows as exited, with Resume.

## Running it

One daemon serves one *daemon root*: the directory holding its socket, its lock, its pid file,
its log and its `agents/` spawn records. Every environment names its own root in
`MAEL_AGENT_ROOT`, so one environment's agents never mix with another's.

```bash
mael agent start ~/Projects/maelstrom/maelstrom-alpha --prompt "run the tests"
mael agent start . --session-id <uuid>                # pin the session to resume later
mael agent resume a1b2c3d4                            # start an exited agent again
mael agent list
mael agent show a1b2c3d4
mael agent answer a1b2c3d4 "Green"
mael agent approve a1b2c3d4
mael agent deny a1b2c3d4 --reason "not on a public network"
mael agent say a1b2c3d4 "also update the README"
mael agent run a1b2c3d4 "git log --oneline -3"   # give it a command's output
mael agent interrupt a1b2c3d4                         # abandon the turn, keep the agent
mael agent tail a1b2c3d4
mael agent attach a1b2c3d4
mael agent stop a1b2c3d4

uv run mael-agent-daemon status                       # which daemon is answering, and whose code
uv run mael-agent-daemon list                         # every record: pid, alive, held, mismatch
uv run mael-agent-daemon reconcile                    # what gc would do
uv run mael-agent-daemon gc                           # kill strays and duplicates, write off records at the resume limit
```

`mael-agent-daemon` is not part of `mael`; see
[cli.md](../reference/cli.md#the-agent-daemon).

`mael agent list --json` emits the rows as JSON.

### Starting a daemon

Two things start one, and nothing else does: the OS supervisor runs the production daemon, and
`mael env start` runs a worktree's:

```bash
mael self restart agent-daemon       # the production daemon, on ~/.maelstrom/state/daemon
mael env start                       # this worktree's daemon
mael env restart agent-daemon        # replace a worktree's daemon holding stale code
```

The production daemon is the `agent-daemon` host service. The OS supervisor runs
`mael-agent-daemon serve` from the current release, and starts it again when it exits. Its log is
`~/.maelstrom/logs/service/agent-daemon.log` on macOS, and the journal on Linux. See
[host services](host-services.md).

A worktree's daemon is a service of its environment, so its lifetime is the environment's, and
`mael env stop` takes the daemon and its agents with it. The service writes to
`<root>/agent-daemon.log`.

No `mael agent` command, session launch or orchestrator poll starts a daemon. Each reports the
root it looked for and both ways to start one:

```
No agent daemon on /Users/you/.maelstrom/state/daemon. Run `mael self restart`
(the production daemon) or `mael env start` (this worktree's).
```

### The daemon root

Everything a daemon owns lives under one directory:

| Path | What |
|---|---|
| `<root>/agent-daemon.sock` | The control socket |
| `<root>/agent-daemon.lock` | The exclusive lock, held for the daemon's life |
| `<root>/agent-daemon.pid` | The serving daemon's pid, written after the lock is taken and removed at shutdown |
| `<root>/agent-daemon.log` | Where a detached daemon writes |
| `<root>/agents/` | One spawn record per agent |

`MAEL_AGENT_ROOT` names the root, and nothing else does. There is no default and no `--root`
flag, so a daemon cannot be started on a root its environment does not own. The socket, the log
and the records used to be three independent variables,
so a daemon could be pointed at one directory's records over another directory's socket, and two
daemons could share the records that make them spawn. One root, with one daemon per root, is
what makes a session belong to exactly one daemon.

A second daemon on the same root refuses to start. An exclusive `flock` on the lock file, held
for the daemon's life, is what makes that true: a liveness probe is a check-then-act, so two
daemons can both find the socket free, and the loser then binds a path no client can reach while
it still holds its children. A stale socket file left by a killed daemon refuses connections, so
it reads as free and is replaced; the kernel releases that daemon's lock when the process dies.

### A sandbox can deny the socket

A sandbox allows a Unix domain socket only if the socket is on its allowlist, and the daemon
socket usually is not. The connect then fails with `EPERM`, and the agent daemon is alive the
whole time.

Two error messages tell the two cases apart:

| The connect fails with | The reply says | It means |
| --- | --- | --- |
| `ENOENT`, `ECONNREFUSED` | `No agent daemon on <root>` | No daemon holds this root |
| `EPERM`, `EACCES` | `Cannot connect to the agent daemon socket at <path>: permission denied` | A daemon may hold this root, and something refused the connect |

The split matters beyond the wording. `mael-agent-daemon gc` reads the `No agent daemon on`
marker as "no daemon holds these agents", then falls back to the spawn records and kills the
strays it finds. Under a denial that reasoning is wrong: the daemon still holds those agents. So
a denial never carries the marker.

`mael self setup` adds `mael task:*` to `sandbox.excludedCommands` in
`~/.claude/settings.json`, so the launch verbs run outside the sandbox. Run it on a machine
that still shows the denial.

### Which daemon is answering

A daemon holds the modules it imported at start, for days. So a command from a worktree is
served by whatever code the daemon started with, which is usually `_main`'s. That has produced a
bug that looked like the feature under development: a daemon running older code deleted a spawn
record.

`mael-agent-daemon status` answers it:

```
root:     /Users/sminnee/.maelstrom/state/daemon
socket:   /Users/sminnee/.maelstrom/state/daemon/agent-daemon.sock
pid:      59360
version:  0.1.2
source:   /Users/sminnee/Projects/maelstrom/_main
specs:    /Users/sminnee/.maelstrom/state/daemon/agents
started:  2026-09-05 14:47 (3h ago)
agents:   5
```

`source` is the field that matters: it names the worktree the serving code came from. A daemon
holds the modules it imported at start, for days, so a command from a newer tree is served by it
silently. That has produced a bug that looked like the feature under development.
`mael self restart agent-daemon` replaces the production daemon when it holds stale code, and
`mael env restart agent-daemon` replaces a worktree's.

A daemon too old to answer `ping` has no identity to print, so `status` fails with that same
advice rather than reporting the daemon's own confusion. A daemon that does not know `ping`
predates it by construction.

### A daemon per environment

Every environment runs a daemon of its own, on its own root. A worktree that runs
orchestrator/web is testing changed code; if that change touches the agent protocol, driving the
daemon another environment holds is the bug rather than the accident.

maelstrom's own `.maelstrom.yaml` declares it as an ordinary service:

```yaml
services:
  agent-daemon:
    command: uv run mael-agent-daemon serve
```

The root comes from the project root's `.env`, which each worktree's `.env` is substituted from:

```bash
MAEL_AGENT_ROOT=~/.maelstrom/daemons/${WORKTREE}
```

`serve` reads the root from the environment and takes no `--root` flag, so a daemon cannot be
started on a root its environment does not own.

```bash
mael env start                     # this worktree's services, the daemon among them
mael env stop                      # takes the daemon and its agents with it
```

`_main` is a worktree name like any other, so the same line gives `_main`'s environment
`~/.maelstrom/daemons/_main`. That is not the production daemon: the `agent-daemon` host service
runs that one, on `~/.maelstrom/state/daemon`.

Each root holds its own spawn records, so one environment's daemon cannot restore the records
another holds and start a second `claude` on each of its sessions.

`mael agent list` names what each waiting agent waits on, which is the point of the whole
mechanism:

```
id        state                 waiting_on                   last_message              cwd
0c35d123  idle                                               Both tests pass now.      ~/…/alpha
1761dcf6  awaiting-question     Which colour do you prefer?  I need one decision …     /private/tmp
0b2f5f5b  awaiting-plan-review  ExitPlanMode                 **Context:** Create a …   /private/tmp
```

`last_message` is what the agent last said, cut to one line. Without it two working agents look
identical, because a state and a wait kind say only that both are busy. The row also carries
`last_message_at`, which says when — not a column here, but read by `--json` and the
orchestrator UI.

`last_note` is what the agent said it is *doing*, from the `<note>` it wrote, and `last_note_at`
says when. A note answers what a last message only hints at, so the column stands beside it. See
`CONTEXT.md`, **Note**.

`<note>` is the one marker the daemon reads. It scrubs the syntax of the rest —
`<doc-file>`, `<image>`, `<milestone>`, `<user-attention>` — by shape, without knowing a single
name: any lowercase tag, opening or closing, outside a fenced code block. The vocabulary belongs
to the orchestrator, which owns the business model, so a name list here would leak every marker
the orchestrator gained afterwards into `last_message`. The note is the sanctioned exception
because `last_note` is a daemon row field, and reaching the orchestrator for a column the daemon
renders itself would invert the layering it protects.

The scrub takes the tags and keeps what they wrapped, so a `<milestone>` leaves the bare word it
named and a `<details>` leaves its body. Keeping the body is what makes a nameless scrub safe:
cutting it would need to know where each marker ends, and no shape tells a marker pair whose body
is arbitrary markdown from a `<section>` an agent wrote as prose. Guessing there deletes the
agent's own paragraphs. The residue is a stray word in a column that is one line long and
truncated anyway.

### Showing one agent

`mael agent show <id>` prints one agent in full: what it last said, every option of a question with
its description, the plan text of a plan review, and the command that answers the wait.

```
id:       1761dcf6
state:    awaiting-question
session:  ce84c0ca-c8e1-41ed-a05f-f7fd3e5c6ec5
cwd:      /private/tmp
model:    claude-opus-5

I'll ask about your colour preference.

Colour: Which colour do you prefer?
  Red — Warm, bold, high-energy.
  Green — Natural, calm, fresh.
  Blue — Cool, calm, classic.

Answer with:  mael agent answer 1761dcf6 Red
```

**`ExitPlanMode` carries the plan in its own `input`**, under `plan`, with `planFilePath` naming
the file the agent wrote it to:

```json
{"type": "control_request", "request_id": "18a1c0f2-…",
 "request": {"subtype": "can_use_tool", "tool_name": "ExitPlanMode",
             "input": {"plan": "# Create hello.txt\n\n## Context…",
                       "planFilePath": "~/.claude/plans/plan-a-hello-txt-….md"},
             "requires_user_interaction": true}}
```

An agent that **cannot write its plan file** sends an empty `input` instead, and puts the plan in
an ordinary message. `plan-review.jsonl` records exactly that: a sandbox refused the write with
`EPERM`. So `show` reads the request first and falls back to the last retained message, which is
the only case where the message buffer stands in for the plan.

`show` works on an exited agent. Reading why an agent died is the main reason to run it, and
`show` sends the agent nothing.

`show` on a parent ends with a `Subagents:` table, one row per subagent with its dotted id, its
state, its description and its last message. `show` on a dotted id prints that subagent. A wait a
subagent raised prints as `Waiting on: WebFetch (from a1b2c3d4.1)`, and the answer hint names the
parent, because the parent is what takes the answer. See "Subagents" below.

### Tailing

`mael agent tail <id>` renders an agent's event stream without driving it. It prints the buffered
history and stops. `mael agent tail -f <id>` keeps streaming. Nothing typed reaches the agent
either way, so a tail is read-only by construction rather than by redirecting stdin. A tail of a
parent prints the parent alone; `mael agent tail a1b2c3d4.1` prints one subagent's stream.

The daemon writes a `{"type": "mael_backlog_end"}` marker after the replayed history, which is how
a tail without `-f` knows where to stop. An idle timeout would race a slow agent and flake. A
30-second read timeout backstops a daemon that never sends the marker, so a tail errors rather
than hangs — it is not what ends a normal tail. A `mael_truncated` marker prints as "— N earlier
events dropped".

### Teleport

`mael agent attach <id>` is teleport. A headless agent has no TTY, so there is no pane to attach
to. Attach is another client of the same socket, and it renders that socket's stream as a
terminal UI.

The screen has three parts. A transcript shows the agent's messages, its tool calls with the
first few lines of each result, and how each turn ended. A console at the bottom sends what you
type as a user message, and the transcript shows it. A line above the console says the agent is
working while it owes a reply. A footer names the working directory, the model, how full the
context is, the git branch, the agent's state and its permission mode.

A `!` line runs a shell command instead of saying something. `!git status` runs the command in
the agent's working directory, shows it in the transcript, and gives the agent the output. The
line asks the agent for nothing, so the working line stays off. See "Running a shell command"
above.

A wait is answered in place. A permission ask, a question and a plan review each open a prompt
over the transcript, so you never leave the terminal to run `mael agent approve` in another one.
The prompt closes by itself when the wait ends some other way — another client answered it, the
turn ended, or the agent died.

Three keys work everywhere, including inside a prompt:

| Key | What it does |
|---|---|
| Esc | Interrupts the running turn. Nothing happens when the agent is idle. |
| Shift-Tab | Moves the agent to the next permission mode: plan, then auto, then normal. |
| Ctrl-C or Ctrl-D | Detaches. The agent keeps running; `mael agent stop` is what ends one. |

Shift-Tab works inside a prompt on purpose. A permission ask is exactly when the mode you want
is a different one.

Esc inside a prompt is not "close this prompt". The daemon denies the pending request and then
interrupts the turn, which is what Esc at a permission ask does in Claude Code itself.

Attach needs a terminal, and refuses without one rather than rendering into a pipe. Use
`mael agent tail -f <id>` to follow an agent from a script or a redirect. That command is the raw
read-only view, and nothing you type reaches the agent through it.

## The control socket protocol

The daemon's socket is the interface the orchestrator server drives agents through, and the one
`mael agent` uses. This section is the reference for that interface: the orchestrator server ↔
agent host protocol. A host on another machine later means the same messages over TCP.

The transport is NDJSON on a Unix domain socket in the daemon root. Every command is one line
in and one line out, except `attach`, which holds the connection open and streams.

### Commands

Every request carries `cmd`. Every reply is either an ok reply or `{"error": "<message>"}`.

| `cmd` | Request fields | Ok reply |
|---|---|---|
| `start` | `cwd`; optional `prompt`, `mode`, `model`, `session`, `env`, `resume`, `system_prompt_file`, `plugin_dirs` | `{"ok": true, "id": "<agent id>"}` |
| `list` | optional `scope` (`running`, `stopped` or `all`; default `running`), optional `cwd` | `{"agents": [<row>, …]}`, each row as `mael agent list --json` prints |
| `show` | `id` | `{"agent": <detail>}`, as `mael agent show --json` prints |
| `say` | `id`, `text`; optional `attachments` | `{"ok": true}` |
| `run` | `id`, `command` | `{"ok": true}` |
| `approve` | `id`; optional `request`, `remember` | `{"ok": true}`. For a plan review, plus `"cleared": true` with either `"mode": "auto"` or `"warning": "<why not>"` |
| `deny` | `id`; optional `request`, `reason` | `{"ok": true}` |
| `answer` | `id`; optional `request`; `answers` (a map keyed by question text) or `choice` | `{"ok": true}` |
| `interrupt` | `id` | `{"ok": true}` |
| `set-mode` | `id`, `mode` (`plan`, `normal` or `auto`) | `{"ok": true, "mode": "<mode>"}` |
| `recover` | `id` | `{"ok": true, "cleared": true}`, plus `"warning"` when the record names neither a plan file nor a prompt |
| `stop` | `id` | `{"ok": true}` |
| `resume` | `id`; optional `text`, `system_prompt_file`, `plugin_dirs` | `{"ok": true, "id": "<agent id>"}` |
| `attach` | `id`; optional `from`, `epoch` | A stream; see below |
| `ping` | none | `{"daemon": {…}}`: `pid`, `version`, `executable`, `source_tree`, `root`, `socket_path`, `spec_dir`, `started_at`, `agents` |
| `shutdown` | none | `{"ok": true}`, then the daemon stops |
| `reconcile` | none | `{"verdicts": [<verdict>, …]}`: what `gc` would do, doing nothing. See "Strays and gc" |
| `gc` | none | `{"verdicts": […], "killed": [<pgid>, …]}`: the verdicts, acted on. Never resumes |

`start` merges `env` over the daemon's own environment for that child, with no allowlist: a
client of the socket can set any variable. The socket's file permissions are the trust boundary.
A task launch passes `MAEL_TASK_ID`, `MAEL_TASK_PARENT` and `MAEL_TASK_PROJECT` this way.

`say` takes `attachments` as `[{"path": "/…/shot.png"}]`. The daemon reads each file and sends
it as an image block. Paths rather than base64 keep the socket line small, and the daemon runs on
the same machine as the files. A path that will not read is refused: a turn that silently lost
its picture is worse than a refusal.

`answer` with `answers` files each answer under its question. `choice` applies one answer to
every question. An empty `answers` map is refused: the agent reads an empty map as no answer at
all.

`start` with `resume: true` continues the session `session` names instead of claiming it. A task
that has run before already owns its session id, and claiming it again is refused, so the
orchestrator sets this from the transcript on disk.

`approve` on a plan review also clears the agent's context and moves it to `auto`. An approved plan
is settled, so the discussion that produced it — the exploration, the options not taken — has no
further use and would occupy the window for the whole build. The plan file is the handover.

Six writes, and the order is the design:

1. the allow, because the child is blocked on it, and because it moves the plan document to
   `approved`;
2. every other open ask, denied. An `interrupt` answers none of them, and the clear that follows
   means nothing ever will;
3. the `interrupt`. The allow starts a turn that would build on the context about to be
   discarded, and that turn is pure waste;
4. `/clear`, which reaches Claude Code as the text of an ordinary user turn;
5. the mode, after the clear so the new conversation carries it;
6. the handover naming the plan file, last, or the clear would discard it.

An agent whose spawn record names an execute model takes a seventh write, between the mode and the
handover: `/model <id>`, where `<id>` is the reference's `model_id`: the alias, or the full id
`resolve_model_reference` maps it to. It travels the same ordinary-user-turn path `/clear` takes, because
there is no control subtype for it. The child answers with a fresh `system/init` naming the new
model, so `AgentState.model` updates through the reducer's existing `init` case.

The switch goes before the handover because the handover starts the build turn. Switching after it
would leave the first and most consequential turn on the planning model.

A record naming no execute model sends no `/model` and the reply carries no `model` key. So does
one naming the model the agent already runs on: a redundant switch costs a turn and reports a
change that did not happen. The comparison is against the spawn record's own `model`, which holds
the alias; `AgentState.model` holds the full id the `system/init` reported, such as
`claude-sonnet-5`.

An unusable execute model is reported under `warning` and nothing is sent. Two make it unusable:
a non-Claude harness, because `/model` cannot change which binary is running; and an alias that is
not plain `[A-Za-z0-9._-]`, because the alias travels as message content and a newline in it would
deliver a turn of its own. `resolve_execute_model` holds both rules, and every entry point calls
it before storing a value, so a record carrying one was written by hand or by an older build.

A refused mode does not withhold the handover, and neither does a refused model. The clear cannot
be undone, so an agent left without the plan has no context, no brief and nothing to do.

The interrupt and the clear each end with a `result`, but the agent is not done: the handover
follows. From an allowed plan review until the handover, the normaliser sets `handing_over` and
reports each `result` as `processing`. Without it, the UI shows an Unanswered agent for the length
of the clear. Two events clear `handing_over`:

- a user text turn other than the interrupt's `[Request interrupted by user]` note, which is the
  handover. The clear writes no user turn: it arrives as `conversation_reset`, an `init` and a
  `result`;
- an `assistant` event, which means the allow was not followed by a clear. The `<synthetic>`
  event that answers `/model` ("Set model to …") does not count: the host wrote it, and its own
  `result` follows.

An exit needs no rule: the orchestrator builds a fresh context for a revived agent.

`agent-daemon/fixtures/agent_events/plan-approved.jsonl` is the recorded sequence, and
`plan-approved-execute-model.jsonl` is the same sequence with the `/model` write.

The context level is reset by hand at step 4. `context_tokens` moves on an `assistant` event or a
`compact_boundary`, and the clear is neither: it is something the daemon did rather than something
it read. A compact, by contrast, reports its own result — see "A compact". Without the reset
a cleared agent keeps reporting its pre-clear size until it next speaks. The cumulative total is
spend, so only the level moves.

The approval also writes the plan file to the spawn record, as `plan_file`. That is the only
moment it is known: it arrives on the review ask, which the allow answers and closes. `recover`
reads it back later.

A plan review naming no plan file is **denied** instead. The agent could not write its plan down,
so `input` arrives bare and there is no `planFilePath`. The only copy is then a message
`MESSAGE_CHARS` may have truncated. Handing a cleared context half a plan is worse than saying so:
the denial reason tells the agent to write the plan to a file and call `ExitPlanMode` again, and
its context is left intact to do it.

A child that refuses the mode does not undo the approval: the reply still says `ok`, and names the
refusal under `warning`. `mael agent` prints a warning and still exits 0, because the command did
what was asked.

`interrupt` abandons the turn the agent is running and leaves the agent alive.

`ping` names the daemon rather than an agent, so it carries no id and answers on a daemon holding
nothing. `source_tree` is the worktree the serving code was imported from.

`shutdown` replies before it stops, so a caller learns the daemon heard it instead of reading a
closed connection. The daemon then stops every child and leaves each record `running`, so the
next daemon start resumes them.

`set-mode` changes the permission mode of a running agent, and takes effect on the turn the agent
is running. It is the one command that reads the child's answer, so a mode the child refuses is
reported as a refusal. On success the daemon rewrites the spawn record, so a resume or a daemon
restart keeps the new mode.

`stop` removes the agent from the daemon and marks its spawn record `stopped`. It ends the child's
whole process group — see "Ending an agent". A default `list`
does not name it, and no later daemon start brings it back. The record itself is kept, so
`mael agent resume` still has the model, permission mode and environment the agent ran with.

`list` with `scope: "stopped"` returns the sessions that can be resumed instead. A row is built
from two sources: the spawn record, which `resume` reads to start the agent again, and Claude's
session transcript, which says what the session was doing. A session with no record is left out,
because nothing could resume it. A session still running is left out too. `cwd` narrows the read
to one working directory, which is one transcript directory rather than all of them. The CLI
resolves a worktree or a project to that path — the daemon knows nothing about either.

A stopped row carries no `task`. The daemon knows no tasks, so `mael agent list` joins each
stopped row to its task on the `session` id. It opens the task table once per listing. A table
that will not open blanks the column with a warning; a missing notebook root fails the command.

The default scope is unchanged on purpose. The orchestrator server infers an agent's exit from its
id being absent from `list` (see [orchestrator-server.md](orchestrator-server.md)), so a stopped
agent appearing there would sit on the canvas for ever.

`resume` starts an exited agent again under its own id, and sends it one turn: `text`, or the
default nudge. See "The resume rules". The record's `system_prompt_file` wins while the file
exists, because it can carry more than the markers every client sends: an investigation's file
also has its rules. A `system_prompt_file` in the request is used only when the record has none,
or its file is gone.

`plugin_dirs` takes the other rule: the request's win, and the record's are used only when the
request has none. The code that resumes the agent is the code its skills must match.

`start` and `resume` both report the spawn, not the run. A child that dies straight after
spawning — a bad `--model`, an expired login, a `--resume` Claude will not accept — is reported
`ok`, and the exit shows in the next `list`. `mael agent show` says why.

### Recovering a poisoned context

`mael agent recover <id>` clears an agent's context and sends it its work again.

It is for an agent that answers but does no work. The model sometimes writes a tool call as text
instead of calling the tool. Claude Code has no text-based tool-call parser, so nothing runs. It
retries once, then ends the turn with a synthetic message saying the call could not be parsed.
The agent lands on `idle` with the work untouched.

The failure then feeds itself. The harness discards the first bad response, but the second stays
in the transcript. Every later turn reads that malformed output as a worked example and repeats
it. Plan approval concentrates it, because `/clear` leaves a context holding no successful tool
call to copy instead.

So recovery cannot be a prompt: the bad turn sits in the context a prompt would land in. Only
discarding that context helps.

Two writes, in the order the approval ends on and for the same reason:

1. `/clear`;
2. the turn that follows it, last, or the clear would discard it.

That turn is the handover naming `plan_file` when the record has one, and the spawn record's
`prompt` otherwise. An approved plan outranks the spawn prompt: it is the later and narrower
instruction, and an agent that reached a plan has already done what the spawn prompt asks. A
record holding neither is cleared all the same, and the reply carries a `warning` saying the
agent now waits with nothing to do.

The child keeps running throughout. Only its conversation is bad, so nothing is respawned and the
session id survives, which is what keeps the task link intact.

### The guards

| Refusal | When |
|---|---|
| `no such agent: <id>` | No agent has that id, or a dotted id names a subagent the daemon has not seen |
| `<id>.N is a subagent of <id>; drive <id>` | Any command except `show` and `attach` against a dotted id |
| `agent <id> has exited` | Any command except `show`, `stop` and `resume` against an exited agent |
| `agent <id> is running` | `resume` against an agent that has not exited |
| `agent <id> has no spawn record` | `resume` against an agent whose record is missing |
| `unknown mode: <mode> — one of plan, normal, auto` | `set-mode` with a mode maelstrom does not have |
| `agent <id> refused <mode>: …` | `set-mode` the child would not accept |
| `agent <id> did not answer` | `set-mode` when the child stays quiet for 10 seconds |
| `agent <id> is not waiting` | `approve`, `deny` or `answer` with no pending request |
| `agent <id> is not waiting on a question — use approve or deny` | `answer` against a permission or plan review |
| `request <id> offers no remember` | `approve` with `remember: true` on a plan review or question, or on a permission whose suggestions name nothing |
| `no answers given` | `answer` with an empty `answers` map |
| `no command given` | `run` with an empty command |
| `could not reach agent <id>` | The child's stdin would not take the message: it is dying |
| `could not start claude: …` | `start` when the child could not be spawned |
| `unknown command: <cmd>` | Anything else |

### The attach stream

`{"cmd": "attach", "id": "<agent id>"}` turns the connection into a stream of the agent's raw
stream-json events, one per line:

1. `{"type": "mael_agent_detail", "agent": {…}}`: `build_agent_detail` for the agent.
2. `{"type": "mael_truncated", "dropped": N}`, only when events the client should see are gone.
3. The retained backlog: up to 200 events, oldest first.
4. `{"type": "mael_backlog_end", "epoch": "9b2e7c41", "seq": 417}`.
5. Live events, as the agent emits them.
6. `{"type": "mael_agent_exited", "exit_code": N}`, then the stream ends.

An attach to an agent that has already exited sends 1 to 4 and 6. An unknown id gets one
`{"error": "no such agent: <id>"}` line, and the stream ends.

Every event the daemon records carries two extra keys. `mael_seq` is its position in the agent's
stream, from 1, per life of the agent. `mael_ts` is when the event happened. A consumer
dispatches on `type` and ignores both, so the TUI and `tail` need no parsing change.

`mael_ts` is the event's own `timestamp` where it has one, and the daemon's clock otherwise. A
resumed agent's replayed turns carry Claude's timestamp, so they keep their real times instead of
claiming they just happened.

The backlog marker carries the agent's `epoch` — a name for this
life, minted per `start` and per `resume` — and the `seq` the replay reached.

A client that comes back sends both: `{"cmd": "attach", "id": "…", "from": 350, "epoch":
"9b2e7c41"}`. The daemon replays only the events after `from`, so nothing shows twice. A wrong or
missing epoch means the cursor is from another life, and the replay starts from the beginning of
this one. When the ring has rolled past the cursor, the `mael_truncated` marker says how many
events are gone. The same marker lands mid-stream when a slow client's queue overflowed, so a gap
is never silent.

The opening detail frame says what the agent is waiting on, so a client does not infer it from
the replayed events. Its `request_id` is what makes the wait answerable: a `list` row carries no
request id, so a row alone never is.

The four `mael_*` markers are the daemon's own, not the agent's. None reaches `apply_event`.

#### A partial message

With `--include-partial-messages` the child sends each message in chunks while it writes it. A
chunk is a `stream_event` line, and the Anthropic stream event is under `event`:

```json
{"type": "stream_event", "parent_tool_use_id": null, "session_id": "…", "uuid": "…",
 "event": {"type": "content_block_delta", "index": 0,
           "delta": {"type": "text_delta", "text": " tea comes from one plant"}}}
```

One recorded turn of 250 words holds about 150 chunks. The ring holds 200 events, so the daemon
keeps no chunk:

- `apply_event` returns the state unchanged. A chunk takes no `mael_seq`, no `mael_ts` and no
  ring slot, and a later attach replays none.
- `Agent.pump` sends a chunk to the agent's own watchers, between two recorded events. The attach
  loop passes an event with no `mael_seq` through with no gap logic.
- A watcher gets a chunk only while it has fewer than 32 events unread (`PARTIAL_BACKLOG`). A
  chunk is worth nothing late, and one put in a full queue would evict a recorded event.
- A watcher that misses one chunk gets no more of that message. A chunk is a delta, so the text
  built from the later ones would have a hole. The watcher joins again at the next
  `message_start`, and the whole `assistant` event gives it the message it lost.

Only three kinds of chunk go out (`is_partial_text`): `message_start`, which names the message,
`content_block_start`, and a `content_block_delta` whose delta is a `text_delta`. Thinking and
tool-input chunks are dropped. So is every chunk with a `parent_tool_use_id`. In the recordings a
subagent sends none.

The order on the stream is fixed. The whole `assistant` event for a block arrives before that
block's `content_block_stop`, and before the next block starts. An interrupt in the middle of a
text block makes the child send an `assistant` event with the text so far, then the `result`.

Teleport and `mael agent tail` show no chunk. `mael agent tail --raw -f` prints each chunk the
daemon sends out. The `partial-*.jsonl` fixtures hold every kind of chunk, because they were
recorded with no filter.

A daemon holds the argv it started each child with. After an upgrade the shared daemon needs
`mael self restart agent-daemon`, and an agent that is already running sends no chunk until it
is resumed.

### Subagents

Claude Code stamps every event a subagent produces with `parent_tool_use_id`, the id of the
`Agent` call that spawned it. The daemon keeps those events apart from the parent's. Each
subagent is a stream of its own under a dotted id: agent `a1b2c3d4` has subagents `a1b2c3d4.1`,
`a1b2c3d4.2`, and a subagent of `a1b2c3d4.1` is `a1b2c3d4.1.1`. The parent's ring, seq, last
message, status and pending request never see a subagent's event.

The level comes from the ring that holds the spawning call, never from the tool name: a call in
the parent's ring opens `X.n`, and a call in `X.1`'s ring opens `X.1.n`. The ordinal is one past
the highest handed out at that level, and an ordinal is never reused.

A subagent opens on `system`/`task_started` with `task_type: local_agent`, or on the first
parented event for an id the daemon has not seen. A background `Bash` inside a subagent raises
`task_started` too, keyed by the `Bash` call and typed `local_bash`, so the type is the gate. A
subagent ends on `system`/`task_notification`, which carries its `status` (`completed`, `failed`
or `stopped`) and a `summary`. The parent's own `tool_result` for the `Agent` call ends nothing:
a backgrounded subagent gets that result at launch and runs on. A subagent that speaks after its
notification is running again.

#### A turn that ends while a subagent runs

A parent that starts a background subagent ends its turn with a `result`, and the subagent runs
on. The row then reads `delegating`: no turn is open, but the work is not done. It reads `idle`
again when the last subagent's `task_notification` arrives, and `processing` when the
notification wakes the parent for its next turn. A background shell is no subagent: see the next
section.

`build_agent_row` derives `delegating` from two facts the reducer already holds: status `idle`,
and a subagent still `running`. `AgentState.status` stays `idle`, so `last_status` and the resume
prompt do not change. An open ask outranks `delegating`, and an exit outranks both.
`agent-daemon/fixtures/agent_events/subagent-background.jsonl` records the sequence.

A foreground `Agent` call needs none of this: the parent's turn stays open, so it reads
`processing`.

#### A turn that ends while a background shell runs

A `Bash` call with `run_in_background` returns at once, and the shell runs on. The row reads
`background` while one runs after the turn ended, and it lists each shell under `background` as
`{"id", "description"}`. A subagent row carries `[]`.

The reducer reads `system/background_tasks_changed`. Claude Code emits it each time the set of
background tasks changes, and `tasks` lists every live one. So `AgentState.background` is replaced
whole on each event, and a lost end cannot leave a shell listed. The snapshot lists subagents too,
as `task_type: "local_agent"`; the reducer leaves those out. A shell that a subagent starts is not
in the parent's snapshot.

`task_started` with `task_type: "local_bash"` also announces a shell, but only its start. A
foreground `Bash` raises no task at all.

`system/init` comes at the start of every turn, so it does not clear the set. `mark_exited` does:
the shells die with the process.

The rank, highest first: an exit, an open ask, `delegating`, `background`, `idle`.
`AgentState.status` stays `idle`, as for `delegating`.
`agent-daemon/fixtures/agent_events/bash-background.jsonl` records the sequence.

#### A subagent's permission ask

A `control_request` carries no `parent_tool_use_id`, so a subagent's ask arrives on the parent's
stream. It carries `request.agent_id`, which is the `task_id` of that subagent's `task_started`.
That is the join: `subagent_tasks` maps it to a dotted id, and the ask is filed on the subagent
that raised it.

**Claude Code does not serialise the asks.** Two subagents can block at once, and so can two
parallel calls an agent makes itself.
`agent-daemon/fixtures/agent_events/subagent-permission-concurrent.jsonl` records two open together,
each with its own `request_id` and `agent_id`. So `pending` is a map, on the agent and on each
subagent, and one answer retires one ask.

The reply always goes to the parent's pipe: a subagent has no process of its own. But the wait is
the subagent's, so its row says what it waits on rather than reading `processing` while it is
stuck. The parent reports every ask beneath it, because the parent is where a reply is sent.

`request` names which wait to answer. Omit it and the daemon answers the only open one, refusing
when there is more than one. An id the agent does not hold is refused rather than falling back to
whichever wait is current: the caller answered something it could see, and that wait is over.

Two consequences:

- An `interrupt` denies every open ask. An undenied one leaves its caller blocked on a reply
  that never comes.
- A `task_notification` clears that subagent's asks. One that has gone holds nothing a reply
  could reach.

`task_started` gives a `spawn_depth` but never a parent, so it cannot say where a nested subagent
sits. Placing one at its level still needs the ring scan, which is why `_ring_holding_call`
survives for that one caller.

On the socket a dotted id works where a read does:

| `cmd` | On a dotted id |
|---|---|
| `list` | Every subagent follows its parent's row, in the same shape: `parent` names the parent, `description` is what the parent asked for, `state` is `processing` while it runs, `exited(0)` once completed, `exited(1)` once failed or stopped. `session`, `cwd`, `model` and `mode` are the parent's. `waiting_on` and `cost` are empty, and `tokens` and `context_tokens` are 0: a subagent has no session of its own, so its spend and its size count in the parent's totals, and its context is the parent's prompt. `last_message` is the summary once ended, else the last text, and `last_message_at` says when. A top-level row carries `parent: ""` |
| `show` | The subagent's row plus `message` in full. `show` on a parent adds `subagents`, the child rows, and `waiting_subagent` |
| `attach` | The subagent's stream: its own `mael_agent_detail`, its ring under its own `mael_seq`, `mael_backlog_end` with its seq, live events, then `mael_agent_exited` with `0` for completed and `1` otherwise, or the parent's code when the parent's process goes. `from` and `epoch` work against the subagent's seq and the parent's epoch |
| anything else | Refused: `<id>.1 is a subagent of <id>; drive <id>` |

An `attach` to a dotted id the daemon has not opened is `no such agent`. A `list` is how a client
learns which exist. "Retention" below gives the subagent limit.

### The daemon echoes what it writes

Every message the daemon writes to a child also goes on that child's event stream: a `user` turn
from `say`, and the `control_response` from `approve`, `deny` and `answer`. So an attached client
learns of a reply it did not make itself, and needs no local guessing.

This is what lets a client hold no opinion about how a wait is answered — the orchestrator server
relies on it. It also keeps the derived state fresh: `apply_event` clears the pending request on
the `control_response`, so `list` and `show` stop advertising a wait the moment it is answered
rather than at the child's next event.

A CLI that echoed its own `control_response` would be harmless: `apply_event` ignores a response
whose `request_id` is not the pending one.

Replies the daemon writes to the agent appear in the stream too, and in the backlog: the child
does not repeat a `control_response`, so without this a client that did not send the reply would
go on showing a wait that has already been answered. Every attached client therefore sees a wait
resolve, whoever resolved it, and the orchestrator server needs no copy of its own.

A `user` turn from `say` is the exception. The child replays every user turn on its own stdout,
marked `isReplay` — that is what `--replay-user-messages` buys — so the daemon does not record
one. Doing so would put a single turn on the stream twice, and the orchestrator's normaliser
mints a fresh item id per copy.


### Retention

| What | Kept |
|---|---|
| Raw events per agent | The last 200, each with its `mael_seq` and `mael_ts` |
| Chunks of a partial message | None. A watcher with fewer than 32 events unread gets one live; any other watcher never gets it |
| Raw events per subagent | The last 200, under the subagent's own `mael_seq`, each with its `mael_ts` |
| Subagents per agent | 50; past that the oldest that is not running goes, and its dotted id stays reserved |
| What the agent last said | One message, up to 8000 characters, and when it said it |
| Events queued for one slow attached client | 1000; past that the oldest is dropped and the client gets a `mael_truncated` marker saying how many |
| Agent state | Spawn record on disk; events and live state in memory |

## Audit log

The daemon appends one **Audit record** to `<daemon root>/audit.jsonl` for each command that
changes an agent or the daemon. The audited commands are `start`, `resume`, `run`, `say`, `stop`,
`set-mode`, `recover`, `interrupt`, `answer`, `approve`, `deny`, `shutdown` and `gc`. A read —
`list`, `show`, `ping`, `reconcile`, `attach` — writes none. `_on_client` writes the record after
the reply.

| Field | What it holds |
| --- | --- |
| `ts` | The time, UTC, ISO 8601 |
| `source` | `daemon` |
| `command` | The `cmd` of the payload |
| `agentId` | The new agent's id for `start`; the payload's `id` for any other |
| `cwd` | The payload's `cwd`, for `start` and `resume` only |
| `ok`, `error` | Whether the reply was a success, and its error text when not |
| `caller` | `{pid, uid, ancestry}`: the process on the far end of the socket |

The kernel gives the caller's pid and uid, so a client cannot forge them. `peer.py` reads them at
accept: `SO_PEERCRED` on Linux, `LOCAL_PEERPID` and `LOCAL_PEERCRED` on macOS. `ancestry` is the
caller and up to 4 of its parents, each `{pid, cmdline, cwd}`. It is read in a thread before the
reply, because the caller can exit once it has the reply. Linux reads `/proc`. macOS runs `ps`
and `lsof` per process, so an audited command can take up to a second longer there. A read
such as the orchestrator's 2-second `list` poll reads no ancestry. A part it cannot read is
`null`. A command that raises is recorded with its exception as `error`.

The ancestry names what ran the command: a `mael agent run` in a worktree, an agent's shell. A
command from the **Orchestrator server** names the server's pid. The server's own record holds
the browser's IP; match the two by time.

The record is written before the reply, so a caller that has gone still leaves one. The file
rotates and has mode `0600`, as "Audit log" in `docs/dev/orchestrator-server.md` says. The
daemon configures no logging, so its log holds no copy of the record.

To find who started an agent:

```bash
jq -c 'select(.command == "start" and .agentId == "a1b2") | .caller.ancestry' \
  "$MAEL_AGENT_ROOT/audit.jsonl"
```

## What is persisted

**Claude keeps the conversation. The daemon keeps how to start it again.**

A driven agent writes a normal session transcript to
`~/.claude/projects/<slug>/<session-id>.jsonl`, the same file an interactive session writes. The
transcript holds every `user` and `assistant` entry, in the same `message` shape the stream
carries. It does not hold `control_request`, `control_response`, `result` or `system/init` — so a
pending permission is not in it, and neither is a wait.

Each entry is stamped `"entrypoint": "sdk-cli"`. The `claude --resume` picker and the VS Code
session list both hide that entrypoint, so a driven session does not appear in either. An explicit
`claude -p --resume <id>` ignores the filter and works.

The transcript is what makes a resume possible, so the daemon protects it. Every child is spawned
without `CLAUDECODE` and `CLAUDE_CODE_CHILD_SESSION`, which an inherited marker can use to
suppress the write, and with `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1`. See
`agent_model.agent_command`.

Each child also gets `CMUX_CLAUDE_HOOKS_DISABLED=1`. Inside a cmux terminal a shell script named
`claude` shadows the real binary on `PATH`, and that script adds a `--settings` block of hooks
which call back into the cmux integrated development environment (IDE). A driven agent is not an
IDE session, so the variable tells the script to run the real binary with the argv untouched.

So a child's environment is the daemon's own, with these changes:

| Variable | What the daemon does | Why |
|---|---|---|
| `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION` | Removed | An inherited marker can suppress the transcript write |
| `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE` | Set to `1` | Asks for the transcript outright, rather than relying on the removals |
| Every other `CMUX_` variable except `CMUX_SOCKET_PATH` and `CMUX_SOCKET_PASSWORD` | Removed | A daemon started in a cmux pane must not put every agent in that pane; see [cmux.md](cmux.md#outside-cmux) |
| `CMUX_CLAUDE_HOOKS_DISABLED` | Set to `1` | Runs the real `claude`, not cmux's shim |
| `MAEL_AGENT_ROOT` | Set to the daemon's own root | A `mael agent …` command inside the session reaches the daemon that runs it, not whichever root the daemon's own shell named |

The request's `env` is applied last, so a caller that names any of these wins. That is the
no-allowlist contract above.

### The spawn record

Claude stores none of the cwd, permission mode, model or environment a spawn needs. So the daemon
writes one record per agent to `<root>/agents/<agent-id>.json`, holding exactly that:

| Field | Why |
|---|---|
| `agent_id`, `cwd` | The id the orchestrator and the user already know; where to spawn |
| `session_id` | Always set — the daemon mints one when the caller gives none. A child that dies before its `system/init` stays resumable. It follows the child: see "Session identity" |
| `argv_session_id` | The session id in the child's argv. A `/clear` does not change it. The gc knows the child by it |
| `permission_mode`, `model`, `env` | The argv and environment to rebuild. `env` is the caller's own extra vars only. `set-mode` rewrites `permission_mode`, so a resume keeps the mode the agent was moved to |
| `prompt` | A child that died before its first turn is started again with the prompt it never got |
| `system_prompt_file` | The marker prompt the client named. A restore respawns with it, and no client is there to name it again |
| `plugin_dirs` | The core plugin the client named, for the same reason |
| `status` | `running`, `exited` or `stopped`. Only a `stopped` record is invisible to a default `list` |
| `exit_code` | So `list` still reports the exit after a daemon restart |
| `pid` | The child, while the record is `running`; `None` once it is known to be gone, so a dead record never names a pid the system has reused. How the next daemon tells a live child from a dead one |
| `started_at` | When the child was spawned. Orders two `running` records on one session, so the newer wins |
| `last_status` | What the agent is doing. Written whenever the status changes, so it survives a daemon that never shuts down. Decides which nudge the resume sends. Reset to `""` on every spawn |
| `stopped_at_shutdown` | Set when a daemon stops the child on its way out. Cleared on every spawn |
| `unclean_resumes` | How many resumes in a row the record got with no clean shutdown before them. A shutdown writes 0 |
| `plan_file` | The plan file of the last approved plan. Kept across a respawn, so a recovery sends the handover |

The directory is the root's `agents/`, so a daemon on its own root has its own records and
cannot resume the real daemon's agents.

Records are never deleted, so a machine that runs agents for months accumulates one small JSON
file per agent.

Records are written owner-only (`0600`, in a `0700` directory). `env` holds whatever a client
passed to `start`, and that has no allowlist, so a record can hold a secret. `mael self check-host`
tightens a record it finds loose.

### Session identity

Six steps tie a task to the transcript file of its conversation. A `/clear` moves the session id,
and the Agent record and the task follow it.

| Step | Id | Kept in | Moves? |
|---|---|---|---|
| Task | task key `<project>/<id>` | `tasks` table | No |
| Task to session | **Task session id** | `tasks.sessions`, a list | No. A **New session** or a `/clear` appends one |
| Orchestrator to agent | agent id, with the **Id prefix** | **Agent record**, field `task_session_id`; `earlier_sessions` keeps the ids it left | The agent id: no. `task_session_id`: yes, at the next agent poll |
| Daemon to process | agent id, and the argv session id | **Spawn record**, `argv_session_id` | No, for the life of the process |
| Process to conversation | **Session id**, reported on `system/init` and `result` | **Spawn record**, `session_id` | Yes, at each `/clear` |
| Conversation to file | `~/.claude/projects/<cwd slug>/<session id>.jsonl` | Disk | One file per session id |

Claude Code moves to a new session id at each `/clear`, and a plan approval sends one. The daemon
writes each id the child reports into the spawn record, so a resume continues the conversation the
agent is in. `claude --resume X` keeps the id `X` and writes to `X.jsonl`.

The daemon knows sessions and no tasks. The orchestrator ties the sessions of one agent together:
it appends the new id to the task. See [orchestrator-server.md](orchestrator-server.md), "A
session that moves". In this example, `T` is a plan-mode task and `a1b2` is its agent.

| Moment | Spawn record `a1b2` | Task `T` and the Agent record | Transcript |
|---|---|---|---|
| Launch | `session_id: S1`, argv `--session-id S1` | `T.sessions: [S1]`; record on `S1` | `S1.jsonl` |
| Plan approved: `/clear`, then the handover | The child reports `S2`. `session_id: S2`; the argv still names `S1` | No change yet | `S2.jsonl` starts |
| Next agent poll | The row reports `S2` | `T.sessions: [S1, S2]`; record on `S2` | |
| Daemon restart | `--resume S2`. The argv now names `S2` | No change | `S2.jsonl` goes on |
| The agent ended; the user launches `T` again | A new agent id on `S2`, with `resume` | The newest entry is `S2` | `S2.jsonl` goes on |
| **New session** | A new agent on `S3` | `T.sessions` gains `S3` | `S3.jsonl` |

The agent id does not change at a clear, so the session tab, the stream and the cursors stay.

### The resume rules

- **A child that dies under a live daemon does not restart itself.** Its pump records the exit.
  The agent shows `exited(N)`, and `mael agent resume <id>` brings it back. The id is kept, which
  is what makes a resume invisible to the orchestrator and to the user.
- **A `running` record is resumed, however the last daemon died.** A `running` record means that
  nobody stopped the agent. A clean shutdown, a SIGKILL and a crash all leave the record
  `running`, and the next daemon start resumes it.
- **A counter guards a daemon that dies at each start.** `unclean_resumes` counts the resumes
  with no clean shutdown before them. At 3, the gc writes the record off as `crashed`. Only a
  clean shutdown writes 0, so 3 unclean deaths with any time between them also write an agent off.
- **A daemon start runs the gc first, then resumes each session once.** The gc kills every stray
  and duplicate on a record's session, writes off a record at the resume limit, and retires the
  older of two `running` records on one session. Only then is each
  surviving `running` record resumed, one per session. A record marked `exited` — including one
  the gc just wrote — is loaded as an exited agent instead, so `list`, `show` and `resume` all
  answer for it, but nothing respawns it. That is also the loop guard: a resumed child that dies
  again is recorded `exited`, so the next daemon start leaves it alone. Where the process table
  cannot be read, the gc is skipped and every `running` record below the resume limit is resumed.
- **A stopping daemon starts no agent.** It refuses `start` and `resume` from the moment the stop
  begins: a child started then would outlive the stop with no shutdown flag.
- **A `stopped` record is neither respawned nor loaded.** A stop is deliberate, so the agent stays
  out of `list` entirely. `mael agent list --stopped` finds it through its record, and reads its
  transcript for what it was doing. `mael agent resume` reads the record.
- **A daemon shutdown stops every child but leaves the records `running`.** So the next daemon
  start resumes them. Restarting the daemon to pick up new code costs nothing.
- **The stop does not wait for a client.** `serve()` closes the listener, stops the agents, and
  only then waits for the client connections, for 2 seconds at most. An `attach` connection ends
  when its agent stops, so a wait for connections before the stop never returns.
- **What a resumed agent is told follows what it was doing.** A print-mode session sits idle
  until a user turn arrives, so a resumed agent needs a turn of its own. Which turn depends on
  the record's `last_status`:

  | `last_status` | The turn the resume sends |
  | --- | --- |
  | `idle` | Nothing. A restart to pick up new code must not spend a turn on every agent the daemon held |
  | `awaiting-permission`, `awaiting-question`, `awaiting-plan-review` | `agent_model.LOST_ASK_RESUME_PROMPT`. The ask is gone, and a silent agent would wait for ever on a reply nobody can give |
  | Anything else, or a record too old to carry a status | `agent_model.DEFAULT_RESUME_PROMPT` |

  `mael agent resume --text` replaces the nudge. The nudge is sent, not recorded: the record keeps
  the opening prompt, so a child that never wrote a transcript can still be started fresh with it
  after any number of resumes.
- **The record learns the status as the agent runs, not at shutdown.** A daemon that is SIGKILLed
  or crashes never shuts down. A status written only at shutdown comes back empty, and the resume
  then nudges every agent — including the idle ones, which pick up work nobody asked for. Whether
  a daemon stopped the child is a separate flag, `stopped_at_shutdown`: the status says what the
  agent was doing, never how its child ended. The flag decides only whether the resume is counted.
- **A daemon shutdown does not record an exit.** Stopping a child ends its stream, which would
  otherwise mark the record `exited` and stop the next daemon resuming it.

### Strays and gc

A **stray** is a driven agent's `claude` that outlived the daemon that held it. A **duplicate** is
a second driven `claude` on a session id a record already owns. Both come from the same gap: a
daemon that dies uncleanly — SIGKILL, an OOM kill, a crash — leaves its children running on a
dead pipe, and a daemon that then starts against the same records used to spawn each of them
again. One evening that made twenty-one duplicates.

The reconcile (`agent_reconcile.py`, pure) matches every `running` record against the process
table. Identity is the session id in the process's argv, nothing else: a pid the record names that
is a driven `claude` naming the record's `argv_session_id` is the child; a pid that is anything
else has been reused and reads as the child having died. Read with `ps -ww`, because a child launched from
cmux carries a long `--settings {…}` JSON before its `--session-id`.

| Verdict | When | What happens |
|---|---|---|
| `owned` | The record's pid is its child, and this daemon holds it | Nothing |
| `stray` | The record's pid is its child, and no daemon holds it | Killed. Resumed on a daemon start; left `running` by `gc` |
| `duplicate` | Another driven `claude` names a running record's session, or its argv session | Killed |
| `resumable` | The child is gone, and the record is below the resume limit | Resumed on a daemon start |
| `crashed` | The child is gone, and `unclean_resumes` is 3 | Rewritten `exited` |
| `superseded` | The older of two `running` records on one session | Rewritten `stopped`; its child, if alive, killed |
| `unknown` | A driven `claude` no running record here names | Reported. Killed only under `--all-roots`, when no root names it |

A daemon start runs the gc before it resumes anything, so the resume finds no live child on any
session it brings back. `mael-agent-daemon gc` runs it by hand: through the daemon when one
answers, which knows what it holds; otherwise the CLI reads the records and the table itself,
which is the case it exists for — a daemon that died and left its children. `reconcile` prints
the verdicts and touches nothing. `list` puts the same verdicts beside every record, so a
mismatch is read off one table.

A session belongs to one root. `unknown` is never killed from one root because the same driven
`claude` may be another root's `owned`: a task keeps its session id across roots, so a task
relaunched under one environment's daemon runs on a session another environment's records also
name. `--all-roots` reconciles every root under `~/.maelstrom` — the directory itself, where the
production daemon used to live, and each `~/.maelstrom/daemons/*` — and kills only what none of
them claims.

A kill goes to the process group and escalates, SIGTERM then SIGKILL after 3 seconds, as "Ending
an agent" describes. The `ps` snapshot is stale by milliseconds; a process that leaves in between
is skipped, not an error. Where the process table cannot be read — inside an agent sandbox
`pgrep` exits 3 and `ps` will not run — the daemon skips the gc and resumes every `running`
record as it always did, and the commands report the failure instead of a verdict. Read as an
empty table, the gc would have written every record off.

What a child does on its own when its daemon dies has not been measured yet (the plan's step 0).
Expected: an idle child exits when its stdin closes, a child mid-turn exits at the end of the
turn, and one blocked on a permission request may wait for ever. That last case is what the gc and
the group kill exist for.

The retained event buffer is still the only history the daemon itself reads. Reading the
transcript back through the normaliser is a follow-up, not built. The daemon keeps only the last
thing the agent said, up to 8000 characters: a row shows one line of it, `show` shows it whole,
and a plan review with no plan in its input falls back to it. The conversation itself is the
session transcript on disk.

## Rejected alternatives

**The Claude Agent SDK** (commit `a6ce365`, `agent-cli`, removed in `c240316`) is a client library
over this same pipe. It adds a dependency and a billing-policy risk for no capability gain. Its
NDJSON protocol design is still worth reading: `git show a6ce365:agent-cli/src/protocol.ts`.

**The IDE integration protocol** — a WebSocket MCP server advertised through
`~/.claude/ide/<port>.lock` and `CLAUDE_CODE_SSE_PORT` — solves the inverse problem. It exposes
editor tools to the agent. Its inbound channel carries notifications like `at_mentioned` and
`selection_changed`, and nothing documented delivers a prompt or an answer.

**cmux `send` into a live pane** synthesises keystrokes against whatever widget is on screen. It
is fragile exactly where it matters.
