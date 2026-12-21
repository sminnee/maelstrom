"""``mael run``: run a declared **Script** of a worktree.

A script that declares secrets runs on the orchestrator server, which alone
opens the **Secret store**. The CLI relays its output. Any other script
replaces this process, so it keeps the caller's terminal, signals and input.
"""

import base64
import os
import sys
from urllib.parse import quote

import click

from mael_domain.context import resolve_context
from mael_domain.scripts import ScriptError, find_script, prepare_script
from mael_domain.worktree_model import get_worktree_folder_name

from .env_cli import WORKTREE_PARAM, worktree_option
from .orchestrator_client import OrchestratorClient

#: What a shell reports for a command that Ctrl-C ended.
_INTERRUPTED = 130


# Options stop at NAME, so `mael run eval --help` asks the script for its help.
@click.command("run", context_settings={"allow_interspersed_args": False})
@worktree_option
@click.argument("name")
@click.argument("args", nargs=-1, type=click.UNPROCESSED)
def run(name: str, args: tuple[str, ...], **target: str | None) -> None:
    """Run the script NAME that .maelstrom.yaml declares under scripts:.

    Each word after NAME goes to the script. The exit code is the script's.
    """
    try:
        ctx = resolve_context(
            target[WORKTREE_PARAM], require_project=True, require_worktree=True
        )
        path = ctx.worktree_path
        assert ctx.project and ctx.worktree and path
        _, script = find_script(path, name)
        prepared = (
            None if script.secrets else prepare_script(path, ctx.project, name, args)
        )
    except (ValueError, ScriptError) as exc:
        raise click.ClickException(str(exc)) from exc
    if prepared is None:
        sys.exit(_run_on_server(ctx.project, ctx.worktree, name, args))
    try:
        os.chdir(prepared.cwd)
        os.execvpe(prepared.argv[0], prepared.argv, prepared.env)
    except OSError as exc:
        raise click.ClickException(f"Cannot run {name}: {exc}") from exc


def _run_on_server(
    project: str, worktree: str, name: str, args: tuple[str, ...]
) -> int:
    """Run the script on this host's server; its exit code.

    The host's own server, never its parent: the worktree is on this host.
    A reply that this process stops reading ends the script.
    """
    worktree_id = quote(get_worktree_folder_name(project, worktree), safe="")
    streams = {
        "out": sys.stdout.buffer,
        "err": sys.stderr.buffer,
    }
    client = OrchestratorClient.from_config()
    try:
        for line in client.stream(
            f"/api/worktrees/{worktree_id}/script",
            {"project": project, "name": name, "args": list(args)},
        ):
            if "exit" in line:
                return line["exit"]
            for key, stream in streams.items():
                if key in line:
                    stream.write(base64.b64decode(line[key]))
                    stream.flush()
    except KeyboardInterrupt:
        return _INTERRUPTED
    raise click.ClickException(
        "The connection to the orchestrator server ended before the script did, "
        f"so the result of {name} is unknown."
    )
