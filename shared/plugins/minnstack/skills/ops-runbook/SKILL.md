---
name: ops-runbook
description: Plan an infrastructure operation as an ops task, then run it stage by stage with the operator. Use when a plan has operational work as its outcome, such as a database upgrade or a cluster cut-over, or when the user wants to run, resume, roll back or close an ops task.
---

# Ops runbook

An operation is two tasks: a normal PR task that builds the code and the missing ops verbs, then an ops task that runs the runbook. The runbook is the ops task's content, and the stage log is the task log. The operation puts nothing in the repo.

## 1. Read the project

Read `docs/ops.md`, then the `--help` of each tool family it names.

When there is no `docs/ops.md`, stop and use `ops-toolkit-design` first.

## 2. Plan the operation

Do this in the plan of the first task, when its outcome needs operational work.

1. When `docs/ops.md` lists a permanent runbook for this operation, start from its stages. Otherwise, write the runbook from the verbs:

   ```markdown
   ## Why

   <the outcome, and why it needs this operation>

   ## Stages

   1. `<mutating command>`
      check: `<read-only command>` → `<expected result>`
   2. …

   ## Rollback

   Run the steps in reverse order, from the step of the last stage that ran, down to stage 1.

   - Stage 2: `<mutating command>`
     check: `<read-only command>` → `<expected result>`
   ```

2. In the plan, list each verb that the runbook needs and that does not exist yet. The first task builds those verbs with `ops-toolkit-design`, with the app code changes.
3. Name the ops task in the plan.
4. After approval, draft the ops task with the runbook as its content, and promote it after the first task. Do this after the plan's other tasks exist:

   ```bash
   mael task draft .drafts/ops.md "<title>" --command ops-runbook --mode normal --branch main \
     --content-file - <<'EOF'
   <runbook>
   EOF
   mael task promote .drafts/ops.md --follow "$MAEL_TASK_ID"
   ```

   Do not launch it. `--branch main` runs it in `_main`. `--follow` waits only for the first task's build, not for its merge, so section 3 checks the merge.

When the operation needs no new code or verbs, there is no first task. Create the ops task with `mael task add` and the same flags, without `--follow`.

The result: an ops task that holds the runbook.

## 3. Start the ops task

1. Run `mael task show "$MAEL_TASK_ID"` and read the runbook.
2. When the ops task follows a first task, run `mael task show <first task id>`. Its status must be `merged` or `published`. When it is not, stop and tell the user.
3. When a stage needs the new code live, check the deploy with the deploy check that `docs/ops.md` names. When the deploy has not finished, or `docs/ops.md` names no check, stop and tell the user.
4. Run `git fetch origin main`, and check that `_main` is on `main`, at `origin/main`. When it is not, stop and ask the user.
5. Run the `--help` of each verb in the runbook:
   - When a verb is missing, stop. It becomes a new PR task, not a script.
   - When a check is not marked `[read-only]`, the check is the operator's.
6. Read the runbook back to the user. Agree any change, then write it with `mael task update "$MAEL_TASK_ID" --content-file -`.

## 4. Run and resume

For each stage, in order:

1. Say what the stage changes, and what the check expects.
2. Give the exact mutating command. The user runs it in their own shell and pastes the output.
3. Run `mael task log "$MAEL_TASK_ID" "stage N ran"`.
4. Run the check. When the check is the operator's, give it to the user and read the pasted output.
5. When the check passes, run `mael task log "$MAEL_TASK_ID" "stage N passed: <check result>"`, and go to the next stage.
6. When the check fails, run `mael task log "$MAEL_TASK_ID" "stage N failed: <check result>"`, and go to "When a check fails".

The loop ends when the check of the last stage passes. Then go to section 6.

To resume, run `mael task show "$MAEL_TASK_ID"` and read the log. Start after the last `stage N passed` line. When a later `stage N ran` line exists, ask the user whether the command finished before you give it again.

### When a check fails

Stop. Diagnose with `[read-only]` verbs only. Agree one of these with the user, and log it:

- **Re-run the stage.** Go back to step 2 of the stage.
- **Fix it first.** Create a PR task for the fix with an explicit `--branch`. Run `mael task follow <fix id>`, and end the session. The ops task stays `in-progress`. The user resumes it after the fix merges.
- **Roll back.** Go to section 5.

## 5. Roll back

Use the same loop over the `## Rollback` steps, in reverse order. Start from the step of the last stage with a `stage N ran` line. Log each step as `rollback N ran`, then `rollback N passed: <check result>`.

When the rollback ends, run section 6, step 1 and step 2. Then run `mael task status cancel "$MAEL_TASK_ID"`, not `done`.

## 6. Close

1. List each lasting lesson: a missing verb, a wrong check, a gap in the docs.
2. For each lesson, create a PR task that puts it into the permanent runbook or the toolkit docs. Give each task an explicit `--branch`: a default would give it the ops task's `main`. The ops task makes no commits of its own.
3. Run `mael task status done`.

## Guardrails

- Never run a `[mutating]` verb, an unmarked command that writes, an `apply`, or a cloud CLI write. Give it to the user.
- Never run a command that `docs/ops.md` names as operator-only.
- Never skip a check, even when the output looks correct.
- Never approve a deploy job. When the runbook says to approve one, tell the user.
