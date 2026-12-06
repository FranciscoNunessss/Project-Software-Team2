"""WS3 T2: real tokens and cost for the group dashboard, from the I2 ledger and its owners."""

from datetime import UTC, date, datetime, timedelta

import pytest
from app import llm_owner
from app import team_dashboard as td
from app.catalogue import active_catalogue
from app.team_usage import EUR_PER_USD, StoredUsage, prices
from fastapi.testclient import TestClient

PASSWORD = "correct horse battery"
OLD = 1_000_000_000  # joined long before any week shown


@pytest.fixture
def app():
    from app.main import create_app
    from app.providers import Settings

    return create_app(Settings(_env_file=None))


def priced_model():
    """A (provider, model, in, out) of the active catalogue that has a non-zero price."""
    catalogue = active_catalogue()
    for card in catalogue.cards:
        for alias in card.aliases:
            found = prices(catalogue, alias.provider, alias.model)
            if found and not found[2] and (found[0] or found[1]):
                return alias.provider, alias.model, found[0], found[1]
    pytest.skip("the active catalogue has no priced model")


def add_user(db, user_id):
    db.execute(
        "INSERT INTO users(id,email,password_hash) VALUES (%s,%s,'!')",
        (user_id, f"{user_id}@example.invalid"),
    )


def add_call(
    store,
    call_id,
    user_id,
    *,
    provider,
    model,
    tokens=(100, 50),
    status="succeeded",
    at=None,
    surface="web",
    feature="analysis",
):
    store.record_llm_call(
        call_id,
        provider,
        model,
        "completion",
        "queued",
        None,
        None,
        {},
        None,
        owner={"user_id": user_id, "surface": surface, "feature": feature} if user_id else None,
    )
    usage = {"input_tokens": tokens[0], "output_tokens": tokens[1], "total_tokens": sum(tokens)}
    store.record_llm_call(call_id, provider, model, "completion", status, 1, 2, usage, None)
    if at is not None:
        with store.connect() as db:
            db.execute("UPDATE llm_calls SET created_at=%s WHERE id=%s", (at, call_id))


# --- which feature, which user ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "feature"),
    [
        ("/api/analyze", "analysis"),
        ("/api/prompt-coach", "coach"),
        ("/api/progress/coaching", "educator"),
        ("/api/chats/abc/messages", "chat"),
        ("/api/analyses/abc/quality-dispute", "dispute"),
        ("/api/evaluations/models", "evaluation"),
        ("/api/analyzer", "other"),
        ("/api/sessions", "other"),
    ],
)
def test_the_feature_comes_from_the_path(path, feature):
    assert llm_owner.feature_of(path) == feature


def test_outside_a_request_a_call_has_no_owner():
    llm_owner.claim("someone", "web")  # no holder: ignored
    assert llm_owner.current() is None


def test_a_signed_in_request_owns_its_calls_web_and_ide(app):
    @app.get("/api/analyze/owner-probe")
    def probe(user: td.AuthenticatedUser):  # sync, like most routes: runs in the thread pool
        return llm_owner.current()

    client = TestClient(app)
    me = client.post(
        "/api/auth/register", json={"email": "me@example.com", "password": PASSWORD}
    ).json()
    assert client.get("/api/analyze/owner-probe").json() == {
        "user_id": me["id"],
        "surface": "web",
        "feature": "analysis",
    }
    token = client.post("/api/tokens", json={"name": "VS Code"}).json()["token"]
    ide = TestClient(app)
    owner = ide.get("/api/analyze/owner-probe", headers={"Authorization": f"Bearer {token}"})
    assert owner.json() == {"user_id": me["id"], "surface": "ide", "feature": "analysis"}


def test_an_anonymous_request_owns_nothing(app):
    @app.get("/api/analyze/anonymous-probe")
    def probe():
        return {"owner": llm_owner.current()}

    assert TestClient(app).get("/api/analyze/anonymous-probe").json() == {"owner": None}


# --- what is stored ---------------------------------------------------------------------------


def test_the_owner_row_has_ids_and_codes_only_and_the_ledger_stays_anonymous(app):
    store = app.state.storage
    with store.connect() as db:
        add_user(db, "u-1")
    add_call(store, "call-1", "u-1", provider="groq", model="m", surface="ide", feature="chat")
    with store.connect() as db:
        owner = dict(db.execute("SELECT * FROM llm_call_owners").fetchone())
        ledger_columns = {
            row[0]
            for row in db.execute(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema=%s AND table_name='llm_calls'",
                (store.schema,),
            )
        }
    assert owner == {"call_id": "call-1", "user_id": "u-1", "surface": "ide", "feature": "chat"}
    assert "user_id" not in ledger_columns


def test_a_call_without_an_owner_or_for_a_deleted_user_gets_no_row(app):
    store = app.state.storage
    add_call(store, "call-anon", None, provider="groq", model="m")
    add_call(store, "call-gone", "never-existed", provider="groq", model="m")
    with store.connect() as db:
        assert db.execute("SELECT count(*) FROM llm_calls").fetchone()[0] == 2
        assert db.execute("SELECT count(*) FROM llm_call_owners").fetchone()[0] == 0


def test_clearing_the_history_unlinks_the_calls_but_keeps_the_ledger(app):
    client = TestClient(app)
    me = client.post(
        "/api/auth/register", json={"email": "me@example.com", "password": PASSWORD}
    ).json()
    add_call(app.state.storage, "call-1", me["id"], provider="groq", model="m")
    assert client.delete("/api/progress/history").status_code == 200
    with app.state.storage.connect() as db:
        assert db.execute("SELECT count(*) FROM llm_call_owners").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM llm_calls").fetchone()[0] == 1


# --- the C1 records the dashboard reads -------------------------------------------------------


def test_stored_usage_gives_c1_records_with_catalogue_cost(app):
    provider, model, price_in, price_out = priced_model()
    store = app.state.storage
    with store.connect() as db:
        add_user(db, "u-1")
        add_user(db, "u-2")
    today = datetime.now(UTC).date()
    noon = datetime(today.year, today.month, today.day, 12, tzinfo=UTC)
    add_call(store, "priced", "u-1", provider=provider, model=model, tokens=(1000, 500), at=noon)
    add_call(store, "unknown", "u-1", provider="groq", model="not-in-catalogue", at=noon)
    add_call(store, "other-user", "u-2", provider=provider, model=model, at=noon)
    add_call(store, "too-old", "u-1", provider=provider, model=model, at=noon - timedelta(days=9))
    add_call(store, "rejected", "u-1", provider=provider, model=model, status="rejected", at=noon)

    usage, events = StoredUsage(store).records(["u-1"], today - timedelta(days=1), today)

    assert events == []
    by_id = {record["call_id"]: record for record in usage}
    assert set(by_id) == {"priced", "unknown"}
    priced = by_id["priced"]
    assert priced["tokens_in"] == 1000 and priced["tokens_out"] == 500
    expected = (1000 * price_in + 500 * price_out) / 1_000_000 * EUR_PER_USD
    assert priced["est_cost_eur"] == pytest.approx(expected, abs=1e-6)
    assert priced["priced"] is True
    assert priced["price_catalog_date"] == active_catalogue().observed_on
    assert by_id["unknown"]["est_cost_eur"] == 0 and by_id["unknown"]["priced"] is False
    assert all(not isinstance(value, str) or len(value) < 200 for value in priced.values())


def test_no_members_no_query():
    class Unused:
        def connect(self):
            raise AssertionError("no query for an empty group")

    assert StoredUsage(Unused()).records([], date(2026, 1, 1), date(2026, 1, 2)) == ([], [])


def test_a_real_group_dashboard_shows_the_stored_tokens(app):
    provider, model, _, _ = priced_model()
    admin = TestClient(app)
    admin.post("/api/auth/register", json={"email": "boss@example.com", "password": PASSWORD})
    organisation = admin.post("/api/organisations", json={"name": "Acme"}).json()
    group = admin.post(
        f"/api/organisations/{organisation['id']}/groups", json={"name": "Team"}
    ).json()
    store = app.state.storage
    today = datetime.now(UTC).date()
    monday = td.monday(today)
    at = datetime(monday.year, monday.month, monday.day, 9, tzinfo=UTC)
    ids = [f"member-{n}" for n in range(td.MIN_GROUP_SIZE)]
    with store.connect() as db:
        for user in ids:
            add_user(db, user)
            db.execute(
                "INSERT INTO group_members(group_id,user_id,role,joined_at) "
                "VALUES (%s,%s,'member',%s)",
                (group["id"], user, OLD),
            )
            db.execute(
                "INSERT INTO sessions(id,user_id,title) VALUES (%s,%s,'t')", (f"s-{user}", user)
            )
            db.execute(
                "INSERT INTO analyses(id,session_id,request_json,result_json,created_at) "
                "VALUES (%s,%s,'{}',%s,%s)",
                (
                    f"a-{user}",
                    f"s-{user}",
                    '{"recommendation": {"id": "a"}, "alternatives": []}',
                    at.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                ),
            )
    for user in ids:
        add_call(store, f"c-{user}", user, provider=provider, model=model, tokens=(10, 5), at=at)

    body = admin.get(f"/api/groups/{group['id']}/dashboard?weeks=1").json()

    assert body["source"] == "stored" and body["usage_source"] == "stored"
    week = body["weeks"][-1]
    assert week["enough_members"] is True
    assert week["tokens_in"] == 10 * len(ids) and week["tokens_out"] == 5 * len(ids)
    assert week["calls"] == len(ids)
