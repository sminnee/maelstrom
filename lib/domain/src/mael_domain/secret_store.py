"""Storage for the **Secret store**: the sealed documents, and nothing that opens them.

One JSON file per key, in a folder. A document is a JSON object that
:mod:`mael_domain.secrets` builds: the header, which holds the wrapped store
key, or the sealed secrets of one scope. No document holds a plaintext secret
or the unlocked key, so this module needs no cipher.
"""

import json
import os
import tempfile
from pathlib import Path
from typing import Any

from mael_common.util import harden_path

from .notebook_root import notebook_root

#: The folder under the notebook root that holds the store's files.
SECRETS_DIR = "secrets"


def secrets_dir(root: Path | None = None) -> Path:
    """The folder of the store's files.

    ``root`` defaults to :func:`~mael_domain.notebook_root.notebook_root`, so a
    dev orchestrator never opens the production store.
    """
    return (root if root is not None else notebook_root()) / SECRETS_DIR


def _path(directory: Path, key: str) -> Path:
    return directory / f"{key}.json"


def read_document(directory: Path, key: str) -> dict[str, Any] | None:
    """The document at ``key`` under ``directory``, or ``None`` when there is none.

    A key is a POSIX relative path with no suffix.
    """
    try:
        return json.loads(_path(directory, key).read_text())
    except FileNotFoundError:
        return None


def write_document(directory: Path, key: str, value: dict[str, Any]) -> None:
    """Store ``value`` at ``key`` under ``directory``, private to the user.

    A file has mode 0600 from its first byte, and each folder has 0700. A
    write goes to a temporary file, synced to disk, that then replaces the old
    one. A crash or a power loss leaves the old document or the new one whole.
    """
    path = _path(directory, key)
    for folder in (directory, path.parent):
        folder.mkdir(parents=True, exist_ok=True)
        harden_path(folder, 0o700)
    # mkstemp makes the file 0600, under a name of its own.
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f"{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(value, f, indent=2, sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    folder_fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(folder_fd)
    finally:
        os.close(folder_fd)


def document_keys(directory: Path) -> list[str]:
    """Each key under ``directory`` that holds a document, sorted."""
    return sorted(
        path.relative_to(directory).with_suffix("").as_posix()
        for path in directory.rglob("*.json")
    )
