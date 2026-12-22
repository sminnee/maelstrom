"""What to execute: a :class:`Command`, and the functions that make and read one.

A ``Command`` is one process to start: what runs, its folder and its
environment. What runs is one of three things:

- an argv, ``list[str]``: it runs directly, with no shell;
- a :class:`RawShell`: text that a user typed, run by ``sh -c``;
- a :class:`Pipeline` of ``Command`` stages, run by ``sh -c``.

:func:`normalise` turns the last two into a plain ``sh -c`` argv. It is the
first step of every executor. The manipulators (:func:`with_env`,
:func:`without_env`, :func:`with_secrets`, :func:`with_cwd`) make a new
``Command`` from one ``Command``.

Quoting happens in :func:`_join_argv`, :func:`_stage_string` and
:func:`command_substitution` only.
"""

import shlex
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import assert_never

from .env import Env, with_values


@dataclass(frozen=True)
class RawShell:
    """Shell text that this codebase did not build, such as a command a user typed.

    It always runs through ``sh -c``: pipes and redirection are what the user
    typed it for. ``args`` go to the text as ``"$@"``, so the shell never
    parses them. With no ``args`` nothing is added: a word after ``done`` or
    ``fi`` is an error. ``name`` is ``$0``, which the shell shows in its errors.

    ``grep -rn RawShell`` finds every place the codebase runs text. Prefer an
    argv wherever the caller knows the parts.
    """

    text: str
    args: tuple[str, ...] = ()
    name: str = "sh"


@dataclass(frozen=True)
class Command:
    """One process to start: what runs, its folder and its environment.

    ``run`` is an argv, a :class:`RawShell` or a :class:`Pipeline`. ``argv``
    is the argv that starts it, after :func:`normalise`.

    The env reaches the process through ``execve``, not as text, so no value
    goes into :func:`describe`, the audit log or ``ps``.
    """

    run: "list[str] | RawShell | Pipeline"
    cwd: Path | None = None
    env: Env = field(default_factory=Env)

    @property
    def argv(self) -> list[str]:
        """The argv that starts this command."""
        run = normalise(self).run
        assert isinstance(run, list)
        return run


@dataclass(frozen=True)
class Pipeline:
    """``a | b | c``.

    Each stage env becomes a ``KEY=val`` prefix on that stage, in the shell
    text, so a stage holds set values only. A folder, a secret, a removal or a
    whole env apply to a whole process: give them to the outer ``Command``.
    """

    stages: list[Command]

    def __post_init__(self) -> None:
        for stage in self.stages:
            env = stage.env
            if (
                not isinstance(stage.run, list)
                or stage.cwd is not None
                or env.secret
                or env.unset
                or not env.inherit
            ):
                raise ValueError(
                    "A pipeline stage is an argv with set env values only."
                )


class Subst(str):
    """A single argv element that is a pre-rendered, quoted command substitution.

    ``str`` subclass so it can sit inside a plain ``argv: list[str]`` while
    rendering as ``"$(...)"`` instead of a literal word. Built by
    :func:`command_substitution`; never hand-constructed (the inner argv must
    be shlex-joined, which is that function's one job).
    """


def command_substitution(argv: list[str]) -> Subst:
    """Render ``argv`` as a quoted ``"$(...)"`` argv element.

    Double-quoted so a multi-word/multi-line result stays one shell word. The
    inner ``shlex.join`` output only ever contains single quotes, so it cannot
    break out of the surrounding double quotes.
    """
    return Subst(f'"$({shlex.join(argv)})"')


def _join_argv(argv: list[str]) -> str:
    """Join argv into shell words, leaving :class:`Subst` elements verbatim."""
    return " ".join(s if isinstance(s, Subst) else shlex.quote(s) for s in argv)


def _stage_string(stage: Command) -> str:
    prefix = "".join(f"{k}={shlex.quote(v)} " for k, v in stage.env.set.items())
    assert isinstance(stage.run, list)
    return f"{prefix}{_join_argv(stage.run)}"


def _shell_string(run: "list[str] | RawShell | Pipeline") -> str:
    """Render what runs as shell text."""
    match run:
        case RawShell(text, args):
            return f'{text} "$@"' if args else text
        case list():
            return _join_argv(run)
        case Pipeline(stages):
            return " | ".join(_stage_string(s) for s in stages)
        case _:
            assert_never(run)


def normalise(cmd: Command, *, replace_process: bool = False) -> Command:
    """``cmd`` with a plain argv in place of a ``Pipeline`` or a ``RawShell``.

    An argv comes back unchanged: it never goes through a shell. The others
    become ``["sh", "-c", text, …]``. With ``replace_process``, a pipeline's
    text starts with ``exec``, so the ``sh`` replaces itself. A ``RawShell``
    does not: its text can hold more than one statement, and ``exec`` before
    ``read line; …`` runs ``read`` as a program. The folder and the env do not
    change.
    """
    run = cmd.run
    if isinstance(run, list):
        return cmd
    text = _shell_string(run)
    if replace_process and isinstance(run, Pipeline):
        text = f"exec {text}"
    argv = ["sh", "-c", text]
    if isinstance(run, RawShell):
        argv += [run.name, *run.args]
    return replace(cmd, run=argv)


def describe(cmd: Command) -> str:
    """The text a human reads for ``cmd``: the ``$ …`` echo and the audit log.

    The outer env shows its names only: ``GH_TOKEN=*** gh …``. A stage env
    shows its values, as the shell text holds them. The folder does not show.
    """
    env = cmd.env
    names = [*env.set, *(n for n in env.secret if n not in env.set)]
    prefix = "".join(f"{name}=*** " for name in names)
    text = _shell_string(cmd.run)
    if isinstance(cmd.run, RawShell) and cmd.run.args:
        text = f"{cmd.run.text} {_join_argv(list(cmd.run.args))}"
    return f"{prefix}{text}"


def with_env(cmd: Command, values: Mapping[str, str]) -> Command:
    """``cmd`` with ``values`` set. A name set as a secret keeps its secret value."""
    return replace(cmd, env=with_values(cmd.env, values))


def without_env(cmd: Command, names: Iterable[str]) -> Command:
    """``cmd`` without ``names``: from the inherited env and from earlier values.

    A later :func:`with_env` can set them again.
    """
    names = frozenset(names)
    env = cmd.env
    return replace(
        cmd,
        env=replace(
            env,
            set={k: v for k, v in env.set.items() if k not in names},
            unset=env.unset | names,
        ),
    )


def with_secrets(cmd: Command, values: Mapping[str, str]) -> Command:
    """``cmd`` with ``values`` set as secrets: they beat every other value."""
    env = cmd.env
    return replace(cmd, env=replace(env, secret={**env.secret, **values}))


def with_cwd(cmd: Command, cwd: Path | None) -> Command:
    """``cmd`` run in ``cwd``, in place of any earlier folder."""
    return replace(cmd, cwd=cwd)
