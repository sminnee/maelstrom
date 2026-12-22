"""A project's **Project docs**: the markdown files of ``_main`` at HEAD, by **Doc section**.

The pass-through read behind the orchestrator UI's Docs tab. The ``docs:``
rules are in ``docs/reference/configuration.md``.
"""

import logging
import posixpath
from collections.abc import Sequence
from pathlib import Path

from .config import DocSection, load_config_or_default
from .diff_groups import glob_matches
from .protocol import DocSectionEntry
from .worktree_changes import BRANCH, list_files

log = logging.getLogger(__name__)

#: The file names that stand for their folder in a ``flat`` section.
_FOLDER_DOCS = ("README.md", "index.md")


def doc_sections(
    paths: Sequence[str], sections: Sequence[DocSection]
) -> list[DocSectionEntry]:
    """Each section's ``.md`` files, sorted, titled; a section with none is dropped.

    A file is in a section when one of its ``paths`` globs matches and no
    ``exclude`` glob matches. A file can be in several sections.
    """
    entries: list[DocSectionEntry] = []
    md = sorted(p for p in paths if p.endswith(".md"))
    for section in sections:
        files = [
            p
            for p in md
            if any(glob_matches(g, p) for g in section.paths)
            and not any(glob_matches(g, p) for g in section.exclude)
        ]
        if not files:
            continue
        titles = (
            _flat_titles(files)
            if section.layout == "flat"
            else [posixpath.basename(p) for p in files]
        )
        entries.append(
            {
                "label": section.label,
                "layout": section.layout,
                "docs": [
                    {"path": p, "title": t} for p, t in zip(files, titles, strict=True)
                ],
            }
        )
    return entries


def _flat_titles(files: Sequence[str]) -> list[str]:
    """Each file's name in a flat list: its folder for a README, else its path less ``.md``.

    The folder all the names share is taken off, so ``service/a/README.md``
    and ``service/b/README.md`` read ``a`` and ``b``.
    """
    names = [_flat_name(p) for p in files]
    prefix = posixpath.commonpath([posixpath.dirname(n) for n in names])
    return [posixpath.relpath(n, prefix) if prefix else n for n in names]


def _flat_name(path: str) -> str:
    folder, name = posixpath.split(path)
    if name in _FOLDER_DOCS and folder:
        return folder
    return path.removesuffix(".md")


async def read_project_docs(main_path: Path) -> list[DocSectionEntry]:
    """The Doc sections of the ``_main`` worktree at ``main_path``, read from HEAD.

    ``docs:`` is read from the working tree, so an edit to it shows at once.
    A config that does not load gives no sections.
    """
    try:
        sections = load_config_or_default(main_path).docs
    except Exception as exc:  # noqa: BLE001 — a bad config is not a failed read
        log.warning("No doc sections for %s: %s", main_path, exc)
        return []
    if not sections:
        return []
    files = await list_files(main_path, BRANCH)
    return doc_sections(files["paths"], sections)
