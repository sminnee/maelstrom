# The orchestrator UI

A web app that shows every agent as a node on one canvas and captures the user's checkpoints in the
tool. It lives under `orchestrator-ui/`. It reads the world from the orchestrator server's REST
routes, hears what changed on one change-notice stream, and follows each open agent's transcript on
a socket of its own.

The guiding metaphor is a real-time strategy game. Everything running is on one canvas, and a
unit that needs orders shows it on the canvas itself.

## The layers

`orchestrator-ui/src` is four layers. Each one imports only from the layers below it.

| Layer | Directory | Holds | Imports |
|---|---|---|---|
| Protocol | `protocol/` | The entity and transcript types, `phase.ts`, `deskId.ts`, `time.ts`, and the hand-kept mirrors of Python rules — `planningLevel.ts` | Nothing |
| Backends | `api/`, `live/` | `api/`: the REST client, its query keys, the query cache, one hook per read and per command. `live/`: the change stream that keeps the cache fresh, and the per-agent transcript streams | Protocol |
| State | `store/`, `selectors/`, `nav/` | The query cache holds the fetched world; the URL holds the **Location**; one zustand store holds the rest of the UI state, the connection state and the open transcripts; `selectors/` are pure functions over a `WorldView` | Protocol |
| UI | `canvas/`, `tasklist/`, `newwork/`, `panel/`, `decisions/`, `session/`, `documents/`, `console/`, `shell/`, plus the `ui/`, `markdown/` and `styles/` they share, `fake/` for the fake server and its scenarios, and `test/` for shared test helpers. `ui/useRetained.ts` holds unsubmitted text in the browser | React components and CSS | State, Protocol |

The protocol has no React and no I/O. `protocol/phase.ts` reads a task's phase from its
`command`, its `mode` and its agent's permission mode, and decides whether a task is actionable.
The phase is never sent on the wire, so this
is the one place the reading happens. An unrecognised command reads as no phase, so a typo in a
task's frontmatter shows as a node with no phase rather than one claiming a phase it never had.

`protocol/time.ts` writes a moment two ways. `ago` gives the age of one — `<1m`, `7m`, `2h`, `3d`
— for a live status; `clockTime` gives the time on the clock, for a transcript. Both take `now`
as an argument rather than reading the clock, so both are pure and a test pins the answer. An
unreadable stamp gives an empty string, and the caller draws nothing rather than a false age.

`protocol/workCalendar.ts` measures an interval rather than writing a moment: how much working
time falls inside it, once nights and weekends are weighted down. The seven-day usage window
reads its elapsed time through this, so a budget does not recover overnight. It takes the zone
by name — `Pacific/Auckland` — rather than reading the runner's, because a reset is a zone-free
instant while "8am" is a wall clock, and a browser's zone would make the reading depend on where
the laptop is.

`ui/useNow` is the clock those two are given. It is one 30-second interval shared by every age on
screen, not one timer per card: an age has to advance without a message arriving, and a desk of
forty cards should not cost forty timers. The interval stops when the last age leaves the screen.

`protocol/progress.ts` decides how a node draws. One call to `progressOf` gives the state, the
state in words, and the drift between the task file and the agent observed on it. State and
words come from one traversal, so they cannot disagree. The drift kinds mirror `reconcile()` in
`task.py`, with one deliberate divergence: an agent on a closed task carries no mark.

### The life of a task

A task's node reads from two fields at once: the status of the task, and the agent observed on it.
The ordinary run through them, in order:

| Node reads | Task status | Agent | Zone |
|---|---|---|---|
| Queued | `todo` | none | queued |
| Ready to launch | `todo`, actionable | none | next |
| Working | `in-progress` | processing | running |
| Subagents working | `in-progress` | delegating | running |
| Background tasks working | `in-progress` | background | running |
| Gate running, Gate queued, … | `in-progress` | idle, its worktree with a gate job | running |
| Needs you · … | `in-progress` | awaiting, with an open attention item | running |
| Unanswered | `in-progress` | idle, with a last message | running |
| Idle | `in-progress` | idle, with no message | running |
| Queued | `in-progress`, follows a task whose build has not ended | stopped, or none | queued |
| Finalising | `built`, `merged` or `published` | still running | running |
| Awaiting merge | `built` | idle, stopped, or none | built |
| Done | **Done** (the `done` flag) | stopped, or none | done |

`Finalising` is the step people miss. The task-completion flow pushes the PR, closes the task,
then runs `watch-pr` to take CI green — so a `built` task with a live agent is the normal tail of
the work, not a disagreement. It stays in the running zone, because the work is not settled
until CI is. When the agent stops, a `built` task reads `Awaiting merge` in the built zone, and a
Done task moves to the done zone.

Three branches leave that line. `cancelled` reads as itself. A task that is not **Actionable**,
a **Parked task** included, reads `Queued` in the queued zone (a template reads `Template`), even
when its agent has stopped: it waits on other work, not on the user. A crash still reads `Exited`. And a status that
disagrees with the agent is drift: an actionable `in-progress` task with no agent, or one whose
agent has stopped. Drift draws an amber caret and names both values on the card. It never counts as
attention, because nothing is waiting on the user.

A stopped agent draws recessed and says `Finished`, and on an actionable `in-progress` task the card offers
`done` as the fix. It stays in the running zone all the same: the session is resumable, so the
work is unfinished rather than history.

The card offers a fix only where the client can be sure of one. `finished` offers Mark done, and
`orphan-session` offers Mark in-progress. `never-ran` offers none: the client reads it from the
absence of an agent record, and a server that has just restarted has no record of an agent that
ran before it — so finished work can present this way, and `todo` would send it back to the
queue. The wire fix is a `hasRun` flag on the task row, from `has_claude_transcript`.

## The API

The server is the source of truth, and the app reaches it three ways.
[orchestrator-server.md](orchestrator-server.md) documents each.

**The app opens after a sign-in.** `auth/AuthGate.tsx` sits above `LiveProvider` in `App.tsx`. It
reads `GET /api/auth/status`, and draws `auth/SignIn.tsx` until the state is `signed_in`.
Nothing under the gate mounts before then, so no stream opens without a **Sign-in**. The screen
creates a **Passkey** or signs in with one, through `@simplewebauthn/browser`. A **Pending
passkey** shows its `mael auth verify` command, and the status is read every `PENDING_POLL_MS`
until the host verifies it. Any query refused with 401, or with `passkey_pending`, reads the
status again, so a revoke on the host closes the app. Sign out is in the **About box**.

**Reads are REST.** `api/http.ts` is the client: every failure is an `ApiError` with a code —
the server's, or `transport` and `timeout` for a request that got no answer. A caller's abort
is the exception: it rejects with the caller's own reason, because TanStack ignores the rejection
of a fetch it cancelled. Every query passes TanStack's `signal`, so a cancelled query aborts its
fetch. That frees one of the browser's six connections per host. A query that unmounts mid-fetch
is cancelled too, so the next visit fetches again. One hook per
resource (`api/tasks.ts`, `api/agents.ts`, …) wraps one GET; `api/useWorld.ts` composes the
seven list queries into a `WorldView` (`selectors/world.ts`): the tables keyed by id, with tasks
and documents as slim rows. A view that needs the prose fetches the detail: the editor fetches
its task, the document tab its document, and a decision fetches the agent's detail, which
carries the request it waits on.

**Changes are notices.** `api/queryClient.ts` sets the cache so nothing goes stale on its own;
`live/changeStream.ts` follows `GET /api/events` and acts on what each notice names. A `reset`
invalidates everything. TanStack refetches only the queries something is showing, so a reset
costs one GET per list on screen.

A `task`, `agent`, `document` or `comm` notice patches its list. It invalidates the detail of
each id, and `live/rowPatch.ts`'s `refreshRows` reads only the named rows with
`GET /api/<kind>s?ids=a,b`. It writes each row into the cached list in place, appends a new id,
and removes a named id that the reply does not hold. An unchanged row keeps its object, so a
reader re-renders only for the rows that changed. The notices of one 150 ms window make one row
fetch per kind.

`refreshRows` invalidates the whole list instead when a patch is not safe or not cheaper, and
drops a patch that a newer list fetch overtakes. Its docstring lists the cases.

Every other notice invalidates its key with `cancelRefetch: false`, so a fetch in flight runs
on and a storm of notices cannot restart it forever. That fetch clears the invalidation when it
succeeds, so a notice that came during it would be lost. A key that was fetching therefore gets
one follow-up refetch when the fetch settles. The connection state lives in the
store, and `shell/ConnectionBanner.tsx` shows "Connecting…" before any data. With data on
screen, a drop shows no banner for 3 s, because a short reconnect is normal. The stream's
`retry:` (orchestrator-server.md, "Change notices") keeps a return to the iOS app under that. From
3 s the banner is a grey "Reconnecting…". From 15 s it is the orange "Reconnecting… showing the
last known state", because the screen is then stale. `shell/HostBanner.tsx` is its twin for the far
end: `api/host.ts` reads `GET /api/host`, and when the server says the agent host has stopped
answering the banner says since when, that the agents on screen are the last known ones, and
which command brings the host back. The agents themselves stay as they were — the server never
exits one for the host being away — so a daemon restart is a banner, not a canvas of exits.

**The new-build check.** An open tab, or an iOS Home Screen app that iOS resumes from memory,
does not load the shell again after an upgrade. `live/newBuild.ts` checks for a **New build**.
It fetches `/` with `cache: 'no-store'` and `If-None-Match` set to the last ETag it saw. A `304`
ends the check. On a `200`, the check compares the entry script of the fetched page with the
entry script of the open page. The ETag alone does not decide: each release writes a new `index.html`, also when
the UI did not change. When the two entry scripts are different, `shell/NewBuildBanner.tsx` shows
"A new version of maelstrom is available" and a Reload button. The page never reloads without a
click, so a reload never drops what is on the screen.

| Trigger | Why |
| --- | --- |
| The page comes to the front (`visibilitychange`) | A resumed tab or Home Screen app |
| The change stream goes from `reconnecting` to `live` | An upgrade restarts the server |
| Every 10 minutes while the page is visible | A tab that stays in front |

A page whose entry script is not under `/assets/` never checks: the Vite dev server serves
`/src/main.tsx`. A failed fetch shows nothing, and the next trigger checks again.

**Transcripts are sockets.** `live/agentStreams.ts` keeps one socket per agent however many
views show it: a view acquires the agent through `useAgentStream`, the socket opens on the first
acquire and closes five seconds after the last release, so a tab that closes and reopens keeps
its stream. The opening frame is a snapshot, or a replay when the reconnect carried a cursor the
server's ring still held; every later frame is reduced by the pure `live/transcriptReducer.ts`
into the store's `transcripts` slice and moves the cursor. A `transcript.partial` has no seq:
`applyPartial` sets the text of a partial message and leaves the cursor. A frame at or below the
cursor is skipped, live or in a replay. A drop reconnects from the cursor with a doubling wait.

| Close | What the stream does |
| --- | --- |
| `4409`, the reader lagged | Reconnects after 250 ms, doubling to 30 s while it keeps lagging. A socket that stayed open 30 s starts again at 250 ms. |
| `4404`, the agent is unknown | Ends the stream, and watches the agent list. When a fetch after the close names the agent, it reconnects from the cursor. |
| Any other | Reconnects after 1 s, doubling to 30 s. |

The watch counts only fetches after the close, so an id in a stale list does not loop. Nothing closes every
stream at once, so a provider that unmounts and mounts again comes back with its streams
intact.

A sent message shows at once, before the daemon's own echo of the turn arrives: `sendLocal`
appends a `pending` stand-in item straight to the store. It returns `remove`, for a failed send,
and `confirm`, for a send the server took. An echo, live or replayed, marks the oldest stand-in
not yet echoed. Most sends echo as a user message. A skill command echoes as its `skill` item,
and `/compact` as its `compact` boundary. The stand-in drops when it is both confirmed and echoed, in either
order. The text is not compared: the echo of a slash command or an attachment differs from what
was typed. A snapshot replaces the items, and the stand-ins go with them.

`session/Transcript.tsx` draws each item in a memoised row. The reducer keeps the object of an
item that did not change, so an append draws one row. A row draws again when its item, gutter
mark, deferred flag or handlers change, so `SessionTab` builds its handlers once.

**Commands are mutations.** One hook per command in `api/` — `useApprove`, `useLaunch`,
`useSetStatus`, `usePutOnDesk`, … — over one POST, PATCH or DELETE. Its `mutateAsync` resolves
with the result, or rejects with an `ApiError` carrying the code. On success the hook
invalidates the keys the command touched, except the agents, tasks, documents and comms lists:
the command's change notice brings the changed row, and each reconnect starts with a `reset`.
`useCreateWorktreeTerminal` is
the exception: it writes its reply into the cached worktree, so its control turns into a link
before the notice arrives. `useSetAutoMerge` waits for the new state: the server answers once its
world holds it, and the hook awaits the worktrees refetch, so the switch spins until it reads the
change. A command that starts an **Operation** answers `202` at once, and
its hook resolves on the `202`. The worktree hooks, `useStop`, `useResume` and `useDismiss` share
`useStartOperation` in `api/operations.ts`. The launch hooks post on their own. The board and
the console carry the run.

Every control that sends a command is an `AppButton` (`ui/AppButton.tsx`), and the button owns
what happens next. A handler that returns a promise puts the button in `processing`: disabled,
busy, with a spinner. A rejection puts it in `error`: it reads "Failed", the message is its
`title`, and a click retries. It is ready again after three seconds. So a refused command shows
on the button that asked, and no view keeps an error of its own. An **Operation** refused
mid-run shows on the unit it marks and in the console instead — see "What an operation marks".
Each **Bulk bar** also keeps its own error: a run over many items can partly fail, and
"Failed" on one button cannot say which items or why. The
shaping control calls its mutation, gets the server's 501, and reads "Not implemented yet".

An action's icon comes from `ui/actionIcons.ts`: a call site names a verb and never imports
lucide. `AppButton` and `SplitButton` take it as `icon`. The
GitHub mark stays hand-drawn.

**Loading and errors.** `useWorld` is `loading` until the six tables the canvas draws from have
data, so the canvas never draws nodes without lanes: it shows "Loading the world…" and the task
list "Loading…", never "No task matches". A required table that fails makes it `error`, and
both views show the message with a Retry. Once every table has data, a refetch that fails keeps
the data on screen. TanStack's structural sharing keeps an unchanged list the same object, so
a refetch that changed nothing re-renders nothing.

**The world store.** `api/worldStore.ts` keeps one world store per query client. The store
builds the `WorldView` from the query cache's eight lists, and builds the table of a list once
per server response. A reader of the world reads it in one of three ways:

| Read | Re-renders when | Use it for |
| --- | --- | --- |
| `useWorldSelect(select)` | the slice changes by structural equality | a reader that needs a part of the world: rows, counts, flags |
| `useWorld()` | any of the eight lists changes, loads or fails | a reader that needs it all, or that is not hot |
| `useWorldAtCall()` | never | a handler that reads the world only when it runs |

`useWorldSelect` reads the store through `useSyncExternalStore`. It passes each new slice
through TanStack's `replaceEqualDeep`: an equal slice keeps its last object, so React skips the
render. Rows keep their identity across a refetch, so this compare is cheap. `useWorldSelect`
mounts the eight list queries with `notifyOnChangeProps: []`. `useWorldStatus()` gives the load
status, the errors and a retry with no table, and re-renders only when a list loads or fails.

**The desk keeps its packed objects.** `canvas/useDeskLayout.ts` lays out the desk graph, then
runs `replaceEqualDeep` over the new `Packed` against the last one. Each stop, box and lane that
did not change keeps its object. `TaskNode`, `BoxLabel`, `LaneLabels` and `DeskLines` are
memoised, so an agent change re-renders the node of that agent only. These leaves do not read
the world: `Canvas` computes each node's first tool and each box's **Parent server** in one
pass, and passes them in as props. `Canvas` re-renders on each world change anyway to lay out
the desk, so one pass there costs less than one subscription per node. Each `NodeAction` and
its tool hooks read the world with `useWorldSelect`, so an agent change re-renders only the
actions it changes. `replaceEqualDeep` shares plain objects and arrays only: a `Map`, a `Set`
or a class instance in `Stop` or `GraphNode` gets a new object on each change.

The `desk` is its own resource: one entry per task and per free agent on it, carrying the entry's
id and when it arrived. An id names its kind — see `CONTEXT.md`, "Desk" — and
`protocol/deskId.ts` builds and splits one. The server adds an entry for every agent it sees
running, so a task launched from the UI joins the desk as well.

## The canvas, the task list and the panel

The canvas is where the user decides. The panel is where the user reads. The task list is where
the user chooses what the canvas draws. The worktree table, in the **Project dialog**, is where
the user manages one project's worktrees. The Comms view is where the user keeps track of what to
tell people outside the team. The Projects view is where the user adds a project.

A project with **Project warnings** draws a warning mark beside its name: the canvas lane label,
the kanban lane head and the Deck list head. The mark's title and accessible name hold the text.

The canvas draws a node when it is on the desk, or it has a live agent. The liveness half is
what makes running work always visible: an agent shows the moment it starts, before the server's
own desk entry arrives. It opens near-empty against the real server, because the world holds
about 700 tasks across every project and most of them are finished. The task list lists every
task with filters for status, project, branch and text, and each row toggles that task on or off
the desk. The top bar links Desk, Tasks, Comms, Projects and Chat, and a phone's **Foot bar**
links its places; see "The three layouts". The
filters are at the top of the desk and the task list: `shell/FilterTools.tsx` draws a Filter
button with a popout, a chip for each chosen filter with a remove control, and a search button
that opens the search field. A field with text stays open. While a filter or a search is set,
"Clear filters" clears them all, and sets Tasks' status back to Open. `shell/DeskTools.tsx` adds the
**Desk mode** switch, and the zoom tools in graph mode. Project and Branch apply to Desk and Tasks
only. The Project filter takes several projects: `ProjectField` in `shell/FilterBar.tsx` is a
`MultiSelect`, in the popout and in the narrow side sheet. No picked project is every project. A
new Project filter keeps the Branch filter while it holds the branch's project or holds none
(`projectsPicked` in `selectors/filters.ts`). The Project and Branch options are what the views on
screen draw. `filterOptions` in `selectors/filterOptions.ts` reads the Desk's options off
`deriveGraph`, so no Desk option filters the canvas to nothing. A selected value stays offered
across a view switch. A selected branch drops out once no view in the world names it. Desk has an
Agent state filter. Its Has PR choice keeps
the tasks with a **Registered PR**: the cards that draw a PR chip. Tasks has a status
control. Desk and Tasks share one Search text, `filters.text`
(`?q=`).
A task matches by its id, notebook id or title; a free agent by its id or its drawn title. Every
`deriveGraph` reader follows it, so the attention tag and the New work project radios narrow
too. The field commits the text after a 200ms pause, so a keystroke does not re-derive every view.
The field takes a text the URL changes under it, such as one Back returns to.
Desk and Tasks also share the Comm filter, `filters.comm` (`?comm=`): only the tasks whose
`comms` name it. A free agent or an empty worktree has no task to link, so the Desk draws neither
under it.
A filter change takes the canvas view back to the top left. A world update never moves the view
of the canvas.

The narrow layout has no room for the desk tools. Filter and search open
`shell/FilterBar.tsx` in a side sheet, as `<FilterBar layout="stack" />`: one control a row. The
location's view is the one main view there, so the sheet holds only that view's controls. Filter
counts the filters off their default (`selectors/filterCount.ts`). Needs you holds the Desk
filters: `filterView` in `selectors/filterOptions.ts` maps the view.

`View` has one exhaustive switch, in `selectors/filterOptions.ts`. Its docstring in
`store/uiSlice.ts` lists the other sites to edit by hand when it widens.

### Which PR a task shows

A pull request belongs to a branch, and a branch outlives the task that made its PR. A later task
on a recycled branch would resolve to the earlier task's PR. So the node, the deck row and the
expanded card show only the task's own **Registered PR**: never the branch's PR, and never another
PR in its **Chain**. A free agent's card shows no PR.

A task can link more than one PR. `selectors/cardPr.ts` reads the newest one, the last in the
task's `prs`, then its state:

- When the worktree's `prNumber` equals that number, the chip takes the worktree's state, draft
  flag and colour.
- When the numbers differ, the chip draws the number and link with no state. The branch now has
  a newer PR, and the registered one has no reading. No per-number GitHub query is made.

A withdrawn PR is unlinked from the task, so no card draws it.

`PrChip` draws a `PrReading`, not a `Worktree`. The worktree table and the **Worktree box** pass
`worktreePr(worktree)`, the branch's own PR: those views are about the branch, not a task.

### Where a task launches

`session/useLaunchOptions.ts` gives the launch choices: "Launch on <this server>", then
"Launch on <host>" for each online **Remote host** in `GET /api/host`'s `remoteHosts`. The button
always says "Launch"; the choices are in its menu. The server's name is the `host` entity's `name`.
Before the host loads, the first choice is "Launch here". The node card's split button and
the deck row's swipe both use these choices, so the two cannot launch in different places.

The default is the host of the task's newest agent when that host is online. Else it is here. The
host comes from the agent's **Id prefix** (`Agent.host`).

The New work dialog's Start, for a new task and for a Linear plan, uses the same host choices.
`useHostChoices` gives the hosts and `hostOptions` builds the options, with the words "Start on
<host>". A new task has no earlier agent, so the default is always here. The chosen host goes to
`POST /api/tasks` or `POST /api/linear/tasks` as `host`. A free agent and an investigation start
here only, so their Start is a plain button.

The session tab's meta line starts with the agent's remote host, or `<host> offline` while its
link is down. An agent on this server shows no host.

### The worktree table

`worktrees/WorktreeTable.tsx` draws one project's worktrees, in the Project dialog's Worktrees tab.

It is the only surface that shows a closed worktree. The
canvas draws each open worktree as a **Worktree box**, and the box's label opens the same sync,
environment and close controls. `selectors/worktrees.ts` reads the rows from the world, so a
worktree with no node still draws.

The columns are worktree, branch, dirty, local, remote, PR, links and agents. "Remote" is `prCommits`
once a pull request is open and `pushedCommits` before one is, which is what commits waiting on the
remote means for a branch waiting on a new PR — `cli.pr_display` reads the same two fields, so the
table and the terminal give one reading. "Agents" is the world's agent rows joined by `worktreeId`,
minus subagents and exited rows; it is not `sessionCount`, which is a process sweep and counts a
shell as readily as an agent.

A closed worktree is listed only when the Open or All switch is on All, and reads as parked.
The switch sits in the table's toolbar and writes `?closed=1` while the dialog is open. `_main` sorts
first, because it holds the branch the others are cut from.

Each row draws the shared worktree controls from `worktrees/WorktreeControls.tsx`.
`WorktreeLinks` fills the links column: Changes, the dev env and cmux. The row passes it no PR,
because the PR column draws its own chip, which the narrow layout puts by the name. `WorktreeCommands` fills
the last column: Merge, Auto-merge, sync, the environment control and the close control. Delete is in the
close control — see "The worktree area". `_main` is offered no close control, because it holds
the main checkout, but it still syncs.

### The Projects view

`projects/ProjectList.tsx` draws one row per **Project** in the world: its name, its open
worktree count and whether it has Linear. The count includes `_main`, and comes
from `world.worktrees`.

**Add project** opens `projects/AddProject.tsx`, which posts `{gitUrl}` to `/api/projects`. The
reply is `202 {operationId}` at once, because a clone can take minutes. The dialog follows that
operation in `world.operations`. When the operation is done, the Project dialog of the new project
replaces it. It shows the operation's words when it is refused or failed. A refusal of the post
itself, such as a name the world holds, shows the same way.

`shell/ProjectOverlays.tsx` draws the three project dialogs from the location, over any view and
on every layout: the **About box**, Add project and the Project dialog. They open each other,
so one place draws all three.

### The Foreman tab

`foreman/ForemanTab.tsx` is the **Foreman tab**, a panel tab of kind `foreman`. The top bar's
Chat link opens it, first in its project's "no worktree" group, and shows the panel. `/foreman`
redirects to `/desk/graph?panel=foreman`. `foremanOf` in `selectors/agents.ts` picks the foreman
as the server does: the live one, else the newest that exited.

| The world holds | The tab draws |
| --- | --- |
| a live foreman | its `SessionTab`, with no `controls`: no Resume and no end-of-work control |
| an exited foreman | **Resume the foreman** over its `SessionTab` |
| no foreman | **Start the foreman** |

Both buttons post `/api/foreman`. The canvas skips an agent whose `foreman` flag is set, as it skips
a subagent. A live agent draws even off the desk, so the server keeping it off the desk is not
enough. An attachment from the tab is refused: an upload needs a project, and the foreman has
none.

### Voice mode

`SessionTab` calls `voice/useVoice.ts`, so every session view has **Voice mode**: the Foreman
pane, a session in the panel, and a session in the narrow layout. `MessageInput` draws the Voice
toggle beside Send, and the mic while voice is on. It draws them only when `GET /api/voice` says
available. The UI reads that once per page load, so a new key shows its toggle after a reload. A
subagent has no message box, so it has no toggle. An exited agent's toggle is disabled, unless
voice is on, so the user can still turn it off.

`voice/VoiceProvider.tsx` holds which session view has voice, app-wide, by a token per view.
It is not keyed by agent, because one agent can show in two views at once. There is one mic and
one speaker, so voice on in one view turns it off in the others. A view that unmounts with voice on
turns it off, so no hidden view speaks.

| The user | The view |
|---|---|
| turns Voice on | unlocks the audio element, then takes the finished replies as read |
| taps **Talk** | stops the reply that plays, drops the queue, and records |
| taps **Stop and send** | uploads the clip, and sends a non-empty transcript through `useSendMessage` |
| waits | reads each assistant message that finishes, in transcript order |

A reply is read by its `speakableText` (`markdown/speakable.ts`), cut to the server's
4,000-character cap. It keeps the `high` segments
of `attentionSegments`, as plain prose. Code, tables, images and HTML drop out, and a link keeps
its text. A message with nothing left is skipped.

iOS plays audio only from a user gesture. So the toggle's click plays a short silence on the one
`<audio>` element, and every later reply reuses that element.

`voice/devices.ts` puts `MediaRecorder` and the audio element behind `VoiceDevices`. `AppDeps`
takes a `voiceDevices`, as it takes a socket factory, so the suite drives `fake/fakeVoice.ts`.
The fake server's speech holds the text it read, so a test asserts what the user heard.

### The Project dialog

`projects/ProjectDetail.tsx` draws one project in two tabs. `?dtab=` holds the tab. A tab change
replaces the history entry, so Back closes the dialog.

- **Overview** shows the `_main` path, the worktree range and Linear.
  `projectPaths` in `selectors/projects.ts` derives the paths from `_main`, which every project
  has. The worktree range is `<project folder>/<project>-alpha..zulu`. The home directory reads
  as `~`: `GET /api/system` supplies `home`, because a browser cannot know it.
- **Worktrees** draws the worktree table for the project.

The footer has **Set up** and **Create your first task**. The second reads **Create task** once
the project has a task of the user's own: any task whose `command` is not `setup-project`, in any
status. The button opens the new-work form, seeded with the project.

A **PanelLink** clears `?detail=`, because the modal dialog would cover the tab it opens. Back
reopens the dialog.

### The About box

`about/AboutBox.tsx` reads `GET /api/system` and `GET /api/host`. It has four blocks:

1. **Version.** The tag, the commit, the update state, and the last **Update job**. A run with
   no release manifest reads "development build".
2. **Hosts.** One row for this server and one for each **Remote host**, as the brand guide's
   "The About box" gives it. The figure is `memoryUsedBytes / memoryTotalBytes` or the CPU load.
3. **Notifications.** Turns **Push notifications** on for this browser. See "Push
   notifications" below.
4. **Facts.** The projects directory, the config directory, the core plugin's skills, whether
   `minnstack` is installed, whether the agent host answers, and the **Passkey** this browser
   signed in with.

`AboutBox.tsx` reads `GET /api/host` for the rows and `GET /api/client` for the browser line.
`about/HostRow.tsx` draws each row: the name, then its words:

```
monolith   This server · cmux · SSH
cobalt     Remote host · online since 10:42 · cmux · no SSH: set dev_host
zinc       Remote host · offline since 10:40 — Cannot connect to host zinc.ts.net:2772
This browser is on monolith
```

An offline host with no reason yet reads `connecting…`. A fact not yet read shows no word. A
remote host's words also say a failed or interrupted last update, or a failed read of its
install. The last line says `This browser is on no known host, so no cmux links show` when the
browser is on no host the server knows.

The dock has Sign out on the left, and Add project and the Upgrade split button on the right.
Add project is the Ink button on a world with no project. Else Upgrade is.

`about/UpdateRow.tsx` starts an **Update job** after a confirm, which takes the place of the
dock. The confirm counts the live top-level agents that the chosen scope stops. The split
button's default upgrades each online **Remote host** that can update, then this server. The
menu upgrades this server only, or one remote host only. With no such host, it is a plain
"Upgrade". The hosts go first, because this server's job restarts it and cuts the page's link.
A host that refuses stops the sequence, and the dock shows `<host>: <its words>`.

`useStartedJobs` (in `api/system.ts`) holds the job each host started, with one
`JOB_START_MS` timer for each. `useSystem` then reads `/api/system` every `UPDATE_POLL_MS`: from
the click until the job's record replaces the old one, and while the record says `running`. The
orchestrator restarts in the job, so a failed read keeps the last good body. A job that writes
no record in `JOB_START_MS` reads "did not start". After a job this page started installs a new
tag, the Version block offers Reload, because the page still runs the old bundle. A development
build (`canUpdate` false) disables the button.

A remote host's row reads its install through `/api/hosts/{name}/…` (see
[dispatch by name](remote-hosts.md#by-name)). An offline host shows its name and state only.

It opens itself when the world is ready and holds no project. A close sets `aboutDismissed` in
the store, which a reload clears, so it does not open again in that page load. The mark in the
top bar sets `?about=1`, which opens it whatever the project count.

Each host row's line comes from `live/useMetricsStream.ts`, which opens the metrics socket while
the row is mounted, so the row shows the server's whole history at once. With a `host`, the hook
opens `/api/hosts/<name>/machine/metrics/stream`, which the parent joins to the host's own
socket. `about/Sparkline.tsx` draws the line. The socket factory comes from `SocketFactoryContext`, which `LiveProvider`
sets, so the fake server's socket serves the seeded history.

### The Comms view

`comms/CommList.tsx` draws one row per open **Comm**: its title, its recipients, its linked task
count, and the highest **Landing** status among its tasks. The rank is none, `done`, `merged`, then
each deploy step; `selectors/comms.ts` holds it and the strip text. The Open or All switch adds the
closed comms. It is the view's own state, not a filter in the URL, because no other view reads it. On the
narrow layout the rows stack, as the task list's do.

`comms/CommEditor.tsx` opens through `shell/OpenItem.tsx`: beside the list on the Comms pane, and
as a side sheet on any other screen. It edits the title, the content, the
**Comm category**, the project and the recipients, which are chips: Enter adds one, and Save
also adds what is left in the field. On a new comm, the project follows the category's
**Default project** until the user picks one. It lists the linked tasks, each with its landing
strip, such as `merged · UAT ✓ · live ○`: ✓ is `landed`, ○ is `not_yet` and ? is `unknown`. A
task that is not done shows its status. New task opens New work seeded with the comm's title,
content and project, and `task.create` sends `comms`, so the link is in the same write.

A link is the task's own `comms` field. So the Link picker and each Unlink write through
`useUpdateTask` with `comms`, at once and not through a form's Save. The task editor's
`comms/TaskComms.tsx` links comms the same way. The `comm` notice that follows refetches the
comm, with its new `taskIds`. `comms` stays off `TaskEdit`, so it is never in the task form's
diff. Both pickers pass `recent` to `ui/ComboBox.tsx`: an empty field offers the five ids that
`ui/recent.ts` holds for this browser. Close comm and Reopen comm write `closed` through `useUpdateComm`. Close comm also closes the
editor, so it is disabled while the form holds unsaved edits.

The toolbar's **Draft updates** button reads its count from `queueSize` in `selectors/comms.ts`:
each open comm's distinct queued tasks. A task that feeds two comms counts once for each. At 0
the button is disabled. A row with an unsent **Comm update** says `draft`. The editor's Updates
section lists the comm's updates, newest first. A draft is a text area with Save update and Mark
sent. Mark sent sends unsaved content in the same call, so an edit is never lost. A sent update
is read-only text with its sent time.

The `comm` notice patches the comms list per id, as `task` does: see "Changes are notices". `/scenario/comms` opens the fake mode on three comms over tasks at
each landing step. `c1` holds one sent update, so it queues only the steps that update does not
hold. The fake keeps no step rows: it reads a task's steps off its landing.

The sync control is `worktrees/SyncControl.tsx`. Its main segment, "Sync", sends `plain`.
Its menu adds "Sync & squash" (`squash`). A conflict goes to an agent: see "The merged sync" in
`orchestrator-server.md`.
`_main` gets "Sync" alone. The chevron is named "More sync actions", apart from the other
split buttons' "More actions", so a row with two menus stays readable to a screen reader.

The merge control is `worktrees/MergeControl.tsx`. It draws "Merge" only when the worktree's
**PR state** is `ready` and the pull request is not a draft. While the **PR match** is `differ`
it draws disabled, with a title that says to sync first. It is a `ConfirmButton`, because a
merge cannot be undone. `WorktreeCommands` draws it first, so every surface that draws the
worktree commands carries it: the Worktree card and the worktree table. The **Stage tools** have
the merge as a menu item, and the **Task bar** of a tab with no one node has it in its worktree
menu.
GitHub's refusal shows as the confirming button's title, and the question stays open.

The **Auto-merge** control is `worktrees/AutoMergeControl.tsx`, a switch drawn as the Jig switch
is: a quiet button with a read-only checkbox. It draws while the PR waits (`ci-running`,
`unknown`, `checks-unreadable`), and in any open state while auto-merge is on, so the user can
turn it off. So a PR with auto-merge on that reads `ready` draws Merge and the switch together:
GitHub can still hold the merge for a required review. The switch has no confirm, because
turning it on merges nothing yet. It does not draw on a draft, or where the repository does not
allow auto-merge. While the **PR match** is `differ` it cannot turn on.

The environment control is `worktrees/EnvControl.tsx`, a split button over the env state; its
options are listed in [the guide](../guide/dev-environments.md#the-environment-in-the-orchestrator).
The expanded card has the same commands as items of its menu: see "The Stage tools".

The task list opens on Open: `todo`, `in-progress` and `built`, for the same reason the canvas
opens near-empty. The Open or All switch shows every task. The filter has each more specific
choice, and a pick that is neither Open nor All shows as a chip.

A row's status is a tag, with the state words after it (`ui/meta/StatusState.tsx`). A click
anywhere on a row opens the task. The row's click guard skips links, so the agent link in the
state words does not open the task. The title cell carries a real button, because a table row
reaches no keyboard.

`shell/OpenItem.tsx` draws the open task, from the location's `?edit=`. On the Tasks pane it is a
slot beside the list, so the list stays usable. On any other screen it is a side sheet. The
narrow layout keeps a modal. The slot traps no focus, so Escape is a document listener. It acts
while the focus is in the slot or on no element.

The task opens read: `OpenTask` in `tasklist/TaskEditor.tsx` draws a facts row with the status
tag and the pager "n of m". `tasklist/TaskView.tsx` draws the fields as a list, then the content. The dock holds the desk toggle, Edit, and the Ink Start,
which shows only when the task is `todo` and **Actionable**, and no agent works on it. The "more" menu holds Delete,
with its confirm. Edit swaps the read view for the form of `tasklist/TaskEditor.tsx` in the same
place. The expanded card's **Edit task** opens the task in edit mode, and the pager keeps the
mode. Save patches the changed fields. A changed status goes out through its own route rather
than the batched PATCH, since status is folder-derived. In the read view, the status tag in the
facts row is a menu: a pick sets the status through the same route at once, with no Save. The pager steps to the adjacent task in
the list's filtered, sorted order, and is disabled at either end. The pager, the close, Escape
and the backdrop all go through one unsaved-changes guard.

A row's node becomes its checkbox on hover, on focus, and while any row is ticked. The header has
one that ticks every listed row. When a row is ticked, the **Bulk bar**, docked under the table,
reads "N selected" and offers a status menu, On desk, Off desk and Clear. The server has no batch route, so `tasklist/BulkActions.tsx` calls the per-task routes
one at a time: each status write re-reads the Task tracker, and parallel re-reads race. A row already
in the target state sends nothing. A refused row does not stop the others. The bar then shows
the failed count and the first reason, and keeps only the refused rows ticked. The ticked set is
local state in `TaskList`, and holds listed rows only: a row the filter hides is unticked, so the
bar never acts on a row the user cannot see.

`ui/useBulkRun.ts` holds that run loop, and the canvas **Bulk bar** uses it too. Shift-click puts
a task or free-agent node in the canvas **Selection**. With two or more selected,
`canvas/SelectionBar.tsx` floats over the board, top-centre, with four actions:

| Action | Applies to | Skips |
|---|---|---|
| Set status | task nodes | free agents; tasks in that status already |
| Link a comm | task nodes | free agents; tasks linked to it already |
| Unlink a comm | task nodes linked to it | the rest |
| Dismiss | task and free-agent nodes | a node with nothing live and no desk entry |

`selectors/bulkTargets.ts` holds these rules. A bulk Dismiss closes each worktree at most once;
`planDismiss` says which node closes it and why. A worktree closes only when the selection covers
every **Holder** of it, and then the last selected node in it closes it. When the plan terminates
a live agent, the button asks first and names the count.

A node is one of two kinds. A **task** node stands for a task of the Task tracker, with or without an
agent. A **freeAgent** node stands for an agent with no task, and takes its title, branch and
lane from the worktree it runs in. A `mael add --daemon` session is exactly that: the
launch starts a driven agent and passes no task, so the session draws as a freeAgent node. An
agent linked to a task draws as that task's node, so nothing appears twice. Edges come from
`task.follows`, so a free agent is never an endpoint. A subagent, an agent with a `parent`, is
never a node's agent and never a node: it is reached through its parent's session tab.

A follower sits on the **Follows row** of the task it follows, left of it. A link that no row
shows is a thin **Follows link**. `reduceEdges` in
`canvas/reduce.ts` drops a link that a path through unfinished tasks implies, so the canvas draws
fewer links than the Task tracker holds. The expanded card names the unfinished task that a task
follows: "After <id> <title>".

The canvas also makes and cuts follows links. Each task node has a **Link handle** on each side
of its shape (`canvas/LinkHandles.tsx`). A handle shows when its node is hovered or holds the
focus. A free agent and an opening node have none.

- **A click on a handle opens New work** on a `link` seed in the node's project. The left handle
  sets Follows: the new task follows this one. The right handle sets Followed by.
- **A drag from a handle is a Link drag** (`canvas/useLinkDrag.ts`). A move over 4 px draws a
  curve from the round end of the handle to the pointer (`canvas/LinkDraft.tsx`). The pressed
  handle gets `data-link-from`, so it stays shown. A node that can take the link gets
  `data-link-ok`, set to its landing side: it shows that handle, and the curve snaps to it. On release over a task node, `linkWrite` in `canvas/connect.ts`
  gives the one task to write and its whole new `follows`. A Follows row puts the follower on
  the left, so the link draws in the direction of the drag.
- **`linkWrite` refuses** the node itself, a node with no task, a link that exists, and a cycle
  (`followsClosesCycle` in `selectors/follows.ts`). The server refuses a cycle too. The client check keeps such a target dark, so the user sees
  no failed write. Two tasks of two projects may link.
- **The drop reads its node from the `pointerup` event target**, with `closest('[data-task-id]')`.
  It needs no hit test, so it works in jsdom as in the browser. A touch press captures the
  pointer to the handle, so the press releases that capture. A release on the plane, or Esc,
  writes nothing. The click that ends a drag opens no card and no New work.
- **A Link cut** (`canvas/LinkCuts.tsx`) removes one drawn link. `packLanes` names the follower
  and the followed task of each row piece, branch and thin link in `cuts`, with a hit path and a
  cut point. The pieces of one colour merge into one path, so the hover needs these. A hover
  draws the link thicker in Ink and shows a ×. A click writes the follower's `follows` without
  the followed id. A refused cut shows "!" on the ×, with the message as its title. A hidden ×
  takes no pointer, because a cut point can sit over a node that the link does not join.

Each write reads the whole `follows` list from the world, never the drawn links, and nothing is
optimistic. A link draws, or goes, when the refetched world holds the change. A link that
`reduceEdges` hides has no cut on the board; the task editor still edits it.
`followsAfterConnect` and `followsAfterDisconnect` in `selectors/follows.ts` compute the new list
for the canvas and for the editor.

The expanded card (`canvas/ExpandedCard.tsx`) shows the title; the status line (the task id, the
status of the task as a tag, the state of the agent, the comm); the worktree chip and the branch;
the PR with its state in words, or the **Clean-up flag**; "After" when it applies; the note; the
documents; then the **Stage tools**. The state of the agent is the mark of the node and the
words of `agentWords`: the brand guide lists them. The note is the agent's note when it wrote
one, and its last message otherwise: a note is the agent's own account of its work. The age
beside it is dated from the last message, never the note, because silence means the agent said
nothing. An agent that noted once would otherwise look alive for ever.

A row of quiet links opens each document of the node: the documents the task or free agent owns,
then the documents the task links, with no archived document. Each link reads its kind and
version, "Plan · v3" (`documentMenuLabels`), and a Stage menu reads the same. Its hover words and
its accessible name are the **Tab picker**'s label, `<title> v<n> · <status>` (`documentLabel`).
The picker keeps only the documents that open in its worktree. A document that awaits review also stays the target of the Review first tool.

`canvas/nodeLook.ts` gives the look of a node from its `NodeState` and its zone: the outline, the
inner mark, the ring, the prominence and the clean-up flag.

### The Stage tools

`stageTools` in `canvas/stageTools.ts` gives the stage of a node and its **Stage tools**: one
first tool, at most two tools beside it, the menu, and `waitsOnUser`. It is a pure function. The
caller gives it `ToolFacts`: what the node holds that a tool needs, such as an open worktree, a
**Registered PR** or a document.

| Stage | When | First tool | Beside, in rank |
|---|---|---|---|
| `queued` | Not actionable yet | Edit | Dismiss |
| `next` | Not started | Start | Edit, Dismiss |
| `works` | The agent works | Open the session | Changes, Dev env |
| `attention-plan` | A plan awaits review | Review the plan | Session, Dev env |
| `attention-document` | A document awaits review | Review | Session, Changes |
| `attention-question` | A question or a permission waits | Answer | Changes, Documents |
| `unanswered` | The agent ended its turn and waits for a reply | The reply field | Session, Documents |
| `stopped` | The agent is terminated or has exited | Resume | Session, Documents |
| `built-checks` | The PR is not ready, or the **Merge request** did not pass | Changes | Session, Auto-merge |
| `built` | The PR is ready, or the **Merge request** passed | Merge | Session, Changes |
| `built-clean-up` | CI failed, a conflict, or the agent exited with an error | Open the session | Changes, PR |
| `built-works` | The agent works after the PR | Open the session | Changes, PR |
| `done` | Merged | Dismiss | Session, Documents |
| `free` | A free agent | Open the session, or Resume when it is not live | none |

The row names the first two tools of the rank that apply to the node. A tool that does not apply
is left out, and the next one in the rank takes its place. A first tool that does not apply
leaves the row with no button.

The first attention item that asks for an answer names the attention stage. An exit and a CI
failure ask for none: a node that holds those items alone keeps the stage of its own state.

The menu holds each other tool that applies, in five groups:

| Group | Items |
|---|---|
| Open | Session, Changes, each document, each running dev env service, the PR, Open in cmux |
| Env | Start, Stop and Restart the env, then each optional service |
| Branch | Sync, with the option "Sync and squash"; auto-merge on or off; the merge, or the next action of a **Merge request** |
| Task | Edit the task, Reopen the task, the fix of a drift |
| End the work | Terminate, Dismiss with its options, Cancel the task |

`waitsOnUser` says that the next move on the node is the user's. It is true for a node that
holds an open attention item, and for `next`, `unanswered`, `built` and `done`. It is true for `stopped` and `free` only when
the agent exited with an error, and for `built-clean-up` only when no live agent resolves the
clean-up.

`canvas/StageToolRow.tsx` draws the tools from a node alone: the first tool as a button, the
tools beside it as quiet actions, and the menu as `ui/Menu.tsx` behind "More actions", in two
columns that stack on `--narrow`. A view has at most one primary button: the first tool of the first attention card in
view. Each other first tool is the Ink button. The Task bar draws it as a ghost button when the
node waits on an attention item, because the Decision or the review dock of the tab holds the
primary button.

`nodeToolFacts` reads the `ToolFacts` of a node from the world and the client alone, with no
hook. `canvas/useToolActions.ts` holds the hooks that the tools act through: launch, resume, the
end of work, the worktree's menu parts and the task dialog. A view mounts it only where a tool
draws, because 80 nodes on the desk would otherwise each run them all. `NodeAction` does not
use it: it has one component per first tool, and each runs only the hook of its tool.

**On a collapsed node.** `KanbanCard` asks `useWaitingTool` for the first tool, and `Canvas` asks
`waitingTool` for each `TaskNode`. The first tool is null unless `waitsOnUser` is true. `canvas/NodeAction.tsx` draws that tool below the
title, as a 12 px icon and a word. A tab tool opens its tab, and Reply opens the session.
Start, Resume, Merge and Dismiss run their default option; Merge asks first. Edit opens the task
dialog. The action is Slate on a small node and Ink on a card. On the first node of
`attentionNodes` in view, the node the attention tag goes to first, it is Seal text.

**The omit rule.** `stageTools` takes a list of tools to leave out. Its docstring states the
rule. `TAB_TOOLS` in `canvas/useToolActions.ts` lists the tools that open a tab.

`useWorktreeMenuParts` in `worktrees/useWorktreeMenuParts.ts` builds the menu items of a
worktree, for the worktree menu and the row's menu. `mergeApplies` is the pure test of whether it
has a merge item.

The Dev env tool opens the Dev env tab of the first service that serves a page. When the env is
stopped, it reads "Start the env" and starts the env. The Documents tool lists the documents of
the node in the order of the **Tab picker**, and opens the one the user picks.

An unanswered node's first tool is a reply field, under the agent's recent items.
`session/LastSaid.tsx` draws them under "Last said", clamped: a click expands them. The Expanded
node of an unanswered or a stopped agent shows it, and so does the Needs you card of an
unanswered agent, which opens the agent's stream for it.
`recentItems` in `selectors/transcript.ts` selects them: the last three things the agent said or
did. These are its messages of any rank and its tool calls, and not what the user said. A call
that raises a wait, such as `AskUserQuestion` or `ExitPlanMode`, is left out: the wait's prompt
says it. When the list stops at a wait, the tool call just before the wait is left out too,
because it is the call the wait asks about. `session/RecentItems.tsx` draws them, and a decision
shows the same list. Until the transcript arrives, the card shows the agent's `lastMessage`,
which the server cuts short.

The reply field is the session tab's `MessageInput`, drawn `inline`. `useSendMessage` in
`session/useSendMessage.ts` gives both surfaces the same send. Each holds its unsent text under
its own key, because both can be mounted for one agent. A reply starts a turn, so the node reads
`working` and the field goes.

The task list lists tasks only. The last group of every card menu, "End the work", holds every
chain. Terminate comes first, when the agent is live. Dismiss follows, and its second line names
the chain it runs. Each other chain is an option below Dismiss, with an indent. "Cancel the
task" is the last item:

| Node state | Menu |
|---|---|
| Live agent | Terminate · Dismiss · …and take off desk · …and close `<nato>` · …shelving the branch · …or trashing the branch · …or ignoring the branch · Cancel the task |
| No live agent | Dismiss · Off desk · …and close `<nato>` · …shelving the branch · …or trashing the branch · …or ignoring the branch · Cancel the task |

The option that Dismiss runs is not listed twice. A closed worktree has no chain, so the group
has the worktree's Delete instead.

Each option continues Dismiss, so the group reads as one chain. Each option runs one Dismiss
chain:

| Item | Dismiss chain |
|---|---|
| …and take off desk | `terminate`: stop the agent, then Off desk |
| …and close `<nato>` | `close`: the worktree close, then Off desk |
| …shelving the branch | `shelve`: the forced close (Shelve), then Off desk |
| …or trashing the branch | `trash`: the trash, then Off desk |
| …or ignoring the branch | `delete`: the **Remove**, then Off desk |

Each of these items is one `POST /api/desk/{deskId}/dismiss`, with the chain and, for a
worktree chain, the worktree id. The server runs the chain as one `dismiss` operation, so a
reload does not lose it partway. Terminate alone is `agent.stop`, and Off desk alone is the plain
`DELETE /api/desk/{deskId}`.

Dismiss runs one item of the menu. It closes the worktree only when the worktree can close and the
node is its last **Holder** (`worktreeHolders` in `selectors/graph.ts`):

| Node state | Worktree closes | Dismiss runs |
|---|---|---|
| Live agent | yes | …and close `<nato>` |
| Live agent | no, or no worktree | …and take off desk |
| No live agent | yes | …and close `<nato>` |
| No live agent | no, or no worktree | Off desk |

The first tool of a done node is a split button (`ui/SplitButton.tsx`): its button runs that
item, and its menu draws the item bold. The session head has the same chains in the "End the
work" group of its menu.

Every desk act draws a desk icon before its label (`shell/OnDeskIcon.tsx`,
`shell/OffDeskIcon.tsx`):

- The arrow points down for On desk and up for Off desk.
- The arrow takes a hue by direction: `--accent` onto the desk and `--tone-archival` off it. It
  reports the direction of the act, not state.
- A disabled menu item mutes the arrow with its text.
- In the menu, each item that takes the node off the desk draws the Off desk icon. Plain
  Terminate draws none.
- Exception: the On desk control in a task list row or a follows row shows a state. It is the
  brand toggle (`ui/Toggle.tsx`), on when the task is on the desk.

The four worktree items are left out when the worktree is `_main`, is closed, or does not exist.
With one item left, the control is a plain button. The worktree items are disabled while
the worktree has another **Holder**, and the second line says how many of each kind: "1 other
agent still running in alpha" when only live agents hold it, else, for example, "1 other agent and
1 other task still use alpha". A subagent is not counted, because it stops with its parent.

A queued task holds the worktree because it needs the branch as much as the in-progress task
before it. The worktree's own close controls count live agents only. The server's close refusal
stays the backstop.

The shelve, trash and ignore items ask first, beside the control, because each one loses or moves
work. `worktrees/closeConfirms.ts` holds the questions, and the close control asks the same ones.
Only the confirming answer sends anything. A `Menu` item with `confirm` asks the question in the
menu's place. A `SplitOption` with `confirm` draws it in the style of `ui/ConfirmButton.tsx`, and
holds both segments while it is open.

The card closes as the Dismiss starts. The node stays on the board, hatched, until the server
takes it off the desk. A refused Dismiss leaves the node on the desk with the reason as its
status words, **Unseen** in the strip — see "Operations" in
[the orchestrator server](orchestrator-server.md). The card, opened again, offers Shelve, Trash
and Delete as Dismiss chains, so each still ends off the desk. The node's text shows the
operation's words, so a refused Dismiss stays in view.

The session head in the panel puts the same end-of-work options in its "more" menu, from
`session/useEndOfWork.tsx`.

A Dismiss or an Off desk from the UI closes the node's tabs as it starts: the card, the session
head, a deck row's swipe and the **Bulk bar** all do. `nodeTabKeys` in `selectors/tabs.ts` picks
the node's session and document tabs. A chain that ends the worktree (`close`, `shelve`, `trash`
or `delete`) also closes every tab of the worktree's group, because those tabs have no worktree
left. A refused close loses those tabs too: the tabs close before the server answers. Terminate and Off desk keep the worktree, so its changes and
dev env tabs stay open for other work there. A node that leaves the desk another way, by `mael`
or from another window, closes no tabs: the user can still be reading them.

A node shows the bare notebook id, because its lane already names the project. A panel tab
shows the bare id too, because the panel sidebar beside the strip names the project.

An agent with no task shows its own agent id in that same slot, on the node and on the tab both —
the **Failover id** rule, which `CONTEXT.md` defines.

Clicking a node expands it in place, with the state in words ("Needs you · plan review", never a
raw agent state). Cancel, Reopen and Fix the status are items of the card menu. Esc, the close
button and a click on the canvas collapse it. `canvas/NodeCard.tsx` places the card, 340 px wide,
beside its node: at the first of right-top, left-top, right-bottom and left-bottom that covers no
attention or unanswered card. The card is a child of the world, so it pans and zooms with it.

Shift-click does not expand. It toggles the node in the **Selection**. When a card is open and
the Selection is empty, the card's node joins first, then the card collapses: it would cover the
nodes the bar acts on. A plain click empties the Selection, then expands as before. A Shift-click
on a lane, a zone or a box keeps the Selection.

The attention tag reads the drawn nodes, so the tag and the canvas show one reading. It reads
"N needs you" or "N need you": the nodes in state `needs-attention` and `unanswered` under the
current filters. It is hidden at 0. A click expands the next one, and the canvas scrolls the
node into view. `selectors/attention.ts` orders them by each node's best-ranked open item: plan
reviews, then document reviews, then questions, then permissions, then the rest, oldest first
within each. A task off the desk with no live agent draws no node, so the tag does not count it.
A click visits the `unanswered` nodes after the `needs-attention` nodes, oldest last message
first. `nodeState` in
`protocol/progress.ts` derives the state, so no attention item exists for it.

The "more" menu of the session tab head has an item that names the agent's permission mode. A
click moves the agent to the next mode: plan, then auto, then normal. The item shows the mode the
child last announced, so a refused change leaves it where it was.

Under the task title, one facts row names the task, the state, the worktree, the branch, the
model, how full the context is and what the session has cost. The row truncates rather than
wraps. An empty
field drops out. This matters most for a free agent: it has no task, so its own transcript is the
only place that says where it runs. The turn lines in the transcript carry no money: their
`costUsd` is the session's running total rather than the turn's, so the header says it once
instead.

The size is `contextTokens`, what the prompt last held, not the cumulative `totalTokens` — see
`docs/dev/agent-daemon.md`, "A turn", for why the cumulative figure cannot answer whether to
compact. It falls when the agent compacts.

Stop, the one action the head names, sends `agent.interrupt` — see `CONTEXT.md`,
"Interrupt". It is offered only while the agent is `processing` with no ask open. A waiting
agent's button is disabled, and its title sends the user to the ask, because an interrupt would
deny that ask and the route's reply would not say so. A question prompt offers that interrupt
itself, as **Decline & stop**, where the label says what it does to the ask. An exited agent's title says it has gone.
The node card's Terminate is the other act: it sends `agent.stop`, which runs as a `terminate`
operation.
Once the agent has exited, the node card offers Resume beside its Dismiss. Resume sends
`agent.resume`, as `mael agent resume <id>` does, and it covers a terminated agent and a crashed
one. It runs as a `resume` operation. Neither button waits for its operation. A refusal shows on
the card and in the console. Resume is a split button. Its menu's **Resume and compact** sends
`agent.resume` with `compact: true`, and the server makes `/compact` the first turn — see
`docs/dev/orchestrator-server.md`, "The compaction hold". For a task's agent, the menu also has
**New session**, one item per host as Launch has. It sends `agent.launch` with `newSession: true`,
which starts the task on a new session id and may reopen a done task. The item shows only when
the server would accept it (`startsNewSession`): no agent of the task is live, and the task is
actionable or done with every follow done. The main segment stays Resume.

The composer of a Stopped session is enabled. A send from it sends `agent.resume` with the
message as `text` and its images as `attachments`, so the message is the first turn of the
resumed session. The send waits for the resume operation to end, so a failed resume keeps the
text. Voice says to a live agent: it turns off when the agent exits, and its controls hide. A `!`
line is refused there.

**Compact first** is a Toggle beside Send, in `session/compactFirst.ts`, which holds the
thresholds and their reasons. It shows for an idle or exited agent with a large `contextTokens`.
It is on once `lastRequestAt` is old enough that the cache is cold. `useNow` ticks every 30
seconds, so the Toggle turns on while the user types. A choice the user makes holds until the
send. A send with the Toggle on sends `agent.say` with `compact: true`, or `agent.resume` with
`compact: true` and the text. A say that compacts first draws two stand-ins, `/compact` and the
message: the `/compact` echo comes first and takes the oldest stand-in.

Compact, an item of the head's "more" menu, sends `/compact` to the agent. This is a `say`, not a
command of maelstrom's own: a slash command reaches Claude Code as the text of a user turn. The
button is disabled unless the agent is idle with nothing pending, because a compact sent mid-turn
queues behind the work. A subagent gets neither the line nor either button: it has no
session, no worktree and no pipe of its own.

The button stays busy until the compact ends, which `awaitCompact` decides. The `say` resolves
when the server accepts the relay. The server also opens a **Compaction hold**, with no reply — see
`docs/dev/orchestrator-server.md`, "The compaction hold". A compact runs for 10s–130s after it.
So the wait watches the transcript, and settles four ways:

- The boundary arrives. The button clears.
- The turn ends without one. That is the refusal path, and it reports an error.
- The agent exits. It appends no transcript item when it goes, so the wait reads its state.
- Five minutes pass. Past that a spinner lies rather than waits.

See `docs/dev/agent-daemon.md`, "A compact", for why the refusal cannot be read any other way.

The items already on the transcript are remembered by id, not by count. A re-snapshot, a dropped
transcript and the host's own ring each renumber a positional marker.

The tab takes the last 50 events. A button above them reads "Show 50 earlier events" and adds
another 50, so the first render is capped at 50 cards and each reveal adds that many again. The
server keeps 5000 (`TRANSCRIPT_ITEMS` in `transcript_log.py`) and sends them all, which is cheap.
Drawing them is not: every message parses markdown, and every tool call builds a disclosure.
Reading old events is occasional, so a long session opens on the recent ones.

The button names what a click reveals, not what is left behind it. A button offering 3000 would
promise a reveal it does not perform. It counts *events*, the word the two existing notes use.

That button is not the truncation note above it. "Earlier events were not kept." means events the
host dropped, which exist nowhere. The button means events that exist, one click away. A `gap`
item's "N earlier events were dropped here." is the third: events the host dropped mid-stream,
named where they fell. Both notes can show at once, and the lost ones read first because they are
older.

`gutterMarks` runs over the drawn window rather than the whole session, so the first visible row
takes a time mark wherever it carries a readable stamp, even where the row above it in the full
transcript held the same minute.

The window anchors on the id of the oldest revealed event, not on its index. A count of drawn rows
would shrink the window from the top on every append, and an index does not survive a re-snapshot:
the server drops from the front of its own list past 5000, and a lagging reconnect replaces the
array outright. An anchor that is no longer in the transcript falls back to the tail.

The transcript follows the tail only when the reader already sits at it. The scroll event measures
that into a ref, rather than the render path, where the new event is already in the layout and
every reader would measure as being at the bottom. It allows a few pixels of slack: sub-pixel
rounding leaves a fully scrolled container a fraction short, and an exact test stops the
transcript following. A new event does not drag a reader away from the history they are reading.

A partial message is a `message` item with `partial: true`; see "A partial message" in
[orchestrator-server.md](orchestrator-server.md). The session tab draws it as follows:

- `AgentMessage` marks the card `data-partial`, and the stylesheet draws a caret at the end of
  its last block.
- The scroll effect also keys on the length of the partial message, because it grows and adds no
  item. It is not always the last item: a message sent while the agent writes lands after it.
- `MarkdownContent` is memoised on its source, so an unchanged card skips the markdown parse.
- `recentItems` skips a partial message, so the node card and the decision card show whole
  messages.
- A message that opens with `<user-attention low>` shows in full, in small Slate text.

The scroll effect keys on the whole transcript's length, never on the drawn slice's. Keying on
the slice would scroll the reader to the bottom on every Show more, which is what the click asked
to leave.

Prepending a window of rows leaves the reading position to the browser's `overflow-anchor`,
which is `auto` by default and made for this case.

The tab is keyed on its agent id, as the document tab is. It holds a scroll position, a window
anchor and a pending compact wait, and all three belong to one agent: a reused fiber opens the
next agent at the last one's state.

The transcript draws a full-width rule at the boundary, naming the fall: `compacted · 23k → 3k
ctx`. A tool row sits between two hairlines, and two rows in a run share one. The boundary rule
is full width and named, so it reads apart from them. A compact happens a handful of times in a session, and a
boundary is the one thing a rule is for.

A milestone takes the same rule, in `--ok`: `built · 95k · $2.10`. The figures are the stage's
own delta, and a name the flow does not declare keeps the compact register and gains `(?)`. The
rule is `--ok` at 40%, the stage name is `--ok` at full strength, and the figures stay muted.

Two turns the harness injects follow that rule. The summary it writes to carry the conversation on
folds under "carried over", the way a loaded skill body does: it runs to thousands of characters,
and read as an ordinary turn it buries the boundary above it. The host's own
`<local-command-stdout>` echo is dropped, because the rule already reports the compact.

A session tab on an agent with subagents draws a strip under the transcript: one link per
subagent, with a state dot that pulses while it runs, its description, and what it waits on when
it is blocked. A blocked subagent says so here rather than in the
parent's stream, so the ask sits beside the subagent that raised it; the decision itself is made
on the parent, whose pipe takes the reply. The link opens the subagent as a session tab of its own, `session:X.1`. That tab is
the same component, read-only: it heads with the id and the description, and has no message
input, no mode chip and no decision handlers, because a subagent's asks are answered through the
parent.
Opening the tab opens the transcript socket, which is what makes the server attach to the
subagent; closing it releases the socket after the usual 5-second grace, and the server detaches.

The strip lists the running subagents only, because it says what is happening now, and the strip
goes with the last of them. A fold under it counts the finished ones and opens to the same links.
The strip is the only way into a subagent's tab, so the fold is what keeps a finished subagent's
transcript reachable; it stays closed and unadorned, because an escape hatch must not compete
with the running work above it. The state is read as it stands, so a subagent that speaks after
its notification comes back to the strip — see [agent-daemon.md](agent-daemon.md).

Every tool card starts folded. The summary line names the tool, its title and its status, and a
click opens the body. An agent that makes hundreds of calls is a list, not a wall of text. A
loaded skill folds the same way, under the skill's name. A shell command draws with the same
card a `Bash` tool call gets, because a `!` line and a `Bash` call are the same thing to the
reader — see [orchestrator-server.md](orchestrator-server.md#a-shell-command). A task
notification draws as a bare line instead of a fold, because the fold keeps only its status and
summary and leaves no body to hide — see
[orchestrator-server.md](orchestrator-server.md#a-task-notification).
An **External event** draws as a sunken block labelled `source · type`, with its body as
markdown. It does not fold: a change comment or a request for changes is the user's own words,
and the agent acts on every event — see
[orchestrator-server.md](orchestrator-server.md#external-events).

A decision shows the last three things the agent said or did, then the prompt. A question
follows AskUserQuestion's shape; `session/cards/QuestionPrompt.tsx` says why every answer
sends together. A split button at the row's right end refuses the question — see `CONTEXT.md`, "Decline".
Decline sends `agent.deny` with a fixed reason. Decline & stop sends `agent.interrupt`. A permission shows the tool input, and a plan review links to the plan. Both use one control,
`session/cards/DecideRow.tsx`. It shows Approve, then Deny, then the reason field. On a
permission, Deny always shows. A plan review names Deny "Change", and offers one kind of act at a
time: Approve while the field is empty, and Change and Ask while it holds text — see
`CONTEXT.md`, "Ask". `decisionCall` in `session/cards/decision.ts` maps each act to the request
it sends. Deny sends the reason as the agent's tool result, and the agent carries on with it.
The server refuses a deny with no reason, so `decisionCall` sends a default reason when the
field is empty. `useDecisionWaits` in `decisions/useDecisionWaits.ts` selects the waits to draw.
`DecisionCard` draws the first, and folds the others into one Slate row. The expanded node and the document tab render the same
`DecisionCard`, so the two agree. A `variant` prop says which surface it draws on: `block` is the
card, where the decision is read and the context rail is inline and open; `dock` is the band
under a document, where the context becomes a control and the prompt loses its own border;
`session` is the foot of the session tab, where the Decision takes the composer's place. The
`dock` and `session` variants offer **Answer later** (see `CONTEXT.md`). It puts the request id
in `ui.later`, and the session foot then shows the composer under one waits row with Review. The
`block` card ignores `ui.later`, because an expanded node is where the user goes to answer.

A **Server prompt** is not a Decision. `prompts/PromptCard.tsx` draws one from the item's
`prompt` field, by its kind, and `PromptCards` draws each open prompt of a list:
`selectors/prompts.ts` selects them. The expanded node and the Needs you card draw the node's
prompts. The session foot draws the agent's prompts above the composer, which stays. A prompt
leaves when the server clears the item. The stage tools treat a prompt as they treat
`ci_failed`: it names no stage.

- **A Login prompt** (`prompts/LoginPrompt.tsx`) shows the code in the mono face at
  `--text-title`, with a `CopyButton` and an `ExternalLink`.
- **An Unlock prompt** (`secrets/UnlockPrompt.tsx`) lists each waiting start and draws
  `UnlockForm`. "Unlock and start" unlocks, then sends each start again through
  `useEnvWorktree`. With no store, the form asks for the passphrase twice and creates the store.

A prompt with no owner agent has no node. `freePrompts` selects them, and `useWaits` adds them to
`count`, so the attention tag and the foot bar count them. Needs you draws them in their own
"Server prompts" group, above the attention items. The tag's first click opens the first one in
the prompt dialog (`prompts/PromptDialog.tsx`), which the location's `prompt=<id>` opens over any
view. `useOpenLink` opens `mael:prompt/<id>` there, so its toast and its push tap reach it too.
When the prompt clears while the dialog shows it, the dialog closes. A link to a prompt that
cleared before says "This prompt is closed."

**The Secret store.** The Project dialog's Secrets tab (`secrets/SecretsTab.tsx`, `dtab=secrets`)
lists the project's and the global Secrets, and the **Missing secrets** of the project's
worktrees. It sets, replaces, removes after a `ConfirmButton`, and reveals with `RevealButton`.
A locked store shows `UnlockForm` first. On the narrow layout each row puts its actions on a
line below the name. `WorktreeSection` draws `MissingSecrets`, which links to
the tab. `selectors/secrets.ts` works the missing names out from the worktree row's
`env.secrets` and `GET /api/secrets`, which works on a locked store. The secrets queries
(`api/secrets.ts`) refetch on mount, on focus, after each change made here, and when an Unlock
prompt opens or clears. No change notice names a Secret.

A passphrase, a typed value and a revealed value stay in component state. `useSecretActions`
gives plain calls, not mutations, because a mutation keeps its variables and its result in the
query client. No value goes to the URL, local storage, the held-text store or a perf record.
Each field has `autocomplete="off"`, and a value field is masked. A revealed value hides after
30 seconds.

A prompt reads one of three ways: open, answered, or stale — see `CONTEXT.md`, "Stale prompt". A
question has a fourth, declined, which reads as answered: it takes the same wash, and the
word "Declined" takes the answer's line. The transcript keeps a stale prompt, showing what was asked and reading "no longer pending", with no
buttons. The expanded node and the document tab drop it, because both draw from the agent's
pending request and that is now clear. A plan document's review bar is the exception: it reads
the document, so a stale plan review takes the document to the `stale` status to close it. The UI
never works out which of the three applies: the server marks the item stale and takes the request
off the agent row.

One request has one live prompt. The expanded node owns the prompt while it is open on the
waiting agent, because the node is where the user makes small adjustments. The session tab then
echoes the wait, showing what was asked and reading "Answering on the canvas", with no buttons.
With no node expanded, or one expanded on another agent, the session tab owns the prompt and
carries its controls. `selectors/transcript.ts` decides which surface owns the prompt.

The call that raises a wait draws no card. `AskUserQuestion` and `ExitPlanMode` classify as the
`wait` kind, and the transcript gives them no row: the wait item that follows renders the same
prompt in full.

The panel holds six tab kinds: session, document, changes, dev env, foreman and docs. It sits on the
right of the body; see "The three layouts". A panel off screen is hidden with the `hidden`
attribute; `shell/AppShell.tsx` says why not an unmount. A panel link opens a tab, and shows the
panel too; `shell/PanelLink.tsx` says why links, not buttons. Every session and document tab
carries its task id before its label, so two agents' tabs are told apart. The button at the end
of the strip hides the panel.

The **Tab picker** lists every document the task of the worktree in view owns, whatever raised
it — a plan review, a tag the agent wrote in its own message, or `mael doc add`. For a free agent
it lists the documents of that agent. After the owned documents come the documents the task
links: `linkedEntries` reads each document's `links`, so the list stays live. A linked row reads
`{title} #{fragment}` when the link names a fragment. An archived document is left out.

The panel groups its tabs by worktree. `panel/PanelSidebar.tsx` lists the groups under their
projects, and the strip shows the tabs of the group in view. `groupTabs` in `selectors/tabs.ts`
derives the groups from the open tabs on each render, so a group holds no state and shows while
one of its tabs is open:

- A session tab belongs to its agent's worktree.
- A document tab belongs to its own agent's worktree, else to the worktree of the agent that runs
  its task.
- A changes tab and a dev env tab belong to their own worktree.
- A tab the world cannot place goes to its project's "no worktree" group, or to "Other".

The group in view is the active tab's group, so no selection is stored. `ui.tabRecency` holds tab
keys, most recently active first. Selecting a sidebar row activates that group's most recent tab.
When the active tab closes, the most recent tab left in its group takes over, else the most
recent tab left anywhere. The group comes first because a tab from another group would switch
the sidebar under the reader. A row's close button closes every tab in the group.

**The split tab.** A shift-click or Shift+Enter on a tab in the strip toggles the group's
**Split tab**; see `CONTEXT.md`. `ui.splitTabs` holds one tab key per group key. The store cannot
work out a group key, because the world lives in the query cache, so `toggleSplit` takes
`groupOf`, as `closeTabs` does. The rules are pure functions in `selectors/tabs.ts`, and the store
actions only call them:

- A tab is never active and split at once. Splitting the active tab hands the active place to the
  group's most recent other tab. Opening the split tab through a link ends its split.
- A click on the split tab changes nothing, because it is already showing. The arrow keys pass
  over it.
- A sidebar row and a close pass over a group's split tab when they choose the next active tab.
  A group left with only its split tab shows that tab, and the split ends.
- A group of one tab does not split. Closing the split tab ends the split.

`panel/TaskBar.tsx` draws the **Task bar** above the strip, 48 px high: the lane tick, the
worktree chip, the branch and the PR, then the task of the tab in view, then its `StageToolRow`.
`tabDeskId` in `selectors/worktreeTabs.ts` finds the node of the tab:

| Tab | Node |
|---|---|
| Session | The agent's node. A subagent gives its root agent's node. |
| Document | The task's node, else the agent's. |
| Changes, Dev env | The only desk work of the worktree, from `worktreeWork`. |

`useDeskNode` reads the node on the whole desk, so a desk filter does not hide the bar. The row
leaves out the tool that opens the tab in view, by the omit rule. A node with no worktree has a
Task bar with no chip, branch or PR.

A tab with no one node keeps the worktree's own controls. The bar draws two named actions,
Changes (with its file count) and Sync, then `WorktreeMenu` from `worktrees/WorktreeControls.tsx`.
`panel/TaskLink.tsx` opens the task dialog: one task shows its id, and several show `N tasks ▾`
with a menu of them.

The session head keeps Stop the turn, Compact and Permission mode when its session has a node:
the end of work is in the Task bar. The head keeps Resume unless the Task bar names it as the
first tool of the session's node. The Stage tools name Resume in the `stopped` and `free` stages
only, so an exited agent of a built task keeps Resume in its head. A session with no node keeps
Resume and "End the work" in its head. The narrow layout has no Task bar: see "The screen head
and the node tabs".

**The tab picker.** `panel/TabPicker.tsx` is the `+` after the last tab. It sits outside the
`tablist`, so the arrow keys pass over it. Its menu lists a `Documents` heading, then `Sessions`,
then `Worktree` (`Changes` and the dev env). `worktreeWork` and `worktreeTabOffers` in `selectors/worktreeTabs.ts`
hold the rules. The task link reads the same `worktreeWork`:

- The worktree's work is its desk entries: each task and free agent on the desk whose node card
  has a session or a document that opens in this worktree, and each desk **Holder** of it.
- A session or document opens here when `worktreeForTab` places its tab here. That is the rule
  the sidebar groups by, so the menu lists what the card would open in this worktree. A task's
  run in another worktree is that worktree's.
- The card's sessions and documents come from `agentsOfTask` and `cardDocuments`, the card's own
  rules. An owned document comes before a linked one, and each shows once. An archived document
  is left out.
- Sessions are newest first.
- A row starts with its task id or agent id only when the worktree has more than one desk entry.
- A closed worktree offers no `Changes`. A "no worktree" group gets no `+`.

An open tab stays in the menu with a check and `aria-current`, so the menu keeps its shape. Each
item is a panel link, so Back and a modifier-click behave as they do for any panel link.

The same links row carries external links, which open a new browser tab instead of a panel
tab. `shell/ExternalLink.tsx` is the control, and its arrow-leaving-a-box icon is the whole
difference a reader sees. The wire carries a ready `prUrl`, so the card links a pull request
without joining two fields; a worktree with no PR draws none. `worktrees/DevEnvLinks.tsx` draws
a link per running web-facing service, and the worktree poll makes each appear and disappear on
its own. On the wide and medium layouts that link opens a dev env tab, not a browser tab; see
"The Dev env tab".

### The worktree area

Five things belong to a worktree and not to an agent: the branch, the changes, cmux, the
environment and sync. `worktrees/WorktreeSection.tsx` draws them as one area: a head, the name
and branch, the links, then the commands. The name is `worktreeName`, and a worktree a
**Delegated agent** uses adds `· in use by <parent>`: see "Names the UI shows" in
`docs/dev/remote-hosts.md`. The Worktree card is this area under a header. The node card does
not draw the area: its menu has the worktree's commands.

`worktrees/CloseControl.tsx` is the area's close: a split button with four options.

| Option | Sends | Asks first |
|---|---|---|
| Close | `worktree.close` | no — the server refuses unmerged work |
| Shelve | `worktree.forceClose` | yes |
| Trash | `worktree.trash` | yes |
| Delete (**Remove**) | `worktree.remove` | yes |

Each option starts an **Operation**. The route answers at once with the operation's id, and the
button is at rest again. The `CommandSet` holds the worktree's other controls while the operation
runs. The row, the card and the strip show its words, and a refusal's words. Sync, Merge and the
environment controls work the same way. The Task bar holds its tools in its own `CommandSet`
for the worktree's operation. The controls outside a `CommandSet` (the environment tab, the Changes tab's Sync, the session tab's agent controls and the next-step
chains) are not held while it runs. The fake server runs each step on a timer: a second in the
fake mode, `OPERATION_STEP_MS` in the suite.

A close stops every agent in the worktree. The control is therefore held while an agent runs
there, and each item says so. The node card's Terminate chains are the way to end live work.

`WorktreeCommands` draws the control, and its `busyClose` prop sets what happens while an agent
runs. The Worktree card passes `hide`: the agent is in view, so a held close is
noise. The worktree table keeps the default, `hold`, which draws the
held control.

A closed worktree has only Delete left, so the control is a plain Delete button that asks first.
Every surface that draws `WorktreeCommands` shows it. It is not held: a plain button has no menu
item to say why, and the remove stops any agent itself. The control is absent on `_main`.

### The console

The **Console** shows every **Operation**: what runs now, what is **Unseen**, and the log of each
by **Step**. `console/` holds it. It is a drawer over the foot of the body, and it opens at
40% of the body's height.

| Key | Act |
| --- | --- |
| Ctrl-` | Open or close the console, from any focus but a text field |
| Esc | Close the console |
| ↑ / ↓ | Move through the list |
| Enter | Go to the worktree's card, or the worktrees view on a phone. The console closes. |
| R | Retry a refused or failed operation, from its first unfinished step |

| Part | File | Reads |
| --- | --- | --- |
| Strip | `ConsoleStrip.tsx` | `useStripOperations` |
| Drawer, or the narrow screen | `Console.tsx` | `consoleOrder`, `filterOperations` |
| Log | `OperationLog.tsx` | `useOperationLog` for the lines |

The pure rules are in `selectors/operations.ts`: the words, the order and the filter.

Whether the console is open, and which operation it shows, is store state (`ui.console`), not
part of the **Location**. The console is a tool over whatever view is up. A Back that closed it
would cost the operator the view under it.

Three rules hold the console still:

- **A done operation lingers 4 seconds** in the strip, but only when this page saw it running.
  `useStripOperations` reads the change from one list to the next. A reload therefore does not
  replay the operations that ended before it.
- **A pinned row stays pinned** until the console closes. Showing an **Unseen** operation's
  log marks it seen (`POST /api/operations/{id}/seen`), and the console opens on the top row.
  A seen row stops pinning, and without the hold it would jump down the list under the pointer.
- **Focus comes back.** The console takes focus as it opens and returns it as the close starts.
  When the element that had focus is gone, as a strip entry is, focus stays where the page
  leaves it.

The strip and the drawer move with CSS transitions, in their CSS modules. Each enters from
`@starting-style`, and leaves by a transition to `data-presence="out"`. `usePresence` in
`ui/usePresence.ts` keeps a leaving surface in the page until its `transitionend`, and the
leaving surface is `inert`. `AppShell` holds the drawer this way, and passes the strip `covered`
until the drawer's exit ends. Where no transition runs (reduced motion, jsdom), the surface
unmounts at once. The strip's frame transitions `grid-template-rows` from `0fr` to `1fr`, so the
body shrinks with it and nothing is measured.

Ctrl-` is the app's one global key. `useConsoleKey` listens on the document, and each shell
mounts it once. It ignores a key typed in a field.

#### What an operation marks

An operation shows on what it acts on. Every surface that marks — the task node, its card, the
worktree box and its card, the worktree table row and the deck row — reads one selector,
`unitOperation`, through `useUnitOperation`. So the surfaces cannot disagree.

- A **worktree unit** (box, table row, worktree card) takes any operation on its worktree.
- A **node unit** takes an operation that names its task or its agent, and an ending kind
  (close, shelve, trash, delete, dismiss) on its worktree. A sync does not mark a node, so it never hides
  a working agent.
- The pick is the running operation, else the newest **Unseen** one. A seen or done operation
  leaves the unit clean.
- An **Opening node** is its operation's unit: it has no task or agent to be found by.

Operations also change what the board draws, in `deriveGraph`:

| Case | Operation | What draws |
|---|---|---|
| Mid-delete | A running `dismiss` | The node it names keeps drawing after its agent stops and its desk entry goes, until the operation ends. Its zone does not move: a stopped agent stays in running. |
| Mid-create | A running `launch`, `create` or `plan` with a `start_agent` step | The task node draws in the running zone, its final cell, before its agent exists. |
| Opening node | A `start` or `plan`, running or **Unseen** | A node `op:<operationId>` in the operation's project lane, until its `agentId` or `taskId` names a node that draws. Its zone is running, or Next for a plan that does not launch. |

The opening node's card shows the operation's words, its step meter and a Log link to the
**Console**.

The surface sets `data-operation` to the operation's state. The hatch in `styles/base.css` is
keyed on that attribute.

Opening a node card or a worktree card marks its **Unseen** operation seen, through
`useCardOperation`. The card holds the operation it opened on, so the refusal and its next
chains stay in view after the mark clears from the board. A card animating shut marks nothing.

While an operation runs, `ui/CommandSet` — a disabled `<fieldset>` — holds the commands of its
unit: the node card's own commands, the worktree commands of the node card, the worktree card
and the table row. A deck row has no swipe.

### The Worktree card

`canvas/WorktreeCard.tsx` opens at the top-left corner of the box whose label was clicked. It
adds two things to the worktree area: a header with the name, the project and a collapse, and
Start free agent.

Start free agent opens the new-work form with a seed of kind, project and branch, held in
`ui.newWorkSeed`. The form lays the seed over its held draft and keeps the prose. It then drops
the seed, so a second mount of the form does not undo what the user changed. The seeded fields
stay in the held draft after a cancel, as typed fields do. The
server reuses the open worktree on that branch, so the agent starts in the worktree the card
stands for. A detached worktree has no branch to start on, so the button is disabled and says
why.

`canvas/CanvasCard.tsx` is the shell both cards share: the viewport portal, the grow animation,
the pan into view and the Esc handler. The canvas shows one card at a time: the location's card,
`/desk/graph/task/<id>` or `/desk/graph/worktree/<id>`. Esc, or a click on the canvas outside the
card, moves to `/desk/graph`. That is the pane, a wire, or a node that is not a task: a lane, a zone or a box.
A box label stops its click, because it opens a card. A card whose node or box no longer draws
collapses with a replace, once the world has loaded.

### The Dev env tab

`devenv/DevEnvTab.tsx` draws the **Dev env tab**: a toolbar with the service name, its URL as an
external link, a reload button and a switch for each **Live feedback param** of the service, over
an iframe of the URL. A service with a URL is web-facing, so `Worktree.env.services[]` gives the
tab its frame.

**The Dev env tab draws the params.** `DevEnvTab` finds the tab's service in
`worktree.liveFeedback`, and draws a switch after Reload for each boolean param, named by its
label. The UI names no param, so the jig's switch is "Jig" because the plugin says so. The switches
show only while the worktree has an agent, because every change needs one. A press runs
`useSetFeedbackParams`, and the switch follows the world's change notice.

The frame stays mounted while another tab is in view, so the framed app keeps its state.
`panel/Panel.tsx` draws the active tab and the split tab through `TabBody`. It also draws every
open dev env tab, keyed by tab key, with `hidden` on each that is not showing. A hidden frame keeps
its app running, timers and sockets too, until its tab closes. A session or document tab that moves
between halves remounts. A half is
placed with CSS `order`, so a frame that moves between the halves
does not reload.

The narrow layout has no panel and no screen for a dev env, so `PanelLink` takes the service URL
with a dev env tab and draws an external link there.

### The Changes tab

`changes/ChangesTab.tsx` draws the **Changes tab**. The expanded node's `Changes` link and the
**Tab picker** open it while the worktree is open. The tab chip names the
worktree by its id, `<project>-<nato> changes`, because every project has a `delta`. It draws
no phase, because a worktree has no task of its own.

The header shows the **PR match** when the worktree has an open pull request: "PR #n matches" or
"PR #n differs". While it differs, a quiet Sync sits beside the label. It sends a `plain` sync.
The sync's worktree notice reads the Changes again.

A rail beside the diff chooses the rev, under a "Changes to show" eyebrow. It lists "All
commits", then one entry per commit, then "Uncommitted". The server sends the commits oldest
first, and the tab does not sort them. "All commits" draws when the branch has commits, and "Uncommitted" draws when there are
**Dirty files**. With neither, there is no strip. The tab opens on the first commit, or on
Uncommitted when the branch has no commits. A picked entry that is no longer drawn gives way to
that default.

Under the revs, the strip draws the files of the rev in view as a tree. `changes/FileTree.tsx`
draws it under a small `SegmentedControl`, Changed | All, and a search button that opens a
`ui/SearchField`. A field with text stays open. Changed lists the diff's
files. All lists every file on the rev's new side, from `GET /tree`, which it reads only while All
is pressed. `fileTree` in `changes/tree.ts` builds the tree from the paths and a status map. A
changed file keeps its status letter, and a file with a **Pin** shows the `pin` icon. A search
replaces the tree with a flat list of the matching paths, at most 200, with a "200 of n" line.

A directory shows a folder icon, `folder` or `folderOpen` from `ui/actionIcons.ts`. A click on a
directory opens or shuts it. A click on a file with a **Card** scrolls the flow to it. A click on
any other file pins it whole: the card scrolls into view as `holdFile` registers it. The open
directories, the mode and the search last for one rev: the tree is keyed on the rev.

In a panel narrower than 40rem, the strip stacks above the diff and hides the tree. The strip is
short there, and the file list in the scroll already jumps to a file. A container query sets
this, because the panel's width, not the window's, decides.

On a phone the rev list and the tree are in the side sheet. The rev row under the **Node tabs**
names the rev and holds Prev and Next, so the scroll draws no title line. Only a file's head
sticks there.

The scroll holds five parts, in this order:

| Part | Content | Sticks |
|---|---|---|
| Title line | The commit's subject, then Prev and Next | Yes, at the top |
| Commit message | The body and the author. The body is drawn as Markdown, which joins git's hard wraps | No |
| Stats line | The file count and the line totals | Yes, under the title line |
| File list | One entry per file, which jumps to that file | No |
| Cards | Each **Card**, with a head, by **Diff group**, then the Pinned group | The group head, under both lines; the file head, under the group head |

Uncommitted and All commits name no single commit, so they draw no title line and no commit
message.

Prev and Next step through the commits only. Prev goes to the earlier commit, which is up the
strip. Each button is disabled where there is no commit to go to.

The subject is a button that folds the commit message, and the stats line is a button that folds
the file list. `ChangesTab` holds both fold states, so a fold stays from one commit to the next.
The scroll is keyed on the rev, so each rev opens at the top, and state inside the scroll would
open again.

The `/diff` route sends `groups` beside `files`: the **Diff groups**, each with its paths, in
config order and then Other. The server classifies the files, because the config is in the
worktree, so the tab has no glob code. The file list draws a plain sub-heading per group, and the
files draw in sections under a group head. A group head folds its group. When the only group is
an open Other, the tab draws no group heads.

A file head also folds its file. A folded file keeps its head and hides its rows with `hidden`, so
the rows stay mounted and a selection's row indices do not move. `ChangesTab` holds the group and
file folds in one map, keyed `group:<name>` and `file:<path>`, so a fold stays across revs. A
group with no entry takes its `collapsed`, and a file with no entry is open. A pick in the file
list or the tree opens the file and its group, in a `flushSync`, then scrolls to it.

The title line and the stats line are direct children of the scroll. A sticky element holds only
inside its parent, so a line inside a foldable parent would leave the view with that parent. Each
line has a fixed height, which `--title-h` and `--stats-h` hold. A group head sticks at the sum
of the two. It holds only inside its group, so the next group's head takes its place. A group
head is `--group-h` high, which is zero when no group heads draw. A file head sticks at the sum
of the three, and `scroll-margin-top` lands a jump at the same offset. With no title line,
`--title-h` is zero. The tab's header and the strip sit outside the scroll, so the title line
sticks at zero.

The rows are `ui/DiffRow.tsx`, which the Edit card also draws. The Changes tab adds the old and
new line numbers. On the narrow layout, `HighlightedRows` draws one number column: the new
number, or the old one on a removed row. The sign tells the two apart.

A name in a card that a **Language server** reads (`navigable` on the `FileDiff` or the
`FileExcerpt`) is a `name` span with a `data-col`: its UTF-16 start in the line. One `onClick`
on the row text reads the span and calls `followName` in `Files`.

`followName` asks `GET /definition`. For a click on a use, `go` pins the target's `range`
unless the flow draws its anchor line. The pin sets `from` to the click, so `flow` puts a card
of an unchanged file after the card of the click. For a click on the definition, `Files` opens
`ReferenceMenu`, one per tab, anchored to the clicked token; a pick calls `go`.
`Files` holds the goal line; the card that has it keeps the line's chunk mounted, scrolls the row
to the centre and flashes it. A target outside the rev, no definition, no uses, or an error shows as a
`role="status"` line that hangs from the card's sticky head. The next click clears it. The rules for a click and its target are in
[code-navigation.md](code-navigation.md), "The click".

#### Cards and pins

`changes/flow.ts` turns the diff and the rev's pins into the flow, and each card into rows and
marks. `docs/dev/code-navigation.md` holds the model: one card per path, spans, gaps and the pin
merge. `ChangesTab` holds the pins in `useRetained`, keyed by worktree and rev, and reads each
pin's lines with `useWorktreeExcerpts`. A pinned card waits with "Reading the lines…" until its
first excerpt arrives. A read sets the card's `total`. So a card with no rows and no `total` reads
"Not in this rev.", and one with a `total` reads "No lines to show.": the file is empty, binary or
past the size cap.

A card draws its marks between the rows. A hunk's header is a muted row. A gap is a full-width
"⋯ n lines" button, which pins its lines in place. A pin's × sits over the old-number column of
its first row. A pinned card's head reads "Not in this diff" and ends in a bare ×, which unpins
every pin of the card. Its rows carry a × only when the card has more than one pin. A selection
counts in the rows alone, so `spanOf` and `placeOf` work on pinned rows unchanged.

`ui/ChunkedRows.tsx` windows a card's rows: `docs/dev/code-navigation.md`, "Windowing", holds
the rules. Each chunk watches itself with `useInView(ref, {latch: false})`, and the first chunk
counts as in view before the observer reports.

A diff can hold more than 1000 rows, so a state change must not draw them all. `DiffRow`,
`FileBlock`, `Files` and `FileTree` are each a `memo`, and the props they get keep their identity.
`useLineSelection` gives each file one handler object, and each handler takes the row index.

| Event | Rows that draw |
|---|---|
| A key in a comment box | None |
| A drag over a row | The rows whose selection changes |
| A world change, or a fold of the commit message or the file list | None |

A new object or function in a prop of one of these components makes every row draw again. The
"row draws" tests in `App.changes.test.tsx` count the draws.

#### The Rendered view

A **View** button, an eye, sits on the head of each file and on its row in the file list. A
binary file has one only when its plugin reads bytes. It opens the **Rendered view**, `rendered/RenderedFileDialog.tsx`, which reads the
file route only while it is open. The dialog is portalled to the body, because the file's head is
sticky and clips what sits inside it. `Files` holds the open file and draws the one dialog. Each
`FileBlock` gets the state's setter, whose identity holds, so opening a view draws no row again.

The dialog asks `rendererFor(path)` in `rendered/plugins.ts` for a **Renderer plugin**. A plugin
is a `RendererPlugin` from `rendered/plugin.ts`:

| Field | Purpose |
|---|---|
| `id` | A stable name, which tests read |
| `matches(path)` | Whether the plugin draws this path |
| `displays` | Optional. The ways the plugin draws its file, the first the default |
| `reads` | Optional. `text`, the default, or `bytes`: the plugin draws from `src` alone |
| `View` | A component that takes `old`, `new`, `mode`, `display`, `truncated`, `path`, `src` and `sideUrl` |

`rendererFor` tries each plugin in `PLUGINS` in order, and falls back to `textPlugin`. To add a
file type, write a plugin and add one entry to `PLUGINS`. A side is `null` when the file is
added, deleted, binary or past the size cap; the dialog handles a file with both sides `null`, so
a plugin draws at least one.

`src` holds the URL of each side's raw bytes, from `worktreeFileUrl` in
`api/worktreeChanges.ts`. A URL is `null` when the file has no such side: an added file has no
old side, and a deleted one no new side. `sideUrl(path, side)` builds the same URL for another
file of the rev. For a `bytes` plugin, the dialog reads no text and skips its "Binary file"
note. An `<img>` src does not go through the faked `fetch`, so the fake server serves no bytes;
a story passes data URLs.

A plugin with `displays` gets a **Display** control beside the modes. The dialog adds Raw to
the plugin's displays, and Raw draws `TextView`. A plugin without displays has no control. The dialog passes `truncated`, so a
plugin can tell a side past the size cap from a missing one.

`TextView` is the text plugin. It diffs the two sides with `editToDiffRows` and draws the rows
with `HighlightedRows`. Changes only keeps each changed row and the 3 rows of context around it.

The Gherkin plugin is in `rendered/gherkin/`. `parseFeature` wraps `@cucumber/gherkin`, and
`diffFeature` matches the two sides' children by kind and name. A removed child next to an
added one of the same kind is a rename. Steps, example rows, tags and description paragraphs
diff as lists. A paragraph is a run of lines between blank lines, each trimmed of its indent. A
paragraph keeps its lines, so a markdown list keeps its shape, and diffs by its words, so a
paragraph wrapped again is no change. Final diffs the new side against itself, so every row draws
as context.

`FeatureView` draws the file as a markdown document, in the prose type and measure of
`Markdown.module.css`. The layout rationale is in the comments in `rendered.module.css`.

- Rules and scenarios are subheadings at markdown's h2 and h3 ranks, with a rule break between
  rules.
- Each description paragraph goes through `Markdown`.
- A side list of contents links to each rule and scenario the mode shows. It hides when the view
  is narrower than 900px.
- A wholly added or removed file, rule or scenario is one tinted block. The rows inside it drop
  their own tints.
- A step table or an Examples table wider than the measure grows past it, centred, up to the
  width of the article. Past that, it scrolls in its own region.
- Displays: Formatted draws the whole document. Per scenario draws one scenario under its
  Backgrounds, with Previous and Next on the feature's row; a contents link shows its scenario.

`FeatureView.stories.tsx` draws each mode from `feature.fixture.ts`, which the fake `changes`
scenario also serves, with an added file beside the modified one.

The Markdown plugin is in `rendered/markdown/`. `markdownBlocks` parses a file with
`remark-parse` and `remark-gfm`, and cuts it at its top-level nodes by their source offsets. A
fence, a table and a whole list are each one block. Front matter is one block. `diffBlocks`
diffs the two sides' blocks as lists, so an edited paragraph is its old block removed, then its
new block added. `MarkdownFileView` draws each block through `Markdown`:

- Whole file draws every block. A changed block sits on a spine in its change's hue.
- Changes only draws each run of changed blocks, after the nearest unchanged heading above it.
- A wholly added or removed file is one tinted document.
- A relative image ref resolves through `sideUrl`, on the side of the block that holds it. An
  old-side ref resolves against `oldPath` when the file was renamed.
- Each block gets its side's link reference and footnote definitions, from
  `markdownDefinitions`, so a `[text][ref]` in it still resolves.
- Displays: Formatted draws the document. Raw draws the lines.

The Image plugin is in `rendered/image/`. It reads bytes. `ImageFileView` draws Before and After
in columns on a checkerboard; a click opens `ImageLightbox` at full size.

#### Change comments

The user selects lines, writes a **Change comment** on them, and posts every comment in one
message. The code is in `changes/comments/`.

| Step | What the user does | Code |
|---|---|---|
| Select | Drags down the line numbers, clicks one, or Shift+clicks to extend | `useLineSelection` |
| Write | Types in the box below the last selected row, then **Add comment** | `ChangeCommentBox` |
| Post | **Post comments** in the dock, or **Clear** | `CommentDock` |

Each row's line numbers are one button. The handlers read the row that an event is on and no
coordinates, so jsdom can drive a drag. The window hears the pointer-up, because the pointer can
come up anywhere. Shift extends on the click and not on the pointer-down. The mouse-down that
follows a pointer-down moves focus to the button, away from a box opened that early. A touch pointer is captured by the element it starts on, so a touch drag does
not extend. A tap and Shift+click still select.

A span counts in new line numbers, because those are the lines an agent can open. A selection of
removed rows alone has no new number, so it counts in old ones and the message says `old line`.

The comments and the open box are **Held text**: one set per worktree, under
`retainedKey.changeComments`. The set is not per rev, because one post carries the comments of
every rev. A post that the server accepts removes the comments it sent, and **Clear** removes
everything. A refused post keeps the set.

`comments/held.ts` holds every change to the set, as pure functions. There is one open box, and
it keeps its text until **Add comment** or **Cancel**. A new selection moves the box with its
text. **Edit** is disabled while another box holds text. A post leaves the open box in place.

`placeOf` in `selection.ts` puts a held comment on the diff in view. `FileBlock` passes it only
the comments of the rev and the file in view. It needs the same line numbers, and rows that read
as the quoted lines do. A comment with no place is not drawn. It stays in the dock's count and it is posted, and its quoted lines keep it
readable. Line numbers alone would draw a comment on whatever now has that number. The rows of
each placed comment pass to `HighlightedRows` as `commented`, which draws them as a selection is
drawn, but with the gutter button not pressed.

The dock shows only while comments are held. It names the agents that the post reaches, which
`trackedAgents` selects by the same rule as the server. With no agent in the worktree, the
button is disabled and the comments stay held. When some agents refuse the message, the post
still clears the set, and a line under the diff names the agents it did not reach.

The comment box sits inside a block that scrolls sideways. The block is a size container, and
the box is `position: sticky; left: 0` with a width of `100cqi`, so it keeps the block's width
and its place while a long line scrolls. jsdom computes no layout, so no test covers this.

Context rows draw in syntax colour, in the Changes tab and in the Edit card, which takes its path
from the tool call's `file_path`. `ui/highlight.ts` holds one Shiki highlighter with the
JavaScript regex engine, so there is no WASM. Shiki's core and each language's grammar are
separate chunks, fetched when the first diff in that language draws. `languageFor` picks the
language from the file's path. A name with no extension (no dot, or a dotfile) falls back to the
interpreter its `#!` line names. The Changes tab takes that line from `FileDiff.shebang`, and the
Rendered view reads it from the text. The Edit card has no first line, so it stays path-only. A
file with no known language draws plain. A hunk interleaves two
files, so the old side (context and remove rows) and the new side (context and add rows) are
highlighted as two texts. A comment or string that spans lines then keeps one colour. The hunk
is all the highlighter sees, so a hunk that opens inside a comment or a string draws wrong.

The theme is Shiki's CSS-variable theme, so each token colour is a `var(--syntax-*)`. The
values are in `styles/tokens.css`, which points each at a code colour of the brand. A
changed row keeps its add or remove ground and stays Ink: its tokens draw no colour. A
code comment is italic on every row. The rows draw plain first and the colour replaces them when it is ready. In the
Changes tab, a run of rows is highlighted only while its chunk is within 200 px of the screen
(`ui/useInView.ts`). A run ends at a mark or at a chunk's edge, so it holds 200 rows at most,
and a comment or string that crosses an edge draws wrong. A chunk scrolled away unmounts, and
its tokens come back from the cache. Tokens go into a cache of 500 runs, keyed by language and
text. A run already in the cache draws in colour at once, with no plain first draw. A run over
2,000 rows, or with a line over 1,000 characters, stays plain. A failed load leaves the rows
plain and logs a warning, and the next diff tries again.

The two reads are in `api/worktreeChanges.ts`. A diff has no change notice of its own, so
`invalidationsFor` refetches a worktree's changes on its `worktree` notice. That notice comes
from the worktree poll, up to 60 s late, and only when a row field moves: a new dirty file or a
new commit. A second edit to a file that is already dirty moves no field, so the tab keeps the
old diff until Refresh reads it again.

The row ends with `worktrees/CmuxControl.tsx`, the worktree's terminal in cmux. It reads
`GET /api/client` first. For a browser on the worktree's own host, with `shellUrl` set, it is an
`ExternalLink` with `newTab={false}`; otherwise it is a button that makes the terminal, then
follows the returned link. A browser on another host always gets the button: its terminal is an
SSH shell. A browser on no known host gets no control. See
[cmux.md](cmux.md#remote-clients).

A pull request draws as the brand `PrRef` everywhere: the PR icon and the number, in the colour
of its state, linking to the PR. `shell/PrChip.tsx` turns a worktree's PR reading into one. Its
accessible name and its title hold the state in words, such as "PR #118, CI running", so colour
is never the only channel. The state is one of six values the server decides, listed under **PR
state** in `CONTEXT.md`, so the UI never re-derives it from raw GitHub fields. The same worktree
poll moves a number from gold to green on its own.

`selectors/status.ts` turns the value into words and into a **tone**, the reading a colour stands
for. Six tones cover seven states: merged is `special` and ready is `good` — settled is not the
same as your turn; a failed check and a conflict are both `bad`, because both are the same demand
on the operator.

A node resolves its worktree from its agent first, then from the open worktree on its branch,
which is what keeps a finished task showing its pull request. `selectors/graph.ts` holds both
steps.

The canvas draws one **Lane** per project, in the five zones — queued, next, running, built,
done. `canvas/lanes.ts` holds the geometry, and is the reference for it. The mockup
page `brand/mockups/desk.html` keeps an older packing:

- `deskLanes` gives each lane its nodes, each with its look, its **Can close row**, and its lane
  colour. Each worktree in the Can close row holds its done nodes, which the lane does not draw. The colour comes from the project's place among all the projects, which
  `projectOrder` in `selectors/laneColour.ts` reads from the world, so a filter does not change it.
- `packLanes` gives each node, **Train line**, **Trunk**, **Worktree box** and Can close row its
  place. It also gives each thin **Follows link** its path. It reads the follows links from
  `graph.edges`, after `reduceEdges`, and ignores a link to a node that is not drawn.
  - **Train lines.** A union-find over the drawn follows links finds each **Train line**. The
    lines of a lane sort by their rightmost column, right first, then by their least task id, in
    number order. A line starts 40 px below the bottom of the line above it, on the 40 px grid.
    A project whose tasks all sit on the line of another lane keeps its head only for a Loose
    node, a free agent, a closable worktree or a Project warning.
  - **Columns.** `assignColumns` in `canvas/columns.ts` gives each task of a line its depth along
    the follows links of its zone. A follower sits left of the task it follows. The zone wins
    over follows: a link to a task in an earlier zone gives no row, and draws as a thin link.
  - **Follows rows.** `packFollowsRows` in `canvas/followsRows.ts` packs the tasks of one line in
    rows. A main row runs from its leftmost stop to its rightmost stop. Its docstring gives the
    order of the rows. A row passes over a branch of its line with a gap.
  - **Loose rows.** The **Loose nodes** of a zone pack in rows below the trunk, from the right. A
    row wraps at the zone's columns. The nodes of one worktree stay in one row when they fit.
    Running sorts by attention, then unanswered, then working.
  - **Zone width.** Columns are 160 px apart. A zone has the largest of three numbers: its least
    columns (Queued 3, the others 2), its longest run of linked tasks in any line, and the step
    for the Loose nodes of its fullest lane (3 columns above 12 nodes, 4 above 30).
  - **Row height.** A row of quiet titles is 120 px high. The first Loose row is 80 px below the
    trunk. A free agent sits below the Loose rows of its zone, on no line.
  - **Box height.** `nodeCardBottom` sums the parts a node card draws: the title, the facts line,
    the note, the footer and the action row. The footer (`canvas/NodeFooter.tsx`) holds the
    **Dev env lozenge** and the **Gate lozenge**, and draws only when one of them shows. A **Worktree box** ends below
    its lowest card, and a row of cards grows so the next box starts below it. The layout stays a
    pure function of the world, so the card's facts line keeps to one line: see
    `TaskNode.module.css`.

`canvas/DeskWorld.tsx` draws the world: one SVG holds the zone rules, the train lines by
segment, the trunks and the worktree boxes, and placed `div`s hold the nodes, the lane heads, the box labels and the Can close
rows. `canvas/ZoneHeads.tsx` keeps the zone heads at the top of the desk while the canvas pans.

`canvas/useDeskView.ts` is the view: the world in a scroll container. Its docstring gives the pan,
zoom and Fit rules. `canvas/deskViewStore.ts` holds the zoom apart from the app store. No graph
component reads it: a store subscription in `useDeskView` writes it on the frame as `--desk-zoom`,
and fixes the scroll in the same call, before the browser draws. The world draws with `transform:
scale(var(--desk-zoom))`, and a sizer round it takes the scaled size for the scroll range. So a zoom
step lays out only the sizer and the heads row, and re-renders only the zoom tools. Do not use CSS
`zoom` here: it lays out the whole world on each step. The zone heads sit in the sizer, above the
scaled world: `position: sticky` sticks at the wrong offset under a transform, and their text stays
at 100 %. A node that expands where its card does not fit scrolls into view, and the world leaves
room right of its last node for a card.

An agent's wait and the document's own review route share one place: the dock under the document.
`documents/DocumentTab.tsx` renders one `.dock` wrapper and gives it to whichever is waiting.

A **plan** document's verdict is the agent's wait, so the dock draws `DecisionCard` with
`variant="dock"` and the answer goes to the agent. See `orchestrator-server.md`, "Commands", for
why the document's own route is refused.

A **draft** document draws nothing. It is something to read: nothing waits behind it, so
`documents/ReviewActions.tsx` returns nothing rather than a bar refusing a review nobody asked
for. Every other status keeps the bar — `awaiting-review` offers one row: the feedback field,
Answer later and one primary button. The button is Approve, or "Ask for changes" while the
field holds text or an unresolved comment is present. Answer later keys the review by its group
and version (`reviewLaterKey` in `selectors/documents.ts`), so a new version shows the dock again.
The rest read "This version is {status}." One verdict settles the whole review group, so for a
group of more than one the labels count it: "Approve all 3", "Approve and create 3 tasks",
"Ask for changes on all 3", and "All 3 are {status}." See `docs/specs/tasks/CONTEXT.md`, "Document tag", for how an agent asks
for one status or the other.

A task reaches its worktree through the open worktree on its branch, since a task names a branch
and not a worktree. A free agent names its worktree outright. A node that resolves to neither sits
in no box.

`deriveGraph` gives a lane its `emptyWorktrees`: the open worktrees of the project that no node
of the lane names. `_main` is never one of them, because every project has a `_main`. These
lanes come from the world, not from the nodes: a project with an open worktree and no node on the
desk still gets a lane, so its Can close row draws. A branch or Agent state filter hides nodes,
so a worktree with no node drawn can still hold work: `emptyWorktrees` is `[]` while either is
set. `deskLanes` adds each worktree whose nodes are all done, and does not draw those nodes.

A box label and a Can close chip are buttons. Each names the worktree (`worktreeName`) and the
**Parent server** whose **Delegated agent** works in it, and opens the **Worktree card** — see
"The Worktree card".

## Starting new work

The top bar's "New" control opens `newwork/NewWork.tsx`, in both views so the affordance never
moves. The form is one step: everything the work needs is on one surface.

- **Every kind** takes a project, a kind — task, free agent, investigation or Linear — and the
  prose that says what the work is. The prose is the only field a task needs.
- **The filters in force** seed the form when "New" opens with no caller seed. `filterSeed` in
  `selectors/filters.ts` builds a `filters` seed. A Project filter of one project sets the project.
  A Branch filter sets the branch, and also the project when the Project filter does not hold
  exactly one project. A Comm filter adds its comm to the held links. A new project drops a held branch the seed does not name. The
  prose, title and kind stay as held. A caller seed — the Worktree card, a comm's New task, the
  Project dialog — wins over the filters, and only a caller seed closes the open card.
- **A task** also shows its title, its branch, its planning level, and Advanced. "Save" writes the
  task as `todo`; "Start" writes it and launches it. Both put it on the desk. The prose becomes
  the task's content unchanged, so the surface shows no second content field. Advanced's Model and
  Execute Model sit side by side. Execute Model defaults to "(Same as plan)" — unset, which keeps
  the session on its plan's model.
- **Follows and Followed by**, in a task's Advanced, link the new task to others. Follows is sent
  as the new task's `follows`. Followed by is a field of the dialog only: after the create, the
  dialog adds the new task's id to the `follows` of each task it names, with
  `followsAfterConnect`, as a **Link drag** does. When that update is refused, the task exists, so the
  dialog releases the held draft, stays open, and says the task was created. A second Save then
  cannot write a copy. A task node's (+) seeds both fields with a `link` seed, which replaces the
  two lists and keeps the prose.
- **Advanced, folded**, still shows each field whose value is not a new task's default: Follows
  and Followed by when not empty, Model and Execute Model when set, and Priority when not
  `medium`. Command and Mode stay folded, because the planning-level radios show them. Open, it
  draws every field in its usual order, so a field does not move while the user edits it. The
  task editor's Advanced follows the same rule.
- **"Suggest"**, beside Branch, calls `useInferTask`. On a task it fills the title and branch from
  the reply; on a free agent, the branch only. It never changes the planning level or the mode:
  the user picks those, so the UI does not read the reply's command and mode. It is a button
  rather than a gate: the server names the fields a submit left empty, so Suggest is for seeing
  the names first. It is an `AppButton`, so its wait shows on the control that started it — see "Commands
  are mutations". See "Naming a task from its prose" below.
- **A free agent** names a branch, a mode, a model and an execute model instead. The branch
  combobox offers the branches of open worktrees in the chosen project and keeps anything else
  typed, so a branch with no worktree gets one provisioned. The branch may stay empty: the
  server's `name_branch` step then names it from the prose. Mode and model start on `plan` — a
  new task's own default — and `opus`, the UI's shortlist default. Model and Execute Model sit
  side by side, the same as a task's Advanced row — defaulting the same way too, though a free
  agent has no plan to default "same as" from. "Start" runs `useStartAgent`.
- **An investigation** is a free agent told not to change code. Its branch field is empty, with
  the project's `_main` worktree branch as its placeholder, and an empty field starts on that
  branch. It has no Suggest, because the branch is not new work. Mode offers `auto` and `normal`
  only, and a held `plan` shows as `auto`. It has no Execute Model. "Start" runs `useStartAgent` with `investigate: true`.
- **The Linear kind** shows only for a project whose `.maelstrom.yaml` names a `linear.team_id`,
  which reaches the UI as `hasLinear` on the wire project. One combobox offers the current cycle's
  issues, each row showing the issue id and its title; the field carries the id. "Save" and "Start"
  both run `useCreateLinearTask`, which writes the same planning task `mael linear plan` writes.
  The brief and the branch come from the issue. The Planning radios set the command and the mode.
  They start at High, which is what `mael linear plan` writes with no flags.

The Linear kind is walled off in `newwork/LinearFields.tsx` and `api/linear.ts`, because the
Linear integration is expected to go once the Task tracker covers the same ground.

### The project radios

`newwork/ProjectField.tsx` offers a radio per project the canvas is drawing, plus "Other" for the
rest. `selectors/projectsInView.ts` reads those projects by calling `deriveGraph`, the same call
the canvas and the deck list make, so the radios follow the filter bar rather than holding an
opinion of their own.

One project in view is selected outright, so the common case is no click at all. A project outside
the view sits behind "Other". A canvas drawing nothing offers every project instead.

A held project the world no longer has is dropped before it is used, because the fallback picks the
*first* offered project and a stale name would silently write the work against another one.

### The planning level

Three radios say how much planning the work gets before it is built. The level is a reading over
the task's `command` and `mode`, never a field of its own:

| Level | `command` | `mode` | What it means |
|---|---|---|---|
| High | `plan-task` | `normal` | A planning session, ending at its plan review. |
| Regular | *(empty)* | `plan` | The task itself, proposing before it edits. |
| None | *(empty)* | `auto` | The task itself, unattended. |

The form opens on **Regular**, the middle of the three: no planning session is asked for, and
nothing runs unattended. It is the level most tasks get, because it is the one nobody chose.

`protocol/planningLevel.ts` holds the mapping both ways, and carries why the level is a UI-side
reading rather than a wire field.

The project's **Task skills** follow None, one radio each, in config order. The `Project` entity
carries them as `taskSkills`, read from `task_skills:` in `.maelstrom.yaml`. A skill radio writes
the skill's own command and mode pair. `choicesFor(skills)` gives the levels, then the skills.
`choiceForFields` reads a pair back.

Advanced keeps the Command combobox and the Mode select. The Command combobox offers the known
commands, then each skill's command under its label. The planning choice and the two fields are
one value read two ways. Choosing a radio writes both fields, and editing either field re-derives
the choice. A pair no choice stands for reads as N/A — see `tasklist/PlanningLevelField.tsx`.

### Naming a task from its prose

A task needs a title and a branch, and the prose field is the only one the user must fill in. So
Save and Start send an empty title or branch as it is, and the server names it. A typed value
always wins.

The server's **Task metadata generator** does the naming — see "Creating work" in
[the orchestrator server](orchestrator-server.md). With no key the branch is a slug of the first
line, and prose in a non-Latin script slugs to nothing, so it falls back to `feat/task`.

`ui/Dialog.tsx` and `tasklist/TaskFields.tsx` are shared with the task editor, so the two
surfaces cannot drift on what a task's fields are. New work composes the parts rather than
rendering the whole: it interleaves Suggest beside Branch and the planning radios above Advanced,
and it shows a title without a content field.

`ui/ComboBox.tsx` is the combobox the Branch, Command and Issue fields all use: a text field that
offers a list and keeps anything else typed. A row can carry a label apart from its value, so the
Issue field offers an issue by its title and submits its id. `ui/MultiComboBox.tsx` extends it for
the Follows field, which picks several values shown as removable chips instead of one.

### The top layer

Two controls draw outside the page's own stacking: the dialog, and the combo box offer inside it.
Both use the browser's top layer, because a dialog scrolls and an ordinary element cannot escape a
scrolling ancestor whatever its `z-index`.

`ui/Dialog.tsx` is a native `<dialog>` opened with `showModal()`. That is what supplies the
backdrop and the focus trap, so neither is written here. Escape arrives as `cancel`, which a
control inside can stop first — the combo box does, so one press dismisses its offer and a second
closes the dialog.

A click on the backdrop closes the dialog by the browser's light dismiss (`closedby="any"`). It
arrives as `cancel`, the same as Escape, so a caller's unsaved-work guard sees one path. A click
needs its press and its release outside the box. A descendant, such as a combo box offer that
draws past the box, is inside by the DOM tree. The box's own padding is inside by its rect.

iOS Safari has no `closedby`, so `Dialog` adds a fallback where `HTMLDialogElement.prototype` has
no `closedBy`. A click whose target is the dialog itself, at a point outside its rect, calls
`onClose`. The press must be on the backdrop too, so a drag out of a field does not close. A
browser with `closedby` gets no fallback, so it does not close twice. jsdom has no
`closedBy`, so the suite runs the fallback.

A caller that fills the viewport has no outside, so it needs a close control of its own: on the
narrow layout the box is the full screen. `ui/ImageLightbox.tsx` is the one such caller and carries a
Close button for it.

The combobox offer is a `popover`, anchored to its field by CSS. The pattern has two halves,
`ui/useAnchorName.ts` and `ui/anchoredPopover.module.css`, and it is only correct when both are
applied. Each carries its reasoning; read them before you add a third popover.

Where `CSS.supports` reports no anchor positioning (iOS Safari before 26, Firefox),
`useComboBoxOffer` writes `top`, `left` and `min-width` from the field's rect, then corrects `top`
by where the offer is drawn. Its `placeByHand` docstring gives the reason.

A submit closes the dialog as soon as the server answers. The node draws hatched in its cell
while the operation runs. The slow work —
naming, opening the worktree, starting the agent — runs on as an operation, so a launch failure
is an operation state on the node, not an error in the form. Suggest's inference can take tens of
seconds, so `useInferTask` takes `SLOW_CALL_TIMEOUT_MS`.

A synchronous refusal, such as a validation error or a busy operation, shows in the form. The
form stays open holding what was typed — the one place besides the task list's status select
where a view keeps an error of its own, because a dialog outlives the button's three-second
window.

## Attaching a file

`ui/AttachField.tsx` wraps a text field and adds an **Attach** menu (File, Text note), a
clipboard paste handler and a strip of what is attached. It wraps rather than replaces, so each surface keeps its own textarea, its
own value and its own submit — and the four cannot drift on how attaching works. A surface may
pass `actions` to draw its own buttons at the far end of the Attach row; the session composer
puts Send there on a phone.

Four surfaces use it: the chat box (`session/MessageInput.tsx`), the new-work prose field, and
task create and task edit, which are one component (`tasklist/TaskFields.tsx`).

The picker takes any file. The server's reply says its kind: an `image` gets an image ref and a
thumbnail, and a `file` gets a link and a chip with its name and size. The text note dialog wraps
its text in a `File` of type `text/plain`, named `note.txt` by default, and uploads it as any other
file. It is portalled to the body, because the field may sit in a `<form>` or another dialog.

The upload runs as the file arrives, not at submit. So the caller gets a markdown ref to append
to its text, and a refusal shows while the user is still looking at the field. A failed upload
names the file: a screenshot that never arrived is otherwise invisible, and the words would go
believing it went. A paste is intercepted only when it carries an image, so pasted prose still
reaches the textarea.

The ref is appended to the text rather than held beside it. For a task the content is what the
Task tracker stores and what `build_prompt` sends, so a ref kept outside it would never reach the
agent. It also keeps `TaskEditor`'s `changed()` diffing strings.

The chat box sends an image's URL as well, and the agent host sends the bytes as an image block on
the user turn, so the model sees the picture on the turn rather than after choosing to read a
file. A task cannot do this: its prompt is a plain string. A non-image file never goes as a
block, because the host refuses the turn; it travels as its link alone. Either way the ref in
the text is what renders in the transcript.

New work has no id to group its attachments under, so the dialog mints a bucket once and holds it
for the dialog's whole life. Every file the form attaches lands in that one **Bucket**, and the
task's content holds the refs.

Each label uses an explicit `htmlFor`. `AttachField` sits between the label and the field, so a
wrapping label would leave the field with no accessible name.

## The look

The rules of the look are in `docs/design/brand-guide.md`. This section says where the code
keeps them.

**Tokens.** `styles/tokens.css` imports `brand/tokens.css` and points each older token name, such
as `--fg-muted`, at a brand token. Each colour is a `light-dark()` pair: light is the default, and
dark follows the OS. No file but the two token files names a colour literal, and
`styles/colours.test.ts` fails on one. A test or a story may: its literals draw a fixture picture.
`styles/text.css` holds the text utilities `nowrap`, `wrap` and `truncate`, and its head comment
says which to use where. Its `.eyebrow` is the one label: each label class composes it
(`composes: eyebrow from global`), and a table head sets it on the `thead` row.

**Faces.** `styles/fonts.ts` imports the three variable fontsource files, so the app serves the
faces from its own origin. `colours.test.ts` also fails on a Google font host in `src/`,
`index.html` or `preview.html`.

**The library.** `src/ui/` holds the brand parts, each shown in a Ladle story: `Icon` (the set in `icons.ts`), `Mark`, `AppButton`, `IconButton`, `Tag`, `Toggle`,
`KnobSwitch`, `SegmentedControl`, `Field`, `TextArea`, `Menu`, `Dialog`, `Dock`, `NodeIcon`,
`PaneLink` and `Reading`.
The metadata parts (`TaskId`, `WorktreeChip`, `BranchRef`, `PrRef`, `CommRef`, `CleanUpFlag`,
`FactsRow`, `ProjectRef`) are in `src/ui/meta/`. `actionIcon` draws the brand icon of a verb when the set has one, and a
lucide icon when it does not.

**Buttons.** `AppButton`'s variants are the guide's Controls rows: `primary` (Seal), `ink`,
`ghost` (the default), `danger`, `quiet` and `link`. `size="small"` is 28 px high.

## Holding what was typed

The prose field is the one field a task needs, and the one a user spends minutes on. The dialog is
mounted conditionally, so a backdrop click, Escape, the × or Cancel used to unmount it and destroy
what was in it. The chat box goes the other way: the panel draws one `SessionTab` for whichever
session is active, so a tab switch re-renders it rather than unmounting — the key change is what
stands in for a close there. `ui/useRetained.ts` holds the text through both.

The hook is `useState`'s tuple plus one verb: `[value, setValue, release]`. A caller swaps
`useState` for `useRetained`, adds a key from `ui/retained.ts`, and calls `release()` once the work
is submitted. Every key lives in that one table, the way `api/keys.ts` holds every query key.

**What is held, and what clears it.** Closing is not submitting: the backdrop, Escape, the ×,
Cancel and a refused submit all hold. A resolved submit clears, and so does the **Clear** control on
the dialog. Clear is an ordinary affordance, shown whether the text was restored or just
typed, so a stale value has a one-click remedy; Cancel has never meant discard on this dialog, and
giving it that meaning with no undo would be a separate decision. The chat box has no Clear: a `!`
command line releases on running, which is the one clear that is not a submit.

The question prompt holds its answer too: the choices, the Other text and the step, so a tab
switch returns the user to the question they were on. Its release keeps the form on screen until
the answered item arrives, so a sent answer does not flash empty.

**Written, not on every keystroke.** A trailing 300 ms debounce, plus a flush on two events: the
component unmounting, and its key changing. `setItem` serialises JSON on the thread the transcript
socket needs, so a write per keystroke is wasteful; an interval would lose the word of a user who
types and clicks the backdrop within it. The unmount flush is what makes a close safe whatever is
still in flight, and the key-change flush does the same for a tab switch, which never unmounts.

**The prose, its attachments and their bucket are one value.** They cannot be three keys.
`withoutRef` matches on a ref that embeds the bucket, so a re-minted bucket makes removing a
thumbnail a silent no-op — the thumbnail goes, the ref stays, and the agent gets a link to an image
it was never sent. A re-minted bucket also sends the next image to a directory the task's commit
does not sweep. So the bucket is restored, never re-minted.

A held project is checked against the world before it is used. `chosen` falls back to the *first*
project, so a project that has since gone would otherwise write the work against another one
silently.

The task's own fields are held as well. They were not while the form had two steps: the dialog
reopened on step 1 and Next re-inferred, so restoring them would have restored edits to fields
inferred from prose the user may since have changed. One surface has no re-inference to fall back
on, and a typed title lost on a close is the same loss the prose case guards against.

**Two tabs.** Last write wins, and the hook does not listen for the `storage` event. Live-syncing
two open dialogs would let one tab's keystrokes overwrite the other's textarea mid-sentence, which
is worse than the problem. Each tab keeps its own value while open; a new mount reads whatever was
written last.

**Where there is no storage.** Safari's private mode throws from `setItem`, and some embedded views
throw from the getter. The hook probes once at module scope and falls back to a module-level `Map`,
the way `layout/useLayoutMode.ts` falls back to `NO_MEDIA`. Holding then works across a close and
fails only across a reload — no error and no banner, which is how the app behaved before any of
this existed. A quota refusal drops the key being written and carries on.

The version sits in the key prefix, not in the stored value: bumping `v1` to `v2` makes every older
key invisible at once, and the hook sweeps them on its first mount rather than migrating them.

`localStorage`, not `sessionStorage`: both survive a reload, and this also survives closing the
tab. Not zustand's `persist` middleware either — the draft is deliberately not store state (see
`store/uiSlice.ts`), a `partialize` allow-list would put "do not persist view state" one spread
away from persisting the canvas, and `reset()` would write initial state back to storage.

## Showing an image

Images travel the other way too. An agent writes an `<image>` tag and the server turns it into a
markdown ref, so a picture an agent showed and one the user pasted reach the browser the same way —
as an ordinary ref in the message text. See `docs/dev/orchestrator-server.md`, "A shown image".

`markdown/Markdown.tsx` gives `react-markdown` its own `img`. A path that ends in `.webm`, `.mp4`
or `.mov` draws `<video controls>`. Every other path draws `ui/ImageLightbox.tsx`: a thumbnail
capped at 240px tall, and a click opens it full size in a `ui/Dialog`. Every surface that renders
markdown gets this, not only the transcript.

The same file gives `react-markdown` its own `pre`. A fenced block with the info string `svg`
draws as `<img src="data:image/svg+xml,…">`, in an `ImageLightbox` with the `diagram` variant:
no height cap, only the column width. Its alt text is the SVG's `<title>`, or `Diagram`. A fence
that `DOMParser` does not read as SVG stays a code block: one that is still streaming, or one
whose root has no SVG namespace, which an `<img>` cannot draw.

An `<img>`, not inline `<svg>`, because an SVG in an `<img>` runs no script and loads nothing. So
the fence needs no sanitiser. The cost: the SVG cannot read the app's CSS variables. A diagram
sets its own background, and can use `@media (prefers-color-scheme: dark)`. The app follows the
OS theme, so that query matches the app.

A surface shows an attachment only if its markdown holds a URL the server serves. For this
reason the node card renders the task's `displayContent`, not its `content`. A user message
arrives with the URL already in it. See "Attachments" in `docs/dev/orchestrator-server.md`.

The height cap, the portal to the body, and the `Dialog` `className` each carry their reason at
their own site.

## Link cards

`Markdown` draws each `mael:` link as a `markdown/LinkCard.tsx`, in every surface that renders
markdown. An agent writes a **Link card** marker, and the server turns it into such a link: see
"A link card" in `docs/dev/orchestrator-server.md`. `Markdown`'s `urlTransform` keeps the `mael:`
scheme.

`selectors/linkTargets.ts` `resolveLinkTarget` reads the target from the live world: the title,
the state words, the `data-state` of the deck row, and one action.

| Target | Action | A tap opens |
| --- | --- | --- |
| Task | Open | The task card |
| Agent session | Open | The session tab |
| Task document | Review when `awaiting-review`, else Open | The document tab, at the version |
| Comm | Open | The comm editor |
| Worktree | Open | The worktree card; the Changes tab when narrow |
| PR | Open on GitHub | The PR on GitHub |

A narrow layout has no worktree card, so a worktree card opens the Changes tab there. There is no
in-app PR view, so a PR card links out. A card has no approve: Review opens the document, and the
user reads it before the verdict.

The whole card is one real link, so cmd-click and long-press work, and its tap target is at least
44px high. A target the world does not hold, and a `mael:missing` URI, draw a card that says
"`<label>` cannot be found", with no action. While the world loads, a card shows its label alone.
A document version past the latest is missing too: the document tab cannot open it.

`protocol/linkUri.ts` parses a `mael:` URI. It is a hand-kept mirror of
`link_cards.parse_link_uri`.

## Push notifications

The server sends a **Push notification** for each new shown **Attention item**: see "Push
notifications" in `docs/dev/orchestrator-server.md`. The UI has seven parts.

| Part | File | What it does |
| --- | --- | --- |
| Service worker | `public/sw.js` | Shows each push, sets the badge, and opens the push's link URI on a tap |
| Notifications block | `about/NotificationsBlock.tsx` | Turns push on and off, picks the kinds, sends a test |
| Push sync | `push/usePushSync.ts` | Keeps the badge and the open notifications right while the app is open |
| Presence reporter | `push/presence.ts` | Tells the server whether the user is at this app, so it pushes to the right device |
| `/link` route | `nav/LinkRedirect.tsx` | Opens the place a link URI names, on a cold start |
| Link opener | `nav/useOpenLink.ts` | Opens a link URI in front: the desk for a card, the panel for a tab |
| Attention toast | `shell/AttentionTag.tsx`, `shell/useAttentionToasts.ts` | Shows a new item in a focused app |

**The service worker.** `main.tsx` registers `/sw.js` with scope `/`. The worker has no fetch
handler, so it caches nothing and cannot hide a new build from the new-build check. It calls `skipWaiting`
and `clients.claim`, so a new build's worker takes over at once. A tap focuses an open window and
sends it `{type: 'open-link', uri}`. `push/openLinkMessages.ts` hears the message and calls
`useOpenLink`, so the window opens the item in place, with no page load. With no window open, a
tap opens a window at `/link?uri=<uri>`. A tab that runs an older build ignores the message, and
only comes to the front. The server serves `sw.js` with `no-cache`,
as every file outside `/assets/`.

**The Notifications block.** Its state is in `data-state`:

| State | When | It shows |
| --- | --- | --- |
| `home-screen` | An iPhone or an iPad, not in the Home Screen app | Add the app to the Home Screen first |
| `unsupported` | No service worker, push manager or `Notification` | This browser cannot get notifications |
| `denied` | The user refused the ask | Blocked in settings |
| `off` | The server has no device for this browser | Enable notifications |
| `on` | The server has the device | A switch per kind, the lock switch, Send a test, Turn off |

Enable calls `Notification.requestPermission()` first in the tap: iOS refuses the ask after an
await. It then subscribes with the server's VAPID key and PUTs the subscription with every kind
and the **Device form**. `deviceForm` in `push/subscribe.ts` reads the form from the user agent,
and counts a tablet as `mobile`.
A kind switch PUTs at once. Turn off unsubscribes and DELETEs the device. Send a test shows the
push service's answer. When Enable, Send a test or Turn off fails, the button shows the error
message until the next tap: a phone cannot show the `title` that holds it by default.

The lock switch, "Count this computer as away when its screen locks", shows on a desktop with
`IdleDetector` (Chromium). Turning it on calls `IdleDetector.requestPermission()` first in the tap.
A refusal leaves it off and says so. The switch is the local storage flag `mael.idleLock`, per
browser, in `push/idleLock.ts`.

The device id is made once and kept in local storage as `mael.pushDevice`. Plain HTTP has no
`crypto.randomUUID`, so the id falls back to random bytes. `push/subscribe.ts` holds the browser
calls behind `PushEnv`, so a test and a story pass `fake/fakePush.ts`.

**Push sync.** `AppShell` calls `usePushSync`. At start, for a browser with a device id and
granted permission, it sends the subscription again. A subscription for an old key is dropped and
made again, so a rotated key heals. A device the server does not hold stays off. On each world
change, it sets the Home Screen badge to the count of shown open items (`isShown`). It closes each
notification whose tag has no shown item left, because a clear sends no push.

**The presence reporter.** `AppShell` calls `usePresenceReports`. It sends a **Presence report**
at start, every 30 s, on focus, blur and visibility change, on a lock change, and on input
(pointer, key, touch, wheel) at most every 15 s. `focused` is a visible page with
`document.hasFocus()`. `idleSecs` counts from the last input. The app id is per tab, in session
storage as `mael.presenceApp`, so two tabs of one browser do not overwrite each other. The
reporter makes a device id also for a browser with no push device. A server with no push stops
it. `startPresence` takes a `PresenceEnv`, so a test drives the clock, the focus and the input.

`locked` comes from `IdleDetector`'s `screenState`, while the lock switch is on. The reporter
ignores its idle state: it has a 60 s minimum, which would hand off to the phone while the user
reads. A hidden tab reports less often: Chrome throttles its timers to once a minute.

**The link opener.** `useOpenLink` resolves a link URI with `resolveLinkTarget`, and moves to the
place the **Link card** opens (`nav/linkLoc.ts`). It then puts that place in front:

| Target | Wide and medium | Narrow |
| --- | --- | --- |
| Card | Shows the desk: `useShowView` | The card's screen over its zone's list, with no panel screen |
| Session or document | Opens the tab and shows the panel | The tab's screen |
| Comm | Opens the comm | Opens the comm |
| Missing, or out of the app | Shows the desk | The desk |

The tab branch calls `openTab` itself: `useLocSync` opens a tab only when the location's panel
changes, so a move to the tab already open would not show the panel. `useOpenCard` holds the card
branch, and the attention tag uses it too.

**The `/link` route.** `LinkRedirect` waits for the world and the comms, then calls `useOpenLink`
once, with `replace`, so Back does not open `/link` again. It waits so that a cold start from a
tap does not land on the desk. A full-width panel kept from the last visit does not hide the
card: the opener shows the desk.

**The Attention toast.** `TopBar` draws `AttentionTag`: the attention tag, with the toast under
it. `useAttentionToasts` holds the queue and its rules: see its docstring. A click calls
`useOpenLink` with `attentionUri`, the rule of `item_uri` in the server's `push.py`. The tag
bounces for each toast, except under `prefers-reduced-motion`.

To try it on an iPhone, follow "Notifications on your phone" in
`docs/guide/multi-agent-workflow.md`. The phone must be on the tailnet to turn push on and to
open a notification. The simulator cannot receive a push.

## The three layouts

The app draws one of three layouts, chosen by the viewport.

| Layout | Viewport | Body |
| --- | --- | --- |
| Wide | 1600px and wider | The main view on the left, the panel on the right |
| Medium | 840px to 1599px | The main view, or the panel over it |
| Narrow | below 840px, or a touch screen below 960px wide and 540px high | One view and the **Foot bar**, or one pushed screen |

A phone in landscape is the short touch screen: it stays narrow. Below 840px the canvas
has no room for a node and a card beside it. Below 1600px a main view and the panel do not both fit
at a width each can be read at. The CSS names a layout by custom media: `@media (--narrow)`,
`(--not-narrow)` for a rule the narrow layout must not get, and `(--medium-not-narrow)`.
`styles/media.css` defines them, and `vite.config.ts` gives every CSS file those definitions
through `@csstools/postcss-global-data` and `postcss-custom-media`. `layout/useLayoutMode.ts`
holds the same strings for the hook. `styles/mediaQueries.test.ts` holds the two copies equal. It
fails on a CSS file that writes a layout breakpoint or names undefined custom media, and checks
that each query names the same layout as the hook. Never `composes` a class from a file that uses
custom media: the composed copy skips the plugins, so its `(--narrow)` stays raw and never matches.
Import that file's classes and join them instead. `vite build` fails on a raw query. In the suite, `setViewport` in `test/setup.ts` sets the width, the height and the pointer
kind that the `matchMedia` stub answers from.

**The body.** On the wide and the medium layout, the top bar links Desk, Tasks, Comms, Projects
and Chat (`ui/PaneLink.tsx`). The first four are the location's view. Chat opens the **Foreman tab**. `ui.body` is `split`,
`rightOnly` or `leftOnly`, and `bodyLayout` in `layout/useBody.ts` turns it, the layout and
whether a tab is open into what the body draws:

| Layout | `ui.body` | The body draws |
| --- | --- | --- |
| Wide | `split` | the view on the left, the panel on the right |
| Wide | `rightOnly` | the panel alone, at full width |
| Medium | `split` or `rightOnly` | the panel over the view, with "Show the desk" |
| Any | `leftOnly`, or no tab | the view alone |

Opening a tab sets `leftOnly` to `split`. `useShowView` is "Show the desk": the wide layout
sets `rightOnly` to `split`, and the medium layout sets `leftOnly`. On the wide layout only
"Full width" and "Hide the panel" close a side: see `BodyShow`. While both
draw, the panel takes half the window until a drag sets `ui.panelWidth`. During a drag the grip
writes the width to the panel element alone, and sets `ui.panelWidth` on release.

`layout/useLayoutMode.ts` makes the choice. The decision is read in TypeScript rather than only in a
media query, because `orchestrator-ui/vite.config.ts` sets `css: false` — a media query is invisible
to the suite, and a hook the components branch on is a decision the app-boundary tests can assert.
The CSS carries cosmetic sizing only. `renderApp({ viewport: 'narrow' })` renders the narrow layout,
`viewport: 'medium'` the medium layout, and the default is the wide layout. `test/setup.ts` stubs
`matchMedia` from one settable width.

`AppShell` branches first, so the narrow layout mounts no canvas and no panel: a phone renders
no board it cannot use.

**The places of a phone.** `shell/FootBar.tsx` draws the **Foot bar** under each view; More is a
`ui/Menu`. The top bar of a view is the mark on the desk, else the place's name, then the usage
reading and the attention tag. On the desk, Filter and search sit before the tag. `shell/useWaits.ts` gives the waits to the tag, the foot bar and
`needs/NeedsYou.tsx`. Needs you has its own path,
`/needs`, and `BodyShell` draws it too. A path with no screen redirects to `defaultDeskMode()`
in `nav/location.ts`: `list` on a phone, else `graph`. The redirect reads `matchMedia`, because
it runs in a route loader before any component.

**The desk on a phone.** `MobileShell` passes Filter (`FilterIconButton` in
`shell/FilterButton.tsx`, with its count) and search to the top bar. Search opens the Filters sheet
with its Search field focused. The desk is the list only: a kanban or a graph path turns into the
list in `MobileShell`, because the viewport is known only at render. The task list has its own
tools row, with the Open or All switch and the text `FilterButton`.

**The deck list** (`deck/`) tabs the desk by zone and opens on running. `selectors/deck.ts`
derives it from `deriveGraph` and `drawnNodeIds`, so the list and the canvas draw the same nodes in
the same states: the done nodes of a worktree that can close are left out of both.
`deck/DeckRow.tsx` carries the canvas node's `data-state` and its `NodeIcon`, so the state
vocabulary is one.

With nodes from two or more projects, `deriveDeck` also returns `lanes`: each zone split by
project, in the order and with the labels of `deriveGraph`'s groups. With fewer, `lanes` is empty.
The selector holds that rule; the list and the kanban only read `lanes`. The list draws a sticky
project subheading above each lane's rows in the open tab.

**The kanban** (`deck/DeskKanban.tsx`) draws the five zones as columns, with native HTML5 drag and
no library. Each lane has its lane head and a 9 px lane bar in its lane colour, from `deskLanes`.
`canvas/LaneHead.tsx` draws the lane head for the kanban and the graph: the project name in a block
of its lane colour, in the lane's ink. It is a toggle of the Project filter. It is pressed while its
project is the only picked project. A click picks its project alone, or clears the Project filter
when the head is pressed. A click also clears the Branch filter. A free agent's lane has no
project, so its head is not a button.
`deck/KanbanCard.tsx` draws a node that works or waits as a card with its note, and each other
node as one quiet row. A built quiet row shows its clean-up flag as an icon, then its PR. Done
shows three rows, then "N more done" and "N can close". "N more done" is a toggle that unfolds
the rest of the done rows. "N can close" has Close all: it runs the lane's closable worktrees
through `useBulkRun`, and waits on `useOperationEnd` before the next close starts. The server
locks per worktree, not per repository, so parallel closes could race on the shared repository.
"N can close" is also a toggle. When expanded, it shows a `CloseChip` with the reason for each
closable worktree, then the cards of that worktree's done nodes.
A worktree whose latest close ended badly (`refusedClose`) leaves the count. It shows below
"N can close" as a `CloseChip` with the refusal, and opens the Worktree card. `dataTransfer` cannot be read during a drag over, so the
component holds the dragged node itself. `dropStatus` in `selectors/deck.ts` decides each drop.
With lanes, the board is one grid: the zone heads in a sticky row, then per lane a header and
five cells. Each cell is a drop target, and it takes only a card of its own lane. The laned board
scrolls as a whole, so a frame round it holds the drop error in view.
`shell/Desk.tsx` draws the desk tools, then the mode. In kanban and list, `deck/SlotCard.tsx`
draws the open card over the view: `ExpandedCard` for a node, `WorktreeCardBody` for a worktree.
In kanban, a node's card opens beside the clicked card, as `placeBeside` in `deck/placeBeside.ts`
places it: to its right when it fits, else to its left. It follows the board as it scrolls. Each
other card sits at the view's right edge. A card whose node no longer draws, or whose worktree is no longer open, collapses.

**One screen at a time.** The location gives the screen: the panel tab, else the card's detail,
over the view. A row links to a node's card, and the detail's links add a session or a document
as the panel tab. The **Screen head**'s Back clears both and goes to the view; see "The URL".
`shell/PanelLink.tsx` is the only control that opens a session or a document, so one href rule
carries every link on every layout.

**The screen head and the node tabs.** `shell/ScreenHead.tsx` replaces the top bar on a pushed
screen. `MobileShell` finds the screen's node: the card's, else the node of the panel tab's
agent, document or worktree. `panel/nodeTabs.ts` builds the **Node tabs** from the node. A tab
calls `go` with `replace`, so the history holds one entry for the node, and Back goes to the
view. The detail is `ExpandedCard` alone.

**The side sheet.** `MobileShell` owns the open state and the sheet's body. A screen renders
`<ScreenSheet>` from `shell/ScreenChrome.tsx`, which portals into the body. `useScreenChrome()`
in `shell/screenChromeContext.ts` returns `null` outside a pushed narrow screen, so a panel tab
draws its own head. The screen decides in TypeScript, not CSS, because the suite runs with no
CSS. The open state holds the screen it was opened for, so a screen change closes the sheet.
The target setter stays out of the context value: the React compiler lint reads an object that
holds a callback ref as a ref. Each screen puts these in a body row and in the side sheet:

| Screen | Body row | Side sheet |
| --- | --- | --- |
| Detail | none | More actions: Sync, then the worktree's groups |
| Changes | the rev row: the rev; `‹` `›` for a commit | the branch and Refresh, the rev list, the file tree |
| Session | the status row: the node, the id, the state, the model and the context, Stop | More actions: the session's actions, Sync, then the worktree's groups; the subagents |
| Document | none | the task, phase, version, status, Session link, siblings |

Stop hides while a **Decision** shows: the Decision is the act. A phone's Decision shows the
agent's last message only (`said` on `DecisionCard`); the wide layout shows three.

`ui/SideSheet.tsx` draws every side sheet: the dialog at the right
edge, and a head row that starts with a bare × named Close. The More sheet and the Filters sheet both use it.

**Gestures.** The narrow layout has three gestures. No gesture library is used: each is plain
pointer events. The row swipe and the sheet drag share `gesture/useAxisDrag.ts`: it picks an axis
after 8px, and lets a vertical drag go.

| Gesture | Code | What it does |
| --- | --- | --- |
| A row swipes left | `gesture/useSwipeAction.ts`, `deck/useRowAction.tsx` | Runs the row's **Swipe action** past the threshold. |
| A swipe in from the right edge | `gesture/useEdgeSwipe.ts` | Opens Filters on a view, More on a pushed screen. |
| A sheet drags right | `gesture/useSheetDrag.ts`, in `ui/SideSheet.tsx` | Closes the sheet. |

- The row threshold is 80px or 35% of the row's width, whichever is more. The row gets
  `touch-action: pan-y`, so the browser keeps vertical scroll. A vertical lock lets the drag go.
- Dismiss on a row runs `session/useEndOfWork.tsx`, the hook the card's control uses. So the row
  and the card cannot run different chains.
- The edge swipe starts on a 12px strip at the right edge, below the top bar, drawn only under
  `pointer: coarse`.
  The strip owns the gesture, so a row under it does not swipe too. Its `touch-action: pan-y`
  lets a vertical pan scroll. The sheet opens at 40px with the finger still down. It does not
  follow the finger: its keyframe slides it in, and a drag on it needs a new press.
- The sheet closes past 30% of its width (at least 80px), or on a flick of 0.5px/ms over 40px or
  more. It calls `onClose` on `transitionend`, or after a 250ms fallback timer, whichever is first.
- In mobile Safari's browser chrome, a swipe in from the right edge is Forward. The browser takes
  it first. The home-screen app has no Forward gesture, so the edge swipe works there.

`gesture/haptic.ts` ticks at the row threshold. Its docstring gives the iOS fallback and its
limits.

The detail screen renders `canvas/ExpandedCard.tsx`, which the canvas card also renders. Only the
shell around it is canvas-bound: the place in the world, the 340 px width and the grow animation.

Two things differ on the narrow layout beyond layout. Dialogs are full-bleed and
fixed to the visible area, as `#root` is: a soft keyboard shrinks the app from the bottom, and the page does not move. And Enter makes a newline in the message input, since
a soft keyboard sends no other key; the Send button sends.

## The URL

The URL holds the **Location**: where the user is. The store holds what is laid out around it.
So Back and Forward move through the app, a copied link opens the same screen, and a refresh keeps
it. The app runs on React Router; `nav/` holds the code.

**The scheme.** The path holds the main view and the open card. The search holds the panel tab,
the filters and the dialogs. One URL works on every layout: the narrow layout draws the card
as its detail screen and the panel tab as a screen over it.

| URL | What it opens |
| --- | --- |
| `/desk/<mode>`, `/tasks`, `/comms`, `/projects` | The main view. `<mode>` is the **Desk mode**: `graph`, `kanban` or `list`. `/` and any unknown path redirect to `/desk/graph` |
| `/desk/<mode>/task/<task id>` | A task's card. A task id can hold `/`, so it takes every segment left |
| `/desk/<mode>/agent/<agent id>`, `/desk/<mode>/worktree/<worktree id>` | A free agent's card, a **Worktree card** |
| `?panel=session/<agent>` | The active tab; also `document/<doc>`, `changes/<wt>`, `devenv/<wt>/<service>` |
| `?panel=document/<doc>@v<n>#<fragment>` | A document tab at one earlier version and one **Fragment**, as a reference names them. Each part is optional; with no `@v<n>` the tab reads the latest version and follows new ones. The tab key is `document:<doc>` alone, so opening the document again replaces the version and fragment of its open tab |
| `?project= &branch= &agents= &status= &q= &comm= &closed=1` | The filters. `project` is a comma list of the picked projects, sorted. `status=all` is every status |
| `?zone=done` | The deck list's zone tab. The old `notStarted` reads as `todo` |
| `?edit=<task id>`, `?new=1` | The task editor, the new-work form |
| `?detail=<project id>&dtab=worktrees` | The Project dialog, on its Worktrees tab. No `dtab` is Overview. `project` is the project filter |
| `?about=1`, `?add=1` | The About box, the Add project dialog |

`SCREENS` in `nav/location.ts` holds the path patterns, one route each. `nav/routes.tsx` declares
them under one layout route that draws the shell, so a move between screens keeps the shell
mounted. A catch-all route's loader redirects any other path. `/desk` and the card paths from
before the desk had modes, such as `/desk/task/<id>`, redirect to the same card in the default
mode, so an old link still opens its card. `useLoc` reads the matched screen,
its params and the search into a `Loc`. `toHref` fills the same patterns with `generatePath` and
leaves every default out. `nav/location.test.ts` round-trips each row above.

**What lives where.**

| Held by | What |
| --- | --- |
| The URL | The view, the card, the active tab, the filters, the zone, the editor, the new-work form, the Project dialog and its tab, the About box, Add project |
| The store, in `sessionStorage` | The open tabs, their recency and the split tabs |
| The store, in memory | Whether the panel is beside, full or hidden, the panel width, the new-work seed, the task editor's mode, whether the About box was closed |

The open tabs survive a refresh but not a copied link: `sessionStorage` is per window, so a link
opens only its own tab. `resetToPageLoad` in `store/store.ts` resets the store as a page load
does, keeping those tabs. `nav/useLocSync.ts` keeps the store in step with the location: a move to
a tab opens it in the set and shows the panel. Moves of the canvas view — fit, pan, zoom — never
touch the URL.

**Push, replace or go back.** A move pushes a history entry, so Back undoes it. Each pushed
entry records the href it was pushed from. These moves replace the entry instead:

- A search, committed after a 200ms pause, so Back leaves the search and not one word.
- The pager of the open task, so Back closes the task.
- Collapsing a card whose node a filter hid: Back must not return to what is gone.
- Dropping a branch filter that left the world: the user did not pick it.
- The attention tag's zone move, on the entry under the detail, so Back lands on a list that
  holds the node.
- A **Node tabs** tap, so Back from any screen of a node goes to the view.
- A redirect, such as `/` to `/desk/graph`, or a narrow kanban path to its list path.

A close goes back: closing the editor, the new-work form, a card or the active tab. When the
entry was pushed from the location the close leads to, the close is the browser's Back, so a
later Back does not reopen what was closed. Otherwise, as on a copied link, it replaces.

**Reading the location.** `useLoc` reads it for rendering. A move goes through `useGo`, which reads
the router's location when it runs, not the one the component rendered with. Two moves built from
one rendered copy would undo each other: a tab close followed by an effect that collapses a card.

**Back on a phone.** The **Screen head**'s Back drops the card and the panel tab as one close, so
it goes to the view. The attention tag pushes an entry for each node it opens, so the browser's
Back goes through each of them.

**Tests and stories.** `renderApp({ url })` mounts the app on a memory router and returns it, so a
test reads `router.state.location` and calls `router.navigate(-1)`. A move is a router navigation,
so a test waits for the screen to follow it. A story wraps a router-aware component in
`nav/MemoryNav.tsx`: Ladle owns the page URL.

**Serving `dist/`.** A server for the built app must answer every app path with `index.html`.
Vite's dev server does this already.

## The jig

The **Jig** lets the user change the live page and send **Feedback** to the agent. It has three
uses: a **Monkeypatch**, CSS that every page applies at once; an **Instruction**, free text about
the page or about one **Pick**ed element; and a **Control set**, CSS variables that the agent
offers and the user sets. Its Vite plugin is the npm package `vite-plugin-mael-jig`, in
`vite-plugin-mael-jig/` at the repository root, because it serves every mael project.
`vite.config.ts` imports its source by relative path and adds `maelJig()`, so the app's dev loop
needs no build of the package. Ladle loads the same config, so every story has the jig too. A
build and a vitest run do not load it, and outside a git checkout it switches itself off.
[The jig](../guide/jig.md) says how another project adds it.

**The jig is off until its param is on.** The plugin is a **Live feedback** client: it keeps one
WebSocket open to the **Live feedback provider** at `MAEL_FEEDBACK_URL`, and exposes one param,
`jig`. The jig draws only while that socket is open and the param is on. Hidden, the page carries nothing of the jig: no pill, no panel and no Monkeypatch
`<style>`.

| Part | File | What it does |
|---|---|---|
| Plugin | `plugin.ts` | Injects the virtual module `virtual:mael-jig/client` into each page. Serves the draft files at `GET`/`PUT /__mael/drafts/<name>` (see below). Watches them and sends the `mael-jig:draft` event `{name, text, from}` over HMR. Serves `GET /__mael/state`, `{visible}`. Keeps the provider socket, and relays the `jig` param as the `mael-jig:state` event. Turns `POST /__mael/feedback` and `POST /__mael/hide` into frames. |
| Overlay | `overlay.ts` | While visible, draws the `Jig` pill and the panel in a shadow root. A page rule can match the host and beats `:host` in any layer, and inherited properties cross the shadow root. So `.root` resets them with `all: initial`, and each element sets its own colour and font from the `--jig-*` palette on `.root`. The palette follows the system light or dark mode. Writes the Monkeypatch into one `<style>` at the end of `<head>` on each keystroke, then `PUT`s it after 300 ms. Draws the **Control set** and writes the **Controls**' `:root` rule into a second `<style>` after it. Runs pick mode and the prompt box. "Hide jig" asks the provider to turn the `jig` param off. |
| Provider | `GET /api/live-feedback` | The orchestrator's socket. See [orchestrator-server.md](orchestrator-server.md). |

**The client is a virtual module.** A consumer's dev server serves the plugin from
`node_modules`, or from a linked copy outside its workspace. Vite answers 403 to a `/@fs/` script
tag outside the workspace, but it serves a file that a served module imports. So the page loads
`/@id/__x00__virtual:mael-jig/client`, and that module imports `overlay.ts` or `overlay.js` by
absolute path. Vite still sets its `import.meta.hot`.

**The package is released on its own.** It has its own version, its own tags and its own GitHub
Releases. `pnpm build` writes `dist/` with `tsconfig.build.json`, and
npm ships only `dist/`.
The pack smoke, `pnpm smoke`, installs the packed tarball into a new Vite app and loads a page. It
is the `jig.smoke` gate, so a broken build fails CI before a release.

**The Release jig workflow releases the package.** Start it on `main` from Actions → Release jig →
Run workflow. Choose a `bump` (`patch`, `minor` or `major`), or type an exact `version`. The git
tags hold the version. `package.json` holds the placeholder `0.0.0-dev`, and the workflow commits
nothing.
`.github/workflows/release-jig.yml` runs four jobs:

| Job | What it does |
|---|---|
| `plan` | Refuses a branch other than `main`. `bin/jig-release-version next` reads the `vite-plugin-mael-jig@X.Y.Z` tags and gives the next version. It refuses when `main`'s head already has a tag. |
| `gates` | Runs each `jig.*` gate in `pipeline.toml` in full on `main`'s head. |
| `build` | Stamps the version, builds, and packs the tarball. It cannot get an npm token. |
| `release` | Waits for the `npm` environment. Publishes the tarball with trusted publishing, tags `vite-plugin-mael-jig@X.Y.Z`, and creates a GitHub Release. It installs and builds nothing, so no dependency script runs while the job can get an npm token. |

The GitHub Release has notes that GitHub generates from the PRs since the previous jig tag. They
include PRs that do not touch the jig. The release is never marked Latest, because
`bin/install.sh` and `mael self update` download the `mael` bundle from the Latest release.

**Finish a failed run with "Re-run failed jobs".** "Re-run all jobs" plans again, and refuses a
commit that already has its tag. In a re-run, a tag already on this commit is reused, and a tag on
another commit stops the run. The publish is skipped when npm already has the version from this
commit. The GitHub Release is skipped when it exists.

**The repository holds no npm token.** npm trusts the workflow through OpenID Connect (OIDC), and
adds provenance by itself. The trust is set once, by hand:

1. On npmjs.com, open `vite-plugin-mael-jig` → Settings → Trusted publishing → GitHub Actions. Set
   owner `sminnee`, repository `maelstrom`, workflow `release-jig.yml` and environment `npm`.
2. On GitHub, open Settings → Environments → `npm`. Limit the deployment branches to `main`. npm
   trusts any run of the workflow in that environment. Add required reviewers to approve each
   release after its gates pass.
3. Optional: in the npm package settings, disallow tokens, so only the workflow can publish.

Without step 1, `npm publish` fails with 404 or 403. Run the workflow again after the setup.

**The protocol is live feedback.** The jig is its first client. [live-feedback.md](live-feedback.md)
documents the URL, the frames, the rules, and how the jig uses them.

**Each send carries a screenshot.** Before the post, the overlay captures the viewport without
the jig, with `modern-screenshot`, as a JPEG data URL. A capture that fails, or a file that will
not write, sends the feedback without one. The plugin writes the image to `.drafts/jig/shot-<ms>.jpg`, keeps the newest 20, and
puts the file name in the frame. The image stays off the socket, because it can pass the server's
4 MB frame limit, and the agent reads the file from the worktree.

The plugin reconnects with backoff, and reports `visible: false` while the socket is down. A send
or a hide with no open socket answers 503. A feedback reply answers 200 when `ok`, else 400, with
`body` as it came.

**The files are the shared state.** The plugin serves three files in `.drafts/`:

| File | Written by | Holds |
|---|---|---|
| `monkeypatch.css` | the jig and the agent | The **Monkeypatch**, and the wiring of each **Control**. |
| `jig-controls.json` | the agent | The **Control set**. A page `PUT` answers 405. |
| `jig-values.json` | the jig | `{var: value}`, the value the user set on each **Control**. |

A deleted file reads as empty text. Each page applies each file when it loads and when the event
arrives, so the app, every story and an edit by the agent stay in step. The event names the page
that wrote the file, and that page ignores it. Otherwise an echo of an older write would replace
what the user typed since.

**The jig's two `<style>` elements stay last in `<head>`.** Vite appends a module's `<style>` when
the module loads or hot-updates. A `MutationObserver` moves the jig's elements back to the end, so
a monkeypatch rule wins a tie of specificity. The controls `<style>` comes last, so its `:root`
rule beats the app's own value for a token.

**`MAEL_FEEDBACK_URL` points at the Task tracker's orchestrator.** The agents run under the
orchestrator that `orchestrator_url:` names, not under the worktree's own dev orchestrator.
`mael env start` sets the variable for every service.
See [environment.md](../reference/environment.md).

CSS modules hash their class names, so a rule matches on part of the name:
`[class*="_chip_"] { padding: 6px; }`.

**Pick mode takes one press from the app.** **Pick** in the panel header starts it. An outline
in the shadow root follows the element under the pointer. Capture-phase listeners on `window`
run before any app listener. They stop the pointer and mouse down and up events, the `click` and
an Esc, so the app does not act on them. The app opens menus, moves focus and starts drags on the
down event, so the `click` alone is not enough. A click inside an SVG picks the nearest HTML
element around it. A press on the jig's own host is let through, so the jig can never be picked,
and its buttons still work. One pick, Esc, a second press of Pick, Close, or a hide ends the mode.

The picked element shows in the panel until the user clears it with × or picks again. The jig
describes it in these fields:

| Field | What it holds |
|---|---|
| `selector` | A path of at most 4 levels, joined by ` > `, that never goes past `<body>`. Each level is a stable id, or the tag and class stems, with `:nth-of-type` when the level also matches a sibling. The path stops at a stable id. An id that React's `useId` makes (`_r_2_`, `:r2:`) is not stable. |
| `tag`, `classes`, `text` | The element's tag, its class names as written, and the first 80 characters of its text. |
| `components` | Up to 3 nearest React component names, from the dev build's `__reactFiber$*` key. Absent on a page that is not React. |
| `styles` | Computed colour, background colour, font size and weight, line height, padding, margin, gap, border, border radius, width and height. |
| `ancestors` | Tag and class stems of the 3 elements above it. |
| `url`, `story` | The page URL and, under Ladle, the `?story=` value. |

A class stem is the CSS-module prefix without the hash: `_chip_x9y8z_12` has the stem `_chip_`.
The stem stays the same when the hash changes, so the selector matches after an edit.

**A control sets one CSS variable.** The agent writes the **Control set** and wires each variable
in the Monkeypatch:

```json
{
  "title": "Chip spacing",
  "controls": [
    {
      "var": "--jig-chip-pad",
      "label": "Chip padding",
      "kind": "range",
      "min": 0,
      "max": 24,
      "step": 1,
      "unit": "px",
      "from": "var(--space-2)"
    },
    { "var": "--accent", "kind": "color" },
    {
      "var": "--jig-align",
      "kind": "select",
      "options": ["start", "center"],
      "from": "start"
    }
  ]
}
```

```css
/* jig: Chip spacing */
[class*="_chip_"] {
  padding-inline: var(--jig-chip-pad);
  padding-block: calc(var(--jig-chip-pad) / 2);
}
```

A variable rather than a selector and a property lets one control drive several properties, part
of a shorthand, or a `calc()`. A reader of the Monkeypatch sees how each control is wired.

- `var` and `kind` are required, and `var` is unique in the set. `kind` is `range`, `number`,
  `color`, `select` or `text`. A `select` needs `options`. `label` defaults to `var`.
- Each control starts at its `from`. Without one, the jig reads the variable from `:root` with its
  own rule off. That suits a token the app defines.
- The `:root` rule holds each set value, or the `from` of an unset control. Reset × removes the
  value, so the variable goes back to its start.
- An invalid file shows its fault in place of the controls, such as "control 2 repeats --a".

A control whose wiring matches nothing on the page is muted, with "no match on this page". The
jig walks `document.styleSheets` for style rules that read `var(<name>`, and tries each selector
with its pseudo-classes dropped. A sheet that is cross-origin is skipped. A variable with no rule
at all is not muted: the app's own CSS can live where the jig cannot read it.

**The panel has two tabs.** Controls is the default when a set exists, Monkeypatch otherwise. A new
set from the agent selects Controls. The title is the set's `title`, or "Jig". A pick adds a scope
choice: This element (`element`), Elements like this (`similar`) or This area (`area`).

**One prompt box serves every send.** The textarea "Message to the agent" sits at the bottom of the
panel. Each send clears it once the post succeeds. The picked element stays.

| Button | Body it posts |
|---|---|
| Send message | `{type: "instruction", text, element?}`. `element` is the description, when there is a pick. Off while the box is empty. |
| Send monkeypatch | `{type: "monkeypatch", css, note}`. `note` is the box's text. |
| Ask for controls | `{type: "pick", scope, element, note}`. Shown when there is a pick. |
| Send controls | `{type: "controls", title, changes, css, note}`. Each change is `{var, label, from?, to}`, where `from` is the control's start. `css` is the Monkeypatch, so the message quotes the wiring. Off until a value differs from its start. |

The provider validates and formats each **Feedback** type. See
[orchestrator-server.md](orchestrator-server.md), `worktree.feedback`.

## How to run it

```
mael self restart orchestrator  # the always-there instance: a host service, at orchestrator_url
mael env start                  # this worktree's own copy, on its floating ports
mael env start ladle            # the component workbench, alone, on this worktree's LADLE_APP port
mael env start web-fake         # the fake mode, alone, on this worktree's FAKE_FRONTEND port
cd orchestrator-ui && pnpm dev  # the web app alone, on port 5173, against localhost:8765
cd orchestrator-ui && pnpm test # vitest: the app, in jsdom
pnpm --dir vite-plugin-mael-jig test   # vitest: the plugin in Node, the overlay in jsdom
pnpm --dir vite-plugin-mael-jig smoke  # pack the plugin, and load it in a new Vite app
cd orchestrator-ui && pnpm lint && pnpm typecheck && pnpm build
bin/knip-check                  # dead code, both passes
```

**No module in `src/` may hold a top-level `await`, except a test.** `pnpm lint` fails on one. A
lazy chunk can import the entry chunk. If the entry chunk then waits for the lazy chunk, each waits
for the other, and the built app stays blank with no error. No test finds this fault: the UI tests
and the dev server do not bundle, and the release bundle test does not run the UI it builds.

**Start Ladle through `mael env`, not `pnpm ladle`.** The `ladle` service is `optional: true`, so
`mael env start` leaves it alone and you ask for it by name. It takes the worktree's allocated
`LADLE_APP_PORT`, which is what lets several worktrees serve their own catalogue at once — a hardcoded
port collides with the next worktree that tries.

`mael env list` shows it under stopped services, and `mael env stop ladle` ends it.

The `orchestrator` host service runs the always-there instance from the current release bundle.
It serves the built UI from the release's `web` component, at `orchestrator_url:`, so one instance
is always at the same address whatever a NATO worktree is doing. See
[host services](host-services.md).

Under maelstrom the `web` service always points at the `orchestrator` service, so start both. A
worktree whose `.env` is missing a port a service needs — `ORCHESTRATOR_PORT`, or `LADLE_APP_PORT`
on a worktree opened before the port had that name — needs `mael env reset` once to add it.

The dev server proxies `/api` to the orchestrator, WebSockets included. `ORCHESTRATOR_URL` names it
— see [environment.md](../reference/environment.md). `pnpm build` produces a page with no proxy
behind it, so the orchestrator serves it on its own origin: `mael-orchestrator serve --web-root`.
A release's orchestrator defaults to that release's `web` component.

**The change stream is the one exception: it skips the proxy.** `eventsUrl` builds its address
from the page's own protocol and hostname, plus the orchestrator's port. A proxied stream never
closes — the dev server holds the connection for its own life, so the orchestrator counts a
watcher whether or not a page is open, and its worktree poll keeps asking GitHub for a room nobody
is in. Dialling the orchestrator directly means only a real page subscribes, so closing the last
tab stops the poll.

The port reaches the bundle through `VITE_ORCHESTRATOR_PORT`, which `vite.config.ts` derives from
`ORCHESTRATOR_URL`. The port alone travels, never the host: the dev server binds every interface
so the tailnet reaches it, and an address pinned to `localhost` would leave a remote page dialling
its own machine. `GET /api/events` echoes the request's `Origin` back when it is a **UI origin**,
with `Access-Control-Allow-Credentials`, so the cross-origin read is allowed. The `EventSource`
opens `withCredentials`, so the **Sign-in** cookie goes with it.

Under `dev_https:` the page is `https://`, so the stream dials `https://` too, and the orchestrator
must speak TLS on its port. The orchestrator has two listeners on that port. `--host 127.0.0.1`
serves plain HTTP, and the dev server's proxy dials it: `ORCHESTRATOR_URL` is
`http://localhost:${ORCHESTRATOR_PORT}`, so the proxy never crosses the tailnet.
`--public-host ${DEV_HOST}` binds the dev host's addresses, and serves TLS with the `DEV_TLS_CERT`
and `DEV_TLS_KEY` of the worktree's `.env`. A page on `localhost` dials the loopback listener, and
a tailnet page dials the public one, so each stream gets the scheme of its page. The installed
orchestrator has the same two listeners: see [host services](host-services.md#the-orchestrator-url).

The dev server accepts the dev host. `vite.config.ts` puts `DEV_HOST` in `server.allowedHosts`,
and Ladle loads the same file. Ladle pins its HMR socket to `localhost`, so `.ladle/config.mjs`
sets `hmrHost` to the dev host. See
[Open an environment from another device](../guide/dev-environments.md#open-an-environment-from-another-device).

**The fake mode needs no server.** The `web-fake` service runs the same dev server with
`FAKE_MODE=1`. It answers every page with `preview.html`, which mounts the production `App` on the
fake server through `AppDeps`. `src/fake/main.tsx` is the entry. The index lists the
scenarios of `src/fake/scenarios.ts`. `/scenario/<name>` is the router's base, so
`/scenario/detail/desk/task/NORT-12` opens a scenario on a card and a refresh keeps both. Each
scenario's `screen` is the URL it exists to show. `pnpm build` reads `index.html` only, so the
fake does not ship.

**`?churn=<ms>` profiles a world change.** It changes one live agent every `<ms>` milliseconds,
in turn, and sends its `agent` change notice: the last message, its time and the token count
change, as on a busy desk. To measure, open `/scenario/mockup/desk/graph?churn=1000` with
`agent-browser open --enable react-devtools`, then record `agent-browser react renders start`
and `stop`. That report counts a memo bailout as a render, so its counts are an upper bound.

**The icons are static files in `public/`.** Vite serves them at `/` and copies them into the
build. `brand/mark.svg` is the one source. `orchestrator-ui/bin/render-icons` makes `logo.svg`, the
PNG files and `favicon.ico` from it, on the light tile, and they are committed. `logo.svg` is the
favicon, so it is the `#mark-16` cut: a browser tab shows it at 16px. It needs
`rsvg-convert` only. Run it after `mark.svg` changes; CI does not. The top bar does not read
`logo.svg`: `ui/Mark.tsx` draws the mark from `brand/mark.svg` itself.

**Ladle shows each story in both schemes.** The theme control sets the page's `color-scheme`,
light by default, and each `light-dark()` pair follows it. `auto` follows the OS.

`pnpm dev` with no `FAKE_MODE` and no server behind it shows "Loading the world…" and a
"Reconnecting…" banner until one appears.

### Perf log

The **Perf log** records each slow input on the real desk, and where its time went. It is off by
default. `ui_perf: true` in the orchestrator server's config turns it on.

**The reporter starts after the app is up.** The app never waits for the flag. When
the `GET /api/host` reply holds `perfLog: true`, `perf/usePerfReporting.ts` starts
`perf/reporter.ts`. Measures from before that reply are lost, such as the first `world.build`. The
browser buffers early slow inputs and long frames, so the reporter still gets those. In the fake
mode, the entry starts the reporter before the first render, unless the URL has `?perf=off`. It
posts nothing: its records stay in `window.__maelPerf`.

**The reporter runs until the page unloads.** A server restart with the key on starts it in each
open page. A restart with the key off does not stop it: reload the page.

**The reporter joins three feeds:**

| Feed | Source | What it gives |
| --- | --- | --- |
| Slow inputs | Event Timing, `event` entries with an `interactionId` | Duration, input delay, processing, presentation delay, target |
| Long frames | Long Animation Frame entries | The scripts of each frame: invoker, function, source, forced layout |
| Measures | `perf/marks.ts`: `timed()` and `marked()` | `world.build`, `desk.layout`, `world.notice` |

An input of 100 ms or more makes an `interaction` record. It holds the 5 longest scripts of
the long frames that overlap the input, and the measures from 1 s before the input to its end. A
frame of 200 ms or more with no slow input in it makes a `frame` record. Each record also holds the
build's entry script, the user agent, the screen's route, the view, the count of desk nodes, and the
open panel tab's kind. A target is a tag, the nearest `data-testid` and a role, never text.

**Records post in batches.** The reporter posts at most every 30 s, and on page hide with
`sendBeacon`. A failed post drops its batch. `window.__maelPerf` holds the last 200 records, also
when the post fails. The server appends each record to `ui-perf.jsonl` with a `ts`: see
"Perf log" in `orchestrator-server.md`.

To read it:

```bash
log=$MAEL_NOTEBOOK_ROOT/ui-perf.jsonl
# The 20 slowest inputs, and what they were.
jq -c 'select(.kind == "interaction") | [.duration, .event.type, .event.target.testid, .screen]' "$log" \
  | sort -rn -t, -k1.2 | head -20
# Where the time of slow inputs went: input delay, processing, presentation delay.
jq -s '[.[] | select(.kind == "interaction") | .event]
  | {n: length, inputDelay: (map(.inputDelay) | add / length),
     processing: (map(.processing) | add / length),
     presentation: (map(.presentationDelay) | add / length)}' "$log"
```

A high input delay means the main thread was busy before the input: look at the measures. A high
presentation delay means the render after the handler: look at the long-frame scripts.

## What the tests cover

Tests sit at the layers the plan agreed, never against internals: the pure modules; the API
client over a fake `fetch`; the change stream and the agent streams over a fake `EventSource`
and a fake socket; each resource and mutation hook over the fake server; the question prompt
and the button at their props seams; and the app boundary with Testing Library.

`fake/fakeServer.ts` is the orchestrator server faked at the wire: a `fetch` that answers every
route from a world, an `EventSource` factory whose sources open at once, and a `WebSocket`
factory whose sockets open with a transcript snapshot. A command changes the world the way the
server would and sends the notices. A test moves the world with `server.change`, which mutates
and sends the notice the real server would, and the transcripts with `server.append` and
`server.patch`. `fake/seedWorld.ts` is the world the app tests open on, and `fake/moves.ts` holds
the moves of it that several tests share. The transcript component
renders items from the goldens `lib/domain/tests/test_orchestrator_normalise.py` owns, so one fixture set
feeds both suites.

`fake/scenarios.test.tsx` is the coverage gate of the scenarios. It writes each closed set of the
protocol as a record, so a new member fails the typecheck until it is named. It then fails the
suite until a scenario shows the member. The same test mounts each scenario on the narrow and the
medium layout and fails on a logged error.

`styles/spacing.test.ts` reads each CSS file under `src/`. It fails on a px literal in `padding`,
`margin` or `gap`. Only a hairline (`1px`) passes. `styles/fontSize.test.ts` reads each
CSS and TSX file. It fails on a font size that is not a `--text-*` token, an `em` value or
`inherit`. `styles/fontWeight.test.ts` fails on a weight other than 400, 500, 700 or 800.
`styles/lineHeight.test.ts` reads each rule block. It fails on a fixed line height beside a type
size that grows on the phone. The gates share `test/sourceGate.ts`: `lineOffences` checks one
line at a time, and `blockOffences` checks one rule block at a time.

The jig's package has two vitest projects: `plugin` in Node and `overlay` in jsdom. `plugin.test.ts` starts a real
Vite dev server and drives `/__mael/drafts/<name>`, the HMR event and Send against a fake orchestrator.
jsdom cascades the declared values of a `<style>` rule into
`getComputedStyle` without layout. jsdom does not resolve `var()`, so a control test reads the
variable from `:root`, not the property that the wiring sets.

A view that scrolls sideways is not tested either, because jsdom lays nothing out. It is checked
in a browser on the `long-text` fake scenario at 390px wide: Tasks, Comms, Changes, the node
detail, the task editor, a document, a session and a Project dialog's Worktrees tab. A failure is an element with
`overflow-x: auto` or `scroll` whose `scrollWidth` exceeds its `clientWidth`, outside a table, a
`pre` or a diff. That check sees width only: a pill that wraps makes a view taller, so Ladle's
`UI / Controls` is where a pill is checked.

The console drawer's grip is not tested, because a drag needs layout. Neither is the strip's
height, or the log title clearing the drawer's ×. Each is checked in a browser on the
`operations-live` fake scenario.

Colours, light mode, glow, the grow animation, pan and zoom, pixel positions and markdown
fidelity are not tested.

The canvas view is tested at `canvas/useDeskView.ts`, with a frame of a fixed size: the drag
threshold, the zoom steps about the pointer, Fit, `showPoint`, and that a zoom step renders no
child of the frame. The geometry of a Follows row, a
Loose row, a branch, a thin link and a box is tested at `packLanes`. `assignColumns` and
`reduceEdges` are pure engines with tests of their own. How the world looks at a zoom is checked
in a browser on the `mockup` fake scenario.

Canvas nodes are clicked with `fireEvent.click`, not user-event — see `clickNode` in
`src/test/renderApp.tsx` for why. Everything outside the canvas uses user-event.

## Out of scope

Against the server, shaping is not implemented. The server drives agents, edits the
desk, and writes a task's status, its fields, new tasks and deletions. It does nothing else to
the Task tracker.

The desk is the exception to persistence: it lives on the server and survives a restart. The
open tabs, the filters and the expanded node do not. The distinction is deliberate rather than
incidental: view state is not kept, but unsubmitted text is — see "Holding what was typed".

Also out of scope: an embedded terminal, an elk layout, a global keyboard shortcut layer
(Esc on the card and the question's digit keys are local to their components), syntax
highlighting in markdown, and answering a plan review from the session tab (the expanded node
and the document tab answer it).
