---
name: language-style
description: Style rules for Python, TypeScript, Rust and PHP. Use before you write or review code in one of those languages.
---

# Language style

## How to use it

1. Read the guide of each language you change: [python.md](python.md), [typescript.md](typescript.md), [rust.md](rust.md), [php.md](php.md).
2. Read the project's `docs/review/<language>.md` and `docs/review/coding-standards.md`, when they exist.
3. Apply the rules. When a project rule disagrees with a guide, the project rule wins.

The linter and formatter config owns layout. These guides hold judgement rules that no tool checks. A guide's tool baseline is the default for a new project only: do not change an existing project's config to match it.

Design rules are in `codebase-design`. These guides do not repeat them.

## Rules for every language

- **A closed set of labels is an enum type, not loose strings.** The guide of each language names the form.
- **No barrel or re-export modules.** Import a name from the module that defines it.
- **No imports of another module's private names.** When two modules need a helper, make it public with a real name.
- **Catch a narrow error and do something specific.** Do not catch, log, and go on.
- **Domain code raises typed errors.** The outer layer (CLI, HTTP route) converts them to exit codes or responses.
- **A log message is a static string.** Put the data in structured fields.
- **Suppress a lint rule only with a comment that says why.**
- **Use an external API's types directly.** Do not add a layer that only changes the case of its field names.
