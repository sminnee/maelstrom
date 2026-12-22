# Concepts

What maelstrom is, the problem it solves, and how its components fit together. Read this
first — the other guides assume the vocabulary it introduces.

## What maelstrom is for

Maelstrom is an orchestration layer for multi-agent development. It uses git worktrees to
isolate code, Claude Code as its agent, and an orchestrator UI to show every agent. Integrations with
Linear, Sentry and GitHub keep the workflow streamlined. Maelstrom adds two things of its
own. A Task tracker records what each agent is doing and in what order. A dev environment
manager gives each worktree isolated services and ports. It is a highly opinionated
Swiss-army knife.

## The problem

One agent working on one branch is easy. You open a terminal, start Claude Code, and watch.

Several agents at once is not. Each agent needs its own working directory, or they overwrite each
other. Each needs its own database and its own ports, or their dev servers collide. You
need to know which agent is doing what, and in what order, because some work must wait for
other work. You need somewhere to watch them all. And when an agent finishes, someone has
to review the code, open the pull request and take CI (continuous integration) to green.

Doing that by hand does not scale past about two agents. Maelstrom automates it.

## The pieces

Each component earns its place by the role it plays in the loop.

| Component | Role |
|---|---|
| [Orchestrator UI](#the-orchestrator-ui-and-server) | Shows every agent, and where you watch and answer them |
| [git worktrees](worktrees.md) | Isolate code — a branch and a working directory per unit of work |
| Claude Code | The agent that does the work |
| [Task tracker](tasks.md) | Detailed task management — what each agent is doing, in what order |
| [Wiki](#the-wiki--cross-project-patterns) | Design patterns that apply to more than one project |
| [Dev environments](dev-environments.md) | Isolated services and ports per worktree |
| [The jig](jig.md) | An overlay on each dev page, to change the page and send feedback to the agent |
| [Linear / Sentry / GitHub](integrations.md) | Streamline the workflow |

### Where agents run

A launch runs an agent in one of two places. `--daemon` starts it on the agent daemon, and the
orchestrator UI shows it. The launch prints `mael agent attach <id>`, which opens the agent in your
terminal. `--cli` runs the model CLI in your current shell, in the task's worktree.
`mael task add --run` and `mael linear plan` default to the daemon. `mael add`, `mael task run`
and `mael task next --run` default to `--cli`.

A remote host is a second machine with its own orchestrator server, named by `host_name:` in its
config. Your `~/.maelstrom/config.yaml` names it under `hosts:`. A task card's Launch button then
offers "Launch on `<host>`" for each remote host that is online. The New work dialog's Start offers
"Start on `<host>`" for a new task or a Linear plan. The remote host runs the agent and
its worktree. Your board names that worktree `<host>:<nato>`, such as `cobalt:bravo`, and the
remote host's board marks it `in use by <your server>` while the agent lives. The task stays on
your orchestrator, and the agent's `mael task` commands reach it there. You follow and answer an agent on a remote host as a local one, and your desk shows the
remote host's other agents too. Its closes, syncs and stops show in your console as local ones
do. A Shelve of a worktree you launched there writes its "Reopen" task to your Task tracker, and that
task goes on your desk. When the remote host sleeps, its agents show their last state and the host
shows "offline". See [Remote hosts](../reference/configuration.md#remote-hosts).

cmux is optional. The orchestrator's `cmux` link opens a worktree's terminal in a cmux workspace
named `<project>-<worktree>`, and closing the worktree closes it. The link shows only in a browser
that can see that cmux: one on the server's machine, or one on a remote host of the server. See
[Use cmux from another machine](../reference/configuration.md#use-cmux-from-another-machine).

### git worktrees — isolating code

A worktree is a second working directory on the same repository, holding its own branch.
Maelstrom names worktrees from the NATO (North Atlantic Treaty Organization) phonetic
alphabet — alpha, bravo, charlie — rather than after branches, because a worktree outlives
the branch it currently holds.

Names are stable and reusable. When you finish work, `mael close` resets the worktree to
main but keeps the folder, the name and the port allocation. The next `mael add` recycles
it. So `myproject-bravo` is a durable slot, and its ports never change.

`mael list` is how you see every worktree at once — see [reading `mael list`](listing.md).

The **project name is load-bearing** too: the worktree folders, task directories, port
allocations and Claude Code state all derive from it. `mael project mv` is the
only safe way to change it — see [troubleshooting](troubleshooting.md#renaming-a-project).

### Agent harnesses

Maelstrom launches the selected agent harness in the right worktree. The default daemon and the
`claude` harness use the Claude session id the task stores, a task permission mode, and the task
model. With `--cli`, Codex and OpenCode start fresh sessions and use their own configured model and
permissions.

The orchestrator also runs a `codex:*` model as a Codex app-server thread. That thread gets the
same instructions and markers as a Claude agent, and its relaunch resumes the same thread. Codex
has no plan review tool, so a Codex plan-mode session shows its plan as a reviewed document. The
approval moves the session to `auto`. In `auto`, Codex's auto-reviewer answers each approval ask,
and the transcript shows each ask it denies or lets time out.

A task's `mode` decides how a Claude session behaves:

- `plan` — the session plans and asks before acting. This is the default for a new task.
- `auto` — an unattended execute session that runs its plan without prompting.
- `normal` — an execute session that prompts on each action.

A task's `command` selects which skill runs, if any. An execute task runs no skill: the
task's content *is* the plan, and the session implements that plan directly.

The skills come in two plugins. `maelstrom` holds the skills maelstrom needs, such as `mael`,
`plan-task` and `watch-pr`. Each session maelstrom launches loads it from the code that launched
the session. `minnstack` holds optional development practices, such as `design-build-test` and
`code-review`, and you install it yourself. `mael self check-host` offers it, and
[the CLI reference](../reference/cli.md) shows how to install or remove either plugin.

### The Task tracker — what each agent is doing

The Task tracker is a database maelstrom keeps for itself. Each task is one record, and **its
status is a field on it** — `todo`, `in-progress`, `built`, `merged`, `published`,
`cancelled` or `template`. See
[Tasks](tasks.md).

A `template` task is a recipe to duplicate from, and maelstrom never launches it. No status
means "waiting": a task waits on other work through its `follows`. A task already in progress
can wait too. `mael task follow <id>` makes it a parked task, and the user resumes it when the
followed work is done.

Three ideas describe how tasks relate. **Their separability is the single most important
idea in the system** — each one can vary without the other two:

- **`parent` groups a chain that shares one branch.** Siblings under a parent run in order
  on that branch, and each links its own PRs.
- **`follows` orders execution.** A task becomes actionable only once the build of everything
  it follows has ended: `built`, `merged` or `published`.
- **Dots in an id express lineage.** `PROJ-12.3` is a child of `PROJ-12`;
  `maintenance.2026-07-02` is a scheduled run of the `maintenance` template.

They are separable on purpose. A scheduled run is named as a child of its template through
its dot-id, yet has an empty `parent`. Each firing therefore roots its own chain instead of
piling onto the template's.

Read [tasks.md](tasks.md) for the detail.

### The wiki — cross-project patterns

The wiki is a curated set of markdown pages for design patterns that apply to more than one
project. Which linting tool to use, how to publish a package, how to set up a new service.

The wiki fills a gap that the other two knowledge stores leave open. Claude's memory is
per-project: maelstrom symlinks each worktree's memory directory to a shared one at the
project level. Knowledge is therefore unified across the worktrees of one project, but not
across projects. A repo's own `docs/` is scoped to that repo. Neither can hold a pattern that
belongs to no single project.

Each page is one row in the state database, beside the tasks. `mael wiki` reads and writes the pages
through the orchestrator server. On a host with a parent server, the pages are the parent's.

A page is markdown with a one-line `description:` in its frontmatter. `mael wiki list`
prints the path and the description of every page, which is how an agent finds the right
page without reading all of them. `mael wiki read` prints a page, and `mael wiki update`
replaces one.

Page paths are free-form. The convention is `dev-patterns/<language-or-area>/<topic>`, for
example `dev-patterns/python/pypi-publication`. Maelstrom does not enforce it.

Agents are told to consult the wiki before they solve a cross-project problem, and to
correct the page they used if it turns out to be wrong. See
[cli.md](../reference/cli.md) for the commands.

### The orchestrator UI and server

`orchestrator-ui/` holds a web app that shows every agent as a node on one canvas, and captures your checkpoints in the tool: plan approval, questions,
permissions, document feedback. A worktree's Changes tab shows its changes. You can comment on
lines there and post the comments to the agents in that worktree. The file list shows the changed files, or All files of the rev. A pick of a file outside the diff pins it below the diff, and a "⋯ n lines" row pins the lines it hides. A × unpins. A click on a name in a Python or TypeScript file goes to its definition. View, on a file's head or in the file list, draws
the whole file: Final shows the new file, Whole file marks the changes in it, and Changes only
shows the changed parts. A `.feature` file draws as its scenarios, not as lines. A worktree's dev env
opens in a tab too. A shift-click on a tab shows it beside the tab you have open. Desk shows the work on your
desk plus everything running now. Desk draws as a graph, a kanban or a list; the switch at its top picks one. Each runs left to right in five zones: Queued, Next, Running, Built, Done. Built holds a pushed PR that waits on you to merge it. The graph joins each set of linked tasks into one train line, across projects. A task that follows another task sits on the same line, left of it. Each segment has the colour of the task at its left end, and a task of another project names its project. A task with no link hangs below its project's trunk, on a short stub. A thin line shows a follows link that no row shows. A node's shape says its state: a circle before the PR, a square after it, a dot while an agent works, and a ring when it waits on you. A PR number has the colour of its state: gold while CI runs, green when it is ready to merge, purple when merged, and red on a CI failure or a conflict. A worktree that can close is a chip in the "Can close" row below its project. Drag to pan the graph. Scroll or pinch to zoom it about the pointer; the tools at the top of the desk zoom it too. Click a node to open its card: the card shows the tools of the node's stage, one button first, and the rest in its menu. Hover a task node to show a (+) on each side. Click the left (+) to start a task that follows it, or the right (+) to start a task it follows. Drag from a (+) onto another task to make one task follow the other. Hover a link and click its × to remove that link. Click the task id on the card to set the Search to it: the desk then shows that task and its dotted child tasks, such as `ru0d.1`. Click the id again to clear the Search. The Filter button at the top of the desk adds a filter, as a chip beside it. Clear filters removes them all. With work of more than one project, the kanban draws a lane per project and the list a heading per project. Click a project's name at the head of its lane to show that project only, and click it again to show every project. The click also drops a branch filter. A warning mark beside a project's name says something is wrong with the whole project, such as a `main` behind `origin/main`. Hover it to read the fix. In kanban, drag a card to another column to set its status. Click "N more done" to show the rest of a lane's done rows. The Done column of a lane ends with the count of its worktrees that can close, and Close all closes them. Click the count to show each of those worktrees, why it can close, and its done tasks. Click it again to hide them. A close that would lose work is refused: that worktree shows below the count with the reason, and a click on it opens its card. A phone draws the desk as the list only. Filter and Search are icons in its top bar. The bar at the foot of a phone goes to Desk, Needs you, Tasks and More. Needs you lists each thing that waits on you, and the count on it says how many. Each screen of a task has a row of tabs, and Back goes to the view. Tasks is where you add a task to the desk, and either view takes it off. Project, branch and Search filters apply
to both views. The Project filter takes several projects: tick each one, or tick none to show every project. On a phone, the Filter button holds them, or swipe in from the right edge. Swipe a row left to Launch a task that can start, or to Dismiss ended work. Drag a side sheet right to close it. Tasks opens on live work. It also edits a task: its status, title, content and more.
Comms lists what to tell people outside the team when work lands, and links tasks to each comm.
A comm has a category and a project. A new comm takes the project its category's comms use most.
Each comm has a codename, such as `Lantern`, which the task metadata generator makes. A chip in one comm
colour shows it on each task's node, card, and kanban card. A click on the chip on a node
or card opens the comm. A new task
feeds the comms of its parent, its follows tasks, and the task whose session made it.
New task in a comm's editor writes a task linked to it. A task's editor links comms too. The Comm filter shows only the tasks
linked to one comm, on Desk and Tasks.
Projects lists each project, and adds one from a git URL, as `mael project add` does. A row opens
the project's **Project dialog**. Its **Set up** button launches a task that runs `/setup-project`.
The ▾ **Project menu** beside a project's name on the desk opens the project's **Docs tab**, its
GitHub repo, each **Project link**, and its Project dialog. The Docs tab shows the markdown docs
of `main` as a tree beside the rendered doc. A link to another doc opens in the same tab. Set
them with `docs:` and `links:` in `.maelstrom.yaml`: see
[configuration.md](../reference/configuration.md).
Tick several rows to set their status, or to add them to the desk or take them off, in one action.
On Desk, Shift-click several nodes to set their status, link or unlink a comm, or Dismiss them,
in one action.
The URL names the view, the open card, the active tab and the filters. Back and Forward move
through the app, a refresh keeps the screen, and a copied link opens it in another window.
The console shows the operations the server runs, such as a close, a sync or a merge. A strip at
the foot of the page shows what runs and what refused or failed, and a click on it opens the
console. `` Ctrl-` `` opens it too, with the log of each operation by step.
The node, worktree box, worktree table row and deck row an operation acts on show it too: a
moving hatch and its step count while it runs, and a red mark once it refuses or fails. Their
commands wait while it runs. Opening the node's or worktree's card clears the mark.
The top bar's "New" control starts new work without leaving the page: a task, a free agent in
a branch's worktree, an investigation, or, for a project with Linear, a planning task for a Linear
issue. It opens on the filters in force: a Project filter of one project sets the project, a Branch
filter sets the branch, and a Comm filter links the comm. An investigation is a free agent on the main branch
that is told not to change code. It reports what it finds, and writes only under `.drafts/`. Save and Start close the dialog at once.
The server names an empty title or branch from the prose you type, and the node draws hatched
while it does. It uses OpenAI when `OPENAI_API_KEY` is set, and a slug of the prose's first line
otherwise.
The view you pick is on the left, and the panel of tabs is on the right. The panel shows when a tab opens; the button at the end of its tab strip hides it. The top bar's reading is the usage of the week: click it to see the 5-hour window, the agents and the gates. A Week line reads the spend against the budget, such as "45% vs 30%"; click it to open the Budget chart. "N needs you" opens the next item that waits on you.
The top bar's **Chat** link opens a chat with the **Foreman**, as the first tab of the panel: one long-lived agent that manages
your work. Ask it what waits on you, or tell it to make a task, steer an agent, approve a
document or edit a comm. It uses the `mael` CLI to do these: `mael attention` lists what waits on
you, in every project. It changes no code: it makes a task for the work. It asks you
before it stops an agent, cancels or deletes a task, closes or removes a worktree, or closes a
comm. Click **Start the foreman** once; after a stop or a restart, **Resume the
foreman** goes on with the same conversation. The foreman runs in `~/.maelstrom/foreman`, and
the canvas draws no node for it.
With `openai.api_key` set, each session view has a **Voice** toggle beside Send: the foreman's
chat, a session in the panel, and a session on a phone. With voice on, tap **Talk**, speak, and
tap **Stop and send**. The words go to the agent as your message. Each reply that finishes after
that is read aloud: its high prose only, less code, tables and link URLs, and only its first
4,000 characters. A tap on the mic stops a reply. Voice is on in one view at a time,
and off after a reload.
A browser signs in to the UI with a **Passkey**. A new passkey has no access until you run
`mael auth verify <code>` on the host.
`uv run mael-orchestrator serve` runs the orchestrator server behind the UI, which builds that world
from the Task tracker, `list-all` and the agent host. See
[the orchestrator UI](../dev/orchestrator-ui.md) for how the app is built and how to run it, and
[the orchestrator server](../dev/orchestrator-server.md) for the server and its wire protocol.

The `mael task` commands `show`, `read`, `list` and `status` also call this server. The
`orchestrator` host service runs it, at the URL that `dev_host:` and `dev_https:` give. See
[`orchestrator_url:`](../reference/configuration.md#a-dev-environments-own-config). See [host services](../dev/host-services.md).

### Dev environments — isolated services

Each NATO worktree gets a `PORT_BASE` in the range 300-999. Service ports are
`PORT_BASE * 10 + index`, so bravo's frontend and charlie's frontend never collide. Declare
services in `.maelstrom.yaml` and maelstrom starts them, tracks their PIDs, collects their
logs, and stops them again. Containers are supported through Docker or Apple `container`.

A project can also pin a base for `_main` and run one always-there instance there — see
[the fixed environment](worktrees.md#the-fixed-environment).

An environment also stops when its worktree loses its last live card on the desk: see
[When an environment stops](dev-environments.md#when-an-environment-stops).

Some services should not be duplicated — a database is the usual case. Mark them
`shared: true` and the project starts one copy that every worktree subscribes to.

### Linear, Sentry, GitHub — streamlining

These are not peers of the components above. They remove manual steps:

- **Linear** is the product-level mirror. Read briefs, mirror status. The plan of record
  lives in the Task tracker, not in a Linear description.
- **GitHub** is where pull requests land and CI runs.
- **Sentry** turns production errors into work.

## How a piece of work flows

```
Linear issue
   │  mael linear plan PROJ-123
   ▼
Planning session (normal mode, on the agent daemon)
   │  sculpts draft task files with you
   ▼
mael task promote <draft>…  →  mael task status done  →  mael task next --run
   │
   ▼
Task session (plan mode, own worktree, own ports)
   │  plan → implement → commit + tests → /code-review → gates → /present
   ▼
mael gh create-pr --squash            →   mael task status done   →   /watch-pr
   │
   ▼
One pull request per parent
```

Several of these run at once, in different worktrees. That is the
point. [multi-agent-workflow.md](multi-agent-workflow.md) walks the loop with several
agents in flight.

## Ideas worth internalising

- **One branch per parent.** `parent` groups; `follows` orders; dot-ids express lineage.
- **Leave `branch:` unset on drafts.** Tasks inherit their parent's branch, so every
  task in a chain accumulates into one pull request.
- **Drafts become tasks.** A draft is inert until it is promoted into the chain.
- **An agent runs on the daemon or in your shell.** `--daemon` puts it in the orchestrator UI;
  `--cli` runs it in your shell.
- **Close preserves, remove deletes.** `mael close --force` discards nothing.
  `mael close --trash` sets unmerged work aside as `trash/<branch>`.
  `mael close --discard` removes dirty files but keeps branch commits and ignored files.
- **Vertical slices.** Never layer-shaped tasks.
- **The pull request is the completion signal.** Close the task as soon as it is pushed.

## Next

- [Getting started](getting-started.md) — from nothing to a running agent session.
- [The multi-agent workflow](multi-agent-workflow.md) — the core loop.
