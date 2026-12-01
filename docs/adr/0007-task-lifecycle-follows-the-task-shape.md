# A task's lifecycle follows the task's shape

Status: accepted, 2026-12-01
Rollout: partial, 1 of 3

## Context

The landing sync moves one Status by itself: a `built` task goes to `merged` when its
**Registered PRs** merge. Before this decision, no task went to `published` by itself, even with
its code in the `live` deploy. Three gaps follow:

- The deploy check compared the merge SHA with the deploy SHA. A deploy that does not ship its
  own SHA never matched. askastro's prod deploy checks out `refs/tags/uat`, so its tasks never
  reached `live`.
- The sync ran only while a UI client watched. Linear and comms read `published` when nobody
  looks.
- A `merge: local` task stopped at `merged`, because the deploy check needed a PR.

Ops work has a second need: work to do before the merge, after the merge, and after the release.
Today one free-text field, **Post-merge work**, holds it.

## Decision

**The shape of the task sets its lifecycle, not a type field.** PRs, a **Merge request** and
child tasks already say what kind of work a task is. A type field has to be set and kept right
by hand.

| Shape | `mael task status done` sets | Then |
|---|---|---|
| Registered PRs, or a merged Merge request | `built` | `merged` at the merge, `published` when the landing reaches `live` |
| Child tasks | `merged` | `published` when every child is `published` |
| Neither | `published` | — |

**`merged` means no material work is left. `published` means users have it.** "No more material work, but users
cannot see it yet" is `merged`. A planning task is `merged` when its own PRs merge, and
`published` when every child is.

**A deploy step is reached by time, not by SHA.** A deploy step is reached when the
environment's newest successful deploy was created after the step before it ended. For the first
deploy step, that is the merge. For `live`, it is the success of the `uat` deploy. A deploy of
`main` created after the merge holds the merge, for a rebase or a squash merge, and the check
needs no compare call. `live` waits for a deploy created after the `uat` deploy
succeeded, so a prod deploy of the `uat` tag counts only once the tag holds the merge.

**With no `deploy:` block, a task stops at `merged`.** With no deploy signal, the server cannot
know that users have the code. The user moves the task.

**Step work is free text, one field per step:** `pre_merge`, `post_merge` and `post_release`.
Step work holds the automatic move until the task's agent records that the work is verified.
The record is a step, not a checklist, and the agent's session stays open until it is written.

**The landing sync runs with no watcher.** It runs every 300 seconds while the sync can still
move a task on the desk, every hour otherwise, and at once when the server sees a PR merge. One
sync costs one merges query and one deploy read per environment per project.

## Consequences

The time rule assumes that a deploy reads `main` when it starts. The sync reads only the newest
successful deploy of each environment. So:

- A deploy record created after the merge, for an older commit, counts as holding the merge.
  This covers a pipeline that creates the record at the end of its CI, and a redeploy of an old
  commit.
- When a second `uat` deploy succeeds before the sync reads the first, `uat` takes the later
  success time. A prod deploy created between the two then does not count, and `live` waits for
  the next prod deploy.
- A Merge request whose SHA was already in `main` gets the Build queue's record time as its
  merge. A deploy of that push made before the record does not count.

## Considered options

- **A `type` field on the task** (code, ops, planning). Rejected: it repeats what the PRs and
  children say, and a wrong value moves the task wrongly.
- **An ancestry compare of the merge SHA and the deploy SHA.** Rejected: it fails for a tag
  deploy, and it costs one call per PR and environment.
- **`published` at the merge for a project with no `deploy:` block.** Rejected for now: the
  server has no signal that users have the code.

## Rollout

Done for a line means: its task is `merged` or `published`, and its behaviour is in
`docs/specs/tasks/CONTEXT.md` and the root `CONTEXT.md`.

- [x] Time-based deploy check, the move to `published`, `merge: local` deploys, and the
  unwatched sync — task lzjp
- [ ] Step work: `pre_merge`, `post_merge`, `post_release`, and the `task.released` event —
  task lzjp.1
- [ ] Child-derived and no-PR lifecycles — task lzjp.2
