# The multi-agent workflow

This is the core loop: **plan → chain → parallel sessions → pull request**. Read
[concepts.md](concepts.md) first if you have not.

## The shape of it

You do not type commands into an agent's terminal. You create tasks and launch them.
Maelstrom gives each one a worktree, ports and a session. Several run at once.
You supervise; you do not drive.

## 1. Plan

Start from a Linear issue:

```bash
mael linear plan PROJ-123
```

This creates a planning task holding the issue brief, then launches a planning session on
the agent daemon. Without a Linear issue, do the same thing directly:

```bash
mael task add "Fix flaky port test" --run
```

New tasks default to plan mode, so a bare `--run` opens a planning session.

Inside that session, the agent researches the codebase, discusses the approach with you,
and sculpts **draft task files** — one file per future task, each shown as a document in the
orchestrator UI.
A draft is inert: it becomes a real task only when it is promoted into the Task tracker.

### Drafts become tasks

Each draft is a task file with its recipe in the frontmatter and a short brief in the body
(abridged — `mael task draft` emits every frontmatter key). A plan is 1–5 such tasks. Each one
opens in plan mode, and its session writes the detailed plan:

```markdown
---
title: "PROJ-123: add the upload endpoint"
mode: plan
pre-action: linear.in-progress
---

## Content

- Goal: a user can upload an avatar.
- In scope: the endpoint and its storage.
- Out of scope: cropping (task 2).
- Read: docs/adr/0012-avatar-storage.md.
```

Two rules do most of the work here:

- **Set the mode on every draft.** `mode: plan` on each task, `mode: normal` on a
  `plan-next-step` tail.
- **Leave `branch:` unset on every draft.** Tasks inherit their parent's branch. That default
  keeps every task on one branch, accumulating into a **single pull request** that merges
  as a whole. Setting `branch:` opts a task out into its own worktree and PR — right for
  genuinely unrelated work, wrong for splitting one chain.

### Approval promotes the drafts

When you approve the plan, the session promotes every draft in one call, closes its own
planning task, and launches the head:

```bash
mael task promote .drafts/1.md .drafts/2.md        # create the tasks; prints their ids
mael task status done                               # close the planning task
mael task next --run --parent "$MAEL_TASK_PARENT"   # head now actionable — launches it
```

Then the session writes `<end-session>`, and the orchestrator terminates it.

A task session that has pushed its PR writes `<end-session on="pr.merged">` instead. The
orchestrator terminates it when the PR merges, with no last turn. A message from you clears that
request, so a session you resume or talk to stays open after the merge.

Promotion consumes each draft file and wires the chain at the moment ids exist. With no follow
flag, the set [splices](planning.md#expanding-a-chain-mid-way) in after the planning task, so
the head follows it. Closing the planning task is what makes
the head actionable. `--parent` scopes the launch to this chain, and `next --run` prints the
id it launches.

The head runs in its own session, so the planning session has no work left. It ends itself. The
worktree stays in place — the head usually reuses it, because it inherits the same branch.

## 2. Chain

The promoted head runs in a **separate** session. It opens in plan mode, writes the detailed
plan, and builds it once you approve.

Advance the chain with:

```bash
mael task next --run
```

The next task is actionable as soon as the task before it is `built`: it does not wait for the
merge. It adds its commits to the same branch. When the PR merges, the orchestrator server moves
each `built` task of it to `merged`. It also runs a **Merged sync** of each open worktree on
the branch, so the branch moves onto `origin/main` without the merged commits. See
[Worktrees](worktrees.md#after-a-merge).

A task whose plan finds more than one task's work drafts the rest as tasks and promotes
them. They splice in after it, so the chain grows in the middle. A `plan-next-step` tail, when
the plan has one, drafts the next tasks once the earlier ones are done.

### Slice vertically

Each task should be a **vertical slice**: an end-to-end cut through every layer it touches,
shipping its own tests and delivering behaviour a user can see.
[Planning](planning.md#slice-vertically) explains why a slice can be large.

Layer-shaped tasks — "the back-end API", "then the front end", "then the e2e tests" — are an
antipattern. A plan whose tasks are named after layers has been sliced the wrong way. Re-cut
it. Tests ship with the slice they cover; there are no test-only tasks.

A shape has at most five tasks. See [The shape of a plan](planning.md#the-shape-of-a-plan).

### Build, then test what matters

The execute session follows the `design-build-test` skill. It breaks the work into modules,
builds the code, then selects tests from the plan's contract changes and the risks the build
shows. A test goes where the implementation is risky or the behaviour is critical to a user, at
the one layer that owns the contract. Some work gets an
ephemeral check instead: a browser screenshot of a layout, or a run of a dev-tooling script. The
PR records each such check.

Writing tests after the build lets the session see where the real risk is. Test-first gives
every small step its own test, so the suite grows with duplicates. A bug fix is the exception:
its regression test is written first, and seen to fail, so it proves it catches the bug.

A plan has two parts. Its executive summary is for you: what changes, diagrams, change tables,
key decisions and risks. Its detailed plan is for the build session. The detailed plan's
**Contract changes** section lists each contract rule that the work adds, changes, or
withdraws. A subsystem's feature files, at the `Specs:` path of its `docs/README.md` entry, are
the durable record of its rules: the plan cites their rule ids, and the build edits the feature file before the test.
The **Tests** section below it names the primary seam of each command or query, and the
existing tests to change or delete. The two sections are the plan of the tests: a plan has no
separate test plan. Each rule is tested at its primary seam, the one interface in the code
where its contract holds in full. The feature file names the seam, or the plan's Tests section
does. Approving the plan agrees both. The session
picks the test cases after the build. An execute session runs unattended, so it cannot ask you
mid-build. Agreeing the rules and the seams at plan time lets it write tests without stopping,
while you can still change the decision.

If you are working outside a plan, agree the owning layer with the agent when it is not obvious.

## 3. Run several agents at once

Nothing above is limited to one piece of work. Plan three Linear issues and you get three
chains, each with its own parent, branch, worktree and ports:

```bash
mael linear plan PROJ-123     # → the next free slot, e.g. charlie
mael linear plan PROJ-124     # → e.g. delta
mael linear plan PROJ-125     # → e.g. echo
```

Each takes the next free worktree slot and the next free port base. The names and numbers
depend on what is already in use, not on the issue id.

Their **environments** cannot collide: different worktrees, different branches, different ports.
Their **code** still can. Chains that touch the same files conflict on rebase, and the last one
to merge does the work of reconciling.

Watch them:

```bash
mael list             # what every worktree is doing — see listing.md
mael session list     # live Claude sessions
mael task list        # what is actionable now
```

`mael list` reads live `claude` processes, so its session column is accurate even when a
session died unexpectedly. When a task and its session disagree:

```bash
mael task reconcile         # show the mismatches
mael task reconcile --fix   # apply the corrections
```

To manage work by chat, open **Chat** in the orchestrator UI's top bar. Ask the foreman
"what waits on me?" or "make a task in maelstrom to …". It runs the same `mael` commands, and
it turns code work into tasks rather than doing it. See
[the foreman](concepts.md#the-orchestrator-ui-and-server).

### Notifications on your phone

When an agent asks a question or a plan waits for review, maelstrom can notify your phone. A tap
opens the task, the session or the document. To turn it on with an iPhone on the tailnet (iOS
16.4 or later), the app must be served over HTTPS: see
[Serve over HTTPS](dev-environments.md#serve-over-https).

1. Open the app's `https://` URL in Safari.
2. Tap Share, then Add to Home Screen.
3. Open maelstrom from the Home Screen.
4. Open the About box (the mark in the top bar), then tap Enable notifications, then Allow.
5. Tap Send a test.

The About box also picks the kinds that notify. Each device has its own choice. A desktop
browser turns them on the same way, with no Home Screen step.

Maelstrom notifies only the device you are at:

- While you use the app, and it is in front, no notification goes out. The app shows a toast
  under the "N need you" tag instead. Click the toast to open the item.
- When you used maelstrom in a desktop browser with notifications on in the last 10 minutes, only
  that desktop gets it.
- Else every device gets it, your phone too.

Only input in maelstrom counts. When you work in another app for 10 minutes, your phone gets the
notifications.

In Chrome or Edge on a desktop, the About box also offers "Count this computer as away when its
screen locks". Turn it on, and allow the browser's ask: a locked screen then sends notifications
to your phone at once, not after 10 minutes.

### How many at once?

The limit is your attention, not the machine. Each agent needs review when it finishes.
Three or four in flight is comfortable; ten means the pull requests queue up behind you.

## 4. Finish

When an execute session's implementation is written, it runs the finishing sequence **without
asking**. The gates are the project's automated checks — tests, lint and type check, as
CLAUDE.md defines them:

1. Commit the implementation, then run the tests and checks that the change touches.
2. Write `.drafts/pr.md` — the decisions and their rationale, which review reads first.
3. Run `/code-review` — it squashes the branch onto the current `main`, uncommits it and reviews
   the working tree, applying findings as plain edits and committing them.
4. Run the gates on the clean tree. Review changes the tree, so the gates run after it, one
   time. A gate job runs in the background. The session ends its turn, and the orchestrator
   tells it when the job passes or fails.
5. Run `/present` — re-cut the reviewed tree into story commits, one per design decision, so the
   reviewer reads the change as a story rather than as the order the work happened in. The tree
   does not change, so the gate pass stays valid for the push and for CI.
6. Push: `mael gh create-pr --squash`. The `--squash` autosquashes any fixups into
   their targets while rebasing onto `origin/main`, so the PR lands with clean history.
   The project's [pre-push check](pull-requests.md#the-pre-push-check) runs after that rebase.
7. Move the task to built: `mael task status built`. Maelstrom moves it to `merged` when the
   PR merges, and to `published` when the merge reaches `live`.
8. Run `/watch-pr` to take CI (continuous integration) to green.

`/code-review` reviews one branch. To apply the same rules to code that already exists, run
`/review-codebase [path]`. It sweeps the code section by section, ranks the hotspots in one
report, and makes a task for each row you choose. See
[Reviewing existing code](planning.md#reviewing-existing-code).

When the work has a result you can see, the session also writes a **verification** at
`.drafts/verification.md`. It says what the session checked, with screenshots and Playwright
video in the body. Open it from the Documents row on the task's expanded node.

Maelstrom stores each document and each plan a task session shows as a **Task document**, with
every version and its verdict. You can read them after the agent stops, after the worktree
closes, and after the orchestrator server restarts. The node also lists the documents the task
links, each named with the heading it links. Archived documents do not show on the node.
To store a file with no review, run `mael doc add PATH`. See [the CLI reference](../reference/cli.md).

The document tab shows the latest version and follows each new one. Pick an earlier version in
the header to read it; an earlier version has no review dock. A linked entry on the node opens
the document at the heading it links. Under the document, "Referenced by" lists the tasks that
link it, grouped by heading. Unlink a task there, or link another to the whole document or to one
heading. Archive and Unarchive are in the header.

The session writes a `<milestone>` marker as it passes each stage — `built`, `reviewed`
and `presented`. Maelstrom writes `planned` itself when you approve a plan, and closes the
ledger with a `<final>` row for what the agent spent after its last stage. It snapshots the
agent's spend at each one, so `mael agent cost` answers which stage the tokens went to, for a
stopped agent as well as a live one. The orchestrator UI shows the same reading: a bar in the session transcript where each stage
closed, and the latest stage on the agent's expanded card.

At the break points, the session writes a `<compact-session>` marker with a threshold:

| Break point | Threshold |
| --- | --- |
| A build phase closed | 200k |
| `.drafts/pr.md` written, before review | 100k |
| A gate job runs in the background | 150k |
| Review finished | 150k |
| PR pushed | 100k |

When the session holds that many tokens or more, Maelstrom compacts it, so the build's context
does not ride into review and the CI watch.
Maelstrom holds what it tells the agent (gate, PR, jig and document results) until the compact
ends, and then delivers them in order.

To bring a stopped agent back, type in its composer and send. The message is its first turn.

An agent that stays idle for 2 hours stops by itself, to free memory. Its composer resumes it the
same way. An agent does not stop while something waits on you in its task, a Gate job runs in its
worktree, its task has a PR that is not merged, or it waits on a merge. The Foreman never stops
this way. The limit is `agent_idle_stop_hours` in [the configuration](../reference/configuration.md).

When the agent is idle or stopped and holds 100k tokens or more, the composer shows a **Compact
first** toggle. The toggle
is on once the agent's cache has gone cold, 58 minutes after its last request: a message then
rebuilds the whole cache, and a compaction is cheaper. With it on, the agent compacts first, and
your message follows. You can turn it off before you send.

To compact a stopped agent with no message, open the menu on its Resume button and choose
**Resume and compact**. The agent compacts first, and then gets "Continue."

To start the task again on a clean context, choose **New session** in the same menu. The new
session gets the task prompt and the ids of the earlier sessions, and a done task reopens. The
task card lists each agent of the task, oldest first, each with its own Session link.

### Why the task moves to built at step 7, not step 8

**The pull request is the completion signal.** Once it is raised, the work cannot be
forgotten — an open PR is visible and gets chased. The task is the fragile half: a task
left in `in-progress/` is invisible and **blocks the rest of its chain**. So move it to
`built` as soon as the PR is pushed, while you reliably can, rather than after a CI watch that might
drag on, time out, or lose its session.

See [pull-requests.md](pull-requests.md) for the detail.

### Reading the change

You read the pull request's change in the worktree's Changes tab. In a Python, `.ts` or `.tsx`
file, a name has a link cursor. Click it to go to its definition. The tab scrolls to the definition when it shows
it. Otherwise it pins the lines around the definition, or the file that holds it, below the card
you clicked in. A definition outside the change you read, such as a built-in, only gets a notice.

Names need a language server: `pyright-langserver` for Python, and `typescript-language-server`
for TypeScript. `mael self check-host` offers to install each one. A project-local binary wins:
`.venv/bin` or `node_modules/.bin`, in the worktree. The TypeScript server uses the nearest
`node_modules/typescript` above the file, when there is one. Without a server, names in its
files are plain text.

## 5. Close the worktree

```bash
mael close              # after the PR merges
mael close --wait       # wait for the merge, then close
```

Close syncs, checks the worktree is clean, and resets to main. It keeps the folder, the
name and the ports, so the next `mael add` recycles the slot. See
[worktrees.md](worktrees.md).

The services usually stop before that: when the worktree's last live card is done, cancelled or
taken off the desk. See
[When an environment stops](dev-environments.md#when-an-environment-stops).

## A full day

```bash
# Morning: plan three issues. Three planning sessions start on the agent daemon.
mael linear plan PROJ-123
mael linear plan PROJ-124
mael linear plan PROJ-125

# Approve each plan. Each planning session closes itself and launches its head
# execute task into a new session.

# Check on them.
mael list
mael task list

# PROJ-123 was multi-session; its first iteration is done and its PR is open.
# Advance the chain.
mael task next --run --parent linear.PROJ-123

# Something unrelated came up. It does not need planning.
mael task add "Bump the pinned pyright" --mode auto --run

# End of the day: PROJ-124 merged.
mael close myproject.delta
```

## Next

- [Tasks](tasks.md) — parent, follows, chains, load-many.
- [Planning](planning.md) — the plan-task and plan-next-step skills.
- [Pull requests](pull-requests.md) — the finishing sequence in full.
- [Troubleshooting](troubleshooting.md) — when a session or task goes wrong.
