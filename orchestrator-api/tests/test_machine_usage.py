"""What each process of the machine counts as: ``machine_usage.attribute``."""

from dataclasses import replace

import pytest

from mael_orchestrator.machine_usage import Owner, Owners, Process, attribute

SERVICE = Owner("worktree", "northwind/alpha", "services", "Dev services")
GATE = Owner("worktree", "northwind/alpha", "gate", "Gate job 7")
AGENT = Owner("worktree", "northwind/alpha", "agent", "Agent a1")
OTHER = Owner("worktree", "northwind/alpha", "other", "Other")
FREE_AGENT = Owner("agent", "Agent a2")
SHARED = Owner("project", "northwind shared", "services", "Dev services")

DAEMON_CGROUP = "0::/user.slice/app.slice/maelstrom-agent-daemon.service"
GATE_SCOPE = "0::/user.slice/app.slice/run-u7.scope"
LOGIN_SCOPE = "0::/user.slice/session-3.scope"
PATH = "/home/me/projects/northwind/northwind-alpha"


def process(pid: int, ppid: int = 1, *argv: str, **over) -> Process:
    argv = argv or ("sleep", "600")
    return Process(
        **{
            "pid": pid,
            "ppid": ppid,
            "name": argv[0],
            "argv": argv,
            "rss_bytes": 100,
            "cpu_percent": 10.0,
            **over,
        }
    )


ORCHESTRATOR = process(20, 1, "python", "/venv/bin/mael-orchestrator", "serve")
DAEMON = process(10, 1, "python", "/venv/bin/mael-agent-daemon", "serve")
#: An agent under the daemon, an agent with no worktree, a service, a gate job.
BASE = [
    DAEMON,
    ORCHESTRATOR,
    process(100, 10, "claude", cgroup=DAEMON_CGROUP),
    process(150, 10, "claude", cgroup=DAEMON_CGROUP),
    process(200, 1, "sh", pgid=200, sid=200, cgroup=DAEMON_CGROUP),
    process(300, 1, "python", pgid=300, sid=300, cgroup=GATE_SCOPE),
]


def owners(**over) -> Owners:
    return Owners(
        **{
            "roots": {100: AGENT, 150: FREE_AGENT, 200: SERVICE, 300: GATE},
            "containers": {"northwind-db": SHARED},
            "sessions": {"live-session": AGENT},
            "worktrees": {PATH: OTHER},
            "orchestrator_pid": 20,
            **over,
        }
    )


def rows_of(*processes: Process, base=BASE, **over) -> dict[str, dict]:
    return {r["id"]: r for r in attribute([*base, *processes], owners(**over))}


def owner_of(subject: Process, *others: Process, base=BASE):
    """The row id, and the part's label, that ``subject`` counts in."""
    subject = replace(subject, rss_bytes=1_000_000)
    [row] = [
        r
        for r in attribute([*base, *others, subject], owners())
        if r["top"][0]["pid"] == subject.pid
    ]
    parts = [p["label"] for p in row["parts"] if p["rssBytes"] >= 1_000_000]
    return row["id"], parts[0] if parts else None


WORKTREE_ROW = "worktree:northwind/alpha"


@pytest.mark.parametrize(
    ("subject", "expected"),
    [
        pytest.param(
            process(101, 100),
            (WORKTREE_ROW, "Agent a1"),
            id="an agent's child",
        ),
        pytest.param(
            process(151, 150),
            ("agent:Agent a2", None),
            id="the child of an agent with no worktree",
        ),
        pytest.param(
            process(101, 1, session_id="live-session", cgroup=DAEMON_CGROUP),
            (WORKTREE_ROW, "Agent a1"),
            id="a live agent's command whose parent exited",
        ),
        pytest.param(
            process(201, 200),
            (WORKTREE_ROW, "Dev services"),
            id="a service's child",
        ),
        pytest.param(
            process(202, 1, pgid=200, session_id="live-session"),
            (WORKTREE_ROW, "Dev services"),
            id="a service's process that lost its parent, tagged by the agent that started it",
        ),
        pytest.param(
            process(301, 1, sid=300),
            (WORKTREE_ROW, "Gate job 7"),
            id="a gate job's process in its session",
        ),
        pytest.param(
            process(302, 1, cgroup=GATE_SCOPE, session_id="live-session"),
            (WORKTREE_ROW, "Gate job 7"),
            id="a gate job's process in its scope",
        ),
        pytest.param(
            process(400, 399, container="northwind-db"),
            ("project:northwind shared", "Dev services"),
            id="a shared service's container",
        ),
        pytest.param(
            process(400, 399, "/usr/bin/postgres", container="stray-db"),
            ("outside:stray-db", None),
            id="another container",
        ),
        pytest.param(
            process(21, 20),
            ("maelstrom:Maelstrom", None),
            id="the orchestrator's child",
        ),
        pytest.param(
            process(21, 20, cwd=f"{PATH}/src"),
            (WORKTREE_ROW, "Other"),
            id="a language server of the orchestrator",
        ),
        pytest.param(
            process(11, 10, "git"),
            ("maelstrom:Maelstrom", None),
            id="the agent daemon's own child",
        ),
        pytest.param(
            process(22, 20, "codex", "app-server", "proxy"),
            ("codex:Codex", None),
            id="the Codex proxy under the orchestrator",
        ),
        pytest.param(
            process(102, 100, "codex", "app-server"),
            (WORKTREE_ROW, "Agent a1"),
            id="a Codex server that an agent started",
        ),
        pytest.param(
            process(500, 1, "/opt/chrome", cgroup=DAEMON_CGROUP),
            ("left-behind:chrome", None),
            id="a maelstrom service's process with no owner",
        ),
        pytest.param(
            process(500, 1, "/opt/chrome", session_id="ended-session", cwd=PATH),
            ("left-behind:chrome", None),
            id="the command of an ended agent",
        ),
        pytest.param(
            process(500, 1, "bash", cgroup="0::/app.slice/maelstrom-schedule.service"),
            ("maelstrom:Maelstrom", None),
            id="a run of the scheduler",
        ),
        pytest.param(
            process(500, 1, "sh", cgroup="0::/app.slice/maelstrom-update.service"),
            ("maelstrom:Maelstrom", None),
            id="an update job",
        ),
        pytest.param(
            process(500, 1, "vim", cwd=f"{PATH}/docs/dev"),
            (WORKTREE_ROW, "Other"),
            id="a program run inside a worktree",
        ),
        pytest.param(
            process(500, 1, "vim", cwd=f"{PATH}-copy"),
            ("outside:vim", None),
            id="a program in a folder whose name starts as a worktree's",
        ),
    ],
)
def test_a_process_counts_for_the_owner_it_belongs_to(subject, expected):
    assert owner_of(subject) == expected


def test_a_service_that_an_agent_started_owns_its_own_processes():
    service = process(200, 100, "sh", pgid=200, sid=200)
    base = [p for p in BASE if p.pid != 200] + [service]

    assert owner_of(process(201, 200), base=base) == (WORKTREE_ROW, "Dev services")


@pytest.mark.parametrize(
    "parent", [pytest.param(499, id="below it"), pytest.param(1, id="parent exited")]
)
def test_the_command_of_a_claude_that_the_user_runs_is_not_left_behind(parent):
    claude = process(499, 1, "claude")
    live = process(501, 499, "sh", session_id="a-user-session")
    subject = process(500, parent, "make", session_id="a-user-session")

    assert owner_of(subject, claude, live) == ("outside:make", None)


def test_a_gate_job_in_a_login_scope_does_not_claim_the_whole_login():
    gate = process(300, 1, "python", pgid=300, sid=300, cgroup=LOGIN_SCOPE)
    base = [p for p in BASE if p.pid != 300] + [gate]

    assert owner_of(process(500, 1, "vim", cgroup=LOGIN_SCOPE), base=base) == (
        "outside:vim",
        None,
    )


def test_a_kernel_thread_is_in_no_row():
    threads = [Process(2, 0, "kthreadd"), Process(30, 2, "kworker/0:1")]

    assert rows_of(*threads) == rows_of()


def test_the_rows_count_each_process_once_and_put_the_largest_first():
    processes = [
        *BASE,
        process(101, 100, rss_bytes=5000),
        process(500, 1, "/opt/chrome", rss_bytes=9000, cpu_percent=None),
    ]
    rows = attribute(processes, owners())

    assert sum(r["processes"] for r in rows) == len(processes)
    assert sum(r["rssBytes"] for r in rows) == sum(p.rss_bytes for p in processes)
    assert [r["id"] for r in rows][:2] == ["outside:chrome", WORKTREE_ROW]
    chrome, worktree = rows[0], rows[1]
    # No figure yet is not zero.
    assert chrome["cpuPercent"] is None
    # 100, 101, 200 and 300, at 10 % each.
    assert worktree["cpuPercent"] == 40.0
    assert [(p["label"], p["rssBytes"]) for p in worktree["parts"]] == [
        ("Agent a1", 5100),
        ("Dev services", 100),
        ("Gate job 7", 100),
    ]


@pytest.mark.parametrize(
    ("argv", "name"),
    [
        (["/usr/bin/chrome", "--token=hunter2"], "chrome"),
        (["python3", "/app/run.py", "hunter2"], "python3 run.py"),
        (["python", "-m", "pytest", "hunter2"], "python pytest"),
        (["python", "-u", "run.py"], "python run.py"),
        (["python", "-c", "hunter2.py"], "python"),
        (["sh", "-lc", "/bin/x --key hunter2"], "sh"),
        (["node", "--eval", "hunter2.js"], "node"),
        (["python", "hunter2"], "python"),
        (["node", "https://me:hunter2@example.com/x.js?key=hunter2"], "node"),
        # A process that wrote its arguments into its title.
        (["npm exec thing --key hunter2", "", ""], "npm"),
        (["postgres: me hunter2"], "postgres"),
        (["/opt/chrome/chrome --type=renderer hunter2"], "chrome"),
    ],
)
def test_a_process_shows_its_program_and_script_and_no_other_argument(argv, name):
    [row] = attribute([process(500, 1, *argv, name="hunter2")], Owners())

    assert [p["name"] for p in row["top"]] == [name]
    assert "hunter2" not in str(row)
