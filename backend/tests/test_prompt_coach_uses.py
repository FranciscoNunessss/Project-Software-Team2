"""WS4 E0b: what the user did with the Prompt Coach (coach_uses, owned by the module)."""

import pytest
from app.learning import dated_tasks
from app.learning_engine import CoachUse
from fastapi.testclient import TestClient
from test_prompt_coach import TASK, build, certain_profile, coach, register

pytestmark = pytest.mark.prompt_coach


def ide_client(app, client):
    token = client.post("/api/tokens", json={"name": "VS Code"}).json()["token"]
    return TestClient(app, headers={"Authorization": f"Bearer {token}"})


def stored(app, query, *params):
    with app.state.storage.connect() as db:
        return db.execute(query, params).fetchone()


def analyse(client):
    response = client.post(
        "/api/analyze", json={"task": TASK, "provider": "groq", "allow_external": True}
    )
    assert response.status_code == 200
    return response.json()["id"]


def test_coach_use_is_recorded_without_text_and_answered_once_applied():
    app, client, analysis_id = build()
    ide = ide_client(app, client)
    assert coach(ide, analysis_id).status_code == 200

    row = stored(app, "SELECT * FROM coach_uses WHERE analysis_id=%s", analysis_id)
    assert row["mode"] == "tips" and row["gaps"] == 2  # ambiguity and reasoning
    assert row["accepted"] is None and row["surface"] == "ide"
    whole = stored(
        app, "SELECT row_to_json(c)::text AS j FROM coach_uses c WHERE analysis_id=%s", analysis_id
    )["j"]
    assert TASK not in whole and "Llama" not in whole

    answer = ide.put(f"/api/prompt-coach/{analysis_id}/accepted", json={"accepted": True})
    assert answer.status_code == 200 and answer.json() == {"accepted": True}
    row = stored(app, "SELECT * FROM coach_uses WHERE analysis_id=%s", analysis_id)
    assert row["accepted"] is True and row["answered_at"]

    # The latest answer counts, and asking again starts the answer over.
    client.put(f"/api/prompt-coach/{analysis_id}/accepted", json={"accepted": False})
    assert (
        stored(app, "SELECT accepted FROM coach_uses WHERE analysis_id=%s", analysis_id)["accepted"]
        is False
    )
    coach(client, analysis_id, mode="rewrite")
    row = stored(app, "SELECT * FROM coach_uses WHERE analysis_id=%s", analysis_id)
    assert row["accepted"] is None and row["mode"] == "rewrite" and row["surface"] == "web"


def test_answer_without_a_coach_use_or_for_someone_else_is_404():
    app, client, analysis_id = build()
    url = f"/api/prompt-coach/{analysis_id}/accepted"
    assert client.put(url, json={"accepted": True}).status_code == 404  # Coach never asked
    coach(client, analysis_id)
    other = register(app)
    assert other.put(url, json={"accepted": True}).status_code == 404
    assert client.put(url, json={"accepted": True, "text": "x"}).status_code == 422
    assert (
        client.put("/api/prompt-coach/missing/accepted", json={"accepted": True}).status_code == 404
    )


def test_nothing_to_improve_is_not_a_coach_use():
    app, client, analysis_id = build(profile=certain_profile())
    assert coach(client, analysis_id).json()["status"] == "nothing_to_improve"
    assert stored(app, "SELECT 1 FROM coach_uses WHERE analysis_id=%s", analysis_id) is None


def test_the_learning_engine_reads_surface_and_answered_coach_uses():
    app, client, web_id = build()
    ide = ide_client(app, client)
    ide_id = analyse(ide)
    coach(ide, ide_id)
    coach(client, web_id)  # asked, never answered: not a Coach use for the engine yet
    ide.put(f"/api/prompt-coach/{ide_id}/accepted", json={"accepted": True})

    user_id = stored(
        app,
        "SELECT s.user_id FROM analyses a JOIN sessions s ON s.id=a.session_id WHERE a.id=%s",
        web_id,
    )["user_id"]
    tasks = {record.task_id: record for _, record in dated_tasks(app.state.storage, user_id)}
    assert tasks[web_id].surface == "web" and tasks[web_id].coach is None
    assert tasks[ide_id].surface == "ide"
    assert tasks[ide_id].coach == CoachUse(gaps=2, accepted=True)


# Account deletion: test_account_deletion checks every table of the schema, coach_uses included.
