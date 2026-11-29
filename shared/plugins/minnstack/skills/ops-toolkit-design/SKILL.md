---
name: ops-toolkit-design
description: Design and build a project's permanent ops tools, their verbs, and the ops index. Use when you add or change an ops tool or verb, when a runbook needs a verb that does not exist, or when a project has no `docs/ops.md`.
---

# Ops toolkit design

A project runs infrastructure operations with permanent ops tools. `ops-runbook` writes and runs an operation as stages made of their verbs. This skill makes the verbs.

## Families

Make one tool per domain: app, db, k3s, tofu, and so on. Give each tool a project name, not `bin/ops`. For example, askastro's app tool is `bin/astronort`.

- Add a verb to a family when it acts on that family's domain.
- Start a new family when the verb wraps a different system, or needs different credentials.

## The criteria of a good ops tool

Each verb must meet each criterion:

- **The caller sees what it does, as one coherent step.** The command line alone says what changes and where: `astronort db upgrade --cluster prod --from 16 --to 19`, not `astronort pg-step3`.
  - Name a verb as verb-object.
  - Pass each target as a named flag. The environment has no hidden default.
  - Do one step per verb.
- **It logs each atomic step while it runs.** Print each shell call, API call and query, with its arguments, so the pasted output shows exactly what happened.
- **It is a dry run by default, or it confirms each mutation interactively.** Before the confirmation, show the detail of what will change. An explicit flag, such as `--apply`, makes the change.
- **It adds no second layer.** When the wrapped tool already meets a criterion, pass it through and add nothing. For example, `tofu apply` already shows its plan and asks for confirmation.

## Verb rules

- Mark each verb `[read-only]` or `[mutating]` at the start of its `--help` line. `ops-runbook` lets the agent run only `[read-only]` verbs.
- A mutating verb is safe to re-run. It waits for its own end state, then reports it: `wait-ready`, not `sleep 30`.
- A read-only verb prints a result that a check can compare: a version, a count, `ready`.
- Each failure line states the state the verb leaves and the next action.
- Credentials come from the operator's shell. A verb adds no deploy hook and no workload permission.

## Tests

Test each verb at the family's CLI seam. Run it against local resources, such as Docker volumes, where possible. Follow `design-build-test` for the contract changes.

## The ops index

Each project has one ops index at `docs/ops.md`. Update it in the same change as a new family, runbook, or operator-only command:

```markdown
# Ops

## Tool families

- `bin/<tool>` — <domain>. `bin/<tool> --help` lists its verbs.

## Permanent runbooks

- `docs/ops/<runbook>.md` — <when to use it>.

## Deploy check

- `<read-only command>` — prints the deployed version.

## Operator-only commands

- <command or tool> — <why the agent cannot run it>. For example: agents have no AWS credentials, so every `aws` command is the operator's.
```

## Too narrow?

When no second operation could use a verb, make the verb more general. When it cannot be general, put the step in the runbook as a plain command.

The verbs are steady-state code: document them as such, with no reference to the operation that first needed them.
