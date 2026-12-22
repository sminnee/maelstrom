"""A project's docs: the Doc sections of ``_main`` at HEAD."""

import pytest
from git_helpers import create_commit, run_git, setup_git_repo

from mael_domain.config import DEFAULT_DOC_SECTIONS, DocSection
from mael_domain.project_docs import doc_sections, read_project_docs

PATHS = [
    "README.md",
    "CONTEXT.md",
    "docs/guide.md",
    "docs/adr/0001-one.md",
    "docs/img/flow.png",
    "service/api/README.md",
    "service/api/docs/setup.md",
    "service/web/README.md",
    "service/web/index.ts",
]


def titles(section):
    return [(d["path"], d["title"]) for d in section["docs"]]


def test_a_section_lists_the_md_files_its_globs_match_sorted():
    [section] = doc_sections(
        PATHS, [DocSection(label="Docs", paths=["docs/", "README.md"])]
    )
    # A glob with no slash matches at any depth, so each README is in.
    assert (section["label"], section["layout"], titles(section)) == (
        "Docs",
        "tree",
        [
            ("README.md", "README.md"),
            ("docs/adr/0001-one.md", "0001-one.md"),
            ("docs/guide.md", "guide.md"),
            ("service/api/README.md", "README.md"),
            ("service/web/README.md", "README.md"),
        ],
    )


def test_the_default_section_lists_the_root_readme_and_docs():
    [section] = doc_sections(PATHS, list(DEFAULT_DOC_SECTIONS))
    assert [d["path"] for d in section["docs"]] == [
        "README.md",
        "docs/adr/0001-one.md",
        "docs/guide.md",
    ]


def test_exclude_takes_files_out_and_a_file_can_be_in_two_sections():
    sections = doc_sections(
        PATHS,
        [
            DocSection(label="Guides", paths=["docs/"], exclude=["docs/adr/"]),
            DocSection(label="All", paths=["docs/"]),
        ],
    )
    assert [[d["path"] for d in s["docs"]] for s in sections] == [
        ["docs/guide.md"],
        ["docs/adr/0001-one.md", "docs/guide.md"],
    ]


def test_a_section_with_no_docs_is_dropped():
    sections = doc_sections(
        PATHS,
        [
            DocSection(label="Help", paths=["help/"]),
            DocSection(label="Context", paths=["/CONTEXT.md"]),
        ],
    )
    assert [s["label"] for s in sections] == ["Context"]


def test_a_tree_title_is_the_file_name():
    [section] = doc_sections(PATHS, [DocSection(label="Docs", paths=["docs/"])])
    assert titles(section) == [
        ("docs/adr/0001-one.md", "0001-one.md"),
        ("docs/guide.md", "guide.md"),
    ]


def test_a_flat_title_is_the_folder_of_a_readme_less_the_common_prefix():
    [section] = doc_sections(
        PATHS, [DocSection(label="Code", paths=["service/"], layout="flat")]
    )
    assert titles(section) == [
        ("service/api/README.md", "api"),
        ("service/api/docs/setup.md", "api/docs/setup"),
        ("service/web/README.md", "web"),
    ]


@pytest.mark.parametrize(
    ("paths", "expected"),
    [
        (["service/api/index.md"], ["api"]),
        (["README.md", "docs/guide.md"], ["README", "docs/guide"]),
    ],
)
def test_a_flat_title_of_an_index_or_a_root_file(paths, expected):
    [section] = doc_sections(
        paths, [DocSection(label="Code", paths=["*.md"], layout="flat")]
    )
    assert [d["title"] for d in section["docs"]] == expected


async def test_reads_the_files_of_head_not_the_working_tree(tmp_path):
    setup_git_repo(tmp_path)
    (tmp_path / "docs").mkdir()
    create_commit(tmp_path, "README.md", "# Hello\n", "chore: start")
    create_commit(tmp_path, "docs/guide.md", "# Guide\n", "docs: guide")
    (tmp_path / "docs/draft.md").write_text("# Draft\n")
    (tmp_path / "README.md").unlink()
    run_git(tmp_path, "rm", "-q", "--cached", "docs/guide.md")

    [section] = await read_project_docs(tmp_path)

    assert [d["path"] for d in section["docs"]] == ["README.md", "docs/guide.md"]


async def test_a_config_that_does_not_load_gives_no_sections(tmp_path):
    setup_git_repo(tmp_path)
    create_commit(tmp_path, "README.md", "# Hello\n", "chore: start")
    (tmp_path / ".maelstrom.yaml").write_text("docs: [\n")

    assert await read_project_docs(tmp_path) == []
