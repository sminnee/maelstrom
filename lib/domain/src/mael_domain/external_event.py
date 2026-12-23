"""The **External event**: a turn the server writes to an agent from outside its conversation.

One envelope for every source, so the agent and the transcript tell it from
the user's words. The facts are attributes; the body is what to do. See
``docs/dev/orchestrator-server.md``, "External events".
"""

import difflib
import html
import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from .github_model import PrStatus
from .task import STATUS_CANCELLED, ends_build, follow_ref, split_follow_ref

if TYPE_CHECKING:
    from collections.abc import Callable

    from .merge_request import Build, MergeRequest
    from .protocol import Task

BUILD = "build"
MERGE = "merge"
GATE = "gate"
GITHUB = "github"
JIG = "jig"
ORCHESTRATOR = "orchestrator"
ORCHESTRATOR_UI = "orchestrator-ui"

DOCUMENT_APPROVED = "document.approved"
DOCUMENT_CHANGES_REQUESTED = "document.changes_requested"
CHANGES_COMMENTED = "changes.commented"
JIG_MONKEYPATCH = "jig.monkeypatch"
JIG_PARAM_SET = "jig.param_set"
JIG_PICK = "jig.pick"
JIG_CONTROLS = "jig.controls"
GATE_PASSED = "gate.passed"
GATE_FAILED = "gate.failed"
GATE_CANCELLED = "gate.cancelled"
BUILD_QUEUED = "build.queued"
BUILD_PASSED = "build.passed"
BUILD_FAILED = "build.failed"
BUILD_REBASE = "build.rebase"
MERGE_MERGED = "merge.merged"
PR_WATCHING = "pr.watching"
PR_CHECKS_FAILED = "pr.checks_failed"
PR_CHECKS_PASSED = "pr.checks_passed"
PR_CONFLICT = "pr.conflict"
PR_MERGED = "pr.merged"
SESSION_COMPACTED = "session.compacted"
SESSION_NOT_COMPACTED = "session.not_compacted"
TASK_UPDATED = "task.updated"
TASK_QUEUED = "task.queued"
DOCUMENT_NOT_STORED = "document.not_stored"
SYNC_SUCCEEDED = "sync.succeeded"
SYNC_FAILED = "sync.failed"
ENV_STARTED = "env.started"
ENV_STOPPED = "env.stopped"
ENV_RESTARTED = "env.restarted"
ENV_FAILED = "env.failed"

#: The event type of a done environment Operation, by its action.
_ENV_DONE = {"start": ENV_STARTED, "stop": ENV_STOPPED, "restart": ENV_RESTARTED}

#: What started a sync: a PR merge (a **Merged sync**), the user's Sync, or
#: the open before a launch.
SYNC_BY_MERGE = "merge"
SYNC_BY_USER = "user"
SYNC_BY_OPEN = "open"

#: The task fields whose change tells the task's agent. See "Task edits" in
#: ``docs/dev/orchestrator-server.md``.
WATCHED_TASK_FIELDS = ("title", "content", "status", "follows", "branch", "postMerge")

#: The task fields that an event reports beside a watched one. A change to
#: these alone sends nothing. See "Task edits" in
#: ``docs/dev/orchestrator-server.md``.
REPORTED_TASK_FIELDS = (
    "command",
    "mode",
    "model",
    "executeModel",
    "priority",
    "parent",
    "sensitive",
    "comms",
    "schedule",
    "trigger",
)

#: The task fields that hold prose, which an event shows as a diff.
_PROSE_TASK_FIELDS = ("content", "postMerge")

#: The longest diff an event carries, in characters. A longer one becomes
#: line counts.
TASK_DIFF_LIMIT = 20_000

_TAG = "external-event"


@dataclass(frozen=True)
class ExternalEvent:
    source: str
    type: str
    attrs: dict[str, str] = field(default_factory=dict)
    body: str = ""


def render(event: ExternalEvent) -> str:
    """The envelope as the agent reads it: ``source`` and ``type`` first."""
    pairs = {"source": event.source, "type": event.type, **event.attrs}
    attrs = " ".join(f'{name}="{html.escape(value)}"' for name, value in pairs.items())
    # A body carries outside text: a comment, CSS, a param label. An envelope
    # tag in it would end this one early, or forge a second one.
    body = _TAG_IN_BODY.sub(r"&lt;\1", event.body.strip())
    return f"<{_TAG} {attrs}>\n{body}\n</{_TAG}>"


_TAG_IN_BODY = re.compile(rf"<(/?{_TAG})")


#: The whole turn is one envelope and nothing else. The body may not run past
#: its own closing tag, so two envelopes either side of real text are not one;
#: see `_TASK_NOTIFICATION` in `normalise.py`.
_ENVELOPE = re.compile(
    rf'^<{_TAG}((?:\s+[a-z][a-z0-9_-]*="[^"]*")*)\s*>'
    rf"((?:(?!</{_TAG}>)[\s\S])*)</{_TAG}>$"
)
_ATTR = re.compile(r'([a-z][a-z0-9_-]*)="([^"]*)"')


def parse(text: str) -> ExternalEvent | None:
    """The event ``text`` is, or ``None`` when it is anything else."""
    match = _ENVELOPE.match(text.strip())
    if match is None:
        return None
    attrs = {name: html.unescape(value) for name, value in _ATTR.findall(match[1])}
    source, type_ = attrs.pop("source", ""), attrs.pop("type", "")
    if not source or not type_:
        return None
    return ExternalEvent(source, type_, attrs, match[2].strip())


@dataclass(frozen=True)
class PrLedger:
    """What the agents of a PR were last told, so nothing is told twice."""

    state: str
    conflicting: bool
    told_failed_oid: str
    told_green_oid: str


#: States whose checks are green. A conflict or an unknown mergeability is
#: read only after the checks, so the checks passed.
_GREEN = frozenset({"ready", "conflict", "unknown"})


def pr_events(
    pr: PrStatus, told: PrLedger | None
) -> tuple[list[ExternalEvent], PrLedger]:
    """The events ``pr`` is news for, and the ledger after them.

    ``told`` is ``None`` the first time the PR is seen.
    """
    number, short = pr.number, pr.head_oid[:7]
    failed_oid = told.told_failed_oid if told else ""
    green_oid = told.told_green_oid if told else ""
    events: list[ExternalEvent] = []

    def add(type_: str, body: str, *, head: bool = False) -> None:
        attrs = {"pr": str(number), **({"head": short} if head else {})}
        events.append(ExternalEvent(GITHUB, type_, attrs, body))

    if pr.state == "merged":
        if told is None or told.state != "merged":
            add(PR_MERGED, f"PR #{number} has merged. No action needed.")
    else:
        if told is None:
            add(
                PR_WATCHING,
                f"Maelstrom will tell you when CI on PR #{number} fails or passes, "
                "when it conflicts, and when it merges. End your turn after the "
                "push; do not wait on CI.",
            )
        if pr.state == "ci-failed" and pr.head_oid != failed_oid:
            failed_oid = pr.head_oid
            add(
                PR_CHECKS_FAILED,
                f"CI failed on PR #{number} at {short}. Investigate with "
                "`mael gh read-pr` and `mael gh check-log <run> --failed-only`, "
                "fix the failures, commit fixups, and run `mael sync`.",
                head=True,
            )
        if pr.state in _GREEN and pr.checks_seen and pr.head_oid != green_oid:
            green_oid = pr.head_oid
            add(
                PR_CHECKS_PASSED,
                f"CI passed on PR #{number} at {short}. No action needed.",
                head=True,
            )
        if pr.conflicting and not (told and told.conflicting):
            add(
                PR_CONFLICT,
                f"PR #{number} conflicts with its base. Run `mael sync`, resolve "
                "the conflicts, and continue the rebase.",
            )
    return events, PrLedger(pr.state, pr.conflicting, failed_oid, green_oid)


def ledger_without(
    told: PrLedger | None, ledger: PrLedger, undelivered: list[ExternalEvent]
) -> PrLedger:
    """``ledger`` with the news of the ``undelivered`` events left as ``told`` had it.

    For a batch that was sent in part: the events an agent took are not news
    again, and each other event is.
    """
    base = told or PrLedger("", False, "", "")
    due = {event.type for event in undelivered}
    return PrLedger(
        base.state if PR_MERGED in due else ledger.state,
        base.conflicting if PR_CONFLICT in due else ledger.conflicting,
        base.told_failed_oid if PR_CHECKS_FAILED in due else ledger.told_failed_oid,
        base.told_green_oid if PR_CHECKS_PASSED in due else ledger.told_green_oid,
    )


#: The gate states tangier counts as a pass.
_GATE_OK = frozenset({"passed", "not-needed", "verified"})
#: The gate states that did not run: not started, cut off, or cancelled.
_GATE_NOT_RUN = frozenset({"pending", "running", "cancelled"})
#: The gate states that are not a failure. Every other state is a failed gate:
#: it makes a cancelled job ``gate.failed``, and the failure body names it, so a
#: state this version does not know still names its gate.
_GATE_NOT_FAILED = _GATE_OK | _GATE_NOT_RUN


def _gate_summary(gates: list[dict[str, Any]]) -> list[str]:
    """The ``Passed:`` and ``Not run:`` lines for *gates*, each left out when empty."""
    lines = []
    for label, states in (("Passed", _GATE_OK), ("Not run", _GATE_NOT_RUN)):
        names = [str(g.get("name")) for g in gates if g.get("state") in states]
        if names:
            lines.append(f"{label}: {', '.join(names)}")
    return lines


def sync_event(
    worktree: str,
    branch: str,
    head: str,
    *,
    trigger: str,
    conflict: str | None = None,
    pr: int | None = None,
) -> ExternalEvent:
    """``sync.succeeded``, or ``sync.failed`` when ``conflict`` holds git's message."""
    attrs = {"worktree": worktree, "branch": branch, "trigger": trigger}
    if pr is not None:
        attrs["pr"] = str(pr)
    attrs["head"] = head
    what = (
        f"PR #{pr} merged, so {branch} was rebased onto origin/main past its "
        "merged commits"
        if trigger == SYNC_BY_MERGE
        else f"{branch} was rebased onto origin/main"
    )
    if conflict is None:
        tail = " It was not pushed." if trigger == SYNC_BY_MERGE else ""
        return ExternalEvent(
            ORCHESTRATOR,
            SYNC_SUCCEEDED,
            attrs,
            f"{what}. HEAD is now {head}.{tail} No action needed.",
        )
    return ExternalEvent(
        ORCHESTRATOR,
        SYNC_FAILED,
        attrs,
        f"{what}, and the rebase stopped on a conflict. The rebase is still in "
        "progress in this worktree. Run /resolve-rebase-conflicts to finish it. "
        f"Git said:\n\n{conflict}",
    )


def env_event(
    worktree: str,
    action: str,
    service: str | None,
    *,
    done: str,
    failing: str,
    error: str | None = None,
) -> ExternalEvent:
    """How a ``worktree.env`` Operation ended, as one ``env.*`` event.

    The type is ``env.started``, ``env.stopped``, ``env.restarted`` or
    ``env.failed``. ``done`` and ``failing`` are the Operation's own words,
    such as "Stopped the environment of alpha", so the event and the console
    say the same.
    ``error`` is the failure's message; it makes the event ``env.failed``.
    """
    attrs = {"worktree": worktree, "action": action}
    if service:
        attrs["service"] = service
    if error is not None:
        return ExternalEvent(
            ORCHESTRATOR,
            ENV_FAILED,
            attrs,
            f"{failing}. Someone else asked for this action, so do not retry it "
            f"unless your work needs it. The error:\n\n{error}",
        )
    if action == "stop":
        tail = (
            "Someone else stopped it. Start it again with `mael env start` only "
            "when your work needs it."
        )
    else:
        tail = "Someone else asked for this action. No action needed."
    return ExternalEvent(ORCHESTRATOR, _ENV_DONE[action], attrs, f"{done}. {tail}")


def gate_failure_lines(job: dict[str, Any]) -> list[str]:
    """One ``- <gate>: <state> (exit <code>)`` line per failed gate of ``job``."""
    lines = []
    for gate in job.get("gates") or []:
        if not isinstance(gate, dict) or gate.get("state") in _GATE_NOT_FAILED:
            continue
        gate_state = gate.get("state")
        code = gate.get("code")
        line = f"- {gate.get('name')}: {gate_state}"
        if code is not None:
            line += f" (exit {code})"
        if gate_state == "unrecorded":
            line += (
                ": the worktree changed while the gate ran, so its pass wrote no record"
            )
        lines.append(line)
    return lines


def gate_event(job: dict[str, Any]) -> ExternalEvent:
    """The event a finished gate job is, as ``tangier gate status --json`` gives it.

    Any end but ``passed`` and ``cancelled`` is a failure: a job that ``died``,
    or a state this version does not know, must not read as a pass. A
    ``cancelled`` job with a failed gate is a failure too: tangier ends a
    fail-fast job ``cancelled`` when one gate fails.
    """
    number, short = str(job["id"]), str(job.get("head") or "")[:7]
    gates = [g for g in job.get("gates") or [] if isinstance(g, dict)]
    attrs = {"job": number, "head": short}
    state = job.get("state")
    if state == "passed":
        names = ", ".join(str(g.get("name")) for g in gates)
        return ExternalEvent(
            GATE, GATE_PASSED, attrs, f"Gate job {number} passed: {names}."
        )
    failed = gate_failure_lines(job)
    if state == "cancelled" and not failed:
        lines = [f"Gate job {number} was cancelled.", *_gate_summary(gates)]
        return ExternalEvent(GATE, GATE_CANCELLED, attrs, "\n".join(lines))
    lines = [f"Gate job {number} failed at {short}:", *failed]
    lines += [
        *_gate_summary(gates),
        f"Log: {job.get('log')}",
        "Read the log, fix the failures, commit, and run the gates again.",
    ]
    return ExternalEvent(GATE, GATE_FAILED, attrs, "\n".join(lines))


def build_event(mr: "MergeRequest", build: "Build") -> ExternalEvent | None:
    """The event ``build`` of ``mr`` is for its chaperone, by the Build's state.

    A ``running`` Queue build sends no event: the next state follows. The
    queue tells a ``cancelled`` one only while it is linked: its gate job was
    cancelled outside the queue, so nothing runs it again until a submit.
    """
    short = build.sha[:7]
    attrs = _merge_attrs(mr, build.id)
    attrs["sha"] = short
    if build.state == "queued":
        return ExternalEvent(
            BUILD,
            BUILD_QUEUED,
            attrs,
            f"The Build queue accepted {short} as Queue build {build.id} of Merge "
            f"request {mr.id}. Maelstrom will tell you with `build.passed` or "
            "`build.failed` when it ends. End your turn; do not wait on it.",
        )
    if build.state == "passed":
        return ExternalEvent(
            BUILD,
            BUILD_PASSED,
            attrs,
            f"Queue build {build.id} passed every gate at {short}. The user reviews "
            f"Merge request {mr.id} and merges it. No action needed.",
        )
    if build.state == "failed":
        return ExternalEvent(
            BUILD,
            BUILD_FAILED,
            attrs,
            f"Queue build {build.id} failed at {short}:\n{build.detail}\n"
            f"Read the log, fix the failures, commit, {_RESUBMIT}",
        )
    if build.state == "cancelled":
        return ExternalEvent(
            BUILD,
            BUILD_FAILED,
            attrs,
            f"The gate job of Queue build {build.id} at {short} was cancelled outside "
            f"the Build queue. Check why, then {_RESUBMIT}",
        )
    if build.state == "stale":
        return ExternalEvent(
            BUILD,
            BUILD_REBASE,
            attrs,
            f"`main` moved since {short} was submitted, so Queue build {build.id} ran "
            "no gate. Run `mael sync`, resolve any conflict, " + _RESUBMIT,
        )
    return None


_RESUBMIT = (
    "run the light gates, and run `mael merge submit` again. End your turn "
    "after the submit; do not wait on the Queue build."
)


def _merge_attrs(mr: "MergeRequest", build_id: str) -> dict[str, str]:
    return {
        "task": mr.task,
        "merge-request": mr.id,
        "build": build_id,
        "sha": mr.sha[:7],
        "branch": mr.branch,
    }


def merge_event(mr: "MergeRequest") -> ExternalEvent:
    """``merge.merged``: the Merge put ``mr``'s SHA in ``main`` on origin."""
    short = mr.sha[:7]
    return ExternalEvent(
        MERGE,
        MERGE_MERGED,
        _merge_attrs(mr, mr.build),
        f"Merge request {mr.id} merged: `main` on origin is at {short}. "
        "Close the task with `mael task status done`, then end the session.",
    )


def rebase_event(mr: "MergeRequest") -> ExternalEvent:
    """``build.rebase`` from the user's click: ``main`` moved after a pass."""
    return ExternalEvent(
        BUILD,
        BUILD_REBASE,
        _merge_attrs(mr, mr.build),
        f"The user asked to merge Merge request {mr.id} at {mr.sha[:7]}, but "
        "`main` moved since the submit. Run `mael sync`, resolve any conflict, "
        + _RESUBMIT,
    )


def _diff_report(name: str, old: str, new: str) -> str:
    """The change to prose field ``name``: a fenced diff, or its line counts."""

    def lines(text: str) -> list[str]:
        return text.split("\n") if text else []

    # The first two lines are the `---` and `+++` headers, which name no file.
    diff = list(difflib.unified_diff(lines(old), lines(new), lineterm=""))[2:]
    text = "\n".join(diff)
    if len(text) > TASK_DIFF_LIMIT:
        added = sum(line.startswith("+") for line in diff)
        removed = sum(line.startswith("-") for line in diff)
        return (
            f"{name}: the diff is too long to show. "
            f"Lines added: {added}. Lines removed: {removed}."
        )
    # Prose can hold a code fence, so this one is longer than any in the diff.
    longest = max(map(len, re.findall("`+", text)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{name}:\n{fence}diff\n{text}\n{fence}"


def _edit_report(old: "Task", new: "Task", changed: list[str]) -> str:
    """Each ``changed`` field of the edit: a line for a value, a diff for prose."""
    project = new["id"].partition("/")[0]

    def shown(task: "Task", name: str) -> str:
        value = task[name]
        if name == "follows":
            value = [follow_ref(project, *split_follow_ref(project, f)) for f in value]
        if isinstance(value, bool):
            return "yes" if value else "no"
        if isinstance(value, list):
            value = ", ".join(value)
        return value or "none"

    values = [
        f"- {name}: {shown(old, name)} → {shown(new, name)}"
        for name in changed
        if name not in _PROSE_TASK_FIELDS
    ]
    diffs = [
        _diff_report(name, old[name], new[name])
        for name in _PROSE_TASK_FIELDS
        if name in changed
    ]
    return "\n\n".join((["\n".join(values)] if values else []) + diffs)


def task_edit_event(
    old: "Task", new: "Task", status_of: "Callable[[str], str | None]"
) -> ExternalEvent | None:
    """The event that tells a task's agent of its edit from ``old`` to ``new``, or ``None``.

    ``status_of`` gives a followed task's Status by wire id, or ``None`` for a
    task it does not hold. A move to done or ``cancelled`` ends the work, so it
    sends nothing. A new follow on a task whose build has not ended parks the
    task, as ``is_actionable`` counts it.
    """
    if new["done"] or new["status"] == STATUS_CANCELLED:
        return None
    if all(old[name] == new[name] for name in WATCHED_TASK_FIELDS):
        return None
    changed = [
        name
        for name in WATCHED_TASK_FIELDS + REPORTED_TASK_FIELDS
        if old[name] != new[name]
    ]
    task_key, task_id = new["id"], new["notebookId"]
    project = task_key.partition("/")[0]
    unfinished = [
        follow_ref(project, *split_follow_ref(project, dep))
        for dep in new["follows"]
        if dep not in old["follows"] and not ends_build(status_of(dep))
    ]
    report = _edit_report(old, new, changed)
    if unfinished:
        body = (
            f"Task {task_id} now follows a task whose build has not ended: "
            f"{', '.join(unfinished)}. "
            "Commit your work, write `<end-session>`, and end your turn. The user "
            "resumes the task when that build ends."
        )
        if changed != ["follows"]:
            body += f"\n\nThe whole edit:\n\n{report}"
        return ExternalEvent(
            ORCHESTRATOR,
            TASK_QUEUED,
            {"task": task_key, "follows": ",".join(unfinished)},
            body,
        )
    return ExternalEvent(
        ORCHESTRATOR,
        TASK_UPDATED,
        {"task": task_key, "fields": ",".join(changed)},
        f"Task {task_id} was edited. Adjust your work to the change. "
        f"`mael task show {task_id}` prints the whole task.\n\n{report}",
    )
