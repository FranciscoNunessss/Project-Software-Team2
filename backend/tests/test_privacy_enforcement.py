"""The API itself refuses a user who has not accepted the current Privacy Policy.

The app asks before it opens, but a token (the VS Code extension) or a script goes around the app.
Every other test file runs with the rule off (conftest); here it is on.
"""

import httpx
import pytest
from app.main import create_app
from app.privacy import PRIVACY_POLICY_VERSION
from app.providers import Settings
from fastapi.testclient import TestClient

PASSWORD = "test-password-123"
ORIGIN = {"Origin": "http://127.0.0.1:8443"}
DATA_ROUTES = ["/api/context", "/api/llm-configs", "/api/progress", "/api/tokens"]


def make_app(**extra):
    return create_app(Settings(_env_file=None, require_policy_acceptance=True, **extra))


def registered(app, email="alice@example.com"):
    client = TestClient(app)
    assert (
        client.post("/api/auth/register", json={"email": email, "password": PASSWORD}).status_code
        == 201
    )
    return client


def accept(client):
    response = client.post(
        "/api/account/policy-acceptance", json={"version": PRIVACY_POLICY_VERSION}
    )
    assert response.status_code == 200
    return response


def refused(response):
    return response.status_code == 403 and response.json() == {
        "detail": "policy_acceptance_required"
    }


@pytest.mark.parametrize("path", DATA_ROUTES)
def test_a_session_that_never_accepted_gets_no_data_until_it_accepts(path):
    client = registered(make_app())
    assert refused(client.get(path))
    accept(client)
    assert client.get(path).status_code == 200


def test_a_user_who_has_not_accepted_can_still_see_the_policy_state_accept_and_sign_out():
    client = registered(make_app())
    assert client.get("/api/auth/me").status_code == 200
    state = client.get("/api/account/privacy").json()
    assert state["needs_acceptance"] is True
    accept(client)
    assert client.post("/api/auth/logout").status_code == 200


def test_a_user_who_has_not_accepted_can_still_delete_the_account():
    client = registered(make_app())
    deleted = client.request(
        "DELETE", "/api/auth/account", json={"email": "alice@example.com", "password": PASSWORD}
    )
    assert deleted.status_code == 200
    assert client.get("/api/auth/me").status_code == 401


def test_an_ide_token_stops_working_until_its_user_accepts_the_current_version(monkeypatch):
    app = make_app()
    client = registered(app)
    accept(client)
    token = client.post("/api/tokens", json={"name": "ide"}).json()["token"]
    bearer = TestClient(app, headers={"Authorization": f"Bearer {token}"})
    assert bearer.get("/api/context").status_code == 200

    # A new policy version: the token is refused, with a reason the extension can show,
    monkeypatch.setattr("app.privacy.PRIVACY_POLICY_VERSION", "9.9")
    assert refused(bearer.get("/api/context"))
    # and the person has to accept in the browser: the token cannot do it.
    assert bearer.post("/api/account/policy-acceptance", json={"version": "9.9"}).status_code == 401
    assert client.post("/api/account/policy-acceptance", json={"version": "9.9"}).status_code == 200
    assert bearer.get("/api/context").status_code == 200


def test_a_token_made_by_a_user_who_never_accepted_is_refused():
    app = make_app()
    client = registered(app)
    # Creating a token needs the browser session, and the session has to have accepted first.
    assert refused(client.post("/api/tokens", json={"name": "ide"}))


def test_a_login_in_another_browser_is_still_refused_until_acceptance():
    app = make_app()
    registered(app)
    other = TestClient(app)
    assert (
        other.post(
            "/api/auth/login", json={"email": "alice@example.com", "password": PASSWORD}
        ).status_code
        == 200
    )
    assert refused(other.get("/api/context"))


def test_the_rule_can_be_switched_off_for_a_local_script():
    client = registered(create_app(Settings(_env_file=None, require_policy_acceptance=False)))
    assert client.get("/api/context").status_code == 200


def test_acceptance_of_an_old_version_does_not_count_after_the_version_changes(monkeypatch):
    client = registered(make_app())
    accept(client)
    assert client.get("/api/context").status_code == 200
    monkeypatch.setattr("app.privacy.PRIVACY_POLICY_VERSION", f"{PRIVACY_POLICY_VERSION}.1")
    assert refused(client.get("/api/context"))


PROJECT = "https://test-project.supabase.co"
CLOUD_ORIGIN = "https://adaptai-test.netlify.app"


def test_the_rule_holds_for_cloud_sign_in_too(monkeypatch):
    identity = {
        "id": "3f1c6a52-0c4e-4d6a-9d7e-0a3f5f9a1b22",
        "email": "cloud@example.test",
        "email_confirmed_at": "2026-11-07T00:00:00Z",
    }
    monkeypatch.setattr(
        "app.supabase_auth.httpx.get", lambda url, **kw: httpx.Response(200, json=identity)
    )
    app = make_app(
        auth_mode="supabase",
        supabase_url=PROJECT,
        supabase_publishable_key="public-test-key",
        browser_origin=CLOUD_ORIGIN,
    )
    client = TestClient(app, headers={"Authorization": "Bearer t", "Origin": CLOUD_ORIGIN})
    assert client.get("/api/auth/me").status_code == 200
    assert refused(client.get("/api/context"))
    accept(client)
    assert client.get("/api/context").status_code == 200
