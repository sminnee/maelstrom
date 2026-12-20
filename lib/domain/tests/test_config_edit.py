"""``declare_secret``: the import's edit of a ``.maelstrom.yaml``.

``cli/tests/test_secret_cli.py`` covers a whole file with comments. These are
the shapes of a ``secrets:`` that already exists.
"""

import pytest

from mael_domain.config_edit import declare_secret


@pytest.mark.parametrize(
    ("before", "after"),
    [
        (
            "services:\n  api:\n    command: x\n    secrets: [A]\n",
            "services:\n  api:\n    command: x\n    secrets: [A, TOKEN]\n",
        ),
        (
            "services:\n  api:\n    secrets:\n      - A  # why\n    command: x\n",
            "services:\n  api:\n    secrets:\n      - A  # why\n      - TOKEN\n"
            "    command: x\n",
        ),
        (
            "services:\n  api:\n    secrets:\n      - TOKEN\n",
            "services:\n  api:\n    secrets:\n      - TOKEN\n",
        ),
    ],
    ids=["flow-list", "block-list", "block-list-holds-it"],
)
def test_an_existing_secrets_list_gets_the_name(before, after):
    assert declare_secret(before, "TOKEN", ["api"]) == after


@pytest.mark.parametrize(
    ("before", "refusal"),
    [
        ("services:\n  api: {command: x}\n", "'api'.*one line"),
        ("services:\n  api:\n    secrets: A\n", "'api'.*not a list"),
        ("services:\n  api:\n    secrets:\n  web:\n    command: y\n", "'api'.*empty"),
        ("services:\n  api:\n  web:\n    command: y\n", "'api'.*empty definition"),
        ("services:\n  web:\n    command: y\n", "no service 'api'"),
        ("env_file: x\n", "no services: block"),
    ],
    ids=["one-line", "scalar", "empty-list", "empty-definition", "unknown", "no-block"],
)
def test_a_shape_the_edit_does_not_make_is_refused(before, refusal):
    with pytest.raises(ValueError, match=refusal):
        declare_secret(before, "TOKEN", ["api"])
