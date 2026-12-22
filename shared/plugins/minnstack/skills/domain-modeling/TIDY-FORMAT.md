# Tidy list format

The tidy list is the project's record of architectural debt: code that breaks a rule and has a known simpler shape. It is one file, `docs/tidy.md`. It is not a backlog. A change tidies the entries in its own path, and `/tidy` proposes units of work from the rest.

## Shape

- One `##` section for each subsystem, named as in `docs/README.md`. A project with no subsystem map uses one section for each top-level area of the code.
- Add a section only when its first entry needs it. Delete a section when its last entry goes.
- An entry is one bullet:

```md
## Projects and worktrees

- `lib/domain/src/mael_domain/ports.py` `save_port_allocations` — writes the file in place, so a crash mid-write truncates it (ADR 0009: a file write is atomic). Simpler: write through `util.atomic_write_json`. (seen 2026-12-22)
```

Each entry has, in this order:

1. The location: a path, or a path and symbol.
2. The rule it breaks: a rule of `codebase-design`, `language-style`, or a review guide, named so a reader can find it.
3. The simpler shape.
4. `(seen YYYY-MM-DD)`: the date the entry was last checked against the code.

## System-wide targets

A target that many components must reach is an ADR with a `## Rollout` checklist (`ADR-FORMAT.md`), not a list of entries. The tidy section of each subsystem it touches names the ADR in one line:

```md
- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — 3 stores open.
```

## Rules

- No owners, no priority, no task ids, no status.
- Delete an entry when the code no longer breaks the rule. Do not mark it done.
- When the guides change, rewrite the entry to the current rule, or delete it.
- When a change fixes an entry, it deletes the entry in the same commit.
