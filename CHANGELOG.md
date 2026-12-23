# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Anything a user would notice goes under `Unreleased` as it lands. `bin/publish` refuses to
release while that section is empty, and retitles it to the version it is releasing as it tags.

## [Unreleased]

### Security

- **`mael self setup` denies Claude Code's file tools the Secret store's folder.** It adds
  `Read` and `Edit` deny rules for `~/.maelstrom/state/secrets/` to `~/.claude/settings.json`.
  Run `mael self update` to write them.

- **The `web` and `ladle` services of a maelstrom checkout use a Vite that fixes
  CVE-2026-140097.** Before, anyone who could reach a running dev server could run code on its
  host. `web` uses Vite 7.3.8, and `ladle` uses 6.4.6. After the upgrade, run
  `mael env restart --install` in each worktree. A release install runs no Vite dev server and
  needs no action.
- **The orchestrator server refuses each `/api` request without a credential.** A browser signs
  in with a **Passkey**, over HTTPS or at `localhost`. A new passkey has no access until you run
  the `mael auth verify` command it shows, on the host. `mael auth list` and `mael auth revoke`
  manage the passkeys. The CLI carries the **Host key**, which the server writes to
  `<notebook root>/auth/host.key` at start. Before the upgrade, copy each remote host's
  `~/.maelstrom/state/auth/host.key` into the parent's `hosts:` entry as `token:`, and update
  the parent and its remote hosts together. See
  [Remote hosts](docs/reference/configuration.md#remote-hosts).
- **`/api/files` and `/api/attachments` send the sandbox CSP.** An HTML or SVG file shown there
  cannot run script.
- **The orchestrator refuses an unsigned Live feedback URL.** `mael env start` signs the URL it
  gives each service. The orchestrator closes a socket with `4403` when its `sig` does not
  verify. Before, any process that guessed a worktree path could send feedback to its agents.
  After the upgrade, run `mael env restart` in each worktree that has running services. See
  [The URL](docs/dev/live-feedback.md#the-url).

### Added

- **A passkey can unlock the Secret store with one touch.** Run `mael auth verify <code>
  --secrets`, or `mael auth grant <id>` for a passkey that is verified already. Each asks for the
  passphrase. Then touch the passkey when the UI asks. After each server restart, click
  **Unlock with passkey** in place of typing the passphrase. `mael auth list` shows a SECRETS
  column.

- **The UI unlocks the Secret store.** A start on a locked store raises an **Unlock prompt** in
  Needs you, in the attention tag and as a push. **Unlock and start** unlocks the store and
  runs each waiting start. The prompt creates the store when there is none.
- **A Secrets tab in the Project dialog.** It lists, sets, replaces and removes the project's
  and the global Secrets. **Reveal** shows one value after a passkey prompt for that Secret.
- **A worktree names its Missing secrets**, with a link to the Secrets tab.
- **Push settings offer "Secret store unlocks".**
- **`ui_perf: true` turns on the Perf log.** The UI posts its slow inputs and long frames to the
  orchestrator, which appends them to `<notebook root>/ui-perf.jsonl`. It is off by default. See
  [configuration](docs/reference/configuration.md).
- **The site serves the guide, the reference and the changelog.** Each doc in `docs/guide/` and
  `docs/reference/` renders at `/guide/<name>/` or `/reference/<name>/`, and `CHANGELOG.md` at
  `/changelog/`. Each page has a side list, an outline, and previous and next links.
- **A merge syncs its worktrees.** When a pull request merges, each open worktree on its
  branch rebases onto `origin/main` and drops the merged commits. The sync never pushes. A
  working agent finishes its turn first. On a conflict the rebase stays in progress: the
  worktree's agent hears `sync.failed`, or Maelstrom starts a free agent to resolve it. See
  [After a merge](docs/guide/worktrees.md#after-a-merge).
- **minnstack runs infrastructure operations as ops tasks.** `ops-toolkit-design` builds a
  project's permanent ops tools, whose verbs are marked `[read-only]` or `[mutating]` in
  `--help`, and the ops index at `docs/ops.md`. `ops-runbook` plans an operation as an ops task
  on `_main` and runs it stage by stage: the operator runs each mutation, and the agent runs
  each check. minnstack now requires maelstrom.
- **An agent can link you to a task, an agent, a document or another item.** It writes
  `<link uri="mael:task/maelstrom/j8zh">` in a message, and a card appears where it wrote it,
  with the item's state now and one action. The Foreman uses it to list what waits on you. See
  "Link cards" in `docs/dev/orchestrator-ui.md`.
- **Create a linked task from a task node.** A hovered task node shows a (+) below each anchor.
  The left (+) opens New work on a task that follows this one. The right (+) opens it on a task
  that this one follows. New work's Advanced now has Follows and Followed by, and a folded
  Advanced shows each field that is not a new task's default.
- **Markdown draws an `svg` fence as a picture.** Every surface that renders markdown draws a
  fenced `svg` block as an image, and a click opens it full size. A stored Task document now
  keeps a linked `.svg` file. `mael self check-host` offers `rsvg-convert`, which agents use to
  rasterise a diagram and check it.
- **The orchestrator server and the agent daemon keep an audit log.** Each state-changing
  `/api/` request appends one JSON line to `<notebook root>/audit.jsonl`, with the caller's IP,
  status and route. Each agent daemon command that changes an agent appends one to
  `<daemon root>/audit.jsonl`, with the calling process, its command line and its working
  directory. See "Audit log" in `docs/dev/orchestrator-server.md` and `docs/dev/agent-daemon.md`.
- **The Welcome dialog shows each remote host, and upgrades them with this server.** Each
  remote host in `hosts:` gets a section: online or offline, and when online its version, last
  update job, machine charts and an **Upgrade** button. The main **Upgrade** button upgrades
  each online remote host that can update, then this server. Its menu upgrades this server
  only. `mael self update` still updates this server only.
- **Each comm has a codename, shown as a chip in one comm colour.** The task metadata generator gives a
  new comm a one- or two-word codename, such as `Lantern`, unique across all comms. A task's
  node shows its first comm's chip, and `+n` for more, where the phase word was. The expanded
  card lists every comm. A click on a chip opens the comm. `mael comms edit --codename` changes
  it. With no OpenAI key, the comm id shows in its place. The server names older comms when
  it starts.
- **A new task feeds the comms of every task it is made from.** That is its parent, each
  follows task, the task whose session made it, and the task `--from` copies. A promoted chain
  gets the planning task's comms, and a Reopen-branch task gets the comms of the closed
  branch's tasks.

- **An edit of a task tells its live agent.** A change to a task's title, content, status,
  follows, branch or post-merge work reaches the running agent as a `task.updated` External
  event, so the agent does not work from stale content. The event shows the change: a diff of the
  content, and the old and new value of each other field. A follow on unfinished work sends `task.queued`: the agent
  commits and ends its session, and the task is a **Parked task**. See
  [Task edits](docs/dev/orchestrator-server.md#task-edits).
- **`mael task follow` and `mael task unfollow` change an existing task's follows.** An
  `in-progress` task that follows a task whose build has not ended is a **Parked task**: its
  agent ends its session, and the task keeps its status and its session. Its node waits in the
  queued zone until the build of every followed task has ended, then you resume it. See [Tasks](docs/guide/tasks.md).
- **Attach any file, or a text note, to a task or an agent message.** **Attach image** is now
  **Attach file**, and it takes any file up to 50 MB. **Attach text note** turns a block of text
  into a file. An image is embedded as before. Any other file is linked, with its size, and the
  agent reads it from disk, so a long log does not fill its context. See
  [Attachments](docs/dev/orchestrator-server.md#attachments).
- **The panel's worktree view has a Tab picker.** A `+` after the last tab opens a menu of the
  worktree's Changes, sessions and documents. The worktree bar no longer has a Changes link. It
  now names the worktree's task, which opens the task dialog.
- **`mael merge submit`, `status` and `withdraw` finish a task's work.** In a `merge: github`
  project they do what `mael gh create-pr`, `read-pr` and `withdraw-pr` do. In a `merge: local`
  project, a submit updates the task's **Merge request**, and the orchestrator server's **Build
  queue** gates it in a **Build worktree**. `build_slots:` sets how many run at once. See
  [Merge](docs/reference/cli.md#merge) and
  [`merge:`](docs/reference/configuration.md#merge-and-build_slots).
- **Merge a `merge: local` task from its node.** A `passed` Merge request draws a Merge button,
  whose confirm shows the request's description from `.drafts/pr.md`. The Build queue pushes
  the gated SHA to `main` with no force, and tells the agent with `merge.merged`. A request
  whose base is no longer `main` reads `stale` and draws "Rebase and rebuild". A `failed` one
  draws "Rebuild". `mael git merge` and the new `mael merge retry` do the same from the CLI. See
  [Merge](docs/reference/cli.md#merge) and [`mael git merge`](docs/reference/cli.md#git-helpers).
- **The desk draws as a graph, a kanban or a list.** A switch at the top of the desk picks the
  mode, and each mode has its own path, such as `/desk/kanban`. In kanban, drag a card to another
  column to set its task status. The desk has five zones, Queued | Next | Running | Built | Done,
  with new work on the left. Built holds a pushed PR that waits on you to merge it. Old `/desk` links open in graph mode.
- **A task can start a New session.** Open the Resume menu on a task's ended agent and choose
  **New session**, or run `mael task run --new-session`. The new session gets a new session id,
  and its prompt names the earlier sessions. A done task reopens.
- **A task card lists each of its agents, each with its own Session link.** An ended agent keeps
  its Session link and Resume through an orchestrator restart.
- **The Welcome dialog charts the machine.** Its **Machine** entry shows CPU, memory and CPU
  temperature over the last 15 minutes, one small chart each, with the gate jobs' share. Each
  chart names its latest figure; point at a chart to see an earlier sample.
- **A project can check the host for its own tools.** Set `check_host_cmd:` in
  `.maelstrom.yaml` to a command that exits non-zero, and says what to install, when a tool is
  missing. `mael self check-host`, `mael project check` and `mael project add` run it in `_main`
  and show its output. Maelstrom installs nothing. `host_checks:` replaces it: see
  [`host_checks:`](docs/reference/configuration.md#host_checks).
- **Update maelstrom from the Welcome dialog.** The **Update maelstrom** button asks to confirm,
  with the number of live agents the restart stops, then starts an update job. The dialog
  follows the job through the orchestrator restart, and shows the new version or the failure.
  `mael self update --detach` starts the same job from a shell or an agent session, and
  `mael self status` shows its result.
- **`mael self export` and `mael self import` move the state to another host.** Export writes
  the State database and the Attachments directory to one zip while the host services run.
  Import checks the zip, stops the host services, puts the state in place, migrates it, and
  starts them again. `--replace` keeps the old state in `state/replaced-<time>/`.
- **A fresh install opens on the Welcome dialog.** It shows the projects directory, the linked
  skills, the config directory, the version and whether the agent host answers. **Add your first
  project** opens Add project. Click the logo to open it again.
- **A project row opens its Project dialog.** Overview shows where `_main` and the worktrees are,
  the Linear link, and **Create your first task**. Worktrees holds the
  project's worktree table. When a clone ends, the new project's Project dialog opens. The URL
  holds it as `?detail=<project>&dtab=worktrees`, so a reload reopens it.
- **Set up a project from the UI.** The Project dialog's **Set up** button creates and launches a
  task that runs `/setup-project`. **Add project** does the same after the clone, unless you
  clear its **Set up after adding** box.
- **`mael self check-host` takes a fresh macOS or Ubuntu Server 24.04 host to a working one.** It
  checks the tools, the sign-ins, Tailscale and the secret files, prints the `brew` or `apt`
  command for each missing item, and runs it after a yes. `install.sh` runs it on a first
  install, and installs uv when it is missing.
- **`mael self setup` ends with the orchestrator's URL.**
- **Install from main with one line, on a host with no release.**
  `curl -LsSf https://raw.githubusercontent.com/sminnee/maelstrom/main/bin/install-main.sh | sh`
  clones maelstrom into `<projects_dir>/maelstrom/_main`, sets `update_channel: main`, and
  installs a bundle built from it. Run it again to upgrade.
- **The installer asks where projects live** before it downloads or builds, when `projects_dir:`
  is unset. `install.sh --projects-dir DIR` answers the question. A source install offers Node
  and pnpm before the build.

### Changed

- **A `$ …` command echo and the shell audit log show env names, not values.** A command with
  an env shows `GH_TOKEN=*** gh …`, and `ps` shows its argv only.
- **Plans compare the smallest diff with the simplest end state, and debt goes to a tidy list.**
  A plan that changes code reads `codebase-design` first, states both options and its choice, and
  gets a design review from a fresh subagent before you see it. Each project keeps its
  architectural debt in `docs/tidy.md`, not in tasks: a change tidies the entries in its path,
  and `/code-review` writes the refactors it defers there. `/tidy` replaces `/review-codebase`:
  it re-checks the list and proposes one to three units of work, and `/tidy sweep [path]` does
  the old code sweep. The new minnstack skill `language-style` holds shared Python, TypeScript,
  Rust and PHP rules. A project keeps only its own rules, in `docs/review/`. See
  [The tidy list](docs/guide/planning.md#the-tidy-list).
- **A dev env stops when its worktree loses its last live card.** Off desk, a Dismiss, or a move
  to done or cancelled can remove it. The environment of `_main` is never stopped this way. Run
  `mael env start` to use the services again. See
  [When an environment stops](docs/guide/dev-environments.md#when-an-environment-stops).
- **A node card shows its dev env and its gate job in a footer.** "dev env" has a count when more
  than one web-facing service runs, and a click on the graph opens the first one. A gate job is
  gold and a dev env is blue, wherever the app shows one.
- **A launch onto a branch that conflicts with `main` starts its agent.** Before, the open ran a
  headless repair session, and when it failed the launch was refused and the task stayed
  `todo`. Now the rebase stays in progress, and the agent's first turn is a `sync.failed` event
  with `trigger="open"`. The task prompt follows when that turn ends. A plan-mode task
  resolves the conflict in auto mode, then plans in plan mode. `mael add` on a conflicting
  branch opens the worktree and starts the agent, where it exited 1 before. See
  [A conflict when a worktree opens](docs/guide/worktrees.md#a-conflict-when-a-worktree-opens).
- **A conflict in the rebase of `mael gh create-pr` names `/resolve-rebase-conflicts`** beside
  the manual `git` steps.
- **`mael task update` writes through the orchestrator server.** It now works on a host with
  `parent:` and in a delegated agent. It needs the server, as `mael task status` does. A
  renamed task stays on the canvas, and the agent that edits its own task is not told of the
  edit. A call with no field is refused: "Nothing to change". `--id` refuses an in-progress
  task and a task with a live session. The server checks `--trigger` too.
- **A project lists its host needs in `host_checks:`, not in a `check_host_cmd:` script.** Each
  entry is a tool, a package, or a check command, with its install for each OS.
  `mael self check-host` installs a missing project tool after a yes. A new worktree prints the
  unmet entries and lists them in `.claude/CLAUDE.local.md`, so its agent knows. A config that
  passed is not checked again at setup. `check_host_cmd:` is no longer run:
  `mael project check` warns a project that still sets it. See
  [`host_checks:`](docs/reference/configuration.md#host_checks).
- **`mael self check-host` offers Node and pnpm as maelstrom's project needs.** The `--dev` flag
  is gone. A host with the maelstrom project shows both under **Projects**. An
  `install.sh --source` on a host where maelstrom is not a project does not offer them, and stops
  when one is missing.
- **`mael self check-host` offers uv before a tool that uv installs**, such as tangier. Before,
  the install of the tool failed.
- **A missing tool reads `gh is missing (required)`**, in the form of a project's line. `lsof` is
  not checked on macOS, which ships it.
- **Planners size each chain task at about 2,000–3,000 lines of new code.** Work that fits one
  task is planned as one task.
- **The UI Sync no longer aborts on a conflict.** The rebase stays in progress, and the
  worktree's agent, or a new free agent, resolves it. "Sync & autorepair" is removed from the
  sync menu.
- **The panel's bar is the Task bar, with the Stage tools of the tab in view.** It shows the task
  of the tab and the same tools as the Expanded node, less the tool that opens the tab. A tab with
  no one node keeps the worktree's own controls. A session with a node has the end of work in the
  Task bar, not in its head.
- **A collapsed node that waits on you shows its first tool below its title.** Click it to open
  the tab or run the default option. Merge asks first.
- **A task reaches `published` by itself.** The orchestrator server syncs each tracked task's
  **Landing** with no UI open: every 5 minutes while the sync can still move a task on the desk,
  else every hour, and at once when a PR merges. A deploy step is reached when the
  environment's newest successful deploy was created after the step before it, so a tag deploy
  counts. A task whose landing reaches `live` moves to `published`, unless it has **Post-merge
  work**. A `merge: local` task reaches `uat` and `live` too.

- **An agent moves its task to `built` after the PR push, not to done.** The old
  `mael task status done` step moved the task straight to `merged` before the PR merged.
  Maelstrom now moves the task from `built` to `merged` when the PR merges.

- **A plan has an executive summary and a detailed plan.** The summary is for the user: what
  changes, diagrams, change tables, key decisions and risks. The detailed plan is for the build
  session: contract changes, files, verification and the follow-up tasks.

- **A plan's contract changes are grouped by command, and the tests have their own section.**
  Each changed command or query gets a heading, one sentence on what it is and who calls it, and
  one bullet per rule: adds, changes (with a "Before:" sub-bullet) or withdraws. A new **Tests**
  section below it holds the primary seams and the existing tests to rewrite, extend or delete.

- **Agents run the full gates after code review, not before.** During the build, an agent runs
  only the tests and checks that its change touches. Review changes the tree, so the full gates
  now run one time, on the reviewed tree, before `/present`.
- **A merge moves the task to `merged`.** When the orchestrator server sees that every Registered
  PR of a `built` task is merged, or its Merge request is merged, it moves the task to `merged`.
  You no longer run `mael task status merged`.
- **The next task of a chain starts when the build before it ends, not at the merge.** A task is
  actionable once every task it follows is `built`, `merged` or `published`. A `cancelled` task
  still holds its followers. `mael task status built` names the next task.
- **The Welcome dialog's "Update maelstrom" button is now "Upgrade".**
- **The skills give one map of a project's glossary, decisions and contracts.** The
  `domain-modeling` skill names four documents and the job of each:
  - The glossary, `CONTEXT.md`. A project lists its subdomains and their subsystems in
    `docs/README.md`. A subdomain is where one language holds, and it keeps its terms in
    `docs/specs/<subdomain>/CONTEXT.md`. An agent proposes this split before it adds a term to a
    root glossary of more than 500 lines. `CONTEXT-MAP.md` is withdrawn.
  - A feature file in `docs/specs/<subdomain>/<subsystem>/`: the contract of one command or
    query, or the invariants of one domain type. Each Gherkin `Rule` is one clause with a stable
    id, and a test cites the rule. A feature file describes the model that the project wants: a
    `Held today at:` line names the code that holds the contract until the code gets there.
    A feature file reads as an explanation for a person who is new: a purpose paragraph, the
    rules in the order of the explanation, a table for parallel facts, and the code names last.
    A rule that more than one command keeps is stated once, in the file of the type.
  - An ADR. A decision that needs a rollout records its progress in a `Rollout:` state and a
    checklist with one line for each component.
- **maelstrom has a map, and the Task tracker has its contract in feature files.**
  `docs/README.md` lists maelstrom's 7 subdomains and 22 subsystems, with the code of each. The
  Tasks subdomain has its own glossary, `docs/specs/tasks/CONTEXT.md`. The 7 write commands of
  the Task tracker have feature files in `docs/specs/tasks/task-tracker/`, and each test of a
  rule cites the rule id in its name. The docs and the glossary now say **Task tracker**, not
  Task notebook. See [ADR 0006](docs/adr/0006-feature-files-hold-the-contracts.md).
- **A plan lists its contract changes.** A **Contract changes** section is now directly below a
  plan's opening paragraphs. Each line is one rule that the work adds, changes, or withdraws,
  with its rule id when the subsystem has a feature file, and with the caller named. A plan with
  no contract change says "None". A plan has no Test plan section: the contract changes select the
  tests, and each rule is tested at the primary seam that its feature file or its plan line
  names. The build takes each expected value from a rule, not from the code. See
  [Build, then test what matters](docs/guide/multi-agent-workflow.md#build-then-test-what-matters).
- **A task's status goes past done: `built`, `merged` and `published`.** `done` is no longer
  stored. It is a derived word: a task is done at `merged` or `published`, or only at
  `published` when its new `--post-merge` field names work after the merge. `mael task status
  done` moves a task to that status, and `mael task status built` marks the work pushed. The
  upgrade moves each `done` task to `published` when its landing reached `live`, else to
  `merged`. A follower waits for the task it follows to be done.
- **A task links a list of PRs.** `mael gh create-pr`, `mael gh link-pr` and the PR link tag add
  a PR. They no longer replace the earlier one. `mael gh withdraw-pr [NUMBER]` unlinks a PR, the
  newest by default, so it leaves the card and does not count toward the merge. The upgrade
  keeps each task's PR, and drops a withdrawn one. A merge ends a session that waits on it
  only when no other PR of its task is still open.
- **Linear takes the new statuses.** `mael linear set-status` takes `built`, `merged` and
  `published`. `built` and `merged` map to "Unreleased", and `published` to "Done".
- **A session ends on its PR's merge only when it asked to.** After the PR push, the agent writes
  `<end-session on="pr.merged">`, and the orchestrator ends the session when the PR merges. A
  stop, an exit, or a message from you clears the request. Before, every merge told the agent to
  end, so a session you resumed after the merge ended at once. See
  [An end-session request](docs/dev/orchestrator-server.md#an-end-session-request).
- **`claude:fable` runs as `claude-fable-5-2`.** Claude Code's own alias `fable` still selects
  Fable 5.1. Maelstrom now gives `claude` the full id: in a daemon launch, in a `--cli` launch,
  and in an execute-model switch.

- **The reconnect banner waits before it shows.** A short change-stream drop shows no banner.
  From 3 s a grey "Reconnecting…" shows, and from 15 s the orange "Reconnecting… showing the
  last known state". The browser redials a dropped stream after 0.5 s, so a return to the iOS
  Home Screen app shows no banner.
- **Agents survive an agent-daemon restart, and an OOM kill takes one agent.** The agent-daemon
  unit sets `KillMode=mixed` and `OOMPolicy=continue`. Run `mael self setup` to update the unit.
  That first restart can still lose agents; they show as exited, with Resume.
- **A gate job's CPU, memory and process count move every 5 s.** Before, they moved only when a
  gate or the job changed state. This needs tangier 0.3.5 or later:
  `uv tool install "tangier>=0.3.5"`. With an older tangier, usage moves as before.
- **The skills ship as two Claude Code plugins.** `maelstrom` holds the skills maelstrom needs,
  and each session maelstrom launches loads it from the code that launched it. `minnstack`
  holds the optional development practices, which you install with
  `claude plugin install minnstack@maelstrom --scope user`. `mael self setup` removes the old
  `~/.claude/skills` links, and installs `minnstack` on a host that had them. Codex gets both
  plugins from the same marketplace. `mael self check-host` offers to install `minnstack`, and
  the Welcome dialog says whether it is installed.
- **The installed orchestrator follows `dev_host:` and `dev_https:`.** It no longer reads
  `orchestrator_url:` from `~/.maelstrom/config.yaml`, and `mael self setup` deletes the key. The
  URL is `https://<dev_host>:2772` under `dev_https:`, else `http://<dev_host or localhost>:2772`.
  The orchestrator serves plain HTTP on `127.0.0.1`, and TLS only on the dev host. Setup renews
  the dev certificate, and restarts the orchestrator when it changed.
- **`/review-project-hygiene` is now `/setup-project`.** It first makes the dev env start: it
  writes `services:` in `.maelstrom.yaml` and proves each service with `mael env start`. Then it
  audits the project against a shorter checklist. The task runs in normal mode, and the skill
  enters plan mode for the audit. `mael self setup` removes the old skill link.
- **`mael doctor` is now `mael project check`**, and checks only the project.
- **Production reads one config file, `~/.maelstrom/config.yaml`.** Setup moves
  `orchestrator_url:` and `service_path:` up from `~/.maelstrom/state/config.yaml`.
- **The wiki and the media move into the notebook root.** Each wiki page is a row in `state.db`,
  and `mael wiki update` no longer commits. The media files are in
  `~/.maelstrom/state/attachments/`. `mael self setup` moves both out of the old
  `~/.maelstrom/state/tasks` git repo once.
- **A launch places no cmux pane.** A `--daemon` launch prints `mael agent attach <id>`, and the
  orchestrator UI shows the agent. `--cli` prepares the task's worktree, then runs the model CLI
  in your shell there. `mael add`, `mael task run` and `mael task next --run` still default to
  `--cli`, so they now take over your shell. A process with no terminal refuses `--cli`. `load-many --run`
  and `add-scheduled --run` refuse it too. `mael task add` and `mael linear plan` take `--cli`
  and `--daemon`.
- **A new worktree starts clean.** `.claude/settings.local.json` is now gitignored. Maelstrom's
  edits to `.gitignore`, `CLAUDE.md` and `.claude/settings.json` land as a
  `chore: maelstrom config` commit on a feature branch. `mael add`, `mael task run`,
  `mael env reset` and `mael project mv` all make it. A file that was already dirty is left out.
  In a project whose `main` lacks the entries, `mael close` reports that commit as unmerged work
  until one PR merges it.

### Removed

- **`--autorepair`, on `mael sync`, `mael sync-all`, `mael gh create-pr` and `mael merge
  submit`.** No command starts a headless `claude -p` repair session, or aborts a rebase for
  you. A conflict stays in progress for an agent, which runs `/resolve-rebase-conflicts`.
  `mael sync --abort` still restores the worktree.
- **The Withdrawn PR.** A withdrawn PR is unlinked from its task, not drawn grey and struck
  through.
- **The `blocked` status.** Follows are the one way to make a task wait. The upgrade moves each
  `blocked` task to `todo`. `mael task status block` is gone, and the kanban Queued column takes
  no drop.
- **The Worktrees view.** The worktree table is now the Worktrees tab of each Project dialog.
  `/worktrees` redirects to `/desk`.
- **`~/.maelstrom.yaml` is no longer read.** Move its contents into `~/.maelstrom/config.yaml`.
- **The markdown task export.** Maelstrom no longer writes tasks to `~/.maelstrom/state/tasks`.
  `mael self setup --rebuild-export` is removed, and `mael self status` no longer reports the
  export queue. See the troubleshooting guide before you delete that directory.
- **`_wiki` is no longer a reserved project name.**
- **`--here`.** Use `--cli`, which now runs in your shell.
- **`mael cmux status` and `mael env open`.** Maelstrom no longer starts cmux, lays out a
  three-pane workspace, or opens the app or a PR in a cmux browser.
- **Branch stacking.** Every branch is now based on `main`, and each rebase targets
  `origin/main`. `mael base`, `mael stack-tip`, `mael promote` and `mael eject` are removed. So
  is the `--base` option of `mael add`, `mael sync`, `mael task add` and `mael task update`.
  `mael gh create-pr` no longer runs `gh stack link`. A branch's stored `maelBase` and
  `maelBaseTip` git config keys are ignored, and `git branch -d` removes them. The project's
  `maelstrom.stackTip` key is ignored too. A branch that is stacked now is rebased onto
  `origin/main` at its next sync, and keeps its parent's commits. Merge or rebase the parent
  first. A PR that `gh stack link` registered keeps its parent branch as its GitHub base.
- **The task `base` field.** Tasks, the API and the orchestrator UI no longer carry it. The
  orchestrator no longer shows a project's stack tip or a worktree's base. A task file with a
  `base:` key still loads. A task block with a `base:` key is refused as an unknown key.

## [0.2.0] - 2026-11-06

### Added

- **Maelstrom installs as a release bundle, apart from any checkout.** A release is
  `maelstrom.tar.gz` on a GitHub Release, which CI builds from the `v*` tag. Its installer puts
  each component in `~/.maelstrom/install/` once per version, and reports which changed. The
  orchestrator serves the built UI beside its API. `mael self update --channel stable|main`
  installs the latest release, or a bundle built from `_main`; `--tag` installs one release.
  See [the ADR](docs/adr/0002-host-install.md).
- **One command installs or upgrades a host.** Run
  `curl -LsSf https://github.com/sminnee/maelstrom/releases/latest/download/install.sh | sh`.
  It needs only `curl`, `tar` and `uv`. `install.sh --source DIR` installs a bundle built from a
  checkout. The installer ends with `mael self setup`, which migrates the notebook, installs the
  Claude integration and the shim, and installs the host services. See
  [Host services](docs/dev/host-services.md) and
  [ADR 0002](docs/adr/0002-host-install.md).
- **The OS keeps the orchestrator and the agent daemon running.** They are host services: launchd
  agents with `KeepAlive` on macOS, systemd user units with linger on Linux. A crash or a reboot
  no longer leaves them down. An update restarts only the ones whose components changed.
- **`mael self`** has five commands: `setup`, `update`, `status`, `uninstall` and `restart`.
  `mael self status` reports the release, each host service, the scheduler, the log locations and
  the export queue.
- **The Changes tab pins code from outside the diff.** The file list has Changed | All and a
  search. A file picked from All pins whole, under Pinned. A "⋯ n lines" row between hunks pins
  the hidden lines into the diff card. A × unpins. Pins last per rev. See
  [Code navigation in the Changes tab](docs/dev/code-navigation.md).
- **A plan-mode task opens with `/planning`.** The plan leads with what will change, then the
  decisions, then the detail. It stands alone, so a reviewer who did not write the task can read
  it.
- **`/security-test` tests a running app for security.** It agrees the project's security
  requirements with you, then scans the worktree's own dev environment with OWASP ZAP in Docker,
  and triages the alerts. It refuses any other target. It works with the `security-guidance` and
  `claude-security` plugins: see "Testing a running app for security" in
  `docs/guide/planning.md`.

- **The orchestrator tells an agent when its gate job ends.** One `tangier gate status --watch`
  process replaces the 5-second gate poll, and runs whether or not a browser is open. When a gate
  job ends, each live agent in its worktree gets a `gate.passed`, `gate.failed` or
  `gate.cancelled` event. A failure names each failed gate and the log. An agent no longer runs
  `tangier gate wait` in a shell. The orchestrator now needs tangier 0.3.1 or later. An older
  tangier leaves the Gates chip empty and logs the failed watch. A job's CPU and memory change only
  when a job or gate changes.

- **An agent ends its session with `<end-session>`.** When the turn that carries the marker
  ends, the orchestrator terminates the agent, and the UI shows the Terminate. The session stays
  resumable.

- **`/review-codebase` reviews existing code.** It sweeps the code section by section with the
  `/code-review` rules, ranks the hotspots in one report, and makes a task for each row you
  choose. A script splits the code into sections, one or more for each package, and a check
  confirms that every file is in a section. Its state is on disk, so it continues after a
  compaction. `/tidy` has since replaced it: see
  [The tidy list](docs/guide/planning.md#the-tidy-list).
- **Sharper test rules for review and testing.** Test each contract once, at the layer that
  owns it. Do not write mirror tests that copy the code's shape. Keep E2E tests to critical paths
  and to interactions between components that are not trivial.
- **Gate jobs show what each job uses.** Each row in the Gate jobs dialog shows the job's CPU and memory, and a running gate throbs.
- **The Changes tab draws a file whole.** The eye on a file's head or in the file list opens the
  Rendered view in three modes: Final, Whole file and Changes only. A `.feature` file draws as its
  scenarios, with each added, changed, renamed and removed scenario marked. See
  [The Rendered view](docs/dev/orchestrator-ui.md#the-rendered-view).
- **Agents compact their sessions at break points.** Under the agent daemon, an agent writes
  `<compact-session min-tokens="200k">` when a build phase closes, when the gates pass, after
  review, and after the PR is pushed. When the session holds at least that many tokens,
  Maelstrom compacts it, so the build's context does not ride into review and the CI watch. The
  agent always hears what happened. See
  [External events](docs/dev/orchestrator-server.md#external-events).
- **Planners name the work, and tasks plan it.** `/plan-task` drafts 1–5 short plan-mode tasks
  instead of one detailed execute plan and a `plan-next-step` tail. Each task writes its own
  detailed plan in plan mode. A design doc carries shared context, and a tail is only for work
  whose remainder is unclear. See [Planning](docs/guide/planning.md).
- **`mael task promote` takes several drafts and splices them.** With no follow flag, the set goes
  in after `$MAEL_TASK_ID`, and the tasks that followed it now follow the last new task. A task in
  the middle of a chain can add work without forking the chain. Approving a task set in the
  orchestrator UI does the same, after the planning task. See
  [Expanding a chain mid-way](docs/guide/planning.md#expanding-a-chain-mid-way).
- **Agents hear about their PR.** Under the agent daemon, an agent on a task ends its turn after
  a push. Maelstrom tells it when CI fails or passes, the PR conflicts, or it merges, so
  `/watch-pr` no longer waits in a shell. Approvals, change comments, monkeypatches and jig
  switches reach the agent the same way, as External events, and the transcript draws each one
  as a labelled block rather than as something the user typed. See
  [External events](docs/dev/orchestrator-server.md#external-events).
- **The jig in any project.** The jig's Vite plugin is the npm package `vite-plugin-mael-jig`.
  A project adds it with `pnpm add -D vite-plugin-mael-jig` and `maelJig()` in each Vite config
  that serves pages. It reads `MAEL_FEEDBACK_URL`, and does nothing in a build or under Vitest.
  `mael self-update` builds `_main`'s copy and links it, so `pnpm link --global
  vite-plugin-mael-jig` uses it in place of the release. See [the jig](docs/guide/jig.md).
- **Live feedback params in the Dev env tab.** A Live feedback client, such as the jig, declares
  params, and the tab draws a switch for each one next to Reload while an agent is in the
  worktree. The jig's "Jig" switch shows or hides it on that service, and the agent hears of each
  change. Each param turns off when the last agent leaves. Each send from the jig carries a
  screenshot of the viewport, and the agent answers with a quick mockup first. A project can write
  its own client: see [Live feedback](docs/dev/live-feedback.md).
- **The orchestrator writes to GitHub with its own token.** Set `github.orchestrator_token` in
  `~/.maelstrom/config.yaml`. The UI's Merge, Sync, Close, Force close and Trash use it, and so
  does a launch from the UI. So a merge works in any project. Agents keep the token they
  inherit. `github.merge_token` is gone. See
  [API keys](docs/reference/configuration.md#api-keys).

- **Comms.** A **Comm** is something to tell people outside the team when work lands. The
  Comms view lists the open comms, edits them and links tasks to them, with each linked task's
  landing. An agent uses `mael comms new`, `list`, `close`, `link` and `edit`, and
  `mael task add --comm`. A child task inherits its parent task's comms. See
  [Comms](docs/reference/cli.md#comms).

- **Fire a template when a GitHub build finishes.** `mael task add --template --trigger
  gh-action/nightly.yml` starts a run when the nightly workflow fails. A trigger can list other
  conclusions, such as `success`, and can work with a `schedule`. The run's content gains a
  `## Build run` section with the run URL and the `mael gh check-log` command. See
  [Fire on a finished build](docs/guide/scheduled-work.md#fire-on-a-finished-build).

- **Filter on a phone.** The narrow top bar has a Filters button. It opens a side sheet with the
  filters of the view on screen, and it counts the filters in force, as "Filters · 2".

- **Search the Desk.** One Search box filters the Desk and Tasks. A task matches by its id or
  title; a free agent by its id or its title.

- **Follow a task past done with `mael comms landings`.** The orchestrator server reads each
  tracked task's **Landing** from GitHub on its worktree poll: merged, then each deploy named
  in the new `deploy:` block. See [`deploy:`](docs/reference/configuration.md#deploy). The
  deploy reads need `deployments: read` on the server's token.

- **Restart only the services an update changed.** In a project with a `pipeline.toml`, each
  service records its service version when it starts: the hash of the tangier SHA bucket named
  after it. `mael env restart --changed` restarts only the running services whose service
  version moved.
  `mael self-update` now runs `install_cmd` in `_main`, restarts the changed `_main` services,
  and reinstalls the CLI only when the CLI changed. An update that does not touch the agent
  daemon leaves your agents running. See
  [Service versions](docs/guide/dev-environments.md#service-versions).

- **Start an investigation from the orchestrator.** The new-work form has an Investigation kind.
  It starts a free agent on the project's main branch, in `auto` or `normal` mode. The agent is
  told not to edit tracked files, commit, push, or open a PR. It can write files under `.drafts/`
  and show them to you. A resumed agent keeps its system prompt file, so it keeps these rules.
  Restart a shared agent daemon to get this.

- **Check the exact commit before a push with `pre_push_cmd`.** Set it in `.maelstrom.yaml`.
  `mael gh create-pr` runs it after its last rebase. When the base moves during the check, it
  rebases and checks again, up to 3 times. `mael sync` runs it before it pushes. A failed check
  pushes nothing. `--skip-pre-push` on both commands pushes without it. See
  [`pre_push_cmd`](docs/reference/configuration.md#pre_push_cmd).

- **Serve dev environments over HTTPS on the tailnet.** Set `dev_https: true` beside `dev_host:`
  in `~/.maelstrom/config.yaml`. Maelstrom then gets a Tailscale certificate for the dev host,
  renews it on `mael env start`, and reports `https://` URLs. Each worktree's `.env` gains
  `DEV_SCHEME`, and `DEV_TLS_CERT` and `DEV_TLS_KEY` under HTTPS. Run `mael env reset` in each
  open worktree after you turn it on. See
  [Serve over HTTPS](docs/guide/dev-environments.md#serve-over-https).

- **An agent shows the jig with a marker.** An agent writes `<live-feedback jig="on">`
  while it shapes a visual detail with you, and `<live-feedback jig="off">` after. Until then a dev-server page carries no pill and
  no panel. "Hide jig" in the panel hides it and tells the agent. `mael env start` points each
  service at the orchestrator that `orchestrator_url:` names, through `MAEL_FEEDBACK_URL`. The
  URL names the worktree and the service.
- **Set unmerged work aside with `mael close --trash`.** The branch moves to `trash/<branch>`,
  locally and on origin, its open PR closes with a comment, and the worktree closes. Uncommitted
  changes are committed first. The orchestrator's end-of-work control offers the same as
  "… & trash `<nato>`", behind a confirm.

- **Control a task's dev environment from its node card.** The expanded card and the worktree
  view share one environment control. Its button reads the env state: Stop when every core
  service runs, Start when some or none do. Its menu adds Restart, and a Start or Stop for each
  optional service, such as `ladle`. Each running web-facing service gets its own link: one reads
  "Dev env", more read "Dev env: web · ladle".

- **Sync a worktree from its node card.** The expanded card and the worktree view share one
  sync control. "Sync" runs a plain sync, which aborts on a conflict. Its menu adds
  "Sync & squash" and "Sync & autorepair". `_main` offers "Sync" only.

- **A hovered wire on the canvas draws thicker and darker.** Where wires share a track, the one
  under the pointer stands out along its whole route. It stays lit while the pointer is on its
  cut button.

### Changed

- **Sessions build, then test what matters.** The `design-build-test` skill replaces `tdd`. A
  session breaks the work into modules, builds, then picks tests by risk and writes each at the
  layer that owns its contract. A layout or a script nothing else calls can get a recorded check
  instead of a test. A bug fix still writes its regression test first. A plan's **Seams under
  test** section is now **Test plan**. See
  [Build, then test what matters](docs/guide/multi-agent-workflow.md#build-then-test-what-matters).
- **The production notebook moves to `~/.maelstrom/state`, and the production daemon root to
  `~/.maelstrom/state/daemon`.** The first `mael self setup` moves `state.db`, `tasks/`,
  `desk.json` and `~/.maelstrom/daemons/_main/` there, once. `orchestrator_url:` moves to
  `~/.maelstrom/state/config.yaml`. When it is unset, setup writes it from `dev_host:`, the
  tailnet name or `localhost`, on port 2772.
- **The scheduler is always on.** On Linux it is a systemd timer with `Persistent=true`. The
  `~/.maelstrom/schedule.enabled` marker is gone.
- **Hints say `mael self restart`** where they said `mael self-env start`.
- **A task an agent creates is on the canvas at once.** `mael task add`, `promote` and
  `load-many` now ask the orchestrator server to write the task, and the server puts every task
  it writes on the desk. A document approval's tasks join the desk too. The three commands fail
  when no server answers. `add --run` and `load-many --run` start the agent on the daemon through
  the server; `--run --here` still runs in the current shell. A `load-many --run` launch that
  fails is now a warning, and the command exits 0. See
  [The CLI over the orchestrator API](docs/dev/cli-over-api.md#done).
- **`mael list` and `mael list-all` read the orchestrator server.** They fail when
  `orchestrator_url:` is unset or no server answers. A PR cell that ends in `(stale)` shows the
  last known pull request, because the latest read failed, timed out or stood off for a rate
  limit. A hung `gh` no longer holds the table. `mael --json list-all` now prints the server's
  `Worktree` entities under each project, in camelCase: `name` is now `nato`, and `folder` is
  now `id`. See [Reading `mael list`](docs/guide/listing.md).

- **Dismiss, Terminate, Resume, Launch and new work run on the server.** Each is an operation in
  the console, with its steps and log. A reload no longer loses a Dismiss partway: the server
  stops the agent or ends the worktree, then takes the node off the desk. New work closes as soon
  as you press Save or Start. The server names an empty title or branch, and the node draws
  hatched while it does. A free agent or a Linear plan draws an opening node before its agent or
  task exists. A launch that fails shows on its node, not in the dialog.

- **Edit task opens the task editor in edit mode.** The expanded card's Edit task opens the
  dialog with its fields unlocked. Delete sits on the left of the footer in view and edit mode
  alike. A read-only field has no fill and a dotted border, in a dialog too.

- **A refused push fails the sync.** `mael sync` and `mael sync-all` exit 1 when GitHub
  refuses the push, and print the refusal to stderr. The branch stays rebased. A sync from the
  UI shows the refusal. A branch with no `origin` branch prints `No origin/<branch>; not
  pushed`.

- **The install script migrates the state database.** `mael admin migrate` is removed. The
  project's `install_cmd` is now `bin/install`, which migrates after it installs the Python
  dependencies. So each worktree open, `mael env start` and `mael self-update` migrate with no
  extra step. A worktree migrates the root its `.env` names. If its `.env` names no root, it
  skips and asks for `mael env reset`. For a PyPI install, run `python -m mael_domain.state_db.migrate`.

- **The On desk control in a task list row is a toggle.** A task list row and a node card's
  Follows row show one On desk button with a desk icon. A blue square sits on the desk when the
  task is on the desk. Off the desk, the icon and text are grey and the button has no fill. On hover the icon shows the arrow of the click: down onto the desk, up off it. A click puts the task on the desk or takes it
  off. The bulk bar and the node card's end-of-work control keep On desk and Off desk.

- **The narrow layout is easier to press.** Each button, link and field is 48px high. On the
  deck the top bar is two rows. A pushed screen has one row, the screen strip: Close, the title,
  up to two actions and More. More opens a side sheet with the rest of the screen's chrome, the
  readings and New. A soft keyboard shrinks the screen, so the field being written stays in
  view, and field text is 16px. On a node's detail screen
  each link is a row, and the commands are a bar at the bottom of the screen. The task list and
  the worktree table stack their rows. The host banner now shows on a phone.
- **Buttons are filled pills; chips are outlined.** A button is 32px high, with 12px side
  padding and a 14px label. A primary button is filled in blue. A chip has 10px text in the
  interface font, not the monospace font.

- **A task's status picker sits on the node card's id line** on every layout.

- **A new top-level task gets a short random id.** `mael task add` prints an id such as `k3f9`
  in place of `2026-10-01.14`. A child is `k3f9.1`. Existing tasks keep their ids. `mael task
  list`, `mael task next` and the task list in the orchestrator order tasks by creation time.

- **The Changes tab lists commits oldest first, and keeps its place in a long diff.** The strip
  draws the changed files as a tree, and a click on a file scrolls to it. Prev and Next step
  through the commits. The commit's subject and the file totals stay at the top while the diff
  scrolls.

- **Task naming uses OpenAI `gpt-6-luna`, not `claude -p`.** Set `OPENAI_API_KEY`, or
  `openai.api_key` in `~/.maelstrom/config.yaml`. With no key, a task's title and branch are a
  slug of its prose's first line. In the New work form, Save and Start name an empty title or
  branch through the model. A free agent's Start no longer needs a typed branch.

- **Text fields in the orchestrator grow to fit their text.** New work, task content, the
  comment composer, the deny reason and the request-changes summary grow as you type, and the
  dialog or panel around them scrolls. The deny reason and the summary now take line breaks. The
  conversation input grows to half the screen, then scrolls. The resize handles are gone.

- **The desk buttons say On desk and Off desk.** The node card's "Dismiss" and the bulk bar's
  "Add to desk" and "Remove from desk" are now one pair, each with a desk icon. The arrow of
  the icon is blue for On desk and violet for Off desk. A menu item that joins the desk act to
  another uses the verb: "Terminate & take off desk".

- **Breaking: the project commands moved under `mael project`.** `mael add-project`,
  `mael create-project` and `mael mv-project` are now `mael project add`, `mael project create`
  and `mael project mv`, beside `mael project list`. The old names are removed, with no aliases.
  Update scripts that call them.

- **Scheduled runs start on the agent daemon, with no cmux workspace.** `mael task
  add-scheduled --run` launches each due run as a driven agent, and the orchestrator UI shows
  it. `--cli` opens a cmux workspace as before. `MAEL_HARNESS_TYPE` does not change the
  default.

- **The worktree view's Sync no longer starts a repair on a conflict.** It now runs a plain
  sync. Choose "Sync & autorepair" from its menu for the old behaviour.

- **`/present` gets the reasons of the build commits.** The commit `mael git squash-branch` makes
  now lists the SHA and message of each commit it collapsed. `mael git uncommit-branch` prints the
  SHA and message of each commit it uncommits, so after a squash it prints the build commits.
  `/present` reads them to choose its story commits.

- **The `mael` wheel carries `shared/`.** The install is unchanged: `uv tool install
  sminnee-maelstrom`. `mael install` now finds the shared skills and prompts in an install from
  PyPI, where before it found them only in a git checkout.

- **A local install names `cli/`.** The CLI is now the `cli/` workspace member, so a development
  install is `uv tool install --editable ./cli`. `mael self-update` installs from `cli/` itself.

  An editable install made before this change breaks on its next `mael self-update`. That update
  still runs the old code, which reinstalls the repository root, and the root no longer builds a
  package. Reinstall once by hand, then `self-update` works again:

  ```bash
  uv tool install --editable ~/Projects/maelstrom/_main/cli --reinstall --force
  ```

### Removed

- **`mael self-update`.** Use `mael self update`.
- **`mael install`.** `mael self setup` installs the Claude integration.
- **`mael schedule install|uninstall|status`.** `mael self setup` installs the scheduler,
  `mael self uninstall` removes it, and `mael self status` reports it.
- **`mael admin export-queue`.** `mael self status` reports the queue. `--rebuild` is now
  `mael self setup --rebuild-export`.
- **`mael self-env`.** The orchestrator and the agent daemon are host services: restart them with
  `mael self restart`. For anything else on `_main`, use `mael env … -w maelstrom._main`.
- **The manual `python -m mael_domain.state_db.migrate` after an install.** Setup migrates.
- **`install.py`.** `install.sh` replaces it.
- **The PyPI package `sminnee-maelstrom`.** Install from a GitHub Release instead. See
  [Getting started](docs/guide/getting-started.md).
- **`mael session end` is removed.** A driven agent writes `<end-session>` instead.

### Fixed

- **The Auto-merge switch shows its new state when it stops spinning.** It could show the old
  state for up to a minute after the click. A refused change shows "Failed" with GitHub's
  message. Auto-merge changes no longer appear in the console.
- **A fail-fast gate job that fails tells the agent `gate.failed`.** Tangier ends such a job
  `cancelled`, so the agent got `gate.cancelled` and did not learn which gate failed. Now a
  cancelled job with a failed gate is `gate.failed`. The failure and cancel bodies also name the
  gates that passed and the gates that did not run.
- **The orchestrator UI no longer locks up under load.** A cancelled read now aborts its
  request, so the connection it held is freed. A burst of change notices no longer restarts a
  slow read. A transcript recovers when it lags, when its agent comes back, and after a slash
  command. A new transcript event draws one row, and the Changes tab colours a hunk only when it
  nears the screen.
- **A large diff no longer freezes the orchestrator.** The Changes tab of a worktree with
  hundreds of changed files stalled every client for about a second. The server now parses and
  sends the diff off its event loop.
- **A Codex request that gets no answer fails after 30 seconds.** It used to wait forever.
- **Close on a phone goes to the list.** The screen strip of a pushed screen has Close in place
  of Back. After the attention chip opened several nodes, Back went through each of them before
  the list. Close on a detail goes to the list. Close on a session or a document goes to its
  detail. The browser's Back still goes through the nodes.
- **A side sheet closes on a phone.** Every side sheet has a Close button. A tap on the
  backdrop closes a dialog on iOS Safari.
- **Taps work after the keyboard closes on a phone.** In home-screen-app mode, iOS could leave
  the page scrolled after the keyboard closed, and taps then missed Close and other buttons
  until the app restarted. The page scroll now goes back to 0 when no field has the focus.
- **A half-answered question survives a tab switch.** The question prompt holds the chosen
  options, the Other text and the step, also across a reload. Answer, Decline and Decline &
  stop clear it once they succeed.

- **A plan-mode build task draws as Plan until its plan is approved.** Its card, tabs and
  document drew Build while the agent wrote the plan. They now switch to Build when you approve
  the plan.

### Added

- **A task node's card lists what its task follows and what follows it.** The expanded card has
  a Follows group and a Followed by group, direct and indirect, nearest first. Each row has the
  task list's On desk toggle, so a related task joins the desk without a trip to the task list.

- **Resume a terminated or crashed agent from its node card.** Once an agent has exited, its node
  card offers Resume in place of Terminate. Resume starts the agent again under its own id, with
  its conversation, as `mael agent resume` does.

- **Review collapses a branch into a commit rather than an unstaged tree, and can read only the
  new work.** `mael git squash-branch` collapses the branch into one commit and leaves it
  committed, so a stray `git reset --hard` cannot destroy the work and a parallel agent reading
  the tree sees an ordinary branch. `/code-review` runs it in place of `mael git uncommit-branch`,
  which is now `squash-branch` plus a reset and keeps its old role in `/present`.

  Both commands take a scope. `--local` collapses only the commits that were never pushed, so
  re-reviewing a branch whose PR is already open reads the new work alone instead of re-reading
  what already merged. The already-reviewed commits keep their own subjects. A `--local` collapse
  refuses when the unpushed commits hold a `fixup!` aimed at an already-pushed commit, which the
  collapse would otherwise silently discard.

  **`mael gh has-pr`** reports whether a branch has a pull request, as an exit code: 0 has one,
  1 has none, 2 could not tell. The third is what lets review pick a fresh pass over an additive
  one without an unauthenticated `gh` being read as "no PR".

- **The Compact button shows the compaction start and finish.** It stays busy for the whole
  compact rather than clearing when the relay is accepted. The session header's context figure
  falls as soon as the compact ends, instead of waiting for the agent to speak again. The
  transcript draws a rule where the boundary fell. A compact the agent refuses — too short a
  conversation — reports an error rather than spinning. The summary the compact carries over
  folds away under the rule instead of filling the transcript.

- **Plan a Linear issue from the orchestrator's New panel.** Choose the Linear kind, pick an
  issue from the current cycle, and Save or Start writes the same planning task
  `mael linear plan` writes. The kind shows only for a project whose `.maelstrom.yaml` sets
  `linear.team_id`.

- **`/present` re-cuts a finished branch into story commits, and joins the finishing sequence.**
  Once the branch is reviewed, the pass squashes it and partitions the final diff into one commit
  per design decision, each explaining the decision in its body. The reviewer then reads the
  change as a story on the PR's Commits tab. The chronological commits are kept under
  `refs/mael/history/<branch>/<stamp>`, which is the undo, and the final tree always equals the
  tree the branch already had.

  **`/code-review` now reviews the working tree, before present rather than after it.** It
  uncommits the branch, splits the review by concern — design, tests, security, prose — and
  applies each finding as a plain edit. Present then partitions reviewed code, so the story the
  PR tells is the one whose review points are already addressed. Reviewing a tree needs no fixup
  commits, no `reviewed` git notes and no eight-commit cap. All three are gone, with
  `mael doctor`'s `notes.rewriteRef` check.

  The flow becomes commit, write `.drafts/pr.md`, `/code-review`, commit the fixes, `/present`,
  PR push, close the task, `/watch-pr`. Build commits are working history, so commit as often as
  you like while building and `wip:` is fine. Present runs once per task and never during Land;
  fixups belong to Land, on a branch that already carries story commits.

- **The agent daemon has its own command, `mael-agent-daemon`.** The published `mael` package
  does not include the daemon, so run it from a maelstrom checkout with
  `uv run mael-agent-daemon`. The `agent-daemon` service in `.maelstrom.yaml` runs
  `uv run mael-agent-daemon serve`.

- **The orchestrator server has its own command, `mael-orchestrator`.** `mael orchestrator` is
  gone, and the published `mael` package does not include the server. Run it from a maelstrom
  checkout with `uv run mael-orchestrator serve`. The `orchestrator` service in `.maelstrom.yaml`
  runs that command. The web app moved from `web/` to `orchestrator-ui/`.

### Fixed

- **An agent in `_main` resumes.** Maelstrom now names Claude's project directory the way Claude
  does: every character that is not a letter or a digit becomes `-`. Before, every resume of an
  agent in `_main` exited 1. `mael mv-project` and the worktree memory symlink also find the right
  Claude directory now, for `_main` and for any path with `_` or other punctuation.

- **Work on the main branch opens `_main`.** "Start free agent" from `_main`'s Worktree card, and
  `mael add main`, failed because git refused a second worktree for `main`. They now use `_main`,
  and do not rebase it.

- **A full-size image keeps its shape.** The lightbox shows a picture at its own size, or
  smaller to fit the screen, and never stretches it. Before, a small screenshot grew to the
  screen width and lost its ratio.
- **Images in a task and in your messages now show.** An image in a task shows as a thumbnail
  on its node card, and an image in a message you sent shows in the transcript. A click opens
  it full size. Before, neither picture loaded.
- **Suggest in New work names the work and leaves planning alone.** On a task it fills the title
  and branch, and the Planning level stays where you left it. A free agent now has Suggest
  beside Branch too, which fills the branch and leaves Mode unchanged.

- **Terminate and Resume on a node card no longer get stuck.** Terminating an agent the daemon
  has already lost now shows it exited, where before every click failed. A resumed agent goes
  live at once and stays live, where before its card kept offering a Resume the daemon refused.

- **`mael env start` repairs a half-started environment instead of refusing it.** It starts
  what is declared and not running, and leaves running services alone, so a second start is
  harmless and a service whose process died comes back. Starting a service that is already
  running is no longer an error.

  A shared service counts as running when it runs for any worktree. One the project's record
  does not hold now starts on the next `mael env start`; before, it could never start, and
  the only way out was to stop every worktree using the project's shared services. Starting
  shared services one at a time wrote such a record, so this did not need a service declared
  after the fact.

  `mael env status` tags a declared shared service that never started `(shared)`, as it
  already tags an optional one.

### Removed

- **The `— stopped` marker in `mael list` and `mael list-all`.** The SESSION column now shows
  the live session count or blank, and no longer tells a never-run worktree from one that ran
  and stopped. Answering it parsed every task file in the project — 2.37s of a 4.10s
  `mael list-all` — and only the two tables read the answer; the orchestrator discarded it.
  Run `mael agent list --stopped` for the sessions you can resume.

- **Session tracking is gone: the registry, its MCP channel, and its eleven hooks.** A Bun MCP
  server ran beside every session and wrote a file under `~/.maelstrom/sessions`, and eleven
  hooks in your global `settings.json` kept it current. Nothing load-bearing read it: liveness
  has come from the process table for some time, and what a driven agent is doing comes from
  the agent daemon. The channel also shipped only in a git checkout, so on a `uv tool install`
  it could never start.

  **Run `mael install` once after upgrading.** It clears the stale `mael-session` MCP entry
  from `~/.claude.json` and the `mael session record` hooks from `~/.claude/settings.json`,
  which would otherwise keep launching a command that no longer exists. Hooks you added
  yourself are left alone.

  `bun` is no longer a prerequisite. `mael session record`, `mael session-channel` and
  `mael install --no-monitor` are gone. `mael session list` keeps its rows but drops the
  `STATE` and `AGE` columns, and `mael session info` drops its `state`, `age` and `model`
  fields. Only the registry could fill those — `mael agent list` reports agent state, including
  what a waiting agent waits on.

- **A task no longer closes itself when its session ends.** That was the `SessionEnd` hook's
  doing, and it went with the rest. Close a task with `mael task status done` — the
  task-completion flow already requires this. If a session dies before it gets there,
  `mael task reconcile --fix` finds the task and closes it.

- **`mael status set` / `mael status clear`.** The cmux status line never found a use.

- **`mael claude`.** It was a duplicate of `mael open` and the name had stopped being true: the
  default harness is the daemon, and `--opencode` launches something that is not Claude at all.
  Use `mael open`.

### Added

- **The orchestrator server says what it is doing.** It writes timestamped logs to stderr, which
  `mael env logs orchestrator` tails. `--log-level` sets how much; the default is `info`, which
  names every command the server shells out. See
  [orchestrator-server.md](docs/dev/orchestrator-server.md).

- **An agent can show you a picture.** It writes `<image src="docs/shot.png" alt="What it is">`
  in a message, and the picture appears where it wrote it. A file outside its worktree, or one
  that is not there, is refused and the message says so.

- **Two gates find code nothing calls.** `bin/lint` runs vulture over the Python, and
  `bin/knip-check` runs knip over `web/`. See [dead-code.md](docs/dev/dead-code.md).

### Removed

- **Ten unused symbols.** Nothing referenced any of them. The functions `get_pr_url` and
  `get_pr_number_for_branch` (`github.py`), `create_attachment` (`integrations/linear.py`),
  `has_root_worktree` (`worktree.py`) and `of_kind` (`agent_reconcile.py`); the constants `TYPES`
  (`branch_name.py`) and `PR_STATES` (`github_model.py`); the `PortSpec.container` field; and the
  web exports `emptyWorldView` and `questionItem`.

### Changed

- **A session says how full its context is, not how many tokens it has summed.** The header and
  the TUI footer reported a total over every turn, which re-counts the cached prompt each time: a
  session holding 23k of context read as 69k after three short turns, and the number ran past any
  window. Both now report the context, which falls when the agent compacts, and the cost beside it
  says how much work the session has done. A live agent also no longer reads nothing at all — the
  orchestrator read those numbers once, when it adopted the agent, so one launched through it
  stayed at zero until its first turn ended.

- **The orchestrator's side panel opens wider, and prose reads on a longer line.** The panel opens
  at half the window rather than 460px, and stays at half as the window resizes until a drag sets
  its width; the session header spends that width on one row instead of two, folding back to two
  when the panel is dragged narrow. The reading
  measure goes from 66ch to 72ch.

- **A service restart appends to its log rather than truncating it.** A service that died left
  nothing to read, because the restart that followed wiped the log of the crash that caused it.
  A restart rolls the log over at 20 MB, keeping the previous file as `.log.1`.

- **The orchestrator answers while it reads.** It shelled out for worktrees, PRs and sessions on
  one thread, so a read of every project — 19s on a large machine — blocked every request behind
  it. Those reads now run on its event loop, and the projects are read together.

- **Reopening a worktree rebases it.** `mael add` and `mael task run` already rebased a worktree
  they created or recycled. A worktree that already held the branch was left as it was, so the
  session started on stale code. A reopen now rebases too. That rebase does not push, and it
  leaves `fixup!` commits alone.

- **`mael git squash` is now `mael sync --squash --no-push`.** `mael sync` gained `--no-push`,
  which rebases the branch and leaves the remote alone. `--no-push` is rejected with `--close`,
  because deleting the remote branch is a push. **To upgrade:** replace `mael git squash` with
  `mael sync --squash --no-push`.

- **`mael admin install` excludes `mael task` from the Claude Code sandbox.** The launch verbs
  reach the agent daemon socket, the port allocations and a sibling worktree, which a sandbox
  denies. Without the exclusion a session cannot start the next task in its own chain. The
  install merges into `sandbox.excludedCommands` and leaves the rest of the file alone.

- **A denied socket connect no longer reads as an absent daemon.** Where a sandbox refuses the
  connect, `mael agent` names the denial and the socket path. It used to say "No agent daemon
  on \<root>" and tell you to start a daemon that was already running. `mael-agent-daemon gc`
  now stops on a denial instead of killing the agents that daemon holds.

- **An image in a message is a thumbnail.** Every picture the orchestrator UI shows, including one
  you pasted, is capped and opens full size on a click. A screenshot used to render at full size
  and push the words off the screen.

- **Stacking is opt-in.** `mael add` bases a new branch on `main` and leaves the stack tip where
  it is. It used to move the tip to each new branch, so the next worktree stacked on the last
  one. Move the tip with `mael stack-tip <branch>`, or pass `--base`, to stack. A project whose
  tip was left on a feature branch still stacks until `mael stack-tip main` resets it.

- **One daemon root replaces three variables.** `MAEL_AGENT_ROOT` names the one directory a
  daemon owns — its socket, lock, pid file, log and `agents/` spawn records — and replaces
  `MAEL_AGENT_SOCKET`, `MAEL_AGENT_LOG` and `MAEL_AGENT_SPEC_DIR`. The old `sockets/` and
  `agents-*` directories are abandoned, not migrated. Three independent paths let a daemon be
  pointed at one directory's records over another's socket, which is how two daemons came to
  spawn the same agents.

- **One owner per daemon root: the environment whose `.env` names it.** `mael self-env start`
  runs the everyday daemon on `~/.maelstrom/daemons/_main`, and `mael env start` runs a
  worktree's own. Both run `uv run mael-agent-daemon serve` as an ordinary service, so a daemon's
  lifetime is its environment's, and `mael self-env restart agent-daemon` is how one picks up new
  code. `MAEL_AGENT_ROOT` has no default: `serve` exits 2 without it, and every other
  `mael agent` command says which root it looked for. `mael self-update` puts the everyday root
  into the `mael` on your PATH, so a bare `mael agent list` still reaches it, and a daemon passes
  its own root to every agent it starts, so a session's `mael agent` commands reach the daemon
  that runs it. **To upgrade:** add `MAEL_AGENT_ROOT` to the project root's `.env`, run
  `mael self-env reset` and `mael env reset`, then
  `mael self-env start`. Agents held by the old daemon on `~/.maelstrom` are not migrated —
  `uv run mael-agent-daemon gc --all-roots` clears what they leave behind.

### Added

- **Attach an image to what you send an agent.** The chat box, the new-work form and the task
  editor all take an image, pasted from the clipboard or picked from a file. A message to a
  running agent carries the picture to the model on the turn it is sent, so you can paste a
  screenshot and ask what is wrong with it. Images are at most 5 MB, in PNG, JPEG, GIF or WEBP.

- **The desk shows when an agent last spoke.** A node card prints the age of the agent's last
  message beside the "Now" heading, and colours it once a working agent has been silent ten
  minutes. The session transcript grows a time gutter down its left edge, marked only where the
  clock moved. The daemon stamps each event with when it happened, so a reattach replays the
  history with its own times instead of dating all of it to the moment of reconnection.

- **No lost agents, no duplicates, no strays.** A daemon start now reconciles its spawn records
  with the process table before it resumes anything: a child that outlived a dead daemon is
  killed and its record resumed once, a second `claude` on a session a record owns is killed, the
  older of two running records on one session is retired, and a record whose child is gone with
  no shutdown recorded is written off as `exited`. Each record names its child's pid, its start
  time and what it was doing at the last shutdown; an agent that was idle comes back without the
  resume nudge. Every child runs in its own process group, and stopping one takes its hooks, MCP
  servers and tool shells with it. `mael-agent-daemon list` shows every record with its pid,
  whether that pid is alive and whether the daemon holds it; `mael-agent-daemon reconcile` says
  what `gc` would do; `mael-agent-daemon gc` does it, with `--all-roots` to clear what no daemon
  root claims. A stopped restored agent no longer crashes the handler, a resume keeps the
  record's opening prompt, and a daemon that misses its start deadline is sent SIGTERM so it stops
  the agents it already restored.

- **The daemon says which code it is running.** `mael-agent-daemon status` names the daemon
  serving a socket: its process id, version, spawn-record directory, start time, agent count, and
  the worktree its code was imported from. A daemon holds the modules it imported at start, so a
  command from one worktree is often served by another worktree's daemon — which has produced a
  bug that looked like the feature under development. `mael self-env restart agent-daemon`
  replaces the `pkill` and `rm` that fixing it used to take.

- **Every environment runs its own agent daemon.** A worktree that runs orchestrator/web to test
  a change to the agent protocol should not drive the agents another environment holds. Declare
  an `agent-daemon` service in `.maelstrom.yaml` running `uv run mael-agent-daemon serve`, and put
  `MAEL_AGENT_ROOT=~/.maelstrom/daemons/${WORKTREE}` in the project root's `.env`, which every
  worktree's `.env` is substituted from. `mael env start` gives that environment a daemon of its
  own, and `mael env stop` takes it and its agents away again.

### Removed

- **Nothing auto-starts an agent daemon.** No `mael agent` command, session launch or
  orchestrator poll starts one, and `MAEL_AGENT_NO_AUTOSTART` is gone with the behaviour it
  turned off. Auto-start let whoever noticed a missing daemon first choose the code every session
  on the machine then ran: a worktree's orchestrator replaced the everyday daemon with that
  worktree's test code four times in a row, and restarted it within one poll of a deliberate
  `kill -9`. A missing daemon is now an error naming the root and the two commands that start one.

- **`--root` on every daemon verb and on `mael orchestrator serve`.** The root comes from
  `MAEL_AGENT_ROOT` alone, so a daemon cannot be started on a root its environment does not own.

### Fixed

- **One daemon per socket, enforced by a lock.** The liveness check before the bind was a
  check-then-act, so two daemons could both find a socket free; the loser then bound a path no
  client could reach while it still held its children. An exclusive lock beside the socket, held
  for the daemon's life, closes that window.

- **A subagent is an agent of its own.** The agent daemon keeps each subagent's events apart
  from its parent's, under a dotted id (`X.1`, `X.1.1` for a nested one). `mael agent list`
  shows subagents under their parent with `parent` and `description` columns; `show` and `tail`
  take a dotted id, and `show` on a parent ends with a `Subagents:` table. In the orchestrator
  UI a parent's session tab lists its subagents, each opening as a read-only tab of its own,
  and the parent's transcript shows one `Agent` call and none of the chatter under it.

- **A task leaves the desk from its own node.** The expanded card of a task now offers
  "Remove from desk", the label its task list row already uses, so finished work is cleared
  where it is seen instead of from the other view. The control is absent while the task's agent
  is live.

- **A loaded skill folds behind its name.** Loading a skill injects the whole skill file as a
  user turn, which filled the transcript. The orchestrator UI now shows one collapsed row
  naming the skill, which opens to the body; `mael agent attach` prints the name alone.

### Fixed

- **A message sent to an agent shows in its transcript.** A message from the orchestrator GUI
  or `mael agent say` opened a turn the transcript showed as the agent answering nothing. The
  daemon now starts the child with `--replay-user-messages`, which Claude Code 2.1.261 needs
  before it echoes a stdin user turn.

- **A busy agent no longer freezes at `processing`.** A very long line on the child's stream
  could overrun the daemon's read limit, after which the agent's state stopped being updated
  and `list`, `show` and the orchestrator UI all went on claiming `processing` for an agent
  that was in fact waiting on a question. An over-long line now costs only that event, showing
  as a gap in the transcript, and any other read failure ends the agent — with a log line —
  rather than leaving it stuck.

- **An agent is followed once, however many callers adopt it.** A launch and the agent poll
  could both reach one new agent, and the second watch replayed the same backlog into the same
  transcript. Every message in the orchestrator UI drew twice.

### Changed

- **A task command may carry arguments.** `--command "impeccable shape"` runs a skill with its
  argument, and the task draws a phase for it. The task editor suggests the common ones.

- **An approved plan puts the agent into auto.** Approving a plan review moves the agent to
  `auto` mode, so it carries the plan out instead of asking about each edit. A child that
  refuses the mode does not undo the approval: `mael agent approve` prints a warning and the
  plan stays accepted.

- **The new-work form chooses a mode and a model.** A free agent now names its permission mode,
  starting on `plan`. Model is a dropdown of `opus` and `fable` on both the new-work form and
  the task editor, rather than a free-text box. The editor shows an unset model as "not set",
  so a task stays unpinned, and a task that names no model launches on `opus`.

- **Tool cards start folded.** Every tool call in a session tab is a one-line summary until
  clicked, whatever the tool.

- **Every session launches through the agent daemon.** `mael add`, `mael open`, `mael claude`,
  `mael task run` and `mael task next --run` now start a driven agent, and pane 0 runs
  `mael agent attach <id>`. Ctrl-C in the pane detaches and leaves the agent running; the
  session appears in `mael agent list` and in the orchestrator UI. Pass `--claude` for the
  previous pane runner. `mael task run --here` still runs `claude` in the current shell. A
  shell inside OpenCode still defaults to `opencode`; `CLAUDECODE=1` no longer selects a
  harness, because every mael-launched session sets it.

- **`mael close` stops the daemon's agents.** It asks the daemon to stop the agents running in
  the worktree before it signals any `claude` pid, so a closed worktree no longer leaves an
  agent recorded as crashed in `mael agent list --all`.

- **The orchestrator UI reads the world over REST.** The server serves every table under `/api`,
  sends change notices on one stream, and streams each open agent's transcript on a socket of its
  own with a resume cursor, so a reload fetches slim task rows instead of one snapshot holding
  every task's text, and a dropped connection shows a banner over the last known state instead
  of an empty canvas. Every control that sends a command shows its own pending and failed state.
  The in-browser fake backend and its FAKE chip are gone; the app runs against a server only.
  `VITE_ORCHESTRATOR_URL` is no longer read: the web dev server proxies `/api` to
  `ORCHESTRATOR_URL` instead.

- **The agent daemon's attach stream is gapless.** Every event it records carries a `mael_seq`,
  the backlog marker names the agent's `epoch` and the seq it reached, and `attach` takes `from`
  and `epoch` to replay only what a client missed. Events a client cannot see any more — a ring
  that rolled past its cursor, a queue that overflowed — arrive as a `mael_truncated` marker with
  the count, which the orchestrator shows as a gap in the transcript and `mael agent tail` prints
  as a line. A daemon restart is a new epoch, so a cursor from before it is ignored.

### Added

- **A task's status is settable from its card.** The expanded node's state strip carries the same
  status picker the task list has, so a decision taken on the canvas does not need a trip to the
  list. With the picker open, Esc closes the picker and leaves the card open. A free agent has no
  task, so its card has no status control.

- **Driven agents survive a crash.** A driven agent writes a normal Claude session transcript, so
  `mael agent resume ID` starts an exited agent again under its own id, with the conversation it
  had. `--text TEXT` replaces the default first turn. A daemon start resumes every agent that was
  running when the last daemon died, so restarting the daemon to pick up new code costs nothing.
  `mael agent stop ID` keeps the agent's spawn record but stops it being brought back, so a
  deliberately stopped agent stays resumable. The daemon keeps one spawn record per agent under
  `~/.maelstrom/agents/`, overridable with `MAEL_AGENT_SPEC_DIR`.

- **`mael agent list --stopped` names every session you can resume.** `mael agent resume ID` needs
  an id, and nothing printed the id of a session that had stopped. The listing reads Claude's own
  session transcripts for what each session was doing, and each spawn record for how to start it
  again. `--all` shows running and stopped together, and `-w PROJECT.WORKTREE` or `--project NAME`
  narrows the listing to one place.

- **The desk.** The orchestrator canvas draws the work on your desk, not every task in the world.
  A new task list view lists every task, with filters for status, project, branch and text, and
  each row adds its task to the desk or takes it off. Launching a task from the UI puts it on
  the desk. The desk is kept at `~/.maelstrom/desk.json`, so it survives a restart.

- **Every running agent is on the canvas.** Anything running is drawn whether or not you put it
  there, and joins the desk by itself. An agent you started by hand in a worktree, with no task
  behind it, draws as its own node named after the worktree it runs in. The desk entry outlives
  the agent, so stopped work stays on the canvas until you dismiss it from its card. The task
  list still lists tasks only.

- **`mael agent show ID`.** Prints one agent in full: what it last said, every option of a
  question with its description, the plan text of a plan review, and the command that answers
  the wait. `--json` emits the detail as JSON. Works on an exited agent.

- **`mael agent tail ID`.** Prints an agent's events and stops, without driving it. `-f` keeps
  streaming. The read-only half of `mael agent attach`.

- **The agent daemon starts on demand.** The first `mael agent` command that needs a daemon
  starts one, in its own process group, logging to `~/.maelstrom/agent-daemon.log`.
  `MAEL_AGENT_NO_AUTOSTART=1` turns that off; `MAEL_AGENT_LOG` moves the log.

- **`last_message` column on `mael agent list`.** What each agent last said, cut to one line.

- **`args:` on a container service.** A container service in `.maelstrom.yaml` can pass
  arguments to its image, e.g. `args: ["-c", "max_locks_per_transaction=1024"]` to raise a
  Postgres lock limit.

- **Optional services.** A service in `.maelstrom.yaml` can set `optional: true`.
  - `mael env start` skips it; `mael env start ladle` starts that one service alone.
  - `mael env stop ladle` and `mael env restart ladle` take a service name too.
  - Optional services still own their declared ports, so marking one optional never
    renumbers the services after it.
  - A service cannot be both `optional` and `shared`. Named services need a `services:`
    block; a Procfile project reports an error.

- **`/code-review` reviews prose with its own sub-agent.** Alongside the per-commit code
  reviewers, one further sub-agent reads the whole branch's comments, docstrings and documents.
  It sweeps the repo for the same explanation written in several places, and names which copy to
  keep. Prose no longer competes with architecture findings for a commit reviewer's attention,
  and duplication that spans files is now visible. The agent is skipped on a branch that changes
  no prose. A cut in a file the branch never touched is raised with you, never applied silently.

- **opencode compatibility.** Shared skills now set `opencode/slash: true` in their frontmatter,
  so they appear in opencode's interactive `/` command catalog (opencode registers skills from
  `~/.claude/skills` but only lists them when the flag is present). `mael add` and worktree
  reuse also generate a gitignored `AGENTS.md` per worktree — the same content as `CLAUDE.md`
  with `@` imports inlined — because opencode reads only `AGENTS.md` and does not resolve
  `@` imports.

- **Read a task's status.** `mael task get-status [ID]` prints the status word by itself, and
  falls back to `$MAEL_TASK_ID` like the other task commands. `mael task current` prints the
  session's task as `ID:STATUS`, for a shell prompt or status line: it prints an empty line and
  exits 0 when there is no task, so a prompt keeps rendering wherever it runs.

### Changed

- **`mael env start`, `stop`, `restart` and `logs` take a service, not a worktree.** Their
  argument named a worktree before. It now names a service, and the worktree moves to
  `-w`/`--worktree`, defaulting to the current directory as it always did. One argument cannot
  mean both: maelstrom would have had to read `.maelstrom.yaml` to tell `ladle` the service from
  `ladle` the worktree, and reject any name that was both.
  - `mael env start myproject.b` becomes `mael env start -w myproject.b`.
  - `mael env logs myproject.b web` becomes `mael env logs web -w myproject.b`.
  - `mael env status`, `reset`, `open` and `list` still take a worktree target.

- **The five slash commands are now skills.** `/plan-task`, `/plan-next-step`, `/reopen-branch`,
  `/resolve-rebase-conflicts` and `/watch-pr` moved from `shared/commands/` to `shared/skills/`,
  and `mael install` now links them into `~/.claude/skills/` instead of `~/.claude/commands/`.
  You type them exactly as before. This makes them visible to opencode, which reads global skills
  from `~/.claude/skills/` but reads commands only from its own directory. After upgrading, delete
  the five stale links left under `~/.claude/commands/` — `mael install` no longer visits that
  directory, so it cannot clear them for you.

- **`mael list` is roughly twice as fast.** On a project with 6 open and 12 closed worktrees it
  went from 7.5s to about 3s. Two lookups that ran once per worktree now run once per project:
  the pull request lookup is a single GraphQL query for every open pull request, and the
  closed-worktree check is a single `rev-list`. The table is unchanged. When the batched pull
  request lookup fails, each branch falls back to its own lookup, so a failure costs one blank
  row rather than a blank column.

### Deprecated

- **`mael env status`, `reset` and `open` take the worktree with `-w`,** like `start`, `stop`,
  `restart` and `logs`. The positional `TARGET` still works, but prints a deprecation warning.
  Giving both is an error. `mael self-env` refuses `-w`, because its target is fixed.

## [0.1.2] - 2026-08-11

### Added

- **Published to PyPI as `sminnee-maelstrom`.** Install with `uv tool install sminnee-maelstrom`,
  or run it without installing via `uvx sminnee-maelstrom <command>`, instead of installing from
  the git URL.
- **The task notebook.** `mael task` is a git-backed notebook of agent work. Each task is a
  markdown file holding a plan, and launches exactly one Claude session. Tasks chain with
  `--follow` and `--follow-end`, group under a `--parent` that gives the chain one branch and one
  pull request, and carry a priority, a model, a mode and a branch. `mael task next --run`
  advances the chain, taking the current branch into account; `mael task load-many` creates a
  whole chain from a plan file, and `--run` launches every task in the batch that is not blocked.
  A task parked in `blocked/` never launches and is hidden from the default `mael task list`,
  which `--all-todo` reveals. A task closes automatically when its agent session ends.
  Supporting commands: `list`, `add`, `rm`, `update`, `edit`, `prompt`, `status`, and `reconcile`.
- **Scheduled tasks.** A task parked in `template/` with a `schedule` becomes a recipe that fires
  on its own. `mael schedule install` sets up the hourly launchd agent — no sudo needed, because
  launchd runs a job missed during sleep on the next wake by itself. `mael schedule status`
  explains why a run did or did not happen, and each firing is timestamped in `schedule.log`.
  Scheduled runs inherit their template's branch and root their own chain. Schedule matching and
  the date in an inferred task id both follow the machine's local timezone, not UTC.
- **cmux workspace integration.** Sessions run in a named cmux workspace with a fixed three-pane
  layout — the Claude session, a shell, and browsers. Maelstrom creates the workspace on
  `mael add`, opens browsers on `mael env start`, closes them on `mael env stop`, and closes the
  workspace on `mael close`. Pull request URLs reuse an existing browser pane rather than opening
  another one or stealing focus. `mael add` on a branch that is already open joins its live
  workspace instead of recycling a worktree. `mael status set`/`clear` drives the cmux status
  line.
- **Session tracking.** `mael session list` shows live sessions, established from the running
  `claude` processes rather than from a state file. A task resolves to a deterministic session
  id, so maelstrom refuses to launch a task that is already running, can resume a stopped
  session, and can tell a task that never ran from one that finished.
- **Dev environment commands.** `mael env restart` and `mael env reset` join `start`/`stop`;
  `reset` regenerates `.env` files after a port change. Services are declared as structured
  `services:` entries in `.maelstrom.yaml`, with `engine:` support for docker and
  apple-container. Shared services start once per project rather than once per worktree.
- **Project management commands.** `mael create-project` starts a new project from scratch and
  `mael mv-project` renames one, alongside the existing `add-project`.
- **Git commands.** `mael git status` prints a compact summary, `mael git squash` runs an
  autosquash rebase without pushing, and `mael git merge` merges a branch back to main locally.
  `mael sync` gained `--abort`, `--close` and `--squash`.
- **`mael doctor`.** Checks the local setup and reports what is wrong with it.
- **`mael wiki`.** A cross-project wiki of development patterns, stored in the same git-backed
  store as the task notebook.
- **Linear commands.** `mael linear plan` turns an issue into a planning task and runs it,
  `create-task` files a standalone backlog issue, `edit-plan` updates a multi-session plan in
  place, and `set-status` replaces the old `complete-task` with the full
  `planned | in-progress | done` transition set. Task lifecycle actions sync status to Linear
  automatically, and images in a Linear description are copied into the task repo so they survive
  offline.
- **Sentry commands.** `mael sentry resolve-issue` closes an issue once it is confirmed fixed, and
  `list-issues` gained a `--since` window filter.
- **UptimeRobot commands.** `mael uptimerobot status` answers whether anything is down now, and
  `outages` investigates recent incidents.
- **`mael slack post`.** Posts a message through a webhook, rendering Markdown and splitting long
  posts across several blocks.
- **Pull request tooling.** `mael gh create-pr` gained `--progress` for multi-session work,
  `--wait` to block on CI, `--wait-for-review` to block on a reviewer, and `--squash` to
  autosquash fixup commits as it rebases. `mael gh read-pr` takes `--wait` and
  `--wait-for-review` too, and shows every comment, split by whether it predates the most recent
  push.
- **`mael close --wait` and `mael close --force`.** `--wait` closes the worktree once its pull
  request merges; `--force` closes with incomplete work, committing it as `wip: uncommitted
  changes` rather than discarding it.
- **Skills.** `/code-review` reviews a branch one commit at a time against a shared review guide,
  skipping commits it has already reviewed and capping each run at eight. `/watch-pr` takes CI to
  green on its own. `/review-project-hygiene` audits a project against a hygiene checklist. Five
  general-purpose skills and a `writing-for-humans` skill ship alongside them.
- **Secret handling.** Files holding secrets are written 0600 inside a locked transaction, and
  `mael doctor` reports any that are not.

### Changed

- **Sentry configuration keys are nested.** `sentry_org` and `sentry_project` in `.maelstrom.yaml`
  become `sentry.org` and `sentry.project_id`, matching the Linear block. An existing config needs
  updating by hand.
- **Sessions launch only through the cmux socket.** There is no implicit fallback to running
  Claude in the local shell — a session you cannot watch is worse than a failure. `--here` is the
  deliberate escape hatch for a local run.
- **`mael open` launches Claude**, not an editor. `mael ide` opens the editor and `mael env open`
  opens the app. `mael add` no longer opens VS Code by default.
- **New tasks default to plan mode.** A bare `mael task add "…" --run` opens a planning session.
  Use `--mode auto` for an unattended execute session, or `--mode normal` to be prompted per
  action.
- **Pull request titles** use the `(Fixes ISSUE-ID)` suffix instead of an `[ISSUE-ID]` prefix.
- **Branch names are generated from the task title** rather than from the worktree, and the first
  child of a parent inherits the parent's branch so a chain lands as one pull request.
- **Closing or removing a worktree stops its environment first**, so services are not left
  orphaned, and `mael close` also stops any Claude session running in it.
- **`mael add` prints the app URL** instead of dumping the whole generated `.env`.
- **Worktree `.env` files keep their source template.** `$VAR` references are resolved at write
  time and the original text is preserved in a `# source:` comment, so values can be re-resolved
  when ports change. New variables added in a worktree are copied back to the project `.env`.
- **Claude Code memory and settings are shared across worktrees** through symlinks, and each
  worktree gets a generated `.claude/CLAUDE.local.md` instead of an edited `CLAUDE.md`.
- **`mael list` drops the IDE column** and reconciles state from session discovery.
- **Project roots use `core.bare=true`**, which removes a phantom worktree entry, and main is
  checked out into `_main` rather than into the `alpha` worktree.
- **Documentation was overhauled.** `CONTEXT.md` is now the domain glossary, `docs/guide/` and
  `docs/reference/` cover the workflow and the full command and configuration surface, and
  `docs/dev/` covers architecture.

### Removed

- **`mael review-prepare`** and the `/review-branch` skill, both replaced by `/code-review`.
- **`mael linear complete-task`**, replaced by `mael linear set-status`.
- **The `claude()` shell wrapper.** Maelstrom no longer installs it.
- **`project-skeleton`** and `learn-project-structure`, replaced by `/review-project-hygiene`.
- **`mael gh download-artifact -o/--output`**, now that downloads always go to `$TMPDIR`.

### Fixed

- **`mael linear release` releases every unreleased issue.** It passed no page size to Linear, so
  it silently promoted only the first 50 and reported that count as the whole job — the failure
  only appearing at the scale where the command matters. It now paginates, gained `--dry-run`, and
  continues past a single failing issue while still exiting non-zero.
- **`mael self-update` re-installs dependencies after pulling.** It previously ran `git pull`
  without re-resolving them, so an update that added a dependency left the environment missing the
  package and every command importing it failed with `ModuleNotFoundError`.
- **`mael gh download-artifact` writes to `$TMPDIR`** rather than the current directory. The
  `-o/--output` option is gone, and the extracted files are listed after the download.
- **Full pull request review comments are shown** instead of being truncated to 100 characters.

## [0.1.1] - 2026-02-28

The first published release. It predates this changelog, so its contents are not itemised here.
