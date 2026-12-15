"""C25 and C51 from the persona runs: bad characters, unexpected errors, readiness."""

import pytest
from app.main import create_app
from app.providers import Settings
from fastapi.testclient import TestClient

PASSWORD = "correct horse battery"


def signed_in(**options):
    client = TestClient(create_app(Settings(_env_file=None)), **options)
    client.post("/api/auth/register", json={"email": "nul@example.com", "password": PASSWORD})
    return client


def test_a_nul_byte_is_a_422_in_json_not_a_500():
    client = signed_in()
    for path in ("/api/sessions/%00", "/api/chats/%00"):
        response = client.get(path)
        assert response.status_code in (404, 422), (path, response.status_code)
        assert response.headers["content-type"].startswith("application/json")
    response = client.put("/api/context", json={"content": "a\u0000b"})
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid_characters"}


def test_an_unexpected_error_answers_in_json():
    app = create_app(Settings(_env_file=None))

    @app.get("/api/boom")
    def boom():
        raise RuntimeError("boom")

    response = TestClient(app, raise_server_exceptions=False).get("/api/boom")
    assert response.status_code == 500
    assert response.json() == {"detail": "internal_error"}


def test_readiness_checks_the_database_and_liveness_does_not():
    client = TestClient(create_app(Settings(_env_file=None)))
    assert client.get("/api/health").json() == {"status": "ok"}
    assert client.get("/api/health/ready").json() == {"status": "ok", "database": "ok"}


def test_an_unexpected_error_is_re_raised_for_the_server_log():
    # The JSON answer must not swallow the error: the server (uvicorn) logs the traceback.
    app = create_app(Settings(_env_file=None))

    @app.get("/api/boom")
    def boom():
        raise RuntimeError("boom-for-the-log")

    with pytest.raises(RuntimeError, match="boom-for-the-log"):
        TestClient(app).get("/api/boom")

