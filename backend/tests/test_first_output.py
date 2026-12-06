"""I7: time to the first visible streamed text, recorded per attempt (synthetic models only)."""

import asyncio
import json
from types import SimpleNamespace

import pytest
from app.llm_runtime import MeteredModel, visible_text
from app.providers import Settings
from app.storage import Storage


@pytest.fixture
def settings():
    settings = Settings(_env_file=None, groq_api_key="synthetic", llm_concurrency=1)
    settings._usage_store = Storage(
        settings.database_url.get_secret_value(), settings.database_schema
    )
    return settings


def rows(settings):
    with settings._usage_store.connect() as db:
        return [dict(row) for row in db.execute("SELECT * FROM llm_calls ORDER BY created_at,id")]


def chunk(content, **usage):
    return SimpleNamespace(content=content, usage_metadata=usage or None, response_metadata={})


@pytest.mark.parametrize(
    ("content", "visible"),
    [
        ("text", True),
        ("", False),
        (None, False),
        ([{"type": "text", "text": "hi"}], True),
        ([{"type": "reasoning", "reasoning": "thinking"}], False),
        ([{"type": "text", "text": ""}], False),
        (["not a dict"], False),
    ],
)
def test_visible_text_counts_only_answer_text(content, visible):
    assert visible_text(content) is visible


async def test_first_visible_text_is_recorded_after_reasoning_chunks(settings):
    class Model:
        async def astream(self, _messages):
            # A reasoning model streams empty-content chunks before the answer starts.
            yield chunk("", input_tokens=3)
            await asyncio.sleep(0.05)
            yield chunk("")
            yield chunk("Answer")
            await asyncio.sleep(0.05)
            yield chunk(" more", output_tokens=2)

    model = MeteredModel(Model(), settings, "groq", "test")
    parts = [part async for part in model.astream([])]
    assert len(parts) == 4
    saved = rows(settings)[0]
    assert saved["status"] == "succeeded"
    # Measured from admission, so it includes the silent reasoning wait but not the later text.
    assert 40 <= saved["first_output_ms"] <= saved["duration_ms"]
    assert saved["duration_ms"] - saved["first_output_ms"] >= 40
    assert "Answer" not in json.dumps(saved, default=str)


async def test_stream_with_no_visible_text_keeps_first_output_unknown(settings):
    class Model:
        async def astream(self, _messages):
            yield chunk("", input_tokens=1, output_tokens=0, total_tokens=1)

    model = MeteredModel(Model(), settings, "groq", "test")
    assert len([part async for part in model.astream([])]) == 1
    saved = rows(settings)[0]
    assert saved["status"] == "succeeded" and saved["first_output_ms"] is None


async def test_stop_before_any_text_keeps_first_output_unknown(settings):
    class Model:
        async def astream(self, _messages):
            yield chunk("")
            await asyncio.sleep(5)
            yield chunk("late")

    model = MeteredModel(Model(), settings, "groq", "test")
    stream = model.astream([])
    await anext(stream)
    await stream.aclose()
    saved = rows(settings)[0]
    assert saved["status"] == "cancelled" and saved["first_output_ms"] is None


async def test_stop_after_text_keeps_the_measured_first_output(settings):
    class Model:
        async def astream(self, _messages):
            yield chunk("partial")
            await asyncio.sleep(5)

    model = MeteredModel(Model(), settings, "groq", "test")
    stream = model.astream([])
    await anext(stream)
    await stream.aclose()
    saved = rows(settings)[0]
    assert saved["status"] == "cancelled" and saved["first_output_ms"] is not None
    assert saved["first_output_ms"] >= 0


async def test_non_stream_completion_has_no_first_output(settings):
    class Model:
        async def ainvoke(self, _messages):
            return chunk("whole answer", input_tokens=1)

    await MeteredModel(Model(), settings, "groq", "test").ainvoke([])
    saved = rows(settings)[0]
    assert saved["operation"] == "completion" and saved["first_output_ms"] is None


async def test_failed_stream_before_text_has_no_first_output(settings):
    class Model:
        async def astream(self, _messages):
            yield chunk("")
            raise RuntimeError("provider broke")

    with pytest.raises(RuntimeError):
        async for _ in MeteredModel(Model(), settings, "groq", "test").astream([]):
            pass
    saved = rows(settings)[0]
    assert saved["status"] == "failed" and saved["first_output_ms"] is None


@pytest.mark.chat
async def test_chat_answer_records_first_output_for_the_streamed_reply(settings, monkeypatch):
    from app.chat import TABLES, ChatModel, answer_events

    settings._usage_store.install_module(TABLES)

    class Model:
        async def astream(self, _messages):
            yield SimpleNamespace(content="", response_metadata={}, usage_metadata=None)
            yield SimpleNamespace(content="Hello", response_metadata={}, usage_metadata=None)

    metered = MeteredModel(Model(), settings, "groq", "test")
    monkeypatch.setattr("app.chat.chat_model", lambda *a, **k: metered)
    answer = ChatModel("groq", settings, "test")
    events = [e async for e in answer_events(settings._usage_store, answer, "x", "groq", "t", [])]
    assert [e["event"] for e in events] == ["delta"]
    saved = rows(settings)[0]
    assert saved["operation"] == "stream" and saved["first_output_ms"] is not None


def test_export_includes_first_output_and_no_content(settings, tmp_path):
    import importlib.util
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "scripts" / "export_llm_usage.py"
    spec = importlib.util.spec_from_file_location("export_llm_usage_i7", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    store = settings._usage_store
    store.record_llm_call("a", "groq", "m", "stream", "succeeded", 0, 900, {}, None, 420)
    store.record_llm_call("b", "groq", "m", "completion", "succeeded", 0, 900, {}, None)
    output = tmp_path / "usage.json"
    assert module.export(store, output) == 2
    report = json.loads(output.read_text())
    assert report["format"] == "llm-calls-2"
    by_id = {call["id"]: call for call in report["calls"]}
    assert by_id["a"]["first_output_ms"] == 420 and by_id["b"]["first_output_ms"] is None


def test_first_output_update_overwrites_the_running_row(settings):
    store = settings._usage_store
    store.record_llm_call("u", "groq", "m", "stream", "running", 5, None, {}, None)
    store.record_llm_call("u", "groq", "m", "stream", "succeeded", 5, 700, {}, None, 300)
    saved = rows(settings)
    assert len(saved) == 1 and saved[0]["first_output_ms"] == 300


def test_negative_first_output_is_refused_by_the_database(settings):
    with pytest.raises(Exception):  # noqa: B017 - psycopg CheckViolation
        settings._usage_store.record_llm_call(
            "n", "groq", "m", "stream", "succeeded", 0, 1, {}, None, -1
        )
