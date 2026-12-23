"""One secret text from the user: a passphrase or a Secret's value.

No command takes such a text as an argument: an argument shows in the process
table and in the shell history.
"""

import sys

import click


def read_hidden(label: str, *, confirm: bool = False) -> str:
    """One secret text: all of piped stdin less one final newline, else a hidden prompt."""
    if sys.stdin.isatty():
        return click.prompt(label, hide_input=True, confirmation_prompt=confirm)
    return sys.stdin.read().removesuffix("\n").removesuffix("\r")
