"""Quick model check: five tasks judged by the user; a provisional, last-resort indication."""

import pytest
from app import model_checks
from app.catalogue import active_catalogue
from app.evaluations import Ratings
from app.measurement import CAPABILITIES
from test_evaluations import GROQ, Reply, account, make_app


class Answers:
    def __init__(self, text):
        self.text, self.calls = text, 0

    def __call__(self, provider, settings, max_tokens):
        return self

    async def ainvoke(self, messages):
        self.calls += 1
        return Reply(self.text)


START = {"configuration_id": "server:groq", "allow_external": True}
YES = {"allow_external": True}


def setup(text="ANSWER: 4"):
    app = make_app()
    app.state.check_model_factory = Answers(text)
    return app, account(app)


def run(client, check, index, verdict=None):
    base = f"/api/model-checks/{check['id']}/tasks/{index}"
    response = client.post(f"{base}/run", json=YES)
    assert response.status_code == 200, response.text
    if verdict:
        return client.post(f"{base}/verdict", json={"verdict": verdict}).json()
    return response.json()


def test_one_task_per_capability_and_external_models_need_consent():
    app, client = setup()
    refused = client.post("/api/model-checks", json={**START, "allow_external": False})
    assert refused.status_code == 403
    check = client.post("/api/model-checks", json=START).json()
    assert [item["capability"] for item in check["items"]] == list(CAPABILITIES)
    assert all(item["prompt"] and not item["answered"] for item in check["items"])
    assert check["model"] == GROQ and check["levels"] is None
    base = f"/api/model-checks/{check['id']}/tasks/0"
    assert client.post(f"{base}/run", json={}).status_code == 403
    assert app.state.check_model_factory.calls == 0


def test_the_grader_stays_hidden_until_the_user_judged():
    _, client = setup("banana")
    check = client.post("/api/model-checks", json=START).json()
    early = client.post(
        f"/api/model-checks/{check['id']}/tasks/0/verdict", json={"verdict": "good"}
    )
    assert early.status_code == 409
    answered = run(client, check, 0)
    assert answered["answer"] == "banana"
    assert answered["check"]["items"][0]["automatic"] is None
    judged = client.post(
        f"/api/model-checks/{check['id']}/tasks/0/verdict", json={"verdict": "good"}
    ).json()
    assert judged["items"][0]["automatic"] is False
    assert judged["summary"]["agreed_with_automatic"] == 0
    assert judged["summary"]["compared_with_automatic"] == 1
    again = client.post(f"/api/model-checks/{check['id']}/tasks/0/verdict", json={"verdict": "bad"})
    assert again.status_code == 409
    assert client.post(f"/api/model-checks/{check['id']}/tasks/0/run", json=YES).status_code == 409


def test_levels_need_all_five_and_never_reach_three():
    app, client = setup()
    check = client.post("/api/model-checks", json=START).json()
    for index in range(4):
        check = run(client, check, index, "good")
    assert check["levels"] is None
    check = run(client, check, 4, "bad")
    assert sorted(check["levels"].values()) == [1, 2, 2, 2, 2]
    assert check["summary"]["complete"] and check["summary"]["good"] == 4


def test_an_unsure_answer_gives_no_levels():
    _, client = setup()
    check = client.post("/api/model-checks", json=START).json()
    for index in range(5):
        check = run(client, check, index, "unsure" if index == 2 else "good")
    assert check["levels"] is None and check["summary"]["judged"] == 4


def test_the_check_is_the_weakest_source_and_only_for_its_user(monkeypatch):
    monkeypatch.setattr("app.arena.ratings", lambda provider, model: None)
    app, client = setup()
    mine = client.get("/api/auth/me").json()
    other = account(app, "bob@example.com").get("/api/auth/me").json()
    check = client.post("/api/model-checks", json=START).json()
    for index in range(5):
        run(client, check, index, "good")
    catalogue = active_catalogue()
    user_id = mine.get("id") or mine["user"]["id"]
    other_id = other.get("id") or other["user"]["id"]
    source, ratings = Ratings(app.state.storage, catalogue, user_id).source("groq", GROQ)
    assert source == "provisional"
    assert ratings["reasoning"]["level"] == 2
    assert "Your quick check" in ratings["reasoning"]["source"]
    assert Ratings(app.state.storage, catalogue, other_id).source("groq", GROQ) is None
    # A public ranking wins over the user's impression.
    public = {name: {"level": 3, "status": "provisional"} for name in CAPABILITIES}
    monkeypatch.setattr("app.arena.ratings", lambda provider, model: public)
    assert Ratings(app.state.storage, catalogue, user_id).source("groq", GROQ)[0] == "arena"


@pytest.mark.parametrize("text", ["", "   "])
def test_an_empty_answer_is_an_error_and_can_be_asked_again(text):
    app, client = setup(text)
    check = client.post("/api/model-checks", json=START).json()
    base = f"/api/model-checks/{check['id']}/tasks/0"
    failed = client.post(f"{base}/run", json=YES)
    assert failed.status_code == 502 and failed.json()["detail"] == "provider_output_truncated"
    app.state.check_model_factory = Answers("ANSWER: 4")
    assert client.post(f"{base}/run", json=YES).status_code == 200


def test_checks_are_private_limited_and_can_be_deleted(monkeypatch):
    app, client = setup()
    check = client.post("/api/model-checks", json=START).json()
    bob = account(app, "bob@example.com")
    assert bob.get("/api/model-checks").json()["checks"] == []
    assert bob.delete(f"/api/model-checks/{check['id']}").status_code == 404
    assert bob.post(f"/api/model-checks/{check['id']}/tasks/0/run", json=YES).status_code == 404
    assert client.post(f"/api/model-checks/{check['id']}/tasks/9/run", json=YES).status_code == 404
    monkeypatch.setattr(model_checks, "MAX_CHECKS_PER_DAY", 1)
    assert client.post("/api/model-checks", json=START).status_code == 429
    assert client.delete(f"/api/model-checks/{check['id']}").status_code == 204
    assert client.get("/api/model-checks").json()["checks"] == []
    stored = app.state.storage.table_names()
    assert "model_checks" in stored and app.state.storage.rls_off_tables() == []


def test_a_model_on_the_users_computer_is_asked_through_their_relay():
    app = make_app()
    client = account(app)
    saved = client.post(
        "/api/llm-configs",
        json={
            "label": "Mine",
            "provider": "lmstudio",
            "model": "local-model",
            "execution": "client",
        },
    )
    assert saved.status_code == 201, saved.text
    seen = []

    class Capture(Answers):
        def __call__(self, provider, settings, max_tokens):
            seen.append(settings.lmstudio_relay_user)
            return self

    app.state.check_model_factory = Capture("ANSWER: 4")
    check = client.post("/api/model-checks", json={"configuration_id": saved.json()["id"]})
    assert check.status_code == 201, check.text
    run(client, check.json(), 0)
    assert seen and seen[0]
