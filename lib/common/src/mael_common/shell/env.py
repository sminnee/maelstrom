"""The environment of a :class:`~mael_common.shell.command.Command`, resolved when it runs."""

from collections.abc import Mapping
from dataclasses import dataclass, field, replace


@dataclass(frozen=True)
class Env:
    """What a process gets as its environment, in four parts.

    The process gets the inherited environment (none when ``inherit`` is
    false), minus the ``unset`` names, plus the ``set`` values, plus the
    ``secret`` values. A secret always wins.

    It records a change, not a copy: :func:`resolve_env` applies it to the
    environment of the moment the command runs. The values are not in
    ``repr``, so a logged command shows no value.
    """

    inherit: bool = True
    set: Mapping[str, str] = field(default_factory=dict, repr=False)
    unset: frozenset[str] = frozenset()
    secret: Mapping[str, str] = field(default_factory=dict, repr=False)

    @property
    def is_inherited(self) -> bool:
        """True when the process gets the inherited environment unchanged."""
        return self.inherit and not (self.set or self.unset or self.secret)


def resolve_env(env: Env, base: Mapping[str, str]) -> dict[str, str]:
    """The whole environment a process with ``env`` gets, over ``base``."""
    resolved = dict(base) if env.inherit else {}
    for name in env.unset:
        resolved.pop(name, None)
    resolved.update(env.set)
    resolved.update(env.secret)
    return resolved


def with_values(env: Env, values: Mapping[str, str]) -> Env:
    """``env`` with ``values`` set. A name set as a secret keeps its secret value."""
    return replace(env, set={**env.set, **values}) if values else env
