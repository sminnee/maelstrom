"""The GitHub reads behind a landing: merge and deploy.

The parsers are pure and take the raw payload. :class:`GhLandingSignals` is the
transport: each read is ``gh api`` run in the project's ``_main``, so ``gh``
fills ``:owner/:repo``.
"""

import json
import logging
from pathlib import Path
from urllib.parse import quote

from .github import gh_api
from .github_model import RateLimited, is_rate_limit
from .landing import Deploy, LandingSignals, Merge

log = logging.getLogger(__name__)

#: How many deployments one read looks back through for a successful one. Each
#: costs a statuses call, so a run of failed deploys costs one plus this many.
_DEPLOYMENTS_PAGE = 5


def merges_query(numbers: list[int]) -> tuple[str, dict[str, int]]:
    """One GraphQL document asking about each of ``numbers``, and alias -> number."""
    aliases = {f"p{number}": number for number in numbers}
    fields = "\n".join(
        f"    {alias}: pullRequest(number: {number}) "
        "{ url title state mergedAt mergeCommit { oid } }"
        for alias, number in aliases.items()
    )
    query = (
        "query($owner: String!, $repo: String!) {\n"
        "  repository(owner: $owner, name: $repo) {\n"
        f"{fields}\n"
        "  }\n"
        "}\n"
    )
    return query, aliases


def parse_merges(payload: str, aliases: dict[str, int]) -> dict[int, Merge]:
    """Each pull request the merge query answered for, by number.

    A pull request GitHub did not answer for is left out, which reads as
    unknown.

    Raises:
        RateLimited: If the payload has no data because the budget is spent.
        ValueError: If the payload has no data for any other reason, or is not JSON.
    """
    data = json.loads(payload)
    repository = (data.get("data") or {}).get("repository")
    if repository is None:
        errors = data.get("errors") or []
        if is_rate_limit(errors):
            raise RateLimited(f"GraphQL rate limit: {errors}")
        raise ValueError(f"GraphQL query failed: {errors}")
    merges: dict[int, Merge] = {}
    for alias, number in aliases.items():
        node = repository.get(alias)
        if not node:
            continue
        merges[number] = Merge(
            url=node.get("url") or "",
            title=node.get("title") or "",
            merged_at=node.get("mergedAt") or "",
            merge_sha=(node.get("mergeCommit") or {}).get("oid") or "",
            state=node.get("state") or "",
        )
    return merges


def parse_deployments(payload: str) -> list[tuple[int, str, str]]:
    """``(id, sha, created_at)`` of each deployment, newest first as GitHub gives them."""
    return [
        (int(d["id"]), str(d["sha"]), str(d["created_at"])) for d in json.loads(payload)
    ]


def parse_success(payload: str) -> str | None:
    """The newest status's time when it is ``success``, else ``None``."""
    statuses = json.loads(payload)
    if statuses and statuses[0].get("state") == "success":
        return statuses[0].get("created_at") or None
    return None


class GhLandingSignals(LandingSignals):
    """The landing reads, through ``gh`` in each project's ``_main``."""

    def __init__(self, projects_dir: Path) -> None:
        self._projects_dir = projects_dir

    async def _gh(
        self, project: str, *args: str, payload_decides: bool = False
    ) -> str | None:
        return await gh_api(
            self._projects_dir / project / "_main",
            *args,
            payload_decides=payload_decides,
        )

    async def merges(self, project: str, numbers: list[int]) -> dict[int, Merge]:
        query, aliases = merges_query(numbers)
        payload = await self._gh(
            project,
            "graphql",
            "-f",
            f"query={query}",
            "-F",
            "owner=:owner",
            "-F",
            "repo=:repo",
            payload_decides=True,
        )
        if payload is None:
            return {}
        try:
            return parse_merges(payload, aliases)
        except RateLimited:
            raise
        except (ValueError, KeyError, TypeError) as exc:
            log.warning("merge read failed in %s: %s", project, exc)
            return {}

    async def deploy(self, project: str, environment: str) -> Deploy | None:
        listed = await self._gh(
            project,
            f"repos/:owner/:repo/deployments?environment={quote(environment, safe='')}"
            f"&ref=main&per_page={_DEPLOYMENTS_PAGE}",
        )
        if listed is None:
            return None
        try:
            deployments = parse_deployments(listed)
        except (ValueError, KeyError, TypeError):
            return None
        for deployment_id, sha, created_at in deployments:
            statuses = await self._gh(
                project,
                f"repos/:owner/:repo/deployments/{deployment_id}/statuses?per_page=1",
            )
            if statuses is None:
                return None
            try:
                succeeded_at = parse_success(statuses)
            except (ValueError, AttributeError):
                return None
            if succeeded_at is not None:
                return Deploy(sha=sha, created_at=created_at, succeeded_at=succeeded_at)
        return None
