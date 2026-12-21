"""The ``$EDITOR`` round trip of a command that edits a text the server holds."""

import os
import tempfile
from pathlib import Path

import click


def edit_text(text: str) -> str:
    """Open ``text`` in the user's editor, and return it as the editor left it.

    The editor is ``$VISUAL``, then ``$EDITOR``, then the platform's default,
    and its value can carry arguments, as ``code -w`` does. An editor that
    closes with no save returns ``text`` unchanged.

    Raises:
        click.ClickException: The editor does not start, or it exits non-zero.
    """
    edited = click.edit(text, extension=".md")
    return text if edited is None else edited


def keep_text(name: str, text: str) -> Path:
    """Write ``text`` to a file that outlives the command, and return its path.

    For an edit that the server did not save: the user's text is not lost.
    """
    handle, path = tempfile.mkstemp(prefix=f"mael-{name}-", suffix=".md")
    with os.fdopen(handle, "w") as file:
        file.write(text)
    return Path(path)
