# Python rules for maelstrom

Maelstrom's additions to the `language-style` skill's `python.md`. Where the two disagree, this
file wins.

## Version and layout

- The floor is Python 3.11.
- The line length is ruff's default, 88.

## CLI (Click)

- Group subcommands with `click.group`.
- Raise `click.ClickException` for a user-facing error, in the `*_cli.py` layer only.
- Print with `click.echo`.

## Tests

- pytest. A test file is `test_<module>.py`.
- A test class is `Test<ClassName>` or `Test<FunctionName>`.
- Put shared setup in fixtures.
