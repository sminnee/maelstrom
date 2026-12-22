---
name: codebase-design
description: Vocabulary and rules for designing deep modules. Use to improve an interface, choose a seam, deepen a design, make code testable or AI-navigable, supply shared design terms, or plan a change.
metadata:
  opencode/slash: true
---

# Codebase design

Design **deep modules**: much behaviour behind a small interface, at a clean seam, tested through that interface.

## Context

Agent defaults suit a stranger's enterprise codebase: touch little, break nothing, guard everything. Our projects differ:

- One owner.
- Every caller is in the repo.
- Breaking changes and migrations are cheap.

Most agent biases follow from the enterprise default. Apply this context before any rule below.

The exception is a **named external consumer**: a published package, a shipped config key or CLI flag, an API that another team calls, or a migration that runs on users' installs. For that surface, keep compatibility and name the consumer that needs it.

## Functional core, imperative shell

- The domain is pure functions over precise types.
- Effects (database, HTTP, files, clock, randomness) live at the edge.
- Domain code never imports the database or HTTP. Keep only this dependency direction from hexagonal architecture.
- The database is part of the application. Do not hide it behind a repository class or an in-memory fake. A typed query is a plain function that takes a db handle and returns domain types.

[FUNCTIONAL-CORE.md](FUNCTIONAL-CORE.md) has the anti-patterns that agents drift into in types, flow, errors, the database and data, each with its counter. Read it before you design a change or review a plan.

## Design from the end state

Design as if the requirement had been known from the start. Say what the change deletes. Each item below names an agent bias and its anti-pattern. [BIASES.md](BIASES.md) gives the counter to each:

- **Additive bias**: a new branch, flag or parallel function beside what exists.
- **Compatibility hedging**: shims, deprecated wrappers and fallback paths.
- **Defensive noise**: try/catch, null checks and silent fallbacks at every layer.
- **Code-first planning**: the data model treated as fixed.
- **Shallow modules**: many tiny functions and pass-through layers.
- **Speculative generality**: an interface with one implementation, an unused option or extension point.
- **Reinvention**: a new helper where one exists.
- **Symptom patching**: a fix where the bug surfaces, not where the bad state starts.
- **Easy over simple**: the familiar pattern that entangles concerns.

A plan states the smallest diff and the simplest end state, then justifies its choice.

## Vocabulary

- **Module**: anything with an interface and implementation. Avoid component, service, and unit.
- **Interface**: every fact a caller needs, including invariants, ordering, errors, configuration, and performance. Avoid API and signature.
- **Implementation**: code inside a module.
- **Seam**: the location where behaviour can change without editing the caller. Avoid boundary.
- **Adapter**: a concrete implementation at a seam.
- **Depth**: leverage per unit of interface learned. It is a property of the interface, not implementation size.
- **Leverage**: capability callers gain from depth.
- **Locality**: change, knowledge, and verification concentrated in one place.

## Shape the seam

Choose the seam before its implementation. Minimise methods, parameters, ordering rules, configuration, and exposed failures. Prefer one rich operation over coupled caller steps. Hide complexity that callers do not need.

Use the deletion test: deleting a deep module spreads its complexity across callers; deleting a pass-through removes little. Callers and tests cross the same interface. Internal seams may support implementation tests, but do not leak them into the external interface.

Introduce an adapter only when variation is real: an external system you do not control, or two real implementations. One adapter is hypothetical indirection (see speculative generality in [BIASES.md](BIASES.md)). Keep policy in the deep module and transport or infrastructure in adapters. Translate adapter errors at the seam.

Make dependencies inputs rather than construction details. Return useful values rather than relying only on mutation and side effects. These choices make behaviour testable through the interface.

## Refactor rules

- Bound the scope. Restructure only the code that the change touches. Write a wider refactor to the project's tidy list (`domain-modeling`'s TIDY-FORMAT.md), not into the change.
- Replace the existing mechanism; do not add a parallel one. Extract today's behaviour as the first implementation and delete superseded dependencies.
- Move a symbol by updating every call site. Leave a compatibility shim only for a named external consumer.
- Give an extension point a default behaviour. Do not make callers branch on sentinels or opt-in flags.
- Widen a suitable union before adding a near-duplicate component.
- A decorator must delegate after its work. Use a callback when delegation is not part of the role.
- Do not expose one subsystem's model as another subsystem's convenience property. Construct it at the call site.
- Do not create a module for trivial one-off code. Extract only for reuse or meaningful behaviour.

Use [DEEPENING.md](DEEPENING.md) to classify dependencies and replace shallow tests. When materially different interfaces remain plausible, use [DESIGN-IT-TWICE.md](DESIGN-IT-TWICE.md).

## Related skills

- `domain-modeling` has the words of the domain: subsystem, domain type, command, query, contract rule. This skill has the words of the code. A command's contract says what the interface of its module must keep.
- `design-build-test` tests a module through its interface, at the layer that owns each rule.
- `grilling` settles the decisions of a design before you choose a seam.
