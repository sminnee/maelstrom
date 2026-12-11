"""The Purge of a sensitive task. Each test cites its rule in ``purge-task.feature``."""

import hashlib
from pathlib import Path
from unittest.mock import patch

import pytest

from mael_domain import task as model
from mael_domain.attachments import bucket_dir
from mael_domain.session_logs import SessionLogArchive
from mael_domain.task_purge import DELETED_NOTE, purge
from mael_domain.task_table import InMemoryTaskTable

SESSION = "0b5a3c1e-7f2d-4b8e-9a61-3d4c5e6f7a8b"
NOW = "2026-12-11T09:00:00+00:00"


class Purger:
    """One project's tasks and files, under a temp dir."""

    def __init__(self, root: Path) -> None:
        self.table = InMemoryTaskTable()
        self.home = root / "claude"
        self.scratch = root / "scratch"
        self.logs = SessionLogArchive(root / "session-logs", self.home / "projects")

    async def add(self, id: str = "a", status: str = "merged", **fields) -> None:
        fields = {"sensitive": True, **fields}
        await model.create(self.table, project="p", title=id, id=id, **fields)
        await model.add_session(self.table, "p", id, SESSION, "claude")
        await model.move(self.table, "p", id, status)

    async def purge(self, id: str = "a", *, live=False, agent_ids=(), **over):
        return await purge(
            self.table,
            "p",
            id,
            logs=self.logs,
            claude_home=self.home,
            scratch_root=self.scratch,
            agent_ids=agent_ids,
            live=live,
            **{"now": NOW, **over},
        )

    async def load(self, id: str = "a") -> model.Task:
        return await model.load(self.table, "p", id)


@pytest.fixture
def purger(tmp_path) -> Purger:
    return Purger(tmp_path)


def stored(bucket: str, name: str = "x.png", data: bytes = b"secret") -> Path:
    path = bucket_dir("p", bucket) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def media_name(data: bytes) -> str:
    """The name ``save_media`` gives a document's picture."""
    return f"shot-{hashlib.sha256(data).hexdigest()[:12]}.png"


def link(bucket: str, name: str = "x.png") -> str:
    return f"![shot]({{{{MAEL_TASK_DIR}}}}/images/{bucket}/{name})"


@pytest.mark.parametrize(
    ("status", "sensitive", "live", "deleting", "runs"),
    [
        ("merged", True, False, False, True),
        ("cancelled", True, False, False, True),
        ("merged", False, False, False, False),
        ("in-progress", True, False, False, False),
        ("merged", True, True, False, False),
        ("in-progress", True, False, True, True),
        ("in-progress", True, True, True, False),
    ],
    ids=[
        "done",
        "cancelled",
        "not-sensitive",
        "not-done",
        "live",
        "deleting",
        "deleting-live",
    ],
)
async def test_purge_task_R1_runs_only_when_the_work_is_over(
    purger, status, sensitive, live, deleting, runs
):
    await purger.add(status=status, sensitive=sensitive)
    path = stored("a")
    before = await purger.load()

    purged = await purger.purge(live=live, deleting=deleting)

    assert path.exists() is not runs
    assert bool(purged.blocked) is not runs
    if not runs:
        assert await purger.load() == before


@pytest.mark.parametrize(
    ("bucket", "content"),
    [
        ("a", ""),
        ("agent-ag1", ""),
        ("draft-q1", link("draft-q1", "another.png")),
        ("NORT-3", link("NORT-3")),
    ],
    ids=["task", "agent", "draft", "linked-file"],
)
async def test_purge_task_E2_each_kind_of_bucket(purger, bucket, content):
    await purger.add(content=content)
    path = stored(bucket)
    await purger.purge(agent_ids=["ag1"])
    assert not path.exists()


@pytest.mark.parametrize(
    "form",
    [
        "![x]({token}/a/x.png)",
        "![x]({root}/a/x.png)",
        "![x](/api/attachments/p/a/x.png)",
        "Read {root}/a/x.png.",
    ],
    ids=["token", "absolute", "route", "bare"],
)
async def test_purge_task_E2_each_form_of_link_holds_the_file(purger, form):
    root = bucket_dir("p", "a").parent
    content = form.replace("{token}", "{{MAEL_TASK_DIR}}/images")
    await purger.add("b", status="todo", content=content.replace("{root}", str(root)))
    await purger.add()
    path = stored("a")
    assert (await purger.purge()).waits is True
    assert path.exists()


async def test_purge_task_E2_a_file_that_a_template_links_stays_for_good(purger):
    await purger.add(content=link("a"))
    await purger.add("t", status="template", content=link("a"))
    path = stored("a")
    assert (await purger.purge()).complete is True
    assert path.exists()


async def test_purge_task_E2_a_file_beside_a_linked_one_stays(purger):
    """A Linear Bucket is another brief's too, so only the linked file goes."""
    await purger.add(content=link("NORT-3"))
    stored("NORT-3")
    other = stored("NORT-3", "other.png")
    await purger.purge()
    assert other.exists()


async def test_purge_task_E2_a_link_does_not_reach_outside_the_attachments(purger):
    await purger.add(content="![x]({{MAEL_TASK_DIR}}/images/../x.png)")
    outside = stored("a").parent.parent.parent / "x.png"
    outside.write_bytes(b"keep")
    await purger.purge()
    assert outside.exists()


async def test_purge_task_E2_a_file_that_an_unfinished_task_links_stays_until_it_ends(
    purger,
):
    await purger.add(content=link("a"))
    await purger.add("b", status="todo", content=link("a"), sensitive=False)
    path = stored("a")

    assert (await purger.purge()).complete is False
    assert path.exists()

    await model.move(purger.table, "p", "b", "cancelled")
    assert (await purger.purge()).complete is True
    assert not path.exists()


async def test_purge_task_E3_the_files_of_each_session_go_and_no_others(purger):
    await purger.add()
    slug = purger.logs.transcript_root / "-dev-alpha"
    gone = [
        slug / f"{SESSION}.jsonl",
        slug / SESSION / "subagents" / "agent-1.jsonl",
        purger.logs.task_dir("p", "a") / f"{SESSION}.jsonl",
        # Archived before the task was renamed to "a".
        purger.logs.task_dir("p", "old-id") / f"{SESSION}.jsonl",
        purger.home / "file-history" / SESSION / "f@v1",
        purger.home / "session-env" / SESSION / "env",
        purger.scratch / "-dev-alpha" / SESSION / "shot.png",
    ]
    stays = [
        slug / "another.jsonl",
        purger.logs.task_dir("p", "b") / "another.jsonl",
    ]
    for path in [*gone, *stays]:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("x")

    await purger.purge()

    assert [p for p in gone if p.exists()] == []
    assert [p for p in stays if not p.exists()] == []


async def test_purge_task_E4_the_task_stays_with_a_note_for_each_link(purger):
    await purger.add(
        content=f"See {link('a')} and\n[File: pay\\[1\\].csv, 4 KB]"
        "({{MAEL_TASK_DIR}}/images/draft-q1/pay.csv).\n\n[docs](https://x.test/a)",
        priority="high",
    )
    stored("a")
    stored("draft-q1", "pay.csv")
    before = await purger.load()

    await purger.purge()

    after = await purger.load()
    assert after.content == (
        f"See {DELETED_NOTE} and\n{DELETED_NOTE}.\n\n[docs](https://x.test/a)"
    )
    assert after.log == (
        f"- {NOW} Purged: the attachments and the transcripts are deleted."
    )
    assert (after.priority, after.status, after.sessions) == (
        "high",
        "merged",
        before.sessions,
    )


async def test_purge_task_E4_document_media_stay_unless_they_copy_an_attachment(purger):
    await purger.add()
    stored("a", data=b"secret")
    kept = stored("a", media_name(b"screenshot"), b"screenshot")
    copy = stored("a", media_name(b"secret"), b"secret")
    # It only looks like media: the digest is not its own.
    upload = stored("a", "scan-0123456789ab.png", b"other")

    await purger.purge()

    assert kept.exists()
    assert not copy.exists()
    assert not upload.exists()


async def test_purge_task_E4_text_after_an_open_bracket_stays(purger):
    await purger.add(content=f"range [0, 10)\n\nKeep this. {link('a')} end")
    stored("a")
    await purger.purge()
    assert (await purger.load()).content == (
        f"range [0, 10)\n\nKeep this. {DELETED_NOTE} end"
    )


async def test_purge_task_E4_an_unreadable_file_is_not_taken_for_an_upload(purger):
    await purger.add()
    path = stored("a", media_name(b"screenshot"), b"screenshot")
    with patch.object(Path, "read_bytes", side_effect=PermissionError(13, "denied")):
        purged = await purger.purge()
    assert path.exists()
    assert "could not read" in purged.failed[0]


async def test_purge_task_E4_the_log_says_when_a_file_stays(purger):
    await purger.add()
    await purger.add("b", status="todo", content=link("a"))
    stored("a")
    stored("a", "y.png")
    await purger.purge()
    assert (await purger.load()).log == (
        f"- {NOW} Purged in part: an attachment that an unfinished task links stays."
    )


async def test_purge_task_E4_an_edit_during_the_purge_is_kept(purger):
    """The updated time that is reported is the old one, so the next pass looks again."""
    await purger.add(content=link("a"))
    stored("a")
    before = await purger.load()
    table, real = purger.table, purger.table.list

    async def edit_then_list(*args, **kwargs):
        await model.update(table, "p", "a", content="edited", now="2026-12-11T08:59:00")
        return await real(*args, **kwargs)

    with patch.object(table, "list", edit_then_list):
        purged = await purger.purge()
    assert (await purger.load()).content == "edited"
    assert purged.updated == before.updated


async def test_purge_task_E5_a_second_purge_changes_nothing(purger):
    await purger.add(content=link("a"))
    stored("a")
    await purger.purge()
    after = await purger.load()

    again = await purger.purge(now="2026-12-12T09:00:00+00:00")

    assert (again.deleted, again.complete) == (0, True)
    assert await purger.load() == after


async def test_purge_task_E5_a_file_that_cannot_be_deleted_is_tried_again(purger):
    """The link into a draft Bucket is what finds the file again, so it stays."""
    await purger.add(content=link("draft-q1", "gone.png"))
    stored("draft-q1", "gone.png")
    stuck = stored("draft-q1", "stuck.png")
    real = Path.unlink

    def unlink(self, *args, **kwargs):
        if self.name == "stuck.png":
            raise PermissionError(13, "Permission denied")
        real(self, *args, **kwargs)

    with patch.object(Path, "unlink", unlink):
        purged = await purger.purge()
    assert purged.complete is False
    assert "stuck.png" in purged.failed[0]

    assert (await purger.purge()).complete is True
    assert not stuck.exists()
    assert (await purger.load()).content == DELETED_NOTE
