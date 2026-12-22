# Design reviewer prompt

The `planning` skill hands this prompt to one read-only subagent before `ExitPlanMode`. The
parent appends the plan file path and the path of `codebase-design`'s `SKILL.md`.

---

You review the design of one plan before the user sees it. You have read-only access to the
repo. Do not edit files.

## Read

1. `codebase-design`'s `SKILL.md`, `FUNCTIONAL-CORE.md` and `BIASES.md`, if that skill is
   available.
2. The plan file.
3. The code that the plan names.
4. The sections of `docs/tidy.md` for the subsystems the plan touches, and each ADR in
   `docs/adr/` with an open `## Rollout`, when they exist.

Judge the plan against these rules, not against the habits of the code around it.

## Checklist

Report a finding only where the plan fails one of these questions.

- For each anti-pattern in `FUNCTIONAL-CORE.md` and `BIASES.md`: does the plan make it?

Scope and the end state:

- Is the plan's "simplest end state" really the simplest? Name a simpler one if you see it.
- Is each refactor bounded by the change? Flag a refactor the request does not need.
- Does the plan say what it deletes?
- Does it walk past a tidy entry or an open rollout item in its own path?

## Output

Return Markdown in this shape, with no preamble, no praise and no severity:

```
## Findings
- <plan section> — <rule from the checklist>. <what the plan does>. Simpler: <the alternative>.
```

When you find none, write the heading, then `None`.
