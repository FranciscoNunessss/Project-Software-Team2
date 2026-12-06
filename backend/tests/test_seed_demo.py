"""WS3 T7 demo seed (docs/ws3/README.md): refuses outside preview/demo, builds the planned team."""

import importlib.util
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def seeder():
    spec = importlib.util.spec_from_file_location("seed_demo", ROOT / "scripts/seed_demo.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_seed_refuses_to_run_without_a_preview_or_demo_environment():
    seed = seeder()

    assert seed.refuse_unless_allowed({}) is not None
    assert seed.refuse_unless_allowed({"ADAPTAI_ENVIRONMENT": "production"}) is not None
    assert seed.refuse_unless_allowed({"ADAPTAI_ENVIRONMENT": "Preview"}) is None


def test_the_plan_has_three_groups_fifteen_members_and_one_group_below_the_minimum():
    members = seeder().plan(int(time.time()))

    assert len(members) == 15
    sizes = {
        group: sum(m["group"] == group for m in members) for group in {m["group"] for m in members}
    }
    assert sorted(sizes.values()) == [4, 5, 6]
    assert sum(m["role"] == "manager" for m in members) == 3
    assert all(m["email"].endswith("@demo.adaptai.invalid") for m in members)


def test_synthetic_member_ids_are_always_active_in_the_mock_source():
    from app.team_data import activity

    seed = seeder()
    assert all(activity(seed.demo_user_id()) >= seed.MIN_DEMO_ACTIVITY for _ in range(200))


def test_seed_then_reset_creates_and_removes_only_the_demo(tmp_path):
    from app.main import create_app
    from app.providers import Settings
    from fastapi.testclient import TestClient

    seed = seeder()
    app = create_app(Settings(_env_file=None))
    presenter = TestClient(app)
    presenter.post(
        "/api/auth/register",
        json={"email": "presenter@example.com", "password": "correct horse battery"},
    )
    store = app.state.storage

    created = seed.seed(store, "presenter@example.com", int(time.time()))
    seed.export(tmp_path, created["user_ids"], int(time.time()))

    groups = presenter.get("/api/organisations").json()[0]["groups"]
    assert {g["name"]: g["size"] for g in groups} == {"Engineering": 6, "Support": 5, "Interns": 4}
    by_name = {g["name"]: g["id"] for g in groups}
    # The README promises numbers for Engineering and Support on every seed, not by luck.
    for name in ("Engineering", "Support"):
        assert presenter.get(f"/api/groups/{by_name[name]}/dashboard").json()["enough_members"]
    assert (
        presenter.get(f"/api/groups/{by_name['Interns']}/dashboard").json()["enough_members"]
        is False
    )
    # The learning panels have numbers for the two groups with 5 eligible members (Engineering's
    # late joiner does not count yet), and none for Interns.
    for name in ("Engineering", "Support"):
        body = presenter.get(f"/api/groups/{by_name[name]}/learning").json()
        assert all(item["enough"] for item in body["dimensions"].values())
        assert body["patterns"] and body["feedback"]["enough"]
    interns = presenter.get(f"/api/groups/{by_name['Interns']}/learning").json()
    assert not any(item["enough"] for item in interns["dimensions"].values())
    assert (tmp_path / "c1-usage.jsonl").read_text(encoding="utf-8").strip()
    assert seed.reset(store) == 0
    assert presenter.get("/api/organisations").json() == []
    with store.connect() as db:
        assert (
            db.execute(
                "SELECT count(*) FROM users WHERE email LIKE '%%@demo.adaptai.invalid'"
            ).fetchone()[0]
            == 0
        )
        assert (
            db.execute("SELECT count(*) FROM users WHERE email='presenter@example.com'").fetchone()[
                0
            ]
            == 1
        )


def test_presenter_history_fills_my_progress_and_is_removed_by_reset():
    from app.main import create_app
    from app.providers import Settings
    from fastapi.testclient import TestClient

    seed = seeder()
    app = create_app(Settings(_env_file=None))
    presenter = TestClient(app)
    presenter.post(
        "/api/auth/register",
        json={"email": "presenter@example.com", "password": "correct horse battery"},
    )
    store = app.state.storage
    seed.seed(store, "presenter@example.com", int(time.time()), presenter=True)

    body = presenter.get("/api/progress/indicators").json()
    assert body["tasks"] == 16 and body["assessed_tasks"] == 16
    assert body["dimensions"]["success_criteria"]["level"] >= 3
    codes = {p["code"] for p in body["patterns"]}
    assert "improving_dimension" in codes and "missing_dimension" in codes
    assert presenter.get("/api/progress/goal").json()["goal"]["code"] == "state_constraints"
    unlocked = [
        a
        for a in presenter.get("/api/progress/achievements").json()["achievements"]
        if a["unlocked"]
    ]
    assert unlocked
    last10 = presenter.get("/api/progress/indicators?last=8").json()
    assert last10["previous"] is not None

    # The history opens every demo task: each stored result is a valid analysis.
    session = next(
        item
        for item in presenter.get("/api/sessions").json()
        if item["title"] == seed.PRESENTER_TITLE
    )
    detail = presenter.get(f"/api/sessions/{session['id']}?limit=100&offset=0")
    assert detail.status_code == 200 and len(detail.json()["analyses"]) == 2
    sessions = [
        item
        for item in presenter.get("/api/sessions").json()
        if item["title"] == seed.PRESENTER_TITLE
    ]
    assert len(sessions) == 8
    for item in sessions:
        assert presenter.get(f"/api/sessions/{item['id']}?limit=100&offset=0").status_code == 200
    # The Learning progress panel has a trend: older tasks were described less completely.
    assert presenter.get("/api/progress/learning").json()["verdict"] == "improving"
    # A second seed without --reset is refused, and nothing is added.
    with pytest.raises(seed.Refused):
        seed.seed(store, "presenter@example.com", int(time.time()), presenter=True)
    # The history opens every demo task: each stored result is a valid analysis.
    session = next(
        item
        for item in presenter.get("/api/sessions").json()
        if item["title"] == seed.PRESENTER_TITLE
    )
    detail = presenter.get(f"/api/sessions/{session['id']}?limit=100&offset=0")
    assert detail.status_code == 200 and len(detail.json()["analyses"]) == 2
    sessions = [
        item
        for item in presenter.get("/api/sessions").json()
        if item["title"] == seed.PRESENTER_TITLE
    ]
    assert len(sessions) == 8
    for item in sessions:
        assert presenter.get(f"/api/sessions/{item['id']}?limit=100&offset=0").status_code == 200
    # The Learning progress panel has a trend: older tasks were described less completely.
    assert presenter.get("/api/progress/learning").json()["verdict"] == "improving"
    # A second seed without --reset is refused, and nothing is added.
    with pytest.raises(seed.Refused):
        seed.seed(store, "presenter@example.com", int(time.time()), presenter=True)
    assert seed.reset(store) == 0
    assert presenter.get("/api/progress/indicators").json()["tasks"] == 0
    with store.connect() as db:
        assert (
            db.execute("SELECT count(*) FROM users WHERE email='presenter@example.com'").fetchone()[
                0
            ]
            == 1
        )
