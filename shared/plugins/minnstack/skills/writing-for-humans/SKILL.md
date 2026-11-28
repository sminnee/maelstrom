---
name: writing-for-humans
description: Write readable developer documentation, READMEs, ADRs, PR descriptions, docstrings, and comments. For skills, AGENTS.md, and CLAUDE.md, use writing-for-agents.
---

# Writing for humans

Write for a capable developer new to the codebase. Read `CONTEXT.md` first when it exists, and the glossary of the subdomain you write about when `docs/README.md` lists subsystems. Reuse their terms and avoid-lists.

Lead with purpose. Order summary, detail, then edge cases. Use one topic per section and one idea per paragraph. Explain non-obvious rules by their reason.

Use short active present-tense sentences. Name the subject instead of using ambiguous pronouns. Use one name per concept. State concrete values, preconditions, and failure modes. Expand an acronym on first use.

Target fewer than 20 words per sentence and never exceed 30. Describe current behaviour; put migration history in a migration note or PR description. Where no `CONTEXT.md` exists, use the vocabulary already present in the code and docs.

Prefer an example for usage and a table for three or more parallel facts. Comments earn their place only for a non-obvious constraint or decision; describe current code, not the change history.

Before finishing, remove filler, check terms and sentence length, verify every command and claim against the source, and present substantial documents to the user.

For a glossary entry, a feature file, or an ADR, `domain-modeling` has the format. Use the project’s existing section shape for the same document type. A comment should state a non-obvious constraint, rejected plausible alternative, or invisible consequence; never narrate the diff.

## Diagrams

Draw a diagram as SVG when a flow, a layout, or a structure is clearer as a picture than as prose.

- Give the root `xmlns="http://www.w3.org/2000/svg"`, a `<title>`, which becomes its alt text, and its own background. For the dark theme, use `@media (prefers-color-scheme: dark)` inside the SVG.
- In a checked-in doc, commit the `.svg` file and link it with a markdown image ref. GitHub draws a linked SVG, not an `svg` fence.
- In a PR description, link a committed `.svg` file by URL, or use a `mermaid` fence.
- In a maelstrom message or document, write the SVG as a fenced `svg` block. The app draws it as a picture. A document can also link a `.svg` file.
- Check each diagram before you present it: write it to a file, run `rsvg-convert -w 1600 x.svg -o x.png`, and read the PNG.
