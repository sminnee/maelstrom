# The database is not hidden behind a store

Status: accepted, 2026-12-22
Rollout: partial, 2 of 18

Maelstrom's state is part of the application, not a detail to hide. Domain code reads and writes
it through plain functions that take the handle or the path. It has no store class with an
abstract base and an in-memory fake. Tests use a temporary directory or a real SQLite database.

## Context

Maelstrom keeps its state in two places: files under the notebook root and `~/.maelstrom/`, and
the **State database**, one SQLite file. Each subsystem reached them through a store: a
`Protocol` or abstract base, an `InMemory*` backend for tests, and a persistent backend.

That shape costs more than it gives:

- Each store has two implementations of one contract. The in-memory one must copy the
  persistent one's ordering, revisions and transactions, and a test that passes against the fake
  proves nothing about the real one.
- The fake hides what SQLite already does well: constraints, transactions and queries shaped for
  the use case.
- A real SQLite database and a temporary directory are cheap in a test. They remove the main
  reason for the fake.

## Decision

- **A query or a write is a plain function** that takes the database connection, or the path of
  the file, and returns domain types. The function is the adapter: no class wraps it.
- **No in-memory backend of our own state.** Tests open a real SQLite database in a temporary
  directory, or write files under `tmp_path`.
- **A cross-row invariant is a constraint** in the schema, where the database keeps it under
  concurrency.
- **A file write is atomic**: write a temporary file, then rename it.
- **Domain logic stays pure.** A decision is a function over values that the shell gathers first.
  This rule removes the store class, not the line between pure logic and effects.
- **A port stays for a system that maelstrom does not control**, such as Claude Code's transcript
  files or a remote API. `agent-daemon`'s `TranscriptStore` reads Claude Code's files, so it
  keeps its seam.

New code follows the rule now. An existing store converges when a change passes through it, or
when `/tidy` proposes it as a unit of work. No migration task tracks it.

## Rollout

Done for a component means: its module defines no `Protocol` or abstract base with an
`InMemory*` backend, and its tests open a real database or a temporary directory.

- [ ] `D/task_table.py` — `TaskTable`, `InMemoryTaskTable`
- [ ] `D/comm_store.py` — `InMemoryCommStore`, `InMemoryCommUpdateStore`
- [ ] `D/desk_store.py` — `InMemoryDeskStore`
- [ ] `D/env_store.py` — `EnvStore`, `InMemoryEnvStore`
- [ ] `D/secret_store.py` — `SecretStore`, `InMemorySecretStore`
- [ ] `D/landing_store.py` — `InMemoryPullRequestStore`, `InMemoryTaskStepStore`
- [ ] `D/pr_ledger_store.py` — `InMemoryPrLedgerStore`
- [ ] `D/merge_request_store.py` — `InMemoryMergeRequestStore`, `InMemoryBuildStore`
- [ ] `D/operation_store.py` — `InMemoryOperationStore`
- [ ] `D/agent_store.py` — `MilestoneStore`, `InMemoryMilestoneStore`
- [ ] `D/task_attachments.py` — `TaskAttachmentTable`, `InMemoryTaskAttachmentTable`
- [ ] `D/wiki.py` — `WikiTable`, `InMemoryWikiTable`
- [ ] `D/orchestrator_data.py` — `OrchestratorDataStore`, `InMemoryOrchestratorDataStore`
- [ ] `D/auth/store.py` — `AuthStore`, `InMemoryAuthStore`
- [ ] `D/push/store.py` — `PushDeviceStore`, `InMemoryPushDeviceStore`
- [ ] `agent-daemon/` `agent_spec_store.py` — `AgentSpecStore`, `InMemoryAgentSpecStore`
- [x] `D/ports.py` — n/a: it has no store class. Its non-atomic write is a tidy entry.
- [x] `O/gate_table.py` — n/a: one class over the state database, with no abstract base and no in-memory backend.
- [x] `O/sources.py` `InMemoryWorktreeSource` — n/a: it stands in for git, which maelstrom does not control.

`D/` is `lib/domain/src/mael_domain/`, and `O/` is `orchestrator-api/src/mael_orchestrator/`.
