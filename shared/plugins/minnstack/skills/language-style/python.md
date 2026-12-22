# Python

## Closed sets and states

**A closed set of string labels is a `StrEnum`.** Do not use a `Literal[...]` union, a set of module constants, or a plain `Enum`. A `StrEnum` member is a `str`, so it serialises and compares as one, and the type checker still catches a typo.

- Exception: a `Literal` that a third-party signature demands.
- When a state carries data, use a union of frozen dataclasses with `match` and `assert_never`. Do not use a `StrEnum` status with nullable fields.

## Types

- Use `NewType` for each kind of ID.
- A `typing.cast` needs a comment that says why.
- Give every function type hints. Write `X | None` and `list[T]`.
- Put an import that only annotations use under `if TYPE_CHECKING:`.
- Subclass a Protocol or ABC explicitly when you implement it, so a reader can find each class that claims the contract.
- Pass dataclasses, not dicts, across module seams.

## Modules

- Imports go at the top of the file, not in a function body.
- An `__init__.py` holds a docstring only. Code there runs at an import time you cannot control, and a re-export lets a test patch an alias while the real name is still read.

## Effects

- Use `pathlib.Path`, not `os.path`.
- Use a context manager for each resource that needs cleanup.
- Use `async` only where the I/O is. Do not write a `foo_async` beside `foo`: keep one form.

## Docstrings

- Give each public function a docstring of one line at least.
- Say why, not what. Do not repeat the types.

## Anti-smells

- `except TypeError, ValueError:` is valid when the project's floor is Python 3.14. It catches either type; it is not Python 2's `except Type, name:`. Below 3.14, write the parenthesised tuple.

## Tests

- The project chooses the test framework. Under pytest, use plain `assert`.

## Tool baseline for a new project

- ruff format, line length 100.
- ruff lint: `E4,E7,E9,F,I,UP,B,SIM`.
- pyright strict.
- import-linter for the layers.
- vulture for dead code.
