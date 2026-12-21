"""Tests for the editor round trip of ``mael task edit`` and ``mael comms edit``."""

import sys

import pytest

from mael_cli import editor


@pytest.fixture
def fake_editor(tmp_path, monkeypatch):
    """Make ``$EDITOR`` a script that runs ``body`` with the file path in ``sys.argv[1]``."""

    def install(body: str) -> None:
        script = tmp_path / "fake_editor.py"
        script.write_text(f"#!{sys.executable}\nimport sys\n{body}\n")
        script.chmod(0o755)
        monkeypatch.delenv("VISUAL", raising=False)
        monkeypatch.setenv("EDITOR", str(script))

    return install


def test_the_text_comes_back_as_the_editor_left_it(fake_editor):
    fake_editor("open(sys.argv[1], 'a').write('more\\n')")
    assert editor.edit_text("text\n") == "text\nmore\n"


def test_an_editor_that_saves_nothing_gives_the_text_back(fake_editor):
    fake_editor("pass")
    assert editor.edit_text("text\n") == "text\n"
