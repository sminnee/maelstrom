---
name: mael
description: Git, task, PR, dev environment, Linear, Sentry, UptimeRobot, and AWS SSO login workflow for maelstrom projects. Load before git work or dev environment work.
---

# Maelstrom workflow

Use `mael --help` for the command surface. Prefer `mael` over raw `git` or `gh`. Network commands need the approved unsandboxed path. Read-only git does not. Mael owns the branch: never create, switch, or check out one.

If network access reports an empty SSH agent, diagnose with `ssh-add -l`; the user must reload it. A recycled branch is normal: `mael sync` rebases onto `main` and `create-pr` can open a new PR after an old one merged. If old or merged commits look wrong, ask rather than making a branch.

## Reference files

- Read [dev-env.md](dev-env.md) before you add or change a service, a port, a `.env` value, or a dev URL, and before you run a command that needs a secret.
- Read [jig.md](jig.md) before you add the jig to a project, or before you turn a confirmed Monkeypatch into source.
- [verification.md](verification.md) is read from step 1 of "Completion".

## Tasks and planning

`mael task` is the plan of record. A chain shares its parent, branch, and PR. `--follow` and `--follow-end '*'` set order. Planning sessions draft and promote tasks; each task plans its own content in plan mode, then builds it. Use `mael task next --run` to advance.

When an approved plan has a "First step: create the follow-up tasks" section, do that step before any other work.

When the work touches another project, follow the "Cross-project work" section of `planning`'s task-chains.md.

Use `mode: plan` for tasks and `mode: normal` for a `plan-next-step` tail. For cross-project patterns, run `mael wiki list` before work and update or add the applicable page afterwards.

Task documents:

- To see the task's documents, run `mael doc list`. To read one, run `mael doc show <ref> --body`.
- To store a file that needs no review, such as a scan or a note for a later task, run `mael doc add <path> --as <role>`.
- To use a document, or one heading or finding of it, that another task owns, run `mael doc link <project>:<task-id>:<name>[#<fragment>]`.

`$MAEL_TASK_ID` identifies the running task and `$MAEL_TASK_PARENT` identifies the shared chain parent. Linear mirrors status; the Task tracker holds the plan. Do not write the plan into Linear.

## Waiting on other work

When the current task cannot go on until the build of another task has ended:

1. Run `mael task follow <id>...`. It acts on the current task. A task in another project is `<project>/<id>`.
2. Commit the work in progress.
3. End the session. When the system prompt teaches `<end-session>`, write it and end your turn.

The task stays `in-progress`. The user resumes it when the build of every followed task has ended. Use `--task <id>` only to change another task's follows. Do not wait with a status, a note in the content, or a poll loop.

## Build and commit

Build as `design-build-test` says, if the skill is available. Stop environments before heavy edits. Run the tests and checks that the change touches, as the project's instructions name them. Do not run the full project gates during the build: they run after `/code-review`. Commit in small steps. Give each build commit a short body that says why the change was made: `/present` reads these bodies to find the design decisions. Working commits may use `wip:`. Do not use `--fixup` before review; commit the correction as its own step. Use `printf ... | git commit -F -` for commits. Final prefixes are `feat:`, `fix:`, `refactor:`, and `chore:`; include the Linear id when applicable.

During Land, use `--fixup=<sha>` for an earlier decision. Do not amend an earlier commit. Record test-shaping choices in a commit body.

Before a PR, use `mael gh show-code --uncommitted`; use `--committed` for the branch diff. A fixup must target a commit still in the branch range or it will remain an ordinary `fixup!` commit. During a rebase, resolve every hunk by intent because `ours` and `theirs` can reverse across replayed commits: `/resolve-rebase-conflicts` has the steps.

## Completion

When the implementation is written, run this unattended sequence:

1. Commit the implementation, then run the tests and checks that the change touches. Continue when they pass.
2. Write `.drafts/pr.md`: the decisions, the rationale, diagrams, and the test plan. Review reads it. For a diagram, follow the Diagrams section of `writing-for-humans`. When the system prompt teaches `<compact-session>`, write `<compact-session min-tokens="100k">Keep the task id, the .drafts/pr.md path, and that /code-review runs next.</compact-session>` and end your turn.
3. Run `/code-review`, if the skill is available. It squashes the branch onto the current `main`, applies its fixes to the working tree, and commits them. A branch whose PR is already open gets an additive pass over the unpushed commits alone.
4. Run the project gates on the clean tree. When a gate fails, fix it, commit the fix as `wip: gate fixes` with a body that names each fix, and run the gates again. Continue when they pass.
5. Run `/present`, if the skill is available. It writes `<milestone>presented</milestone>`.
6. Push with `mael gh create-pr --squash`, in the background. It rebases, runs the project's `pre_push_cmd`, then pushes. When the check fails, nothing is pushed: fix the failure and run step 6 again.
7. Run `mael task status built`. Maelstrom moves the task to `merged` when the PR merges. When the system prompt teaches `<compact-session>`, write `<compact-session min-tokens="100k">` and end your turn. When it teaches `<end-session on="pr.merged">`, write that marker in the same message.
8. Run `/watch-pr` until CI passes or times out.

When more work starts after step 6, run `mael gh withdraw-pr` first, then run the flow again from step 1. A CI fix inside `/watch-pr` does not withdraw.

When the work has a result the user can see, write a verification after step 1. Read [verification.md](verification.md).

Use `--skip-pre-push` only when the user asks for an emergency push.

Run waits in the background and read their body, not only exit status.

Outside the daemon, `mael gh read-pr --wait` can report success before real CI starts, or hide its exit status through a pipe. Capture its output and confirm real jobs. `0/0 checks` can mean token permission failure; inspect Actions runs instead.

When the system prompt teaches `<end-session>`, end a finished session with it.

## Operations

Use `mael gh read-pr` for PR status, `mael gh check-log <run> --failed-only` for failures, and `mael gh download-artifact` for artifacts. Resolve Sentry issues only after confirming the current code fixes them; ask before that write. Run `mael uptimerobot status` for current availability. For scheduled tasks and the host services, start with `mael self status`.

When an `aws` command reports an expired or missing SSO token, run `mael aws login [PROFILE]` in the background, outside the sandbox, and continue when it exits 0. It shows the user a Login prompt and holds until they approve, up to 10 minutes. Do not run `aws sso login` or `aws sso logout` directly. `mael aws status` shows each profile of the project. For a k8s connection, run `AWS_PROFILE=<profile> tangier connect open <env>` after the login.
