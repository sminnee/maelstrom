"""CLI commands for git operations."""

import json
import subprocess
from pathlib import Path

import click

from mael_common.shell.command import Command
from mael_common.shell.run import run_cmd
from mael_domain.config import load_config_or_default
from mael_domain.context import resolve_context
from mael_domain.git_status import read_dirty_files
from mael_domain.worktree import (
    SyncResult,
    get_commits_ahead,
    get_current_branch,
    get_local_only_commits,
    merge_to_main,
    run_git,
    squash_branch,
    uncommit_branch,
)
from mael_domain.worktree_model import (
    MAIN_BRANCH,
    ORIGIN_MAIN,
    WorktreeError,
    describe_commits,
)

from .json_flag import wants_json
from .merge_cli import _refuse_flags
from .orchestrator_client import (
    OrchestratorClient,
    merge_merge_request,
    read_merge_request,
    tell_pr_changed,
    wait_for_operation,
)
from .task_cli import _resolve_task_id


def print_rebase_conflict_help(result: SyncResult) -> None:
    """Print conflict-resolution guidance after a failed rebase.

    Shared by every ``mael sync`` path so the guidance isn't duplicated. Uses
    the captured ``merge_base``/``upstream_head`` SHAs when available to print
    precise log/diff hints.
    """
    click.echo("Rebase encountered conflicts.", err=True)
    click.echo()

    # Show commands with specific SHAs if available
    if result.merge_base and result.upstream_head:
        click.echo("To see what changed upstream:")
        click.echo(f"  git log {result.merge_base}..{result.upstream_head} --oneline")
        click.echo(f"  git diff {result.merge_base}...{result.upstream_head}")
    else:
        click.echo("To see what changed upstream:")
        click.echo(f"  git log HEAD..{ORIGIN_MAIN} --oneline")
        click.echo(f"  git diff HEAD...{ORIGIN_MAIN}")

    click.echo()
    click.echo("To resolve conflicts:")
    click.echo("  git status                  # see conflicted files")
    click.echo("  # edit files to resolve conflicts")
    click.echo("  git add <resolved-files>")
    click.echo("  git rebase --continue")
    click.echo()
    click.echo("To abort the rebase:")
    click.echo("  git rebase --abort")


def get_worktree_file_status(path: Path) -> dict[str, list[str]]:
    """The worktree's dirty files, split as the summary prints them.

    Returns:
        Dict with keys 'staged', 'modified', 'untracked', each a list of file paths.
    """
    files = read_dirty_files(path)
    return {
        "staged": [f.path for f in files if f.staged],
        "modified": [f.path for f in files if f.unstaged],
        "untracked": [f.path for f in files if f.untracked],
    }


def get_diff_stat_summary(path: Path) -> tuple[int, int, int] | None:
    """Parse git diff --stat summary line.

    Returns:
        Tuple of (files_changed, insertions, deletions) or None if no changes.
    """
    # Diff of staged + unstaged against HEAD
    result = run_cmd(
        Command(["git", "diff", "--stat", "HEAD"], cwd=path), quiet=True, check=False
    )
    if result.returncode != 0 or not result.stdout.strip():
        return None

    # The last line looks like: " 3 files changed, 10 insertions(+), 5 deletions(-)"
    lines = result.stdout.strip().split("\n")
    summary_line = lines[-1].strip()

    files = 0
    insertions = 0
    deletions = 0

    import re

    m_files = re.search(r"(\d+) files? changed", summary_line)
    m_ins = re.search(r"(\d+) insertions?\(\+\)", summary_line)
    m_del = re.search(r"(\d+) deletions?\(-\)", summary_line)

    if m_files:
        files = int(m_files.group(1))
    if m_ins:
        insertions = int(m_ins.group(1))
    if m_del:
        deletions = int(m_del.group(1))

    if files == 0:
        return None

    return (files, insertions, deletions)


def get_recent_commits(path: Path, count: int = 5) -> list[dict[str, str]]:
    """Get recent commits as list of {hash, message} dicts."""
    result = run_cmd(
        Command(["git", "log", "--oneline", f"-{count}"], cwd=path),
        quiet=True,
        check=False,
    )
    if result.returncode != 0 or not result.stdout.strip():
        return []

    commits = []
    for line in result.stdout.rstrip("\n").split("\n"):
        if not line:
            continue
        parts = line.split(" ", 1)
        commits.append(
            {"hash": parts[0], "message": parts[1] if len(parts) > 1 else ""}
        )
    return commits


def format_git_status(
    branch: str,
    commits_ahead: int,
    unpushed: int,
    file_status: dict[str, list[str]],
    diff_stat: tuple[int, int, int] | None,
    recent_commits: list[dict[str, str]],
) -> str:
    """Format git status as compact plain text."""
    lines = []

    # Branch section
    lines.append("## Branch")
    lines.append("")
    branch_info = branch
    details = []
    if commits_ahead > 0:
        details.append(f"{commits_ahead} ahead of {MAIN_BRANCH}")
    if unpushed > 0:
        details.append(f"{unpushed} unpushed")
    if details:
        branch_info += f" ({', '.join(details)})"
    lines.append(branch_info)

    # Check if working tree is clean
    has_changes = (
        file_status["staged"] or file_status["modified"] or file_status["untracked"]
    )

    if not has_changes and commits_ahead == 0:
        lines.append("")
        lines.append("---")
        lines.append("")
        lines.append(f"Clean working tree, no commits ahead of {MAIN_BRANCH}.")
        return "\n".join(lines)

    if not has_changes:
        lines.append("")
        lines.append("---")
        lines.append("")
        lines.append("Clean working tree.")
    else:
        lines.append("")
        lines.append("---")
        lines.append("")
        lines.append("## Working Tree")
        lines.append("")

        if file_status["staged"]:
            lines.append("Staged:")
            for f in file_status["staged"]:
                lines.append(f"  {f}")
        if file_status["modified"]:
            lines.append("Modified:")
            for f in file_status["modified"]:
                lines.append(f"  {f}")
        if file_status["untracked"]:
            lines.append("Untracked:")
            for f in file_status["untracked"]:
                lines.append(f"  {f}")

        if diff_stat:
            files, ins, dels = diff_stat
            lines.append(f"Diff: {files} files, +{ins} -{dels}")

    # Commits section
    if recent_commits:
        lines.append("")
        lines.append("---")
        lines.append("")
        lines.append("## Commits")
        lines.append("")
        for c in recent_commits:
            lines.append(f"{c['hash']} {c['message']}")

    return "\n".join(lines)


def build_status_dict(
    branch: str,
    commits_ahead: int,
    unpushed: int,
    file_status: dict[str, list[str]],
    diff_stat: tuple[int, int, int] | None,
    recent_commits: list[dict[str, str]],
) -> dict:
    """Build git status as a JSON-serialisable dict."""
    result = {
        "branch": branch,
        "commits_ahead": commits_ahead,
        "unpushed": unpushed,
        "staged": file_status["staged"],
        "modified": file_status["modified"],
        "untracked": file_status["untracked"],
        "diff_stat": None,
        "recent_commits": recent_commits,
    }
    if diff_stat:
        files, ins, dels = diff_stat
        result["diff_stat"] = {"files": files, "insertions": ins, "deletions": dels}
    return result


@click.group("git")
def git():
    """Git helper commands."""
    pass


@git.command("status")
@click.argument("target", required=False, default=None)
def git_status(target):
    """Show a compact git status summary."""
    output_json = wants_json()

    # Resolve working directory
    try:
        context = resolve_context(target, require_project=False, require_worktree=False)
        cwd = context.worktree_path or Path.cwd()
    except ValueError:
        cwd = Path.cwd()

    branch = get_current_branch(cwd)
    commits_ahead = get_commits_ahead(cwd, f"origin/{MAIN_BRANCH}")
    unpushed = get_local_only_commits(cwd, branch)
    file_status = get_worktree_file_status(cwd)
    diff_stat = get_diff_stat_summary(cwd)
    recent_commits = get_recent_commits(cwd)

    if output_json:
        data = build_status_dict(
            branch, commits_ahead, unpushed, file_status, diff_stat, recent_commits
        )
        click.echo(json.dumps(data, indent=2))
    else:
        output = format_git_status(
            branch, commits_ahead, unpushed, file_status, diff_stat, recent_commits
        )
        click.echo(output)


@git.command("merge")
@click.argument("target", required=False, default=None)
@click.option(
    "--close",
    is_flag=True,
    help="After merging, close the worktree and delete the feature branch",
)
@click.option(
    "--no-squash",
    is_flag=True,
    help="Skip autosquashing fixup! commits during the rebase",
)
def git_merge(target, close, no_squash):
    """Rebase the current branch onto main, fast-forward main to it, and push.

    In a merge: local project, merge the task's passed Merge request instead:
    the Build queue pushes its gated SHA to main.
    """
    try:
        context = resolve_context(target, require_project=True, require_worktree=True)
    except ValueError as e:
        raise click.ClickException(str(e))

    worktree_path = context.worktree_path
    if worktree_path is None or not worktree_path.exists():
        raise click.ClickException(f"Worktree not found at {worktree_path}")

    branch = get_current_branch(worktree_path)
    if branch == MAIN_BRANCH:
        raise click.ClickException(f"Already on {MAIN_BRANCH}; nothing to merge")

    try:
        mode = load_config_or_default(worktree_path).merge
    except ValueError as e:
        raise click.ClickException(f".maelstrom.yaml is invalid: {e}")
    if mode == "local":
        assert context.project is not None
        _merge_local(context.project, worktree_path, close=close, no_squash=no_squash)
        return

    result = merge_to_main(worktree_path, squash=not no_squash, close=close)

    if result.success:
        click.echo(result.message)
        if result.push_message:
            click.echo(result.push_message)
        # The push to main merged the PR on GitHub.
        tell_pr_changed(context.project, branch)
        return

    if result.had_conflicts:
        print_rebase_conflict_help(result)
        raise SystemExit(1)

    raise click.ClickException(result.message)


#: How long `mael git merge` waits for the Merge operation.
MERGE_WAIT_SECS = 300.0


def _merge_local(project: str, cwd: Path, *, close: bool, no_squash: bool) -> None:
    """Merge the task's ``passed`` Merge request at HEAD, and wait for it."""
    _refuse_flags("local", close=close, no_squash=no_squash)
    task_id = _resolve_task_id(None)
    mr = read_merge_request(project, task_id)
    if mr["status"] != "passed":
        raise click.ClickException(
            f"Merge request {mr['id']} is {mr['status']}, not passed. "
            "See `mael merge status`."
        )
    head = run_git(["rev-parse", "HEAD"], cwd=cwd, quiet=True).stdout.strip()
    if head != mr["sha"]:
        raise click.ClickException(
            f"HEAD is {head[:7]}, but Merge request {mr['id']} is at "
            f"{mr['sha'][:7]}. Run `mael merge submit` first."
        )
    operation_id = merge_merge_request(project, task_id, mr["sha"])
    ended = wait_for_operation(
        OrchestratorClient.for_tasks(), operation_id, timeout=MERGE_WAIT_SECS
    )
    if ended is None:
        raise click.ClickException(
            f"The Merge ({operation_id}) did not end in {MERGE_WAIT_SECS:.0f}s, "
            "or the server no longer lists it. See `mael merge status`."
        )
    if ended["state"] != "done":
        raise click.ClickException(ended.get("words") or f"The Merge {ended['state']}")
    click.echo(ended.get("words") or f"Merged {mr['id']}")
    for step in ended.get("steps") or []:
        if step.get("words"):
            click.echo(f"  {step['name']}: {step['words']}")


def _scope_option(fn):
    """Add the ``--remote/--local`` scope pair to a collapse command.

    One flag pair rather than two flags: the scopes are exclusive, and two
    independent flags would allow the meaningless ``--remote --local``.
    """
    return click.option(
        "--remote/--local",
        "remote",
        default=True,
        help=(
            "Collapse the whole branch (--remote, the default), or only the "
            "commits that were never pushed (--local)."
        ),
    )(fn)


@git.command("squash-branch")
@click.argument("target", required=False, default=None)
@_scope_option
def git_squash_branch(target, remote):
    """Collapse this branch's commits into one, and leave it committed.

    The committed counterpart of ``uncommit-branch``: review reads one commit
    either way, but the work stays safe from a stray ``reset --hard`` and a
    parallel agent reading the tree sees an ordinary branch.

    ``--local`` collapses only what was never pushed, so a re-review reads the
    new work alone and the already-reviewed commits keep their own subjects.

    The undo is ``git reset --hard`` onto the working-history ref it prints.
    """
    try:
        context = resolve_context(target, require_project=True, require_worktree=True)
    except ValueError as e:
        raise click.ClickException(str(e))

    worktree_path = context.worktree_path
    if worktree_path is None or not worktree_path.exists():
        raise click.ClickException(f"Worktree not found at {worktree_path}")

    try:
        result = squash_branch(worktree_path, scope="remote" if remote else "local")
    except WorktreeError as e:
        click.echo(str(e), err=True)
        raise SystemExit(1)
    except subprocess.CalledProcessError as e:
        click.echo(f"git failed: {e.stderr or e}", err=True)
        raise SystemExit(1)

    click.echo(f"Working history: {result.history_ref}")
    click.echo(f"Squashed {result.commits} commits into {result.sha[:12]}.")
    if result.stat:
        click.echo()
        click.echo(result.stat)


@git.command("uncommit-branch")
@click.argument("target", required=False, default=None)
@_scope_option
def git_uncommit_branch(target, remote):
    """Return this branch to unstaged changes at its fork point from main.

    Rebases onto origin/main, keeps the commits under a working-history
    ref, then resets. The changes are all still there, unstaged, ready to be
    re-cut into story commits.

    The undo is ``git reset --hard`` onto the ref it prints, which is safe only
    while the tree is still clean. The ref holds the commits as they were at the
    reset, so ``--hard`` discards every edit made since — commit them first.
    """
    try:
        context = resolve_context(target, require_project=True, require_worktree=True)
    except ValueError as e:
        raise click.ClickException(str(e))

    worktree_path = context.worktree_path
    if worktree_path is None or not worktree_path.exists():
        raise click.ClickException(f"Worktree not found at {worktree_path}")

    try:
        result = uncommit_branch(worktree_path, scope="remote" if remote else "local")
    except WorktreeError as e:
        click.echo(str(e), err=True)
        raise SystemExit(1)
    except subprocess.CalledProcessError as e:
        # A worktree whose git reads fail — an unborn HEAD, a path that is not a
        # repo — reaches here before any of the checks above run.
        click.echo(f"git failed: {e.stderr or e}", err=True)
        raise SystemExit(1)

    click.echo(f"Working history: {result.history_ref}")
    if result.collapsed:
        click.echo(f"Uncommitted {result.commits} commits into the working tree:")
        click.echo()
        click.echo(describe_commits(result.collapsed))
    else:
        click.echo(f"Uncommitted {result.commits} commits into the working tree.")
    if result.stat:
        click.echo()
        click.echo(result.stat)
