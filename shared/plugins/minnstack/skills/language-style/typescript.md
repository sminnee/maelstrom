# TypeScript

## Compiler

- Turn on `strict`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax`.
- Write `import type` for an import that only types use.

## Types

- No `any`. Use `unknown` and narrow it.
- A state is a discriminated union. Match it with an exhaustive `switch` that ends in a `never` check.
- Use a branded type for each kind of ID.
- An `as` cast needs a comment that says why.
- A closed set of labels is an `as const` array and the union type derived from it. Do not use a TS `enum`: it is not erasable syntax (`erasableSyntaxOnly`).

## Data

- A typed query (Kysely) is a plain function that takes a db handle and returns domain types.

## React

- Keep pure logic out of components and hooks, in plain modules that a test calls directly.
- Style with CSS Modules, not Tailwind.

## Tool baseline for a new project

- prettier or biome, print width 100, `trailingComma: all`.
- eslint with the typescript-eslint and react-hooks recommended rules, at error.
- knip for dead code.
