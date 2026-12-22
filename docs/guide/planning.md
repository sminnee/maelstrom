# Planning

How a brief becomes a chain of tasks that agents execute.

## The shape

```
Linear issue (or a bare idea)
   │  mael linear plan PROJ-123
   ▼
Planning session — normal mode, on the agent daemon
   │  research → discuss → sculpt draft task files
   ▼
mael task promote <drafts>  →  mael task status done  →  mael task next --run
   ▼
Task session(s) — plan mode, then build, own worktree
```

The planning session writes **draft task files**: one file per future task, in the task-file
format, in the worktree's `.drafts/` directory. A draft is not in the Task tracker. It is inert until
`mael task promote` loads it, so approval is structural — nothing you draft can run until you
promote it.

The planning skills show the drafts in the orchestrator UI as soon as they write them, so you
read the plan formatted. The agent does this by writing a marker in its message. Each draft opens
as its own document, and the task's card lists the set under one title. A later edit is the next
version of the same document.

Those documents are also where you approve the plan — see [Approving in the orchestrator
UI](#approving-in-the-orchestrator-ui).

## Starting a plan

From a Linear issue:

```bash
mael linear plan PROJ-123           # creates the task and launches it
mael linear plan PROJ-123 --no-run  # create only
```

`mael linear plan` is a thin wrapper over `mael task add`. It fetches the issue brief, makes
a `plan-task` task holding the brief as content, parents it under `linear.PROJ-123`, and
launches the session. The planning defaults — `plan-task`, normal mode, the `opus` model, the
`linear.<ID>` parent, `linear.planned` post-action — are all overridable with the matching
flag.

The New work dialog's Linear kind does the same. Its Planning radios set the command and the
mode. They start at High: `plan-task` under `normal`. A project's **Task skills** add more radios
after None — see `task_skills:` in `docs/reference/configuration.md`.

Without a Linear issue, the same thing directly:

```bash
mael task add "Rework the port allocator" --run
```

New tasks default to plan mode, so a bare `--run` opens a planning session. Its chain
parents under the planning task's own id.

## Inside the planning session

The `plan-task` skill runs there. It:

1. Researches the codebase with Explore sub-agents.
2. Splits the work into 1–5 plan-mode tasks.
3. Writes a design doc when the tasks share design context.
4. Creates the draft task files early and shows each as a document.
5. Sculpts the drafts with you interactively.
6. Promotes the drafts once you approve them.

The brief is already in the session's opening prompt. You do not paste it.

The planning session **does not implement** — a separate session owns the work. The skill
forbids source edits; the session's output is the drafts and any design doc.

## The shape of a plan

Shaping produces 1–5 **plan-mode tasks**. Each task names one piece of the problem in a few bullets.
The detailed plan is made later, in that task's own plan mode, by the session that builds it.
Most work is clear enough to name up front, but the detail is best decided next to the code.

- **A task holds about 2,000–3,000 lines of new code.** When all the work fits one task, the plan
  is one task, however small.
- **5 is the cap.** When the work is large, make each task broader. A task's plan mode can add
  more tasks later — see [Expanding a chain mid-way](#expanding-a-chain-mid-way).
- **Shared design goes in one place.** When the tasks share design context, the planner writes
  the decision into the ADR (architecture decision record) of its topic in `docs/adr/`, or adds
  an ADR when no topic covers it. It can use a design doc instead. The planner can also
  make writing it the first bullet of the first task. Later tasks link it.
- **A `plan-next-step` tail is the exception.** Add one only when it is genuinely unclear what
  remains after the named tasks.

### Answering a plan review

A plan that changes code compares two designs. Its "Smallest diff vs simplest end state" section
states the least change, the design as if the requirement had been known from the start, and the
one it takes. Before the plan reaches you, a fresh subagent reviews that design, and the plan's
"Other decisions" says what the review changed.

A task's plan mode ends with a plan review: the agent waits on `ExitPlanMode` until you answer.
The plan's tab and the expanded node show the review. With an empty field, the review offers
**Approve**. Type in the field, and it offers two acts instead:

- **Change** sends the text as a request for changes. The agent edits the plan and submits it
  again.
- **Ask** sends the text as a question. The agent answers in chat, stays in plan mode, and does
  not submit the plan again until you tell it to. The panel opens the agent's session tab, so you
  can read the answer and reply there.

## Drafting tasks

`mael task draft` writes a draft file. It takes the same recipe flags as `mael task add`:

```bash
mael task draft .drafts/1.md "PROJ-123: add avatar upload" \
    --mode plan --pre-action linear.in-progress
```

The file is a normal task file with the identity fields (`id`, `project`, `created`,
`follows`) empty. Edit it directly. The `## Content` section is the prompt the task's session
receives. For a plan-mode task it is brief bullets:

- the goal;
- what is in scope;
- what is out of scope, and which later task holds it;
- pointers to files and to the design doc.

It holds no implementation steps or contract changes. The task's plan mode writes those.

`draft` refuses to overwrite an existing file unless you pass `--force`, so a sculpted draft
survives a re-run. A hand-written file in the same format works too; the command is just the
path that guarantees a valid one.

Draft files sit in `.drafts/` while you plan. `mael` creates the directory and gitignores it, so
a draft never reaches a commit. Promotion consumes each file; delete any draft you abandon.

A planning session edits a draft many times. `mael` adds `Write(.drafts/**)` and
`Edit(.drafts/**)` to `.claude/settings.json`, so those edits raise no permission prompt. It
adds the rules and changes nothing else in the file. A new project carries them from its first
commit; an existing worktree gets them the next time it opens. A rule reaches the next session,
not one already running.

## Promoting drafts

`mael task promote` creates one task per draft, in the order given, and deletes the files. It
prints the new ids, one per line:

```bash
mael task promote .drafts/1.md .drafts/2.md .drafts/3.md
```

Each task follows the one before it. With no follow flag, the set **splices** in after the
current task (`$MAEL_TASK_ID`) — see [Expanding a chain mid-way](#expanding-a-chain-mid-way).
Outside a task session, the first task follows nothing.

`--follow` and `--follow-end` wire the first task instead, and move no other task. Any recipe
flag overrides every file's value, the same way `add --from` flags override the copied recipe.
The set is one Task tracker write. On an error — missing file, bad frontmatter, no title — every
file is left untouched and no task is created.

### Approving in the orchestrator UI

A session promotes because you told it to in the chat. The drafts' tab can do it instead. Its
button reads **Approve and create 3 tasks**, one per draft. Pressing it on any draft promotes
every draft the tag named, in the order it named them. The set splices
in after the planning task, as `mael task promote` does.

The whole set is one Task tracker write. A draft that will not parse creates nothing, deletes
nothing, and leaves the drafts awaiting review with a message naming the file to fix. On success
the tab lists the ids it created and every draft moves to approved.

The tasks are created, not started. Approving a plan and starting work are two decisions, so
launch the head yourself from its node card or the task list.

To send the plan back instead, type a summary in the field. The button turns into **Ask for changes**,
and the summary reaches the agent as a message. It revises the drafts and tags them again, and
each draft comes back as version 2. A draft the agent leaves out drops off the card.

To answer another time, press **Answer later**. The bar folds to one row with **Review**, which
opens it again. The agent still waits, and is not told.

When Approve or Ask for changes fails, the bar adds **Dismiss**. It ends the review with no verdict: the
notice clears, each draft still awaiting review moves to `stale`, and the agent is not told. Use
it when a verdict cannot succeed, for example when the drafts are gone.

## The rules that make it work

### Leave `branch:` unset

Tasks inherit their parent's branch. That default keeps every task in the chain on **one
branch**, so `create-pr` appends to the pull request already open on it instead of opening
another. The chain then merges **as a whole, once every task is complete**.

Setting `branch:` opts a task out into its own branch, worktree and PR. That is for
genuinely unrelated work — not for splitting one chain, which forks a second worktree and PR
mid-chain and gives up the accumulating PR.

### Set the mode on every draft

- `--mode plan` on each task. The session opens in plan mode and writes the detailed plan for
  you to approve.
- `--mode normal` on a `plan-next-step` tail draft.

### Close the planning task before `task next --run`

```bash
mael linear set-status PROJ-123 planned   # mirror to Linear
mael task promote .drafts/1.md .drafts/2.md
mael task status done                     # close this planning task
mael task next --run --parent "$MAEL_TASK_PARENT"   # head now actionable — launches it
```

The head follows the planning task itself. While the planning task is `in-progress`, the head
is blocked. Closing the planning task satisfies that dependency, and `mael task next --run`
then launches the head. `--parent` scopes the launch to this chain, so an unrelated actionable
task cannot be picked instead. `next --run` prints the id it launches; when nothing in the
chain is actionable it exits non-zero with "No actionable task."

Then the session writes `<end-session>`. The head runs in its own session, so ending the planning
session does not touch it, and an ended session is resumable.

Drafts omit `parent:`; it defaults to `$MAEL_TASK_PARENT` at promote time.

### Set the model on the tail, and the execute model on tasks

Pin a tail draft to the model the planning session is running, so every planner in the chain
stays on one model. Leave `--model` unset on task drafts: an unset model launches on `opus`.
Set `--execute-model` on a task draft to plan on `opus` and build on the model named there.

### Lifecycle actions mirror to Linear

- `--pre-action linear.in-progress` on task drafts — fires when the task launches.
- **Do not set `post-action: linear.done` on tasks.** The finishing sequence closes the task at
  PR push, before the CI (continuous integration) watch. A post-action would therefore flip
  Linear to Unreleased while CI is still running, overwriting the "In Review" that `create-pr`
  just set. Move the issue on deliberately with `mael linear set-status <ID> done` once the work
  has landed.

## Slice vertically

Each task must be a **vertical slice**: an end-to-end cut through every layer it touches,
shipping its own tests and delivering behaviour a user can see.

A slice can be a substantial piece of work. Do not split work only to make the PR small.
`/present` re-cuts the build commits into one story commit per design decision, so a reviewer
can read a large PR.

Layer-shaped tasks — "the back-end API", "then the front end", "then the e2e tests" — are an
**antipattern**. A plan whose tasks are named after layers has been sliced the wrong way.
Re-cut it.

Each task should:

- Ship its tests with the slice they cover. No test-only tasks.
- Fit the task size in [The shape of a plan](#the-shape-of-a-plan).
- Be independently testable and pass CI when merged.
- Not break existing behaviour.
- Land on the shared branch.
- Be ordered by dependency.

The one narrow exception: an enabling refactor that is *genuinely* mechanical and cannot be
folded into the slice that needs it. That does not license splitting feature work by layer.

## Continuing a chain

```bash
mael task next --run
```

Each task in the chain opens in plan mode. Its session reads the bullets and the design doc,
writes the detailed plan, and builds it once you approve.

A plan-mode task with no command opens with `/planning`. That skill writes the plan in two parts.
The executive summary is for you: what changes, diagrams, change tables, key decisions and
risks. The detailed plan is for the build session. The plan stands alone: it copies what it
needs from the task and explains project terms, because the build session sees only the plan.

When this reaches a `plan-next-step` tail, the `plan-next-step` skill runs. It:

1. Reconciles what the tail says remains against what the repository shows.
2. Drafts 1–3 plan-mode tasks for the remaining work.
3. Adds another tail only when it is still unclear what remains.
4. Sculpts the drafts with you, then promotes them on approval.

Then the same close-and-advance pair: `mael task status done`, `mael task next --run`.

## Expanding a chain mid-way

A task's plan mode can find more work than one task holds. The plan then keeps its own part
and names the extra tasks in a first build step. Approving the plan approves those tasks too. The
build session creates them before it builds its own part, so the Task tracker keeps them if the
session stops early. It drafts them as plan-mode tasks and promotes them with no follow flag. The
new tasks **splice** in after the task, ahead of the tasks that already followed it:

```
before:  A → P → C
after:   A → P → N1 → N2 → C
```

`C` now waits for `N2`, so the chain keeps its order and no task forks off its end.

## Planning across projects

Work can touch more than one project. A session plans only its own project's part. For each
other project, it creates one plan-mode **cross-project task** there and launches it. The agent
in that project reads the code and writes the detailed plan. That agent has the project's
context, worktree, gates, and test layers. The session that found the work has none of them.

The content of a cross-project task is brief bullets: the goal, the scope, the contract between
the projects, and pointers to this project's task as a qualified id (`<project>/<id>`), its PR,
or its ADR. Approving the task set, or approving the plan, also approves the cross-project tasks.
There is no second approval. A plan creates them in its first build step, with this project's
extra tasks.

```bash
mael task add -p <project> "<title>" \
  --mode plan --content-file - --run <<'EOF'
- Goal: ...
EOF
```

The new task has no parent, so it roots its own chain in the other project. `mael task add`
takes `$MAEL_TASK_PARENT` as the default parent only when `-p` names the session's own project.

Do not draft or promote across projects. When this project needs the other's change first, such
as an API, a schema, or a release, the task here follows the other project's task:
`mael task follow <project>/<id>`. The content of both tasks says so too.

## Setting up a project

`/setup-project` is a second way into a chain. It does not start from a brief. It reads a
project that already exists, usually one you have just added. It does two things, in order.

First it makes the dev env work. It writes the `services:` block in `.maelstrom.yaml`, runs
`mael env reset` and `mael env start` for each service, and commits the config when every
service answers. It pushes that commit as a pull request before the audit starts. This phase
edits files, so the task starts in normal mode.

Then it enters plan mode and audits the project. It turns the gaps it finds into a batch of
tasks, written as a [`load-many`](tasks.md) plan file — the bulk form suited to many similar
blocks.

The **Set up** button in a project's **Project dialog**, in the orchestrator UI's **Projects** tab,
creates and launches this task. From the shell:

```bash
mael task add "Set up forecastel" --command setup-project --mode normal --run
```

The audit covers gates, CI, tests, dead code, security and dependencies, docs, and agent
config. It looks hardest for **gates that report success but cannot fail**. A CI step named
"Lint" that runs the write variant of a formatter. A deploy that never checks whether the
build passed. A dead-code config no job invokes. An absent gate is visible. A broken one is
not.

Two things it deliberately does not do:

- **The audit never edits the project.** The dev env config is the one edit the skill makes.
  Every agreed fix becomes a task. The chain it emits does the work.
- **It checks that code conventions are *documented*, not whether the code follows them.**
  Reviewing code against a standard is [`/code-review`](pull-requests.md)'s job.

### The table checkpoint

The audit stops in the middle and shows you a table — one row per check, with its state, a
recommendation, and an S/M/L effort:

| Check | State | Recommendation | Effort |
|---|---|---|---|
| Lint gate | ✗ runs `npm run format` (writes, always exits 0) | switch to `format:check` | S |
| Dead code | ✗ none configured | add knip + CI gate | M |
| Deploys declarative | n/a — the project does not deploy | none | — |

**The plan file is written after you confirm this table, from the confirmed rows only.** A row
you decline is dropped. Nothing that was not in the table reaches the plan.

The `n/a` rows are there on purpose. Showing that a check was considered and declined is what
makes the table reviewable, and it surfaces a wrong threshold before it becomes a task. If the
audit declines a check you wanted, or recommends one that makes no sense for the project, say
so — that is a checklist bug worth fixing.

There are two review points, not one: the table checkpoint agrees the scope, and ExitPlanMode
then approves the chain that implements it.

The confirmed rows become one execute block per theme, chained with `follow`, with `branch:`
unset — so the whole audit lands as one pull request.

## The tidy list

Architectural debt is not a backlog of tasks. Each project keeps one **tidy list**,
`docs/tidy.md`, with one section for each subsystem. Each **tidy entry** is one line: the
location, the rule it breaks, the simpler shape, and the date it was last seen. A target that
many components must reach is an ADR with a `## Rollout` checklist instead.

The list changes in three ways:

- **A change tidies its own path.** Planning reads the tidy entries of the subsystems that the
  work touches, and takes them into the plan. The build fixes each one and deletes it.
- **`/code-review` adds entries.** A refactor that a review defers goes to the list, not to the
  PR body.
- **`/tidy` works through the rest.** Run it from time to time.

`/tidy` is a third way into a chain. It writes the list and its state files, so launch it with
`--mode normal`: plan mode would block those writes.

```bash
mael task add "Tidy: maelstrom" --command tidy --mode normal --run
```

`/tidy` re-checks each entry and each open rollout item against the code with read-only
subagents. It deletes a fixed entry, rewrites a changed one, and refreshes the date of an open
one. Then it proposes one to three units of work, each a cluster of entries that one task fixes,
with the reason it pays now. You choose the units. The skill drafts one task for each, as a
planning session does, and promotes them when you approve. It ships its edits to the list through
the normal PR flow.

`/tidy sweep [path]` first reviews the code itself. A script, `inventory.py`, splits the code
into sections of at most 5k code lines, one or more for each package, highest churn × size first.
Before the sweep starts, a check confirms that every code file is in a section. The skill then
reviews three sections at a time with read-only subagents, and each returns five hotspots at
most. It merges a smell found in several sections into one entry, and writes the entries to the
tidy list. All state is in `.drafts/tidy/`. After each batch the session can compact, and a new
session continues at the next unticked section.

## Testing a running app for security

`/security-test` is a fourth way into a chain. It is a dynamic application security test
(DAST): it scans the running app with OWASP ZAP, the Zed Attack Proxy, in Docker. The
`/setup-project` audit reads the project. This skill attacks the app.

```bash
mael task add "Security test: forecastel" --mode normal --run
```

The skill writes documents and a ZAP plan as it works, so launch it with `--mode normal`: plan
mode would block those writes. Then run `/security-test` in that session. The skill has two
checkpoints:

1. **Requirements.** The skill reads the code and interviews you, one question at a time. Each
   question comes with a proposed answer from the code. You approve the documents it writes.
2. **Triage.** The skill runs ZAP and reproduces each serious alert with `curl`. You choose fix,
   accept, or false positive for each row of its review. Each fix becomes a task.

It writes these files in the project:

| Path | Committed | Content |
|---|---|---|
| `docs/security/requirements.md` | yes | the **security requirements** |
| `docs/security/dast-scope.md` | yes | the **DAST scope** |
| `.claude/claude-security-guidance.md` | yes | a summary of the requirements, between `security-test` markers |
| `security/zap/plan.yaml` | yes | the ZAP Automation Framework plan, with the accepted false positives |
| `security-reports/zap-<ts>/` | no | the HTML, SARIF, and JSON reports |

**The skill only scans the worktree's own dev environment.** A guard script compares the target
host and port with the worktree `.env`, and refuses every other target. An active scan sends
attacks, and a shared or production host is not yours to attack.

The skill works with two plugins from `claude-plugins-official`. Install them once, user-wide:

```
/plugin install security-guidance@claude-plugins-official
/plugin install claude-security@claude-plugins-official
/reload-plugins
```

- **`security-guidance`** reviews each diff. It reads `.claude/claude-security-guidance.md`, so
  it reviews against the project's own top risks. Set `ENABLE_STOP_REVIEW=0` when several
  agents share one worktree: another agent can move `HEAD` between the turns of a worker.
- **`claude-security`** scans the code statically. `/security-test` reads its newest report,
  when the report is for the current commit. It sends requests to the HTTP entry points of the
  static findings, and the triage marks each finding that the running app confirms.

## Linear stays a mirror

The plan of record lives in the chain of tasks, not in a Linear description. The planning
skill mirrors *status* with `set-status … planned`, but never writes the plan body back to
Linear.

`mael linear write-plan` / `read-plan` / `edit-plan` are there for when you do want a plan
in the issue description.

## See also

- [Tasks](tasks.md) — parent, follows, drafts, load-many.
- [Pull requests](pull-requests.md) — how an execute session finishes.
