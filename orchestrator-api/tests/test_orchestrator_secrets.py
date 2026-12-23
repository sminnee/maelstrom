"""The secret routes, over a real port: what the server adds to the Secret store."""

import json

import pytest
from soft_authenticator import SoftAuthenticator
from test_orchestrator_auth import Server, served, sign_in, sign_up, verified_browser
from test_orchestrator_server import HOST_KEY, Harness, operated, run
from test_orchestrator_server import NOW as NOW_SERVER

from mael_common.audit_log import AuditLog
from mael_domain.secrets import Kdf, SecretVault
from mael_orchestrator.routes import build_app, serving
from mael_orchestrator.sources import EnvNeedsUnlock

pytestmark = pytest.mark.binds_socket

PASSPHRASE = "correct horse battery"
CANARY = "canary-123"
NOW = "2026-11-28T09:00:00+00:00"


class SecretHarness(Harness):
    """A harness whose app has a cheap vault over the Secret store in ``secrets``.

    Each app is a server start: a new vault, locked, on the same folder.
    """

    def __init__(self, store, secrets, **over):
        super().__init__(store, **over)
        self.secrets = secrets

    def app(self, web_root=None):
        vault = SecretVault(self.secrets, kdf=Kdf(n=2, r=1, p=1), clock=lambda: NOW)
        return build_app(self.orch, self.party, web_root=web_root, vault=vault)


@pytest.fixture
def harness(store, tmp_path):
    return SecretHarness(store, tmp_path / "secrets")


async def unlock(host, **over):
    body = {"passphrase": PASSPHRASE, **over}
    return await host.post("/api/secret-store/unlock", body)


async def put(host, name: str, body: dict):
    async with host.session.put(f"/api/secrets/{name}", json=body) as response:
        return response.status, await response.json()


def test_the_host_sets_lists_and_removes_a_secret(harness):
    async def scenario():
        async with served(harness) as server, server.client(HOST_KEY) as host:
            created = await unlock(host, create=True)
            status, row = await put(
                host, "API_KEY", {"value": CANARY, "project": "northwind"}
            )
            listed = await host.get("/api/secrets")
            removed = await host.delete("/api/secrets/API_KEY?project=northwind")
            after = await host.get("/api/secrets")
            return created, status, row, listed, removed, after

    created, status, row, listed, removed, after = run(scenario())
    assert created.body == {"exists": True, "locked": False}
    assert status == 200
    assert row == {"name": "API_KEY", "project": "northwind", "setAt": NOW}
    assert listed.body == {"locked": False, "secrets": [row]}
    assert removed.status == 200
    assert after.body["secrets"] == []


def test_no_secret_route_answers_an_api_key_with_a_value(harness):
    """Each secret route the app has, by each method, with a Secret in the store.

    The Host key opens every other route, so it is the strongest key to try.
    """

    async def scenario():
        app = harness.app()
        paths = sorted(
            {
                route.resource.canonical.replace("{name}", "API_KEY")
                for route in app.router.routes()
                if route.resource is not None
                and route.resource.canonical.startswith("/api/secret")
            }
        )
        async with serving(app, [("127.0.0.1", None)], 0) as port:
            async with Server(port).client(HOST_KEY) as host:
                await unlock(host, create=True)
                await put(host, "API_KEY", {"value": CANARY})
                heard = []
                for path in paths:
                    for method in ("GET", "POST", "PUT", "PATCH"):
                        body = {
                            "passphrase": PASSPHRASE,
                            "value": CANARY,
                            "credential": {},
                        }
                        async with host.session.request(
                            method, path, json=body
                        ) as response:
                            heard.append(await response.text())
                return paths, heard

    paths, heard = run(scenario())
    assert paths == [
        "/api/secret-store",
        "/api/secret-store/unlock",
        "/api/secrets",
        "/api/secrets/API_KEY",
        "/api/secrets/API_KEY/reveal",
        "/api/secrets/API_KEY/reveal/options",
    ]
    assert CANARY not in json.dumps(heard)


def test_the_store_is_locked_at_each_server_start(store):
    """The app's own vault, over the notebook root's files: no test vault."""
    harness = Harness(store)

    async def first_start():
        async with served(harness) as server, server.client(HOST_KEY) as host:
            await unlock(host, create=True)
            return await put(host, "API_KEY", {"value": CANARY})

    async def second_start():
        async with served(harness) as server, server.client(HOST_KEY) as host:
            state = await host.get("/api/secret-store")
            status, refusal = await put(host, "API_KEY", {"value": "other"})
            listed = await host.get("/api/secrets")
            return state, status, refusal, listed

    assert run(first_start())[0] == 200
    state, status, refusal, listed = run(second_start())
    assert state.body == {"exists": True, "locked": True}
    assert (status, refusal["error"]["code"]) == (409, "secret_store_locked")
    assert (listed.status, listed.body["locked"]) == (200, True)


def test_an_unlock_clears_the_unlock_prompt_and_starts_nothing(harness):
    starts: list[str] = []

    def env(project, nato, path, action, service, **_):
        starts.append(action)
        raise EnvNeedsUnlock("The Secret store is locked.")

    harness.worktrees.env = env

    def prompt():
        (item,) = [
            a
            for a in harness.orch.world["attention"].values()
            if a["kind"] == "secret_unlock"
        ]
        return item["clearedAt"]

    async def scenario():
        async with served(harness) as server, server.client(HOST_KEY) as host:
            await unlock(host, create=True)
            await operated(
                host, "/api/worktrees/northwind-alpha/env", {"action": "start"}
            )
            raised = prompt()
            await unlock(host, passphrase="wrong")
            after_wrong = prompt()
            await unlock(host)
            return raised, after_wrong, prompt()

    raised, after_wrong, after_unlock = run(scenario())
    assert (raised, after_wrong) == (None, None)
    assert after_unlock == NOW_SERVER
    assert starts == ["start"]


def test_a_wrong_passphrase_is_refused(harness):
    async def scenario():
        async with served(harness) as server, server.client(HOST_KEY) as host:
            await unlock(host, create=True)
            return await unlock(host, passphrase="wrong")

    refusal = run(scenario())
    assert (refusal.status, refusal.body["error"]["code"]) == (403, "wrong_passphrase")


def test_a_body_without_its_text_is_refused(harness):
    async def scenario():
        async with served(harness) as server, server.client(HOST_KEY) as host:
            await unlock(host, create=True)
            return (
                await host.post("/api/secret-store/unlock", {"passphrase": 7}),
                await put(host, "API_KEY", {}),
            )

    unlock_reply, (status, body) = run(scenario())
    assert (unlock_reply.status, unlock_reply.body["error"]["code"]) == (400, "invalid")
    assert (status, body["error"]["code"]) == (400, "invalid")


def test_removing_an_unknown_secret_is_not_found(harness):
    async def scenario():
        async with served(harness) as server, server.client(HOST_KEY) as host:
            await unlock(host, create=True)
            return await host.delete("/api/secrets/ABSENT")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (404, "unknown_id")


# -- reveal --


async def reveal(browser, device, origin, name="API_KEY", project=None, **sign):
    """Ask for a reveal challenge, and answer it with ``device``."""
    options = (
        await browser.post(f"/api/secrets/{name}/reveal/options", {"project": project})
    ).body
    credential = device.sign(options, origin, **sign)
    async with browser.session.post(
        f"/api/secrets/{name}/reveal",
        json={"project": project, "credential": credential},
    ) as response:
        return (
            response.status,
            response.headers.get("Cache-Control"),
            await response.json(),
        )


def revealing(harness, steps):
    """Run ``steps(server, browser, device)`` for a signed-in, verified browser.

    The store holds ``API_KEY`` globally and ``OTHER`` for northwind.
    """
    device = SoftAuthenticator()

    async def scenario():
        async with served(harness) as server:
            await verified_browser(server, device)
            async with server.client(HOST_KEY) as host:
                await unlock(host, create=True)
                await put(host, "API_KEY", {"value": CANARY})
                await put(host, "OTHER", {"value": "other", "project": "northwind"})
            async with server.client() as browser:
                assert (await sign_in(browser, device, server.url)).status == 200
                return await steps(server, browser, device)

    return run(scenario())


def test_a_verified_passkey_reveals_one_value_and_it_is_never_cached(harness):
    async def steps(server, browser, device):
        return await reveal(browser, device, server.url)

    status, cache, body = revealing(harness, steps)
    assert status == 200
    assert cache == "no-store"
    assert body == {"name": "API_KEY", "project": None, "value": CANARY}


def test_a_reveal_with_no_user_verification_is_refused(harness):
    async def steps(server, browser, device):
        return await reveal(browser, device, server.url, user_verified=False)

    status, _, body = revealing(harness, steps)
    assert (status, body["error"]["code"]) == (401, "auth_required")


async def answer(server, browser, device, options, name, project=None):
    """Answer the challenge in ``options`` as a reveal of ``name``."""
    credential = device.sign(options, server.url)
    return await browser.post(
        f"/api/secrets/{name}/reveal", {"project": project, "credential": credential}
    )


def test_a_reveal_signed_by_a_pending_passkey_is_refused(harness):
    async def steps(server, browser, device):
        pending = SoftAuthenticator()
        async with server.client() as other:
            await sign_up(other, pending, server.url)
        return await reveal(browser, pending, server.url)

    _, _, body = revealing(harness, steps)
    assert body["error"]["code"] == "passkey_pending"


def test_a_reveal_challenge_works_once(harness):
    async def steps(server, browser, device):
        options = (await browser.post("/api/secrets/API_KEY/reveal/options", {})).body
        credential = device.sign(options, server.url)
        body = {"project": None, "credential": credential}
        first = await browser.post("/api/secrets/API_KEY/reveal", body)
        replay = await browser.post("/api/secrets/API_KEY/reveal", body)
        return first, replay

    first, replay = revealing(harness, steps)
    assert first.status == 200
    assert (replay.status, replay.body["error"]["code"]) == (400, "invalid")


def test_a_reveal_challenge_works_for_its_own_secret_alone(harness):
    async def steps(server, browser, device):
        async def options(path, body=None):
            return (await browser.post(path, body)).body

        return [
            await answer(
                server,
                browser,
                device,
                await options("/api/auth/login/options"),
                "API_KEY",
            ),
            await answer(
                server,
                browser,
                device,
                await options(
                    "/api/secrets/OTHER/reveal/options", {"project": "northwind"}
                ),
                "API_KEY",
            ),
            await answer(
                server,
                browser,
                device,
                await options("/api/secrets/API_KEY/reveal/options", {}),
                "API_KEY",
                project="northwind",
            ),
        ]

    replies = revealing(harness, steps)
    assert [(r.status, r.body["error"]["code"]) for r in replies] == [
        (400, "invalid")
    ] * 3


def test_the_audit_record_of_a_reveal_names_the_secret_and_holds_no_value(
    store, tmp_path
):
    audit = tmp_path / "audit.jsonl"
    harness = SecretHarness(store, tmp_path / "secrets", audit=AuditLog(audit))

    async def steps(server, browser, device):
        return await reveal(browser, device, server.url)

    assert revealing(harness, steps)[0] == 200
    records = [json.loads(line) for line in audit.read_text().splitlines()]
    (record,) = [r for r in records if r["path"] == "/api/secrets/API_KEY/reveal"]
    assert (record["params"], record["status"]) == ({"name": "API_KEY"}, 200)
    assert CANARY not in audit.read_text()
