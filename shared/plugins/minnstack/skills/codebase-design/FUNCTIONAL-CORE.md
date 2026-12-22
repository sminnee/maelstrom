# Functional core, imperative shell

Sources: Gary Bernhardt, "Functional core, imperative shell"; Scott Wlaschin, *Domain Modeling Made Functional*. Wlaschin's book unifies the parts below.

[SKILL.md](SKILL.md) gives the shape. Each item below has a name, the **anti-pattern** that agents drift into, and its **counter**.

## Types

- **Stringly state.** Anti-pattern: state as a status string, nullable fields and boolean flags. Counter: a discriminated union, where each state carries only its own data. Match on it exhaustively, so a new state fails the type check at each match.
- **Re-validation.** Anti-pattern: each layer validates the data again. Counter: parse once, at the seam where data enters, into a domain type. Trust that type from then on (Alexis King, "Parse, don't validate"; Yaron Minsky, "Make illegal states unrepresentable").
- **Bare IDs.** Anti-pattern: a bare `string` for each ID, and casts to silence errors. Counter: a distinct type for each kind of ID (branded types in TypeScript, `NewType` in Python, a newtype in Rust). Treat a cast as a design failure to explain in a comment.
- **One pipeline type.** Anti-pattern: one type through a whole pipeline. Counter: each stage is a distinct type (`Draft → Validated → Priced`), so a signature says what has happened to the data.

## Flow

- **Tangled effects.** Anti-pattern: one async function that fetches, decides, and writes. Counter: gather, then decide, then act. The decision is a pure function that returns data describing what to do. The shell gathers the inputs and carries out the result.
- **Mocked logic.** Anti-pattern: logic that needs a mock to test. Counter: pure logic takes values and returns values. If testing the logic needs a mock, the design is wrong.
- **Overcorrection.** Anti-pattern: monad libraries, and Result-wrapping of everything. Counter: plain functions and unions only. Purity serves simplicity, not the reverse.

## Errors

- **Defensive noise.** Anti-pattern: try/catch, null checks and silent fallbacks at every layer. Counter: validate once at the seam, then trust the types and fail loudly. Remove the error case by design where you can (John Ousterhout, "define errors out of existence").

## Hexagonal without the enterprise

Training data is heavy with Java and C# layering, so be explicit:

- **Hidden database.** Anti-pattern: repository classes, in-memory fakes and DTO mappers that hide the database as a detail. Counter: the database is part of the application. Typed queries (Kysely in TypeScript) are already the adapter: plain functions that take a db handle and return domain types.
- **Needless port.** Anti-pattern: a port for anything with one implementation. Counter: a port needs a real reason, an external system that you don't control: payments, email, the LLM.
- **Model-shaped reads.** Anti-pattern: reads through the domain model, and rows loaded to filter them in application code. Counter: write the query shaped for the use case. Let the engine join, filter and aggregate.
- **Invariants in code.** Anti-pattern: application code that checks uniqueness and other cross-row invariants. Counter: uniqueness, foreign keys and checks are schema constraints. The database enforces them under concurrency; application code can't.
- **Purity at any cost.** Anti-pattern: rows pulled into memory to keep the logic "pure". Counter: SQL may be the decision. A conditional `UPDATE … WHERE` is atomic, and often simpler.
- **Fake database in tests.** Anti-pattern: a hidden database, kept so that tests need no database. Counter: test against a real Postgres or SQLite. It is cheap, and it removes the main argument for hiding the database.

## Data first

- **Code-first planning.** Anti-pattern: plan the control flow, and treat the data model as fixed. Counter: first ask whether a schema or type change makes the code trivial. Push invariants into the types and into database constraints (Fred Brooks: show me your tables; Rob Pike, rule 5: data dominates).

## DDD

- **Tactical DDD.** Anti-pattern: aggregates, factories and domain services with no specific problem that calls for them. Counter: keep the strategic half: names that match the business's language, and module seams along bounded contexts. `domain-modeling` covers this.
