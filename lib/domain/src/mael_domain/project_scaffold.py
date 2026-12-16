"""Stub file contents for a new maelstrom project.

Pure content generation — no filesystem access. :func:`create_project_repo` in
``github.py`` writes these into the seed commit.
"""

import json

from .task import DRAFT_WRITE_RULES, DRAFTS_DIR

GITIGNORE = f"""\
# Maelstrom generates these per worktree. Do not commit them.
.env
.claude/CLAUDE.local.md
.claude/settings.local.json
AGENTS.md
{DRAFTS_DIR}
"""

#: Drafts are gitignored scratch, so a planning session may write them unprompted.
SETTINGS_JSON = (
    json.dumps({"permissions": {"allow": list(DRAFT_WRITE_RULES)}}, indent=2) + "\n"
)

MAELSTROM_YAML = """\
# Maelstrom project configuration. Every key is optional.
# See docs/reference/configuration.md in the maelstrom repository.

# install_cmd: "npm install"

# What the host needs for this project. `mael self check-host` installs them.
# host_checks:
#   - tool: pdftotext
#     apt: poppler-utils
#     brew: poppler

# services:
#   web:
#     ports: [FRONTEND]
#     command: npm run dev -- --port ${FRONTEND_PORT}

# start_cmd: "npm run dev"

# How work merges: "github" (a PR) or "local" (the Build queue).
# merge: github
# How many Build worktrees the Build queue runs at once, for merge: local.
# build_slots: 2

# linear:
#   team_id: "TEAM"
#   product_label: "product"
"""


def scaffold_files(name: str) -> dict[str, str]:
    """Return ``{filename: content}`` for a new project's initial commit.

    ``CLAUDE.md`` starts with the ``@.claude/CLAUDE.local.md`` import because
    the worktree config adds no import to an absent ``CLAUDE.md``. The import
    dangles until the first ``mael add`` writes the local file. Claude accepts
    a missing @-import.
    """
    return {
        ".gitignore": GITIGNORE,
        ".claude/settings.json": SETTINGS_JSON,
        ".maelstrom.yaml": MAELSTROM_YAML,
        "README.md": f"# {name}\n\nA maelstrom-managed project.\n",
        "CLAUDE.md": f"@.claude/CLAUDE.local.md\n\n# {name}\n",
    }
