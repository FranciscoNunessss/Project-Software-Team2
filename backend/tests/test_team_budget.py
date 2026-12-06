"""WS3 T6: a group's monthly budget and its alerts (ADR-016: managers only, k = 5, no text)."""

from datetime import UTC, date, datetime

import pytest
from app.team_budget import budget_status, month_spend
from fastapi.testclient import TestClient
from test_team_consent import MARKER, build_team, make_app

OLD = 1_700_000_000
TODAY = date(2027, 3, 18)


def at(day: date, hour: int = 12) -> int:
    return int(datetime(day.year, day.month, day.day, hour, tzinfo=UTC).timestamp())


def record(user_id: str, day: date, tokens: int = 1000, cost: float = 1.0) -> dict:
    return {
        "user_id": user_id,
        "created_at": at(day),
        "tokens_in": tokens // 2,
        "tokens_out": tokens - tokens // 2,
        "est_cost_eur": cost,
    }


class FakeSource:
    """The usage source interface (``records``) with records chosen by the test."""

    name = "fake"

    def __init__(self):
        self.usage: list[dict] = []

    def records(self, user_ids, start, end):
        return [
            r
            for r in self.usage
            if r["user_id"] in user_ids
            and start <= datetime.fromtimestamp(r["created_at"], UTC).date() <= end
        ], []


@pytest.fixture
def team():
    team = build_team(make_app())
    source = FakeSource()
    team["app"].state.team_usage_source = source
    team["app"].state.team_budget_clock = lambda: TODAY
    return team | {"source": source}


def add_members(team, count, prefix="m", joined_at=OLD):
    ids = [f"{prefix}-{n}" for n in range(count)]
    with team["app"].state.storage.connect() as db:
        for identifier in ids:
            db.execute(
                "INSERT INTO users(id,email,password_hash) VALUES (%s,%s,'!')",
                (identifier, f"{identifier}@example.invalid"),
            )
            db.execute(
                "INSERT INTO group_members(group_id,user_id,role,joined_at) "
                "VALUES (%s,%s,'member',%s)",
                (team["group"], identifier, joined_at),
            )
    return ids


def spend(team, ids, cost=2.0, tokens=1000, day=date(2027, 3, 10)):
    team["source"].usage += [record(i, day, tokens, cost) for i in ids]


def path(team):
    return f"/api/groups/{team['group']}/budget"


# --- thresholds and months (pure) ---------------------------------------------------------------


def test_the_state_is_ok_below_the_threshold_warning_from_it_and_over_past_the_budget():
    budget = {"cost_limit_eur": 100.0, "token_limit": None, "warn_percent": 80}

    def state(cost):
        return budget_status(budget, {"cost_eur": cost, "tokens": 0})

    assert state(79.99)["state"] == "ok"
    assert state(80)["state"] == "warning"
    assert state(100)["state"] == "warning"  # at the budget, not past it
    assert state(100.01)["state"] == "over"
    assert state(80)["cost"] == {"used": 80, "limit": 100.0, "percent": 80.0, "state": "warning"}
    assert state(80)["tokens"] is None


def test_the_worst_of_the_cost_and_token_limits_decides_and_the_threshold_is_configurable():
    budget = {"cost_limit_eur": 100.0, "token_limit": 1000, "warn_percent": 50}

    status = budget_status(budget, {"cost_eur": 10, "tokens": 600})

    assert status["cost"]["state"] == "ok"
    assert status["tokens"]["state"] == "warning"
    assert status["state"] == "warning"
    assert budget_status(budget, {"cost_eur": 101, "tokens": 0})["state"] == "over"


def test_no_budget_and_not_enough_members_have_their_own_states():
    assert budget_status(None, {"cost_eur": 1, "tokens": 1})["state"] == "none"
    budget = {"cost_limit_eur": 1.0, "token_limit": None, "warn_percent": 80}
    assert budget_status(budget, None) == {"state": "unknown", "cost": None, "tokens": None}


def test_the_month_starts_on_the_first_and_ignores_last_month_and_the_future():
    members = [{"user_id": f"u{n}", "joined_at": OLD} for n in range(5)]
    usage = [record(f"u{n}", date(2027, 3, 1), 100, 1.0) for n in range(5)]
    usage += [record("u0", date(2027, 2, 28), 100_000, 500.0)]  # last month
    usage += [record("u0", date(2027, 3, 19), 100_000, 500.0)]  # after today
    usage += [
        {**record("u1", date(2027, 3, 1), 100), "created_at": at(date(2027, 3, 1), 0)}  # 00:00
    ]

    assert month_spend(members, usage, TODAY, 5) == {"cost_eur": 6.0, "tokens": 600}
    # On the 1st, only that day counts: last month's spend does not carry over.
    assert month_spend(members, usage, date(2027, 3, 1), 5) == {"cost_eur": 6.0, "tokens": 600}
    # A year boundary works the same way.
    january = [record(f"u{n}", date(2027, 1, 1), 100, 1.0) for n in range(5)]
    december = [record("u0", date(2026, 12, 31), 100, 99.0)]
    assert month_spend(members, january + december, date(2027, 1, 1), 5)["cost_eur"] == 5.0


def test_a_member_counts_only_from_the_first_full_week_after_joining():
    joined_tuesday = at(date(2027, 3, 9), 9)  # Tuesday of the week of 8 March
    members = [{"user_id": f"u{n}", "joined_at": OLD} for n in range(5)]
    members.append({"user_id": "late", "joined_at": joined_tuesday})
    usage = [record(f"u{n}", date(2027, 3, 2), 100, 1.0) for n in range(5)]
    usage += [record("late", date(2027, 3, 10), 100, 50.0)]  # same week as joining: not counted
    usage += [record("late", date(2027, 3, 15), 100, 7.0)]  # next week: counted

    assert month_spend(members, usage, TODAY, 5)["cost_eur"] == 12.0


def test_fewer_than_k_contributors_in_the_month_give_no_figure():
    members = [{"user_id": f"u{n}", "joined_at": OLD} for n in range(10)]
    usage = [record(f"u{n}", date(2027, 3, 2)) for n in range(4)]

    assert month_spend(members, usage, TODAY, 5) is None


# --- API ----------------------------------------------------------------------------------------


def test_a_manager_sets_a_budget_and_sees_spend_against_it(team):
    ids = add_members(team, 5)
    spend(team, ids, cost=2.0, tokens=1000)  # 10 EUR, 5000 tokens

    response = team["manager"].put(
        path(team), json={"cost_limit_eur": 12, "token_limit": 100000, "warn_percent": 80}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["month"] == "2027-03"
    assert body["budget"] == {"cost_limit_eur": 12.0, "token_limit": 100000, "warn_percent": 80}
    assert body["spent"] == {"cost_eur": 10.0, "tokens": 5000}
    assert body["cost"]["percent"] == 83.3 and body["cost"]["state"] == "warning"
    assert body["tokens"]["state"] == "ok"
    assert body["state"] == "warning"
    assert body["usage_source"] == "fake"
    assert team["manager"].get(path(team)).json() == body


def test_the_default_threshold_is_80_percent(team):
    response = team["manager"].put(path(team), json={"token_limit": 1000})

    assert response.json()["budget"] == {
        "cost_limit_eur": None,
        "token_limit": 1000,
        "warn_percent": 80,
    }


def test_managers_get_an_alert_on_the_team_page_when_the_threshold_or_budget_is_crossed(team):
    ids = add_members(team, 5)
    spend(team, ids, cost=2.0)  # 10 EUR
    manager, admin = team["manager"], team["admin"]

    manager.put(path(team), json={"cost_limit_eur": 50})
    assert manager.get("/api/teams/budget-alerts").json() == {"alerts": []}

    manager.put(path(team), json={"cost_limit_eur": 12})
    alerts = manager.get("/api/teams/budget-alerts").json()["alerts"]
    assert [(a["name"], a["state"]) for a in alerts] == [("Engineering", "warning")]

    manager.put(path(team), json={"cost_limit_eur": 9})
    alerts = admin.get("/api/teams/budget-alerts").json()["alerts"]
    assert [(a["name"], a["state"], a["cost"]["percent"]) for a in alerts] == [
        ("Engineering", "over", 111.1)
    ]


def test_a_new_month_starts_from_zero(team):
    ids = add_members(team, 5)
    spend(team, ids, cost=5.0, day=date(2027, 2, 20))
    spend(team, ids, cost=0.1, day=date(2027, 3, 2))
    team["manager"].put(path(team), json={"cost_limit_eur": 10})

    assert team["manager"].get(path(team)).json()["state"] == "ok"
    team["app"].state.team_budget_clock = lambda: date(2027, 2, 28)
    assert team["manager"].get(path(team)).json()["state"] == "over"


def test_without_a_budget_there_is_no_state_and_no_alert(team):
    ids = add_members(team, 5)
    spend(team, ids, cost=1000.0)

    body = team["manager"].get(path(team)).json()

    assert body["budget"] is None and body["state"] == "none" and body["spent"] is None
    assert team["manager"].get("/api/teams/budget-alerts").json() == {"alerts": []}


def test_with_fewer_than_five_people_using_adaptai_nothing_is_shown_not_even_the_alert(team):
    ids = add_members(team, 6)
    spend(team, ids[:4], cost=100.0)  # four people blew the budget
    team["manager"].put(path(team), json={"cost_limit_eur": 1})

    body = team["manager"].get(path(team)).json()

    assert body["state"] == "unknown" and body["enough_members"] is False
    assert body["spent"] is None and body["cost"] is None
    assert team["manager"].get("/api/teams/budget-alerts").json() == {"alerts": []}


def test_a_removed_member_leaves_the_spend(team):
    ids = add_members(team, 6)
    spend(team, ids, cost=1.0)
    team["manager"].put(path(team), json={"cost_limit_eur": 100})
    assert team["manager"].get(path(team)).json()["spent"]["cost_eur"] == 6.0

    assert team["admin"].delete(f"/api/groups/{team['group']}/members/{ids[0]}").status_code in (
        200,
        204,
    )

    assert team["manager"].get(path(team)).json()["spent"]["cost_eur"] == 5.0


def test_only_managers_and_admins_read_or_set_a_budget(team):
    budget = {"cost_limit_eur": 10}
    assert team["admin"].put(path(team), json=budget).status_code == 200
    assert team["member"].get(path(team)).status_code == 403
    assert team["member"].put(path(team), json=budget).status_code == 403
    assert team["member"].delete(path(team)).status_code == 403
    assert team["outsider"].get(path(team)).status_code == 404
    assert team["outsider"].put(path(team), json=budget).status_code == 404
    assert team["member"].get("/api/teams/budget-alerts").json() == {"alerts": []}
    assert team["outsider"].get("/api/teams/budget-alerts").json() == {"alerts": []}


def test_a_budget_change_needs_the_browser_session_not_an_api_token(team):
    token = team["manager"].post("/api/tokens", json={"name": "ide"}).json()["token"]
    ide = TestClient(team["app"])

    response = ide.put(
        path(team), json={"cost_limit_eur": 10}, headers={"Authorization": f"Bearer {token}"}
    )

    assert response.status_code == 401


def test_invalid_budgets_are_refused(team):
    manager = team["manager"]
    assert manager.put(path(team), json={}).status_code == 422
    assert manager.put(path(team), json={"cost_limit_eur": 0}).status_code == 422
    assert manager.put(path(team), json={"cost_limit_eur": 0.001}).status_code == 422
    assert manager.put(path(team), json={"cost_limit_eur": 0.004}).status_code == 422
    assert manager.put(path(team), json={"token_limit": -5}).status_code == 422
    assert manager.put(path(team), json={"token_limit": 5, "warn_percent": 0}).status_code == 422
    assert manager.put(path(team), json={"token_limit": 5, "warn_percent": 101}).status_code == 422
    assert manager.put(path(team), json={"token_limit": 5, "note": MARKER}).status_code == 422


def test_a_cost_limit_is_kept_in_cents(team):
    manager = team["manager"]
    response = manager.put(path(team), json={"cost_limit_eur": 0.016})
    assert response.status_code == 200
    assert response.json()["budget"]["cost_limit_eur"] == 0.02


def test_clearing_the_budget_removes_it(team):
    team["manager"].put(path(team), json={"cost_limit_eur": 10})

    body = team["manager"].delete(path(team)).json()

    assert body["budget"] is None and body["state"] == "none"
    assert team["manager"].get(path(team)).json()["budget"] is None


def test_the_budget_table_holds_numbers_only(team):
    team["manager"].put(path(team), json={"cost_limit_eur": 10, "token_limit": 5})
    with team["app"].state.storage.connect() as db:
        columns = db.execute(
            "SELECT column_name, data_type FROM information_schema.columns "
            "WHERE table_name='group_budgets' AND table_schema=current_schema()"
        ).fetchall()
    types = {row["column_name"]: row["data_type"] for row in columns}
    assert types == {
        "group_id": "text",  # the id, the only text
        "cost_limit_eur": "numeric",
        "token_limit": "bigint",
        "warn_percent": "smallint",
    }


def test_deleting_the_group_deletes_its_budget(team):
    team["manager"].put(path(team), json={"cost_limit_eur": 10})

    assert team["admin"].delete(f"/api/groups/{team['group']}").status_code in (200, 204)

    with team["app"].state.storage.connect() as db:
        assert db.execute("SELECT count(*) AS n FROM group_budgets").fetchone()["n"] == 0


# --- which usage source: per organisation (review of #122) -------------------------------------


def stored_call(store, call_id, user_id, tokens=(100, 50)):
    owner = {"user_id": user_id, "surface": "web", "feature": "analysis"}
    model = ("groq", "not-in-catalogue", "completion")
    store.record_llm_call(call_id, *model, "queued", None, None, {}, None, owner=owner)
    usage = {"input_tokens": tokens[0], "output_tokens": tokens[1], "total_tokens": sum(tokens)}
    store.record_llm_call(call_id, *model, "succeeded", 1, 2, usage, None)


def test_a_real_organisation_reads_stored_usage_never_the_synthetic_one():
    team = build_team(make_app())  # no override: the sources the app itself installs
    team["app"].state.team_budget_clock = lambda: datetime.now(UTC).date()
    ids = add_members(team, 5)
    for identifier in ids:
        stored_call(team["app"].state.storage, f"call-{identifier}", identifier)

    body = team["manager"].put(path(team), json={"token_limit": 900}).json()

    assert body["usage_source"] == "stored"
    assert body["spent"] == {"cost_eur": 0, "tokens": 5 * 150}
    assert body["state"] == "warning"  # 750 of 900 is past the 80% threshold
    alerts = team["manager"].get("/api/teams/budget-alerts").json()["alerts"]
    assert [a["state"] for a in alerts] == ["warning"]


def test_a_real_organisation_without_stored_usage_gets_no_spend_and_no_alert():
    team = build_team(make_app())
    team["app"].state.team_budget_clock = lambda: datetime.now(UTC).date()
    add_members(team, 5)

    body = team["manager"].put(path(team), json={"token_limit": 1}).json()

    assert body["usage_source"] == "stored"
    assert body["state"] == "unknown" and body["spent"] is None
    assert team["manager"].get("/api/teams/budget-alerts").json() == {"alerts": []}


def test_a_demo_organisation_stays_synthetic():
    team = build_team(make_app())
    with team["app"].state.storage.connect() as db:
        db.execute(
            "UPDATE organisations SET demo=true WHERE id=(SELECT organisation_id FROM team_groups "
            "WHERE id=%s)",
            (team["group"],),
        )
    add_members(team, 5)

    body = team["manager"].put(path(team), json={"token_limit": 1}).json()

    assert body["usage_source"] == "mock"
