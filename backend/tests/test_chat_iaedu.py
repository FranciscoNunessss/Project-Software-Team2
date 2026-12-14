"""IAedu is an opt-in chat model; Groq remains the assessor and Auto default."""

from uuid import uuid4

import pytest
from app import evaluations
from app.llm_config import ModelConfigurations
from app.main import create_app
from app.models import Assessment, Profile
from app.providers import Settings
from fastapi.testclient import TestClient
from profile_samples import profile_data
from test_iaedu import events, mock_http

pytestmark = pytest.mark.chat
ORIGIN = {"Origin": "http://127.0.0.1:8443"}


class Assessor:
    calls = 0

    async def assess(self, task):
        self.calls += 1
        return Assessment(profile=Profile.model_validate(profile_data()))


class ChatRecorder:
    calls = []

    def __init__(self, provider, settings, model):
        self.provider, self.model = provider, model

    async def stream(self, messages):
        self.calls.append((self.provider, self.model, messages))
        yield "Synthetic answer"


def build(*, real_chat=False, **overrides):
    values = {
        "groq_api_key": "synthetic-groq",
        "iaedu_endpoint": "https://agent.example.invalid/messages",
        "iaedu_channel_id": "synthetic-channel",
        "iaedu_api_key": "synthetic-iaedu-key",
    }
    settings = Settings(_env_file=None, **(values | overrides))
    assessor = Assessor()
    app = create_app(
        settings,
        {"groq": assessor},
        chat_options=None if real_chat else {"model_factory": ChatRecorder},
    )
    client = TestClient(app, headers=ORIGIN)
    client.post(
        "/api/auth/register",
        json={
            "email": f"{uuid4()}@example.com",
            "password": "synthetic-password-123",
        },
    )
    chat_id = client.post("/api/chats").json()["id"]
    ChatRecorder.calls = []
    return app, client, chat_id, assessor


def test_iaedu_is_optional_while_groq_keeps_auto_and_the_assessment():
    app, client, chat_id, assessor = build()
    options = client.get("/api/llm-options").json()
    assert options["auto_configuration_id"] == "server:groq"
    assert options["assessment_chain"] == ["server:groq"]
    chosen = next(option for option in options["options"] if option["provider"] == "iaedu")
    assert chosen["id"] == "server:iaedu" and chosen["external"] is True
    assert chosen["model"] == "gpt-5.5"
    reply = client.post(
        f"/api/chats/{chat_id}/messages",
        json={
            "content": "Hello",
            "configuration_id": chosen["id"],
            "allow_external": True,
        },
    )
    assert reply.json()["answer"]["provider"] == "iaedu"
    assert ChatRecorder.calls[-1][:2] == ("iaedu", "gpt-5.5")
    analysis = client.post(
        "/api/analyze",
        json={
            "task": "Explain sorting",
            "provider": "auto",
            "allow_external": True,
        },
    )
    assert analysis.status_code == 200, analysis.text
    assert analysis.json()["provider"] == "groq" and assessor.calls == 1
    assert analysis.json()["recommendation"]["provider"] != "iaedu"
    assert all(item["provider"] != "iaedu" for item in analysis.json()["alternatives"])
    assert "IAedu" not in str(analysis.json()["notes"])
    reply = client.post(
        f"/api/chats/{chat_id}/messages",
        json={
            "content": "Back to Auto",
            "provider": "auto",
            "allow_external": True,
        },
    )
    assert reply.json()["answer"]["provider"] == "groq"
    assert ChatRecorder.calls[-1][0] == "groq"


@pytest.mark.parametrize(
    "overrides", [{"iaedu_api_key": ""}, {"iaedu_channel_id": ""}, {"iaedu_endpoint": ""}]
)
def test_incomplete_configuration_is_hidden_and_cannot_be_used(overrides):
    _, client, chat_id, _ = build(**overrides)
    assert not any(
        item["provider"] == "iaedu" for item in client.get("/api/llm-options").json()["options"]
    )
    response = client.post(
        f"/api/chats/{chat_id}/messages",
        json={
            "content": "Hello",
            "configuration_id": "server:iaedu",
            "allow_external": True,
        },
    )
    assert (response.status_code, response.json()["detail"]) == (409, "provider_not_configured")
    assert ChatRecorder.calls == []


def test_iaedu_requires_consent_and_cannot_be_used_as_an_assessor():
    _, client, chat_id, _ = build()
    refused = client.post(
        f"/api/chats/{chat_id}/messages",
        json={
            "content": "Hello",
            "configuration_id": "server:iaedu",
            "allow_external": False,
        },
    )
    assert (refused.status_code, refused.json()["detail"]) == (
        403,
        "external_processing_requires_consent",
    )
    refused = client.post(
        "/api/analyze",
        json={
            "task": "Hello",
            "configuration_id": "server:iaedu",
            "allow_external": True,
        },
    )
    assert (refused.status_code, refused.json()["detail"]) == (422, "model_not_compatible")
    assert ChatRecorder.calls == []


def test_no_automatic_evaluation_spends_iaedu_credits():
    app, client, _, _ = build()
    options = client.get("/api/llm-options").json()["options"]
    enabled = {item["provider"]: True for item in options}
    configs = ModelConfigurations(app.state.storage, app.state.settings)
    targets = evaluations.inventory(app.state.storage, configs, enabled)
    assert any(target.provider == "groq" for target in targets)
    assert all(target.provider != "iaedu" for target in targets)


def test_iaedu_agent_never_borrows_direct_model_benchmark_ratings():
    from app.catalogue import active_catalogue
    from app.recommendation import Option

    ratings = evaluations.Ratings(None, active_catalogue())
    assert ratings.source("iaedu", "gpt-5.5") is None
    assert ratings.card(Option("iaedu", "gpt-5.5", "server:iaedu", "IAedu")) is None


def test_real_adapter_records_calls_but_not_fabricated_tokens_or_private_content(monkeypatch):
    import httpx

    mock_http(
        monkeypatch,
        lambda _: httpx.Response(
            200,
            text=events(
                {"type": "token", "content": "Synthetic answer"},
                {"type": "done"},
            ),
        ),
    )
    app, client, chat_id, _ = build(real_chat=True)
    response = client.post(
        f"/api/chats/{chat_id}/messages",
        json={
            "content": "Private synthetic task",
            "provider": "iaedu",
            "allow_external": True,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["answer"]["status"] == "complete"
    with app.state.storage.connect() as db:
        rows = [dict(row) for row in db.execute("SELECT * FROM llm_calls WHERE provider='iaedu'")]
    assert len(rows) == 1 and rows[0]["status"] == "succeeded"
    assert rows[0]["usage_status"] == "missing"
    assert rows[0]["input_tokens"] is None and rows[0]["output_tokens"] is None
    assert rows[0]["first_output_ms"] is not None
    assert "Private synthetic task" not in str(rows)
    assert "synthetic-iaedu-key" not in str(rows)


def test_quota_error_is_visible_and_never_switches_the_answer_to_groq(monkeypatch):
    import httpx

    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(429, text="private upstream quota detail")

    mock_http(monkeypatch, handler)
    _, client, chat_id, assessor = build(real_chat=True)
    response = client.post(
        f"/api/chats/{chat_id}/messages",
        json={
            "content": "Hello",
            "provider": "iaedu",
            "allow_external": True,
        },
    )
    answer = response.json()["answer"]
    assert (answer["provider"], answer["status"], answer["error"]) == (
        "iaedu",
        "failed",
        "provider_rate_limit",
    )
    assert len(calls) == 1 and assessor.calls == 0
    assert "private upstream" not in response.text
