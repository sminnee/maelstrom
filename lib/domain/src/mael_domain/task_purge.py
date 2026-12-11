"""The **Purge**: delete what a sensitive task leaves on disk.

See ``docs/specs/tasks/task-tracker/purge-task.feature``. A Purge deletes the
task's media attachments, and the transcripts of its sessions. The task and its
Task documents stay.

The order makes a Purge safe to stop at any point. The files go first, and the
task's content is written last. So a link is replaced only when its file is
gone, and the next Purge finds the rest.
"""

import asyncio
import os
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

from mael_common.util import now_iso

from . import task as model
from .attachments import (
    ROUTE,
    bucket_dir,
    file_digest,
    is_bare_name,
    is_saved_media,
)
from .session_logs import Removal, SessionLogArchive, SessionRef, safe_session_name
from .state_db import paths
from .task_table import TaskTable

#: What replaces a link to a deleted attachment. The label goes with the link:
#: it holds the file's name.
DELETED_NOTE = "*(attachment deleted)*"

#: The directory Claude Code keeps each session's scratch files in, by project slug.
SCRATCH_ROOT = Path(f"/tmp/claude-{os.getuid()}")

#: One file of the attachments directory: its Bucket, then its name.
FileKey = tuple[str, str]


@dataclass(frozen=True)
class Purged:
    """What one Purge did.

    ``blocked`` says why it deleted nothing. ``waits`` says that a file stays
    because an unfinished task links it, for a later Purge to delete.
    """

    blocked: str = ""
    deleted: int = 0
    failed: list[str] = field(default_factory=list)
    waits: bool = False
    #: The task's updated time after the Purge.
    updated: str = ""

    @property
    def complete(self) -> bool:
        """Whether no later Purge has work to do, until the task changes."""
        return not (self.blocked or self.failed or self.waits)


@dataclass(frozen=True)
class _Plan:
    """What the file work needs to know, read from the tasks before it starts."""

    project: str
    #: The task's own Bucket, which can hold document media too.
    own_bucket: str
    #: The other Buckets that are all this task's: its agents', and its drafts'.
    buckets: list[str]
    linked: set[FileKey]
    #: The files that the content of another unfinished task links.
    shared: set[FileKey]
    #: The files that the content of a **Template** links. It never ends, so no
    #: later Purge waits for these: the Template's own Purge deletes them.
    kept: set[FileKey]


async def purge(
    table: TaskTable,
    project: str,
    id: str,
    *,
    logs: SessionLogArchive,
    claude_home: Path,
    agent_ids: Iterable[str],
    live: bool,
    deleting: bool = False,
    scratch_root: Path = SCRATCH_ROOT,
    now: str | None = None,
) -> Purged:
    """Delete the attachments and the transcripts of the sensitive task ``project/id``.

    ``agent_ids`` names each agent of the task: a message to an agent has a
    Bucket of its own. ``live`` says that the task has a Live session.
    ``deleting`` says that the task is about to be deleted, so it need not be
    Done or cancelled, and it is not written.

    Raises:
        KeyError: If there is no such task.
    """
    task = await model.load(table, project, id)
    if not task.sensitive:
        return Purged(blocked=f"Task {id} is not sensitive")
    if not deleting and not model.is_terminal(task):
        return Purged(blocked=f"Task {id} is not done or cancelled")
    if live:
        return Purged(blocked=f"Task {id} has a live session. Close it first.")

    linked = _links(task.content, project)
    shared: set[FileKey] = set()
    kept: set[FileKey] = set()
    for other in await table.list(project):
        if other.id == id or model.is_terminal(other):
            continue
        held = kept if other.status == model.STATUS_TEMPLATE else shared
        held |= _links(other.content, project)
    plan = _Plan(
        project=project,
        own_bucket=id,
        buckets=sorted(
            {f"agent-{agent_id}" for agent_id in agent_ids}
            | {bucket for bucket, _ in linked if bucket.startswith("draft-")}
        ),
        linked=linked,
        shared=shared,
        kept=kept,
    )
    sessions = [SessionRef(s.id, s.harness) for s in task.sessions]

    def work() -> tuple[Removal, bool]:
        removal = Removal()
        _delete_transcripts(removal, project, id, sessions, logs)
        _delete_leftovers(removal, sessions, claude_home, scratch_root)
        waits = _delete_files(removal, plan)
        return removal, waits

    removal, waits = await asyncio.to_thread(work)

    updated = task.updated
    if not deleting:
        updated = await _write(table, project, id, removal, waits, updated, now)
    return Purged(
        deleted=len(removal.deleted),
        failed=removal.failed,
        waits=waits,
        updated=updated,
    )


async def _write(
    table: TaskTable,
    project: str,
    id: str,
    removal: Removal,
    waits: bool,
    updated: str,
    now: str | None,
) -> str:
    """Replace the dead links and add the log line, in one save. Returns the updated time.

    The task is read again, so an edit the user made meanwhile is kept.
    """
    async with table.transact():
        fresh = await model.load(table, project, id)
        content = _without_dead_links(fresh.content, project)
        if not removal.deleted and content == fresh.content:
            # A user's edit moves the updated time, and can add a link. So the
            # time the files were read at is the one to report.
            return updated
        edited = fresh.updated != updated
        stamp = now if now is not None else now_iso()
        if removal.failed:
            what = "Purged in part: some files could not be deleted."
        elif waits:
            what = "Purged in part: an attachment that an unfinished task links stays."
        else:
            what = "Purged: the attachments and the transcripts are deleted."
        entry = f"- {stamp} {what}"
        fresh.content = content
        fresh.log = f"{fresh.log}\n{entry}".strip()
        fresh.updated = stamp
        await table.save(fresh)
        return updated if edited else stamp


# --- the file work: blocking, and run on a thread ---


def _delete_transcripts(
    removal: Removal,
    project: str,
    id: str,
    sessions: list[SessionRef],
    logs: SessionLogArchive,
) -> None:
    try:
        logs.delete(project, id, sessions, removal)
    except (OSError, ValueError) as exc:
        removal.failed.append(str(exc))


def _delete_leftovers(
    removal: Removal, sessions: list[SessionRef], claude_home: Path, scratch_root: Path
) -> None:
    """Delete what Claude Code keeps for a session outside its transcript."""
    for session in sessions:
        if not safe_session_name(session.id):
            continue
        removal.remove(claude_home / "file-history" / session.id)
        removal.remove(claude_home / "session-env" / session.id)
        for found in sorted(scratch_root.glob(f"*/{session.id}")):
            removal.remove(found)


def _delete_files(removal: Removal, plan: _Plan) -> bool:
    """Delete the plan's attachments. True when a file stays for a later Purge."""
    files = set(plan.linked)
    buckets = [plan.own_bucket, *plan.buckets]
    for bucket in buckets:
        try:
            files |= {(bucket, name) for name in _names(plan.project, bucket)}
        except (OSError, ValueError) as exc:
            removal.failed.append(str(exc))
    present = {
        key: path
        for key in files
        if (path := _path(plan.project, *key)) is not None and path.is_file()
    }
    held = plan.shared | plan.kept
    uploads: dict[FileKey, Path] = {}
    copies: dict[str, list[Path]] = {}
    for key, path in present.items():
        try:
            if key[0] != plan.own_bucket or not is_saved_media(path):
                uploads[key] = path
            elif key not in held:
                copies.setdefault(file_digest(path), []).append(path)
        except OSError as exc:
            # It cannot be told from the media of a Task document, so it stays.
            removal.failed.append(f"could not read {path}: {exc.strerror or exc}")
    waits = any(key in plan.shared for key in uploads)

    for key, path in uploads.items():
        if key in held:
            continue
        # The copies go first: with the upload gone, the next Purge could not
        # tell that a copy that stayed is one.
        try:
            same = copies.get(file_digest(path), []) if copies else []
        except OSError as exc:
            removal.failed.append(f"could not read {path}: {exc.strerror or exc}")
            continue
        if all([removal.remove(copy) for copy in same]):
            removal.remove(path)

    for bucket in sorted({key[0] for key in present} | set(buckets)):
        directory = _path(plan.project, bucket)
        try:
            if directory is not None:
                directory.rmdir()
        except OSError:
            pass  # It still holds a file, or was never made.
    return waits


def _names(project: str, bucket: str) -> list[str]:
    directory = bucket_dir(project, bucket)
    return [p.name for p in directory.iterdir()] if directory.is_dir() else []


def _path(project: str, bucket: str, name: str | None = None) -> Path | None:
    """A Bucket, or one file in it. ``None`` for a name that could reach outside."""
    try:
        directory = bucket_dir(project, bucket)
    except ValueError:
        return None
    if name is None:
        return directory
    return directory / name if is_bare_name(name) else None


# --- links ---


def _target(project: str) -> str:
    """A pattern for the target of a link to one of ``project``'s attachments."""
    prefixes = "|".join(
        (
            re.escape(f"{model.MAEL_TASK_DIR_TOKEN}/images/"),
            re.escape(f"{paths.attachments_root() / project / 'images'}/"),
            re.escape(f"{ROUTE}/{project}/"),
        )
    )
    # A name ends in a character that cannot also end a sentence.
    return (
        rf"(?:{prefixes})(?P<bucket>[A-Za-z0-9._-]+)/"
        r"(?P<name>[A-Za-z0-9._-]*[A-Za-z0-9_-])"
    )


def _links(content: str, project: str) -> set[FileKey]:
    """Every file of the attachments directory that ``content`` names."""
    return {(m["bucket"], m["name"]) for m in re.finditer(_target(project), content)}


def _without_dead_links(content: str, project: str) -> str:
    """``content`` with a note in place of each link to a file that is gone.

    A link into a draft Bucket that still holds files stays: it is the one
    record that the Bucket is this task's.
    """

    def replaced(match: re.Match[str]) -> str:
        path = _path(project, match["bucket"], match["name"])
        if path is None or path.is_file():
            return match[0]
        if match["bucket"].startswith("draft-") and path.parent.is_dir():
            return match[0]
        return DELETED_NOTE

    target = _target(project)
    # A whole markdown link first, then a target that stands alone.
    # The label holds no bare bracket and no line break, so an unmatched "[" in
    # prose cannot start the match and take that prose with it.
    content = re.sub(
        rf"!?\[(?:\\[^\n]|[^\[\]\\\n])*\]\({target}[^()]*\)", replaced, content
    )
    return re.sub(target, replaced, content)
