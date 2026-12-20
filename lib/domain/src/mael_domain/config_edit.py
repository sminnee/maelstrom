"""Edits to a ``.maelstrom.yaml`` that keep each other line as it is.

A YAML round-trip loses the file: PyYAML drops comments, and ``ruamel.yaml``
reflows lists and moves a comment onto the next key. So an edit changes only
the lines it must, and a parse of the result proves the edit.
"""

import re

import yaml

_KEY = re.compile(r"^(?P<indent> *)(?P<key>[A-Za-z0-9_.-]+):(?P<rest>.*)$")


def _is_content(line: str) -> bool:
    stripped = line.strip()
    return bool(stripped) and not stripped.startswith("#")


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _block(lines: list[str], start: int, indent: int) -> int:
    """The end of the block whose key is at ``start``: the first content line at
    ``indent`` or less after it."""
    end = start + 1
    while end < len(lines):
        if _is_content(lines[end]) and _indent(lines[end]) <= indent:
            break
        end += 1
    return end


def _find_key(lines: list[str], start: int, end: int, key: str, indent: int) -> int:
    for i in range(start, end):
        match = _KEY.match(lines[i])
        if match and len(match["indent"]) == indent and match["key"] == key:
            return i
    return -1


def _child_indent(lines: list[str], start: int, end: int) -> int | None:
    return next(
        (_indent(lines[i]) for i in range(start + 1, end) if _is_content(lines[i])),
        None,
    )


def _add_to_service(lines: list[str], at: int, end: int, name: str) -> None:
    """Add ``name`` to the ``secrets:`` of the Service whose key is at ``at``."""
    key_indent = _indent(lines[at])
    if _KEY.match(lines[at])["rest"].strip():  # type: ignore[index]
        raise ValueError("Its definition is on one line. Add the secret by hand.")
    indent = _child_indent(lines, at, end)
    if indent is None or indent <= key_indent:
        raise ValueError("It has an empty definition.")
    found = _find_key(lines, at + 1, end, "secrets", indent)
    if found < 0:
        lines.insert(at + 1, f"{' ' * indent}secrets: [{name}]\n")
        return
    rest = _KEY.match(lines[found])["rest"].strip()  # type: ignore[index]
    if rest.startswith("["):
        names = yaml.safe_load(rest) or []
        if name not in names:
            names.append(name)
        newline = "\n" if lines[found].endswith("\n") else ""
        lines[found] = f"{' ' * indent}secrets: [{', '.join(names)}]{newline}"
        return
    if rest:
        raise ValueError("Its secrets: is not a list. Add the secret by hand.")
    items_end = _block(lines, found, indent)
    items = [i for i in range(found + 1, items_end) if _is_content(lines[i])]
    if any(yaml.safe_load(lines[i].strip()) == [name] for i in items):
        return
    if not items:
        raise ValueError("Its secrets: is empty. Add the secret by hand.")
    last = items[-1]
    lines.insert(last + 1, lines[last][: _indent(lines[last])] + f"- {name}\n")


def declare_secret(text: str, name: str, services: list[str]) -> str:
    """``text`` with ``name`` in the ``secrets:`` of each of ``services``.

    A Service that declares ``name`` already is left as it is. Each line that
    the edit does not need stays as it is.

    Raises:
        ValueError: If ``text`` has no ``services:`` block, a Service of
            ``services`` is not in it, or its shape is one this edit does not
            make, such as a definition on one line.
    """
    lines = text.splitlines(keepends=True)
    if lines and not lines[-1].endswith("\n"):
        lines[-1] += "\n"
    top = _find_key(lines, 0, len(lines), "services", 0)
    if top < 0:
        raise ValueError("The config has no services: block.")
    for service in services:
        end = _block(lines, top, 0)
        indent = _child_indent(lines, top, end)
        at = -1 if indent is None else _find_key(lines, top + 1, end, service, indent)
        if at < 0:
            raise ValueError(f"The config declares no service {service!r}.")
        try:
            _add_to_service(lines, at, _block(lines, at, indent or 0), name)
        except ValueError as exc:
            raise ValueError(f"Service {service!r}: {exc}") from None
    edited = "".join(lines)
    _check(edited, name, services)
    return edited


def _check(text: str, name: str, services: list[str]) -> None:
    """Raise ``ValueError`` unless each of ``services`` declares ``name`` in ``text``."""
    try:
        declared = (yaml.safe_load(text) or {}).get("services") or {}
        ok = all(name in (declared[s].get("secrets") or []) for s in services)
    except (yaml.YAMLError, AttributeError, KeyError, TypeError):
        ok = False
    if not ok:
        raise ValueError(
            "The edit of the config did not parse. Add the secret by hand."
        )
