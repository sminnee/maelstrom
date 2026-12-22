---
name: planning
description: Write a plan in plan mode, or draft and promote a task chain. Use when in plan mode, or when a session drafts tasks.
---

# Planning

A plan has two readers: the user who approves it, and the build session. Approving the plan
clears the session's context, so the build session sees only the plan. These rules override
plan mode's built-in template.

Before you research, read `codebase-design`, if that skill is available. Then read the sections
of `docs/tidy.md` for the subsystems the work touches, and each ADR in `docs/adr/` with an open
`## Rollout`. A tidy entry in the work's path is part of the work.

In a planning session (`/plan-task`, `/plan-next-step`), skip the plan rules below and read [task-chains.md](task-chains.md).

When the arguments carry a task, that task is what you plan.

Write the plan in two parts, under two top-level headings after the title:

- `# Executive summary` is for the user. It ends where the user can stop reading.
- `# Detailed plan` is for the build session. It holds everything the build needs.

## Executive summary

Write these sections in this order. Leave out a section that has nothing to say, except Now,
When we're done, Key decisions and Risks.

Now and When we're done are the terse introduction to the change. Write them for a user or a
new developer. A reader who stops after them knows what the change is and why it matters.

1. `## Now`: how it works today, as bullets, one fact per bullet. Put the most important fact
   first.
2. `## When we're done`: how it will work, as bullets, one fact per bullet. Put the most
   important fact first. End with one sentence that starts "The approach:".
3. `## Smallest diff vs simplest end state`, for a plan that changes code. Three bullets:
   - **Smallest diff:** the least change that meets the request.
   - **Simplest end state:** the design as if the requirement had been known from the start,
     what it deletes, and the tidy entries it takes in.
   - **Chosen:** which one, and why. A refactor is bounded by the change, as `codebase-design`
     says.
4. **Diagram sections.** One `##` section for each diagram the change needs, named for what it
   shows. Draw none for a small change.
   - Classes or subsystems: `## Components`, the modules and their calls.
   - A schema change: `## Database changes`, the tables and keys that change, new items marked.
   - A deployment, trust or call path: a section named for the flow, such as `## Deploy flow`
     or `## Call routing`.
5. `## Behaviour changes`: what a human user of the product sees. A table,
   `Who | Before | After`, in plain words. One row is one behaviour, not one rule.
6. `## Operational changes`: what the dev and ops team sees: the runtime, the dev setup,
   dashboards, costs, and the commands they run. A table, `Area | Before | After`.
7. `## Infrastructure changes`: what changes for systems only: storage, the deploy, roles, and
   calls between services. A table, `System | Before | After`. A CI pipeline or a calling
   service is a system, not a user.
8. `## Key decisions`: the decisions the user would question, at most 6. Number them. Give each
   its reason in one to three lines. A key decision appears only here.
9. `## Manual steps`: what the user must do, and when. A sequence of steps gets a strip diagram.
10. `## Risks`: what can go wrong, and the check that finds it.
11. `## Out of scope`: what the work does not do. Give each task id a few words on what the task
    is.

Keep out of the summary: rule ids, primary seams, test names, file paths that only the build
needs, and the content and commands of the follow-up tasks. Name a follow-up task in the summary
by its number and a few words on what it does. A file path, a flag or an IAM action belongs in
the summary only when the user decides on it.

When the plan has an open point, place it by what it is:

- A question the plan has not settled: settle it before you submit, or write it as a risk with
  the check that settles it.
- Work the plan does not do: write it under Out of scope.
- Task mechanics, such as a task this one replaces, a cross-project task, or an outline finding:
  write it in the detailed plan, beside the follow-up tasks or the contract changes.

The plan has no "open points" section.

## Diagrams

Draw each diagram as an SVG in an `svg` fence, as the Diagrams section of `writing-for-humans`
says. The plan file is outside the worktree, so a linked `.svg` path does not resolve.

- Mark what is new, what is removed (struck out), and what a later task builds (dashed).
- Give each diagram a small legend when it uses those marks.
- Check each diagram with `rsvg-convert` before you submit the plan.
- Draw no diagram of the chain of follow-up tasks.

## Detailed plan

Write these sections in this order:

1. `## First step: create the follow-up tasks`, when the plan names tasks, as "Follow-up tasks"
   below says.
2. `## Current code`, when the reader needs the current code to follow the plan and the summary
   does not say it.
3. `## Contract changes`: the rules, as below.
4. `## Tests`: the primary seams and the existing tests to change, as below.
5. `## Other decisions`: each decision that is not a key decision, with its reason.
6. `## Files`: each file, with each feature file that a contract change edits. Put the build
   detail of a key decision with the file it concerns. Name each tidy entry the build fixes and
   deletes from `docs/tidy.md`, and each ADR rollout item it ticks.
7. `## Code to reuse`.
8. `## Verification`: the gates, and each ephemeral check for work that no rule covers.
9. Commands for the user and the handoff, as they apply.

### Contract changes

A contract is the set of rules of one command or query. A rule is one clause: what the command
or query requires of its caller, what it ensures, or what always holds for its domain type.
`domain-modeling` has the model behind these terms: read it first, if that skill is available.

Before you write the section, find the current rules. When the subsystem's `Specs:` path in
`docs/README.md` has feature files, read them: the format is in `domain-modeling`'s
FEATURE-FORMAT.md, if that skill is available. Cite each rule by its id, and give a new rule the
next unused id. When the subsystem has no feature file, write the rules from the purpose of the
command or query, with no id, and say so in one line at the end of Tests. Do not add a
feature file for them.

Give a `###` heading to each command, query or domain type that changes: its name, then the
feature file stem in parentheses when it has one:
`` ### `MemberStore` (`member-record-repository`) ``.
Below the heading, write one sentence on what it is and does, for a reader who does not know the
code. Then write "Called by <who>." Then write one bullet for each rule:

```
### `landing.sync`

Records how far each tracked task's work has landed, and moves the task's status to match.
Called by the orchestrator server.

- **Changes:** a deploy step is reached when the environment's newest successful deploy was
  created after the step before it ended.
  - Before: when the deploy's SHA holds the merge.
- **Adds:** a built or merged task whose landing reaches live moves to published.
- **Withdraws:** a compare that GitHub cannot read keeps the last SHA.
```

- Start each bullet with **Adds**, **Changes** or **Withdraws**, then the rule id when one
  exists. Write what the caller observes, in one or two sentences.
- A **Changes** bullet has one sub-bullet that starts "Before:", with what the caller observes
  today.
- When one rule has a different caller, end its bullet with "Called by <who>."
- List changes only. Leave out each rule that the work keeps.
- A bullet is a rule only when a caller observes it. A field, a key, an argument, a default, a
  constant and a call order are facts about the code. Leave them out.
- List a behaviour once, under the command or query where its caller observes it. Code that only
  carries a value onward gets no heading.
- Write "None" when the contract does not change. A refactor then gets no new or changed test.
  For a bug fix, write the rule that the fix restores.
- When one heading has more than five bullets, join the bullets that one caller observes as one
  behaviour, or split the task.

Keep seams and test names out of this section. They go in Tests.

### Tests

`## Tests` follows Contract changes. It is the plan of the tests: write no other test plan. Each
bullet under Contract changes gets its evidence at the primary seam of its command or query, as
`design-build-test` says, if that skill is available. Tests lists only what the build cannot
take from Contract changes.

Read the suite outline of each module that the work touches: the test names of its owning
suite, not the bodies. For a large suite, read the names that concern the behaviour. Then give
each command or query a `###` heading with its name only:

```
### `landing.sync`

Primary seam: `mael_domain.landing.sync`, with a fake `LandingSignals`.

- Rewrite as before or after the merge: `test_a_deploy_without_the_merge_is_not_yet`.
- Delete: `test_an_unchanged_deploy_sha_skips_compare`.
```

- Write `Primary seam: <interface>.` under each heading, from the feature file when it names one.
- Group the existing tests that the contract changes make wrong by what happens to them:
  rewrite, extend, or delete. Say in a few words how a test changes.
- For a bug fix, name the regression test.
- Leave out a heading whose seam is in the feature file and whose tests do not change.
- End with the line on rules with no id, when Contract changes has one, then each Outline
  finding. When an outline does not read as a specification, write one line:
  `Outline finding: <module> — <suite path>: <what the names show>.` Do not reshape the suite in
  this plan.

## Self-contained and terse

- Copy each requirement, constraint and pointer from the task content into the plan. Do not
  write "see the task".
- Explain a project term the first time you use it, or link its `CONTEXT.md` entry.
- Write out the task's shorthand: give each task id, codename and abbreviation a few words on
  what it is, in both parts.
- Leave out the alternatives you rejected, unless the user would ask about them.
- Follow `writing-for-humans`, if the skill is available, for sentence length and vocabulary.

## Design review

For a plan that changes code, run a design review before `ExitPlanMode`:

1. Spawn one read-only subagent with [design-reviewer-prompt.md](design-reviewer-prompt.md). Give
   it the plan file path and the path of `codebase-design`'s `SKILL.md`. Give it nothing of your
   reasoning.
2. Apply or reject each finding.
3. Write one line at the end of `## Other decisions` on what the review changed.

Then submit the plan.

## Follow-up tasks

When the work is more than one task holds, at the size in [task-chains.md](task-chains.md), name the extra tasks in the plan. When the work touches another project, name one task for each other project, and keep only this project's part in the plan. When "Out of scope" gives an item to a later task that is not yet in the Task tracker, name that task too. An out-of-scope item that names no later task stays out of scope, with no task.

The build session sees only the plan, so the First step section holds all it needs:

- The line: "Do this step before any other build work. Plan approval approved these tasks: do not present them for a second approval."
- For each task: its title, and its `## Content` bullets, as the "Drafts" section of [task-chains.md](task-chains.md) says. A cross-project task's content also holds the contract between the projects, as "Cross-project work" says.
- The commands, in order:
  1. For each extra task in this project: `mael task draft .drafts/<n>.md "<title>" --mode plan --pre-action linear.in-progress`, then write its content into the draft.
  2. One `mael task promote .drafts/1.md .drafts/2.md …`, in chain order, with no follow flags.
  3. For each cross-project task: `mael task add -p <project> "<title>" --mode plan --content-file - --run`, with its content on stdin. When that project has its own Linear issue, add `-P linear.<ID> --pre-action linear.in-progress`.

When you draft, promote, or launch tasks, read [task-chains.md](task-chains.md).

## Worked example

Read [examples/sqlite-plan.md](examples/sqlite-plan.md) before you write a plan with a diagram,
a change table, contract changes or follow-up tasks. It has a component diagram, a database
diagram, all three change tables, contract changes with and without rule ids, and a task chain.
