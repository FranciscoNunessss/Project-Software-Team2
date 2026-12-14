"""L7 / FR-30: the user's own calls against the same tokens on the top model."""

import json
from uuid import uuid4

import pytest
from app.catalogue import active_catalogue
from app.main import create_app
from app.my_savings import load_reference, summarise
from app.providers import Settings
from fastapi.testclient import TestClient

PASSWORD = "correct horse battery"
CHEAP = ("groq", "openai/gpt-oss-20b")


def row(provider=CHEAP[0], model=CHEAP[1], tokens_in=1000, tokens_out=1000, usage="reported"):
    return {
        "provider": provider,
        "model": model,
        "input_tokens": tokens_in,
        "output_tokens": tokens_out,
        "usage_status": usage,
    }


def figures(rows, reference=None):
    return summarise(rows, active_catalogue(), reference or load_reference())


def test_the_same_tokens_are_priced_on_both_sides():
    result = figures([row()] * 5)
    card = active_catalogue().card_for(*CHEAP)
    own = 5 * (card.facts.price_in_per_mtok + card.facts.price_out_per_mtok) / 1000
    assert result["status"] == "measured"
    assert result["cost_usd"] == pytest.approx(own)
    assert result["top_cost_usd"] == pytest.approx(5 * (2.0 + 10.0) / 1000)
    assert result["ratio_percent"] == pytest.approx(round(100 * own / 0.06, 1))


def test_using_the_top_model_everywhere_costs_100_percent():
    result = figures([row("claude", "claude-sonnet-5-5")] * 5)
    assert result["ratio_percent"] == 100.0


def test_too_few_calls_give_no_figure():
    result = figures([row()] * 4)
    assert result["status"] == "not_enough" and result["ratio_percent"] is None


@pytest.mark.parametrize(
    "bad",
    [row(usage="missing", tokens_in=None, tokens_out=None), row("groq", "unknown/model")],
)
def test_a_call_without_tokens_or_price_leaves_the_result_incomplete(bad):
    result = figures([row()] * 5 + [bad])
    assert result["status"] == "incomplete" and result["unpriced"] == 1
    assert result["ratio_percent"] is None and result["cost_usd"] is None


def test_a_local_model_costs_nothing():
    assert figures([row("ollama", "llama3")] * 5)["ratio_percent"] == 0.0


def test_a_reference_that_disagrees_with_the_catalogue_claims_nothing():
    reference = load_reference() | {"price_in_per_mtok": 99.0}
    assert figures([row()] * 5, reference) == {"status": "unavailable"}


def account(app, email="alice@example.com"):
    client = TestClient(app)
    client.post("/api/auth/register", json={"email": email, "password": PASSWORD})
    return client


def store_calls(app, email, count, surface="web", feature="chat", status="succeeded"):
    with app.state.storage.connect() as db:
        user = db.execute("SELECT id FROM users WHERE email=%s", (email,)).fetchone()["id"]
        for _ in range(count):
            call = str(uuid4())
            db.execute(
                "INSERT INTO llm_calls(id,provider,model,operation,status,input_tokens,"
                "output_tokens,usage_status) VALUES (%s,%s,%s,'stream',%s,1000,1000,'reported')",
                (call, *CHEAP, status),
            )
            db.execute(
                "INSERT INTO llm_call_owners(call_id,user_id,surface,feature) VALUES (%s,%s,%s,%s)",
                (call, user, surface, feature),
            )


def test_the_figure_is_off_unless_switched_on():
    app = create_app(Settings(_env_file=None))
    client = account(app)
    store_calls(app, "alice@example.com", 5)
    assert client.get("/api/progress/savings").json() == {"status": "off"}


def test_only_the_users_own_completed_task_calls_count():
    app = create_app(Settings(_env_file=None, my_savings=True))
    alice = account(app)
    account(app, "bob@example.com")
    store_calls(app, "alice@example.com", 5)
    store_calls(app, "alice@example.com", 2, surface="ide")
    store_calls(app, "alice@example.com", 3, feature="evaluation")
    store_calls(app, "alice@example.com", 3, status="failed")
    store_calls(app, "bob@example.com", 7)

    def calls(query=""):
        response = alice.get(f"/api/progress/savings{query}")
        assert response.status_code == 200, response.text
        return json.loads(response.text)["calls"]

    assert calls() == 7
    assert calls("?surface=web") == 5 and calls("?surface=ide") == 2
    assert calls("?days=1") == 7
    assert alice.get("/api/progress/savings?surface=phone").status_code == 422
