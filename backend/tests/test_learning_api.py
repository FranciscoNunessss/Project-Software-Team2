"""WS4 learning data (L0, L17): indicators from stored tasks, exclusions, privacy and ownership."""

import json

import psycopg
import pytest
from app.main import create_app
from app.providers import Settings
from fastapi.testclient import TestClient

PASSWORD = "correct horse battery"


def account(client, email="alice@example.com"):
    client.post("/api/auth/register", json={"email": email, "password": PASSWORD})
    return client


@pytest.fixture
def app():
    return create_app(Settings(_env_file=None))


def analyse(client, task="Summarise the private report"):
    return client.post("/api/analyze", json={"task": task}).json()


def feedback(client, analysis, outcome="resolved", **extra):
    path = f"/api/analyses/{analysis['id']}/outcome"
    response = client.put(path, json={"outcome": outcome, **extra})
    assert response.status_code == 200, response.text


def test_new_user_has_no_levels_and_no_patterns(app):
    client = account(TestClient(app))
    body = client.get("/api/progress/indicators").json()
    assert body["tasks"] == 0 and body["overall_level"] is None and body["patterns"] == []
    assert set(body["dimensions"]) == {
        "objective",
        "context",
        "constraints",
        "risks",
        "ambiguity",
        "success_criteria",
        "audience_format",
    }


def test_model_switching_pattern_from_stored_feedback(app):
    client = account(TestClient(app))
    for index in range(5):
        feedback(client, analyse(client), switched_model=index != 1, turns=2)
    body = client.get("/api/progress/indicators").json()
    assert body["tasks"] == 5
    assert "model_switching" in [p["code"] for p in body["patterns"]]


def test_request_quality_scores_feed_the_levels(app):
    client = account(TestClient(app))
    ids = [analyse(client)["id"] for _ in range(6)]
    with app.state.storage.connect() as db:
        user = db.execute("SELECT id FROM users").fetchone()["id"]
        for analysis_id in ids:
            db.execute(
                "INSERT INTO request_quality(analysis_id,user_id,objective,success_criteria,"
                "prompt_version) VALUES (%s,%s,2,0,'test')",
                (analysis_id, user),
            )
    body = client.get("/api/progress/indicators").json()
    assert body["dimensions"]["objective"]["level"] == 4
    assert body["dimensions"]["risks"]["tasks"] == 0
    missing = [p for p in body["patterns"] if p["code"] == "missing_dimension"]
    assert [p["dimension"] for p in missing] == ["success_criteria"]


def test_excluded_task_leaves_the_indicators_and_can_be_restored(app):
    client = account(TestClient(app))
    analyses = [analyse(client) for _ in range(5)]
    for item in analyses:
        feedback(client, item, switched_model=True)
    path = f"/api/analyses/{analyses[0]['id']}/exclusion"
    assert client.put(path).status_code == 200
    body = client.get("/api/progress/indicators").json()
    assert body["tasks"] == 4 and body["patterns"] == []
    assert client.delete(path).status_code == 200
    assert client.delete(path).status_code == 404
    assert client.get("/api/progress/indicators").json()["tasks"] == 5


def test_session_history_says_which_tasks_are_left_out(app):
    client = account(TestClient(app))
    first = analyse(client)
    second = client.post(
        "/api/analyze", json={"task": "Plan the launch", "session_id": first["session_id"]}
    ).json()
    paused = client.post(
        "/api/analyze", json={"task": "Plan the review", "session_id": first["session_id"]}
    ).json()
    with app.state.storage.connect() as db:
        user = db.execute("SELECT id FROM users").fetchone()["id"]
        db.execute(
            "INSERT INTO learning_exclusions(analysis_id,user_id,kind) VALUES (%s,%s,'paused')",
            (paused["id"], user),
        )

    def excluded():
        detail = client.get(f"/api/sessions/{first['session_id']}").json()
        return {item["result"]["id"]: item["excluded"] for item in detail["analyses"]}

    assert excluded() == {first["id"]: False, second["id"]: False, paused["id"]: False}
    assert client.put(f"/api/analyses/{first['id']}/exclusion").status_code == 200
    assert excluded() == {first["id"]: True, second["id"]: False, paused["id"]: False}
    assert client.delete(f"/api/analyses/{first['id']}/exclusion").status_code == 200
    assert excluded()[first["id"]] is False


def test_only_the_owner_can_exclude(app):
    alice, bob = account(TestClient(app)), account(TestClient(app), "bob@example.com")
    item = analyse(alice)
    assert bob.put(f"/api/analyses/{item['id']}/exclusion").status_code == 404


def test_learning_tables_hold_no_text(app):
    client = account(TestClient(app))
    item = analyse(client, "MARKER-ws4-learning private words")
    client.put(f"/api/analyses/{item['id']}/exclusion")
    with app.state.storage.connect() as db:
        stored = json.dumps(
            [
                db.execute("SELECT * FROM learning_exclusions").fetchall(),
                db.execute("SELECT * FROM request_quality").fetchall(),
            ]
        )
    assert "MARKER" not in stored
    assert "MARKER" not in json.dumps(client.get("/api/progress/indicators").json())


def test_request_quality_rejects_scores_out_of_range(app):
    client = account(TestClient(app))
    item = analyse(client)
    with app.state.storage.connect() as db:
        user = db.execute("SELECT id FROM users").fetchone()["id"]
        with pytest.raises(psycopg.errors.CheckViolation):
            db.execute(
                "INSERT INTO request_quality(analysis_id,user_id,objective,prompt_version) "
                "VALUES (%s,%s,3,'test')",
                (item["id"], user),
            )


def test_exclusion_does_not_turn_a_paused_task_into_an_excluded_one(app):
    client = account(TestClient(app))
    item = analyse(client)
    with app.state.storage.connect() as db:
        user = db.execute("SELECT id FROM users").fetchone()["id"]
        db.execute(
            "INSERT INTO learning_exclusions(analysis_id,user_id,kind) VALUES (%s,%s,'paused')",
            (item["id"], user),
        )
    path = f"/api/analyses/{item['id']}/exclusion"
    refused = client.put(path)
    assert refused.status_code == 409
    assert refused.json()["detail"] == "task_paused"
    assert client.delete(path).status_code == 404
    with app.state.storage.connect() as db:
        kind = db.execute("SELECT kind FROM learning_exclusions").fetchone()["kind"]
    assert kind == "paused"
    assert client.get("/api/progress/indicators").json()["tasks"] == 0


def test_range_of_last_tasks_compares_with_the_tasks_before(app):
    client = account(TestClient(app))
    ids = [analyse(client)["id"] for _ in range(10)]
    with app.state.storage.connect() as db:
        user = db.execute("SELECT id FROM users").fetchone()["id"]
        for index, analysis_id in enumerate(ids):
            db.execute(
                "INSERT INTO request_quality(analysis_id,user_id,objective,prompt_version) "
                "VALUES (%s,%s,%s,'test')",
                (analysis_id, user, 0 if index < 5 else 2),
            )
    body = client.get("/api/progress/indicators?last=5").json()
    assert body["tasks"] == 5 and body["range"] == {"last": 5, "days": None}
    assert body["dimensions"]["objective"]["level"] == 4
    assert body["previous"]["tasks"] == 5
    assert body["previous"]["dimensions"]["objective"] == 1


def test_date_range_and_no_trend_without_earlier_tasks(app):
    client = account(TestClient(app))
    analyse(client)
    body = client.get("/api/progress/indicators?days=7").json()
    assert body["tasks"] == 1 and body["previous"] is None
    assert client.get("/api/progress/indicators").json()["previous"] is None


def test_no_trend_against_an_earlier_range_too_small_for_a_level(app):
    client = account(TestClient(app))
    for _ in range(7):
        analyse(client)
    # last=5 leaves 2 earlier tasks: fewer than a level needs, so no trend.
    assert client.get("/api/progress/indicators?last=5").json()["previous"] is None


def test_range_parameters_are_validated(app):
    client = account(TestClient(app))
    assert client.get("/api/progress/indicators?last=250").status_code == 200
    assert client.get("/api/progress/indicators?last=251").status_code == 422
    assert client.get("/api/progress/indicators?last=2").status_code == 422
    assert client.get("/api/progress/indicators?last=10&days=7").status_code == 422


def test_range_counts_only_counted_tasks_and_reports_feedback_in_range(app):
    client = account(TestClient(app))
    items = [analyse(client) for _ in range(6)]
    feedback(client, items[-1], "resolved")
    feedback(client, items[-2], "not_resolved")
    assert client.put(f"/api/analyses/{items[-3]['id']}/exclusion").status_code == 200
    body = client.get("/api/progress/indicators?last=5").json()
    # The excluded task is skipped, so the 5 counted tasks reach back to the first one.
    assert body["tasks"] == 5
    assert body["feedback"] == {"answered": 2, "solved": 1}
    assert body["assessed_tasks"] == 0


def from_ide(app, analyses):
    with app.state.storage.connect() as db:
        for item in analyses:
            db.execute("UPDATE analyses SET surface='ide' WHERE id=%s", (item["id"],))


def test_surface_filter_counts_only_the_tasks_from_there(app):
    client = account(TestClient(app))
    web = [analyse(client) for _ in range(3)]
    ide = [analyse(client) for _ in range(2)]
    from_ide(app, ide)
    feedback(client, web[0])
    feedback(client, ide[0], outcome="not_resolved")

    def indicators(query=""):
        return client.get(f"/api/progress/indicators{query}").json()

    everything = indicators()
    assert everything["tasks"] == 5 and "surface" not in everything["range"]
    only_ide, only_web = indicators("?surface=ide"), indicators("?surface=web")
    assert only_ide["tasks"] == 2 and only_ide["range"]["surface"] == "ide"
    assert only_ide["feedback"] == {"answered": 1, "solved": 0}
    assert only_ide["overall_level"] is None
    assert only_web["tasks"] == 3 and only_web["feedback"] == {"answered": 1, "solved": 1}


def test_surface_filter_applies_before_the_range(app):
    client = account(TestClient(app))
    ide = [analyse(client) for _ in range(5)]
    from_ide(app, ide)
    for _ in range(5):
        analyse(client)
    body = client.get("/api/progress/indicators?surface=ide&last=5").json()
    assert body["tasks"] == 5 and body["range"] == {"last": 5, "days": None, "surface": "ide"}


def test_surface_filter_leaves_out_excluded_tasks_and_other_users(app):
    alice, bob = account(TestClient(app)), account(TestClient(app), "bob@example.com")
    mine = [analyse(alice) for _ in range(2)]
    from_ide(app, mine + [analyse(bob)])
    assert alice.put(f"/api/analyses/{mine[0]['id']}/exclusion").status_code == 200
    assert alice.get("/api/progress/indicators?surface=ide").json()["tasks"] == 1
    assert alice.get("/api/progress/indicators?surface=web").json()["tasks"] == 0


def test_surface_filter_rejects_an_unknown_value(app):
    client = account(TestClient(app))
    assert client.get("/api/progress/indicators?surface=phone").status_code == 422
