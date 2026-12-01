"""WS4 E0b: where each task was analysed, web or IDE, from how the caller signed in."""

from uuid import uuid4

from app.learning import dated_tasks
from app.main import create_app
from app.models import Assessment, Profile
from app.providers import Settings
from fastapi.testclient import TestClient
from profile_samples import profile_data

TASK = "Summarise the quarterly figures for the board"


def setup():
    class Assessor:
        async def assess(self, task):
            return Assessment(profile=Profile.model_validate(profile_data()))

    app = create_app(Settings(_env_file=None), overrides={"groq": Assessor()})
    client = TestClient(app)
    email = f"{uuid4()}@example.com"
    registered = client.post(
        "/api/auth/register", json={"email": email, "password": "test-password-123"}
    )
    assert registered.status_code == 201
    token = client.post("/api/tokens", json={"name": "VS Code"}).json()["token"]
    return app, client, TestClient(app, headers={"Authorization": f"Bearer {token}"})


def analyse(client, **extra):
    return client.post(
        "/api/analyze", json={"task": TASK, "provider": "groq", "allow_external": True, **extra}
    )


def test_surface_comes_from_how_the_caller_signed_in_and_reaches_the_engine():
    app, web, ide = setup()
    web_id, ide_id = analyse(web).json()["id"], analyse(ide).json()["id"]
    with app.state.storage.connect() as db:
        rows = {
            row["id"]: row
            for row in db.execute(
                "SELECT a.id,a.surface,s.user_id FROM analyses a "
                "JOIN sessions s ON s.id=a.session_id WHERE a.id = ANY(%s)",
                ([web_id, ide_id],),
            ).fetchall()
        }
    assert rows[web_id]["surface"] == "web" and rows[ide_id]["surface"] == "ide"
    tasks = dict(
        (record.task_id, record)
        for _, record in dated_tasks(app.state.storage, rows[web_id]["user_id"])
    )
    assert tasks[web_id].surface == "web" and tasks[ide_id].surface == "ide"


def test_surface_cannot_be_set_by_a_field():
    _, web, _ = setup()
    assert analyse(web, surface="ide").status_code == 422
