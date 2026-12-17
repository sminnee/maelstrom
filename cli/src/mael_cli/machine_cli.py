"""``mael machine``: what uses the machine now, from ``GET /api/machine/usage``.

See "Machine usage" in CONTEXT.md.
"""

import json

import click

from mael_domain.protocol import MachineUsage, MachineUsageReply

from .json_flag import wants_json
from .orchestrator_client import OrchestratorClient, OrchestratorRefused

#: The words before a row's label, for a kind its label does not say.
_KIND_WORDS = {"left-behind": "Left behind: ", "outside": "Outside: "}


@click.command("machine")
@click.option(
    "--json", "as_json", is_flag=True, help="Print the reply as the server sent it."
)
def machine(as_json: bool) -> None:
    """List what uses the machine now, largest first."""
    try:
        reply: MachineUsageReply = OrchestratorClient.from_config().get(
            "/api/machine/usage"
        )
    except OrchestratorRefused as exc:
        raise click.ClickException(exc.message) from exc
    if as_json or wants_json():
        click.echo(json.dumps(reply, indent=2))
        return
    usage = reply["usage"]
    if usage is None:
        click.echo("The server has no reading of the machine yet.")
        return
    for line in _lines(usage):
        click.echo(line)


def _lines(usage: MachineUsage) -> list[str]:
    lines = [
        f"Memory {_gb(usage['memoryUsedBytes'])} of {_gb(usage['memoryTotalBytes'])}   "
        f"Load {usage['load']:.1f} on {usage['cpuCount']} cores",
        "",
    ]
    for row in usage["rows"]:
        label = _KIND_WORDS.get(row["kind"], "") + row["label"]
        lines.append(_line(label, row["cpuPercent"], row["rssBytes"]))
        lines += [
            _line(f"  {part['label']}", part["cpuPercent"], part["rssBytes"])
            for part in row["parts"]
        ]
    cpu = usage["unattributedCpuPercent"]
    if cpu is not None:
        lines.append(f"{'Not attributed':<40} {_cores(cpu):>11}")
    return lines


def _line(label: str, cpu: float | None, rss: int) -> str:
    return f"{label:<40} {_cores(cpu):>11} {_gb(rss):>9}"


def _cores(cpu: float | None) -> str:
    return "-" if cpu is None else f"{cpu / 100:.1f} cores"


def _gb(count: int) -> str:
    return f"{count / 1024**3:.1f} GB"
