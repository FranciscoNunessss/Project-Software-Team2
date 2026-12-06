"""WS3 T5: CSV export of the group dashboard (ADR-016).

The first tests build the file from fixed dashboard bodies (no database); the API tests need the
test database, like the other team tests.
"""

import csv
import io
import json
from datetime import date

import pytest
from app import team_dashboard as td
from app import team_export
from app.main import create_app
from app.providers import Settings
from fastapi.testclient import TestClient
from test_team_consent import build_team, make_app
from test_team_dashboard import TODAY, WEEK, decided, members, outcome, usage
from test_team_learning import MARKER, add_members
from test_team_overview import as_demo, fill


def parse(text: str) -> list[dict]:
    return list(csv.DictReader(io.StringIO(text)))


def body_for(group_members, records, events, weeks=3):
    body = td.dashboard(group_members, records, events, TODAY, weeks)
    return {
        "group": {"id": "g", "name": "Engineering"},
        "source": "mock",
        "usage_source": "mock",
    } | body


def test_the_file_has_a_header_one_row_per_week_and_a_total():
    group = members(5)
    records = [usage(m["user_id"], WEEK) for m in group]
    events = [decided(m["user_id"], WEEK, "match") for m in group]
    events += [outcome(m["user_id"], WEEK, "yes") for m in group]
    body = body_for(group, records, events)

    text = team_export.to_csv(body)
    rows = parse(text)

    assert text.splitlines()[0].split(",") == list(team_export.COLUMNS)
    assert [row["row"] for row in rows] == ["week", "week", "open week", "total"]
    assert [row["week_start"] for row in rows] == [
        "2026-11-16",
        "2026-11-23",
        "2026-11-30",
        "2026-11-16",
    ]
    assert rows[-1]["week_end"] == "2026-12-06"
    shown, total = rows[1], rows[-1]
    assert shown["enough_members"] == "true"
    assert (shown["tokens_in"], shown["tokens_out"], shown["est_cost_eur"]) == (
        "500",
        "250",
        "0.05",
    )
    assert (shown["acceptance_rate"], shown["resolved_rate"]) == ("100.0", "100.0")
    assert shown["price_catalog_date"] == "2026-11-06"
    # The total is the dashboard's total, figure by figure.
    for name in team_export.FIGURES:
        assert total[name] == team_export._cell(body["totals"].get(name))


def test_a_hidden_week_keeps_its_row_with_no_figure():
    group = members(5)
    records = [usage(m["user_id"], WEEK) for m in group] + [usage("u0", date(2026, 11, 17))]
    rows = parse(team_export.to_csv(body_for(group, records, [])))

    hidden = rows[0]
    assert hidden["enough_members"] == "false"
    assert all(hidden[name] == "" for name in team_export.FIGURES)
    # The total adds only the week shown, so the hidden one cannot be recovered from it.
    assert rows[-1]["tokens_in"] == rows[1]["tokens_in"] == "500"


def test_a_group_below_the_minimum_gets_no_number_at_all():
    group = members(4)
    records = [usage(m["user_id"], WEEK) for m in group]
    rows = parse(team_export.to_csv(body_for(group, records, [])))

    assert [row["row"] for row in rows] == ["week", "week", "open week"]
    assert all(row["enough_members"] == "false" for row in rows)
    assert all(row[name] == "" for row in rows for name in team_export.FIGURES)


def test_the_file_name_carries_the_group_and_the_dates_and_is_safe():
    body = body_for(members(5), [], [])
    body["group"]["name"] = 'Équipe "R&D" / Lisboa'

    plain, full = team_export.filename(body)
    response = team_export.csv_response(body)

    assert plain == "adaptai-equipe-r-d-lisboa-2026-11-16-to-2026-12-06.csv"
    assert full == "adaptai-Équipe -R&D- - Lisboa-2026-11-16-to-2026-12-06.csv"
    disposition = response.headers["content-disposition"]
    assert disposition.startswith(f"attachment; filename=\"{plain}\"; filename*=UTF-8''")
    assert "\n" not in disposition and '"R&D"' not in disposition
    assert response.headers["content-type"] == "text/csv; charset=utf-8"


# Through the API (test database).


@pytest.fixture
def team():
    return build_team(make_app())


def export(client, group, weeks=None):
    query = f"?weeks={weeks}" if weeks else ""
    return client.get(f"/api/groups/{group}/dashboard.csv{query}")


def test_only_managers_and_admins_can_export(team):
    group = team["group"]

    assert export(team["manager"], group).status_code == 200
    assert export(team["admin"], group).status_code == 200
    assert export(team["member"], group).status_code == 403
    assert export(team["outsider"], group).status_code == 404
    assert export(team["manager"], "no-such-group").status_code == 404


def test_the_export_has_the_dashboard_figures_week_by_week(team):
    fill(team["app"], team["group"], 6, "eng")
    as_demo(team["app"])

    for weeks in (4, 12):
        response = export(team["manager"], team["group"], weeks)
        body = team["manager"].get(f"/api/groups/{team['group']}/dashboard?weeks={weeks}").json()
        rows = parse(response.text)

        assert response.status_code == 200
        assert response.headers["content-type"] == "text/csv; charset=utf-8"
        assert response.headers["cache-control"] == "no-store"
        first, last = team_export.date_range(body)
        assert (
            f'filename="adaptai-engineering-{first}-to-{last}.csv"'
            in (response.headers["content-disposition"])
        )
        assert len(rows) == weeks + (body["totals"] is not None)
        for row, week in zip(rows, body["weeks"], strict=False):
            assert row["week_start"] == week["week"]
            for name in team_export.FIGURES:
                assert row[name] == team_export._cell(week.get(name))
        assert rows[-1]["row"] == "total"
        assert rows[-1]["tokens_in"] == str(body["totals"]["tokens_in"])


def test_a_group_below_five_exports_no_number(team):
    as_demo(team["app"])
    rows = parse(export(team["manager"], team["second"]).text)

    assert len(rows) == 4 and all(row["enough_members"] == "false" for row in rows)
    assert all(row[name] == "" for row in rows for name in team_export.FIGURES)


def test_the_export_never_carries_task_text_or_who_the_members_are(team):
    ids = add_members(team, 5)
    response = export(team["manager"], team["group"])
    text = response.text

    assert response.status_code == 200
    assert parse(text)[-1]["tasks"] == "25"
    assert MARKER not in text
    for owner in ids:
        assert owner not in text
    for name in ("manager", "member", "other"):
        me = team[name].get("/api/auth/me").json()
        assert me["id"] not in text and me["email"] not in text
    assert "@" not in json.dumps(parse(text))


def test_the_export_rejects_more_than_twelve_weeks(team):
    assert export(team["manager"], team["group"], 13).status_code == 422


def test_a_cross_origin_frontend_can_read_the_file_name():
    origin = "https://adaptai.example.test"
    app = create_app(
        Settings(
            _env_file=None,
            auth_mode="supabase",
            supabase_url="https://project.supabase.example.test",
            supabase_publishable_key="public-test-key",
            browser_origin=origin,
        )
    )
    response = TestClient(app).get("/api/health", headers={"Origin": origin})

    assert response.headers["access-control-allow-origin"] == origin
    assert response.headers["access-control-expose-headers"] == "Content-Disposition"
