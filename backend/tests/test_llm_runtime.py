"""I2: real concurrent admission and PostgreSQL accounting, synthetic models only."""

import asyncio
import json
import time
from types import SimpleNamespace

import pytest
from app.llm_runtime import (
    Gate,
    LedgerUnavailable,
    MeteredModel,
    QueueFull,
    QueueTimeout,
    gate_for,
    reported_usage,
)
from app.providers import Settings, provider_error_code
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


async def queued(gate, count):
    async def wait():
        while len(gate.waiters) != count:
            await asyncio.sleep(0)

    await asyncio.wait_for(wait(), 2)


async def test_fifo_capacity_and_timeout_do_not_leak_tickets():
    gate = Gate()
    await gate.acquire(1, 2, 1, 0)
    order = []

    async def worker(number):
        await gate.acquire(1, 2, 1, 0)
        order.append(number)
        gate.release()

    first = asyncio.create_task(worker(1))
    await queued(gate, 1)
    second = asyncio.create_task(worker(2))
    await queued(gate, 2)
    with pytest.raises(QueueFull):
        await gate.acquire(1, 2, 1, 0)
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert len(gate.waiters) == 1
    gate.release()
    await second
    assert order == [2] and gate.active == 0 and not gate.waiters
    await gate.acquire(1, 1, 1, 0)
    with pytest.raises(QueueTimeout):
        await gate.acquire(1, 1, 0.02, 0)
    assert not gate.waiters
    gate.release()


async def test_fifo_serves_waiters_in_order():
    gate, order = Gate(), []
    await gate.acquire(1, 3, 1, 0)

    async def worker(number):
        await gate.acquire(1, 3, 1, 0)
        order.append(number)
        gate.release()

    tasks = []
    for number in range(3):
        tasks.append(asyncio.create_task(worker(number)))
        await queued(gate, number + 1)
    gate.release()
    await asyncio.gather(*tasks)
    assert order == [0, 1, 2]


async def test_interval_and_cooldown_delay_admission():
    gate = Gate()
    await gate.acquire(1, 1, 1, 0.03)
    gate.release()
    started = time.monotonic()
    await gate.acquire(1, 1, 1, 0)
    assert time.monotonic() - started >= 0.025
    gate.cool_down(0.03)
    gate.release()
    started = time.monotonic()
    await gate.acquire(1, 1, 1, 0)
    assert time.monotonic() - started >= 0.025
    gate.release()


async def test_concurrency_is_bounded_and_every_call_is_persisted(settings):
    active, peak = 0, 0
    settings.llm_concurrency = 2

    class Model:
        async def ainvoke(self, _messages):
            nonlocal active, peak
            active += 1
            peak = max(active, peak)
            await asyncio.sleep(0.025)
            active -= 1
            return SimpleNamespace(
                usage_metadata={"input_tokens": 5, "output_tokens": 3, "total_tokens": 8}
            )

    model = MeteredModel(Model(), settings, "groq", "synthetic-model")
    await asyncio.gather(*(model.ainvoke("PRIVATE-CONTENT") for _ in range(6)))
    saved = rows(settings)
    assert peak == 2 and len(saved) == 6
    assert sum(row["total_tokens"] for row in saved) == 48
    assert all(row["status"] == "succeeded" and row["usage_status"] == "reported" for row in saved)
    assert any(row["wait_ms"] > 0 for row in saved)
    assert "PRIVATE-CONTENT" not in str(saved) and "synthetic" not in str(
        [row["error_code"] for row in saved]
    )


async def test_queue_rejection_and_wait_cancel_are_recorded_without_outbound_calls(settings):
    started, release = asyncio.Event(), asyncio.Event()
    calls = 0

    class Model:
        async def ainvoke(self, _messages):
            nonlocal calls
            calls += 1
            started.set()
            await release.wait()
            return SimpleNamespace(usage_metadata=None)

    model = MeteredModel(Model(), settings, "groq", "test")
    running = asyncio.create_task(model.ainvoke([]))
    await started.wait()
    settings.llm_queue_capacity = 0
    with pytest.raises(QueueFull):
        await model.ainvoke([])
    settings.llm_queue_capacity = 1
    waiting = asyncio.create_task(model.ainvoke([]))
    gate = gate_for("groq", settings)
    gate.users -= 1  # Balance the diagnostic borrow, without changing admission.
    await queued(gate, 1)
    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    release.set()
    await running
    assert calls == 1
    assert sorted(row["status"] for row in rows(settings)) == ["cancelled", "rejected", "succeeded"]
    assert gate.active == 0 and not gate.waiters


@pytest.mark.parametrize("usage", [None, {}, {"input_tokens": 0}, {"input_tokens": -1}])
async def test_unknown_counts_stay_null_and_zero_is_preserved(settings, usage):
    class Model:
        async def ainvoke(self, _messages):
            return SimpleNamespace(usage_metadata=usage)

    await MeteredModel(Model(), settings, "groq", "test").ainvoke([])
    saved = rows(settings)[0]
    assert saved["input_tokens"] == (0 if usage == {"input_tokens": 0} else None)
    assert saved["total_tokens"] is None
    assert saved["usage_status"] == ("partial" if usage == {"input_tokens": 0} else "missing")
    assert reported_usage({"input_tokens": True, "output_tokens": 1.5}) == {}


async def test_429_is_safe_persisted_and_next_call_observes_cooldown(settings):
    settings.llm_rate_limit_cooldown_seconds = 0.03
    calls = 0

    class Model:
        async def ainvoke(self, _messages):
            nonlocal calls
            calls += 1
            if calls == 1:
                error = RuntimeError("PRIVATE-CONTENT AND PRIVATE-CREDENTIAL")
                error.status_code = 429
                raise error
            return SimpleNamespace(usage_metadata=None)

    model = MeteredModel(Model(), settings, "groq", "test")
    with pytest.raises(RuntimeError):
        await model.ainvoke([])
    started = time.monotonic()
    await model.ainvoke([])
    assert time.monotonic() - started >= 0.02
    saved = rows(settings)
    assert saved[0]["error_code"] == "provider_rate_limit"
    assert saved[0]["status"] == "failed" and saved[1]["status"] == "succeeded"
    assert "PRIVATE" not in str(saved)


async def test_stream_closure_keeps_partial_usage_and_releases_capacity(settings):
    closed = False

    class Model:
        async def astream(self, _messages):
            nonlocal closed
            try:
                yield SimpleNamespace(content="private", usage_metadata={"input_tokens": 7})
                yield SimpleNamespace(content="answer", usage_metadata={"output_tokens": 2})
            finally:
                closed = True

    model = MeteredModel(Model(), settings, "groq", "test")
    stream = model.astream([])
    await anext(stream)
    await stream.aclose()
    saved = rows(settings)[0]
    assert closed and saved["status"] == "cancelled"
    assert saved["input_tokens"] == 7 and saved["output_tokens"] is None
    assert saved["usage_status"] == "partial"
    assert "private" not in str(saved)
    chunks = [chunk async for chunk in model.astream([])]
    assert len(chunks) == 2
    saved = rows(settings)[1]
    assert saved["input_tokens"] == 7 and saved["output_tokens"] == 2
    assert saved["status"] == "succeeded"


async def test_timeout_cancels_underlying_call_and_releases_slot(settings):
    settings.timeout_seconds = 0.02
    closed = False

    class Model:
        async def ainvoke(self, _messages):
            nonlocal closed
            try:
                await asyncio.sleep(5)
            finally:
                closed = True

    with pytest.raises(TimeoutError):
        await MeteredModel(Model(), settings, "groq", "test").ainvoke([])
    assert closed and rows(settings)[0]["error_code"] == "provider_timeout"


async def test_ledger_failure_prevents_provider_call_and_does_not_log_secrets(settings, caplog):
    class BrokenStore:
        def record_llm_call(self, *_args):
            raise RuntimeError("PRIVATE-DATABASE-CREDENTIAL")

    class Model:
        async def ainvoke(self, _messages):
            pytest.fail("No inference without durable accounting intent")

    settings._usage_store = BrokenStore()
    with pytest.raises(LedgerUnavailable):
        await MeteredModel(Model(), settings, "groq", "test").ainvoke([])
    assert "PRIVATE" not in caplog.text and "accounting unavailable" in caplog.text
    assert provider_error_code(QueueFull()) == "provider_unavailable"
    assert provider_error_code(QueueTimeout()) == "provider_timeout"
    assert provider_error_code(LedgerUnavailable()) == "provider_unavailable"


def test_local_backpressure_does_not_quarantine_the_model():
    from app import limits

    code = provider_error_code(QueueFull())
    limits.mark("groq", "local-backpressure-test", code)
    assert code == "provider_unavailable"
    assert limits.limited("groq", "local-backpressure-test") is None


def test_ledger_is_durable_independent_rls_protected_and_contains_no_identity(settings):
    store = settings._usage_store
    with pytest.raises(RuntimeError):
        with store.connect() as db, store.reuse_connection(db):
            store.record_llm_call(
                "id", "groq", "test", "completion", "succeeded", 0, 1, {"input_tokens": 2}, None
            )
            raise RuntimeError("rollback caller")
    saved = rows(settings)
    assert len(saved) == 1 and saved[0]["input_tokens"] == 2
    assert not any(
        key in saved[0] for key in ("user_id", "session_id", "prompt", "response", "key")
    )
    assert "llm_calls" not in store.rls_off_tables()
    reopened = Storage(settings.database_url.get_secret_value(), settings.database_schema)
    with reopened.connect() as db:
        assert db.execute("SELECT count(*) FROM llm_calls").fetchone()[0] == 1
    assert "test" not in json.dumps([saved[0]["error_code"]])


async def test_structured_retry_records_each_attempt_and_consumed_usage(monkeypatch, settings):
    from app.providers import structured_call
    from pydantic import BaseModel

    class Reply(BaseModel):
        value: int

    class Model:
        calls = 0

        def with_structured_output(self, *_args, **_kwargs):
            return self

        async def ainvoke(self, _prompt):
            self.calls += 1
            if self.calls == 1:
                error = RuntimeError("PRIVATE provider body")
                error.status_code = 400
                error.body = {"error": {"code": "json_validate_failed"}}
                raise error
            return {
                "parsed": {"value": 4},
                "parsing_error": None,
                "raw": SimpleNamespace(
                    usage_metadata={"input_tokens": 9, "output_tokens": 2, "total_tokens": 11}
                ),
            }

    model = Model()
    monkeypatch.setattr("app.providers._build_model", lambda *a, **k: model)
    result, usage = await structured_call(
        "groq", settings, Reply, "private", "private", "assessment"
    )
    assert result == {"value": 4} and usage["total_tokens"] == 11
    saved = rows(settings)
    assert len(saved) == 2 and model.calls == 2
    assert saved[0]["status"] == "failed" and saved[0]["usage_status"] == "missing"
    assert saved[1]["status"] == "succeeded" and saved[1]["total_tokens"] == 11


async def test_invalid_structured_result_still_records_reported_tokens(monkeypatch, settings):
    from app.providers import ProviderFailure, structured_call
    from pydantic import BaseModel

    class Reply(BaseModel):
        value: int

    class Model:
        def with_structured_output(self, *_args, **_kwargs):
            return self

        async def ainvoke(self, _prompt):
            return {
                "parsed": None,
                "parsing_error": "private invalid output",
                "raw": SimpleNamespace(
                    usage_metadata={"input_tokens": 3, "output_tokens": 1, "total_tokens": 4}
                ),
            }

    monkeypatch.setattr("app.providers._build_model", lambda *a, **k: Model())
    with pytest.raises(ProviderFailure, match="invalid_provider_output"):
        await structured_call("groq", settings, Reply, "private", "private", "assessment")
    saved = rows(settings)[0]
    assert saved["status"] == "failed" and saved["total_tokens"] == 4
    assert saved["error_code"] == "invalid_provider_output"
    assert "private" not in str(saved)


async def test_groq_stream_wire_usage_reaches_ledger(settings):
    import httpx
    from app.providers import chat_model
    from openai import AsyncOpenAI

    def handler(request):
        body = json.loads(request.content)
        assert body["stream"] is True
        assert body["model"] == "openai/gpt-oss-20b"
        chunks = [
            {
                "id": "synthetic",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": body["model"],
                "choices": [
                    {
                        "index": 0,
                        "delta": {"role": "assistant", "content": "Hello"},
                        "finish_reason": None,
                    }
                ],
            },
            {
                "id": "synthetic",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": body["model"],
                "choices": [],
                "x_groq": {
                    "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}
                },
            },
        ]
        sse = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
        return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        sdk = AsyncOpenAI(
            api_key="synthetic", base_url="https://api.groq.com/openai/v1", http_client=http
        )
        model = chat_model("groq", settings, 20)
        model.model.async_client = sdk.chat.completions
        chunks = [chunk async for chunk in model.astream([("human", "PRIVATE")])]
        assert "".join(chunk.content for chunk in chunks) == "Hello"
    saved = rows(settings)[0]
    assert saved["status"] == "succeeded" and saved["operation"] == "stream"
    assert (saved["input_tokens"], saved["output_tokens"], saved["total_tokens"]) == (10, 2, 12)


def test_gate_is_shared_across_event_loops_and_threads():
    import threading
    from concurrent.futures import ThreadPoolExecutor

    gate, lock = Gate(), threading.Lock()
    active, peak = 0, 0

    async def work():
        nonlocal active, peak
        await gate.acquire(2, 20, 2, 0)
        try:
            with lock:
                active += 1
                peak = max(peak, active)
            await asyncio.sleep(0.03)
            with lock:
                active -= 1
        finally:
            gate.release()

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda _: asyncio.run(work()), range(6)))
    assert peak == 2 and gate.active == 0 and not gate.waiters


def manual_client(script="check_llm_usage"):
    import importlib.util
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "scripts" / f"{script}.py"
    spec = importlib.util.spec_from_file_location("i2_" + script, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_manual_live_requires_eval_key_before_database(monkeypatch, capsys):
    module = manual_client()
    monkeypatch.delenv("EVAL_GROQ_API_KEY", raising=False)
    monkeypatch.setattr(module.sys, "argv", ["check_llm_usage.py", "--live"])

    def forbidden(*args, **kwargs):
        pytest.fail("Missing evaluation key must prevent database/provider setup")

    monkeypatch.setattr(module, "Storage", forbidden)
    assert module.main() == 3
    assert "NOT RUN: EVAL_GROQ_API_KEY" in capsys.readouterr().err


def test_manual_database_failure_is_safe(monkeypatch, capsys):
    module = manual_client()
    monkeypatch.setattr(module.sys, "argv", ["check_llm_usage.py"])

    def broken(*args, **kwargs):
        raise RuntimeError("PRIVATE-DATABASE-CREDENTIAL")

    monkeypatch.setattr(module, "Storage", broken)
    assert module.main() == 1
    output = capsys.readouterr().out
    assert "local_test_database_unavailable" in output and "PRIVATE" not in output


def test_manual_client_records_synthetic_counts_and_cleans_only_its_schema(
    settings, monkeypatch, capsys
):
    module = manual_client()
    monkeypatch.setattr(module.sys, "argv", ["check_llm_usage.py"])
    monkeypatch.setenv("ADAPTAI_TEST_DATABASE_URL", settings.database_url.get_secret_value())
    with settings._usage_store.connect() as db:
        before = {
            row[0]
            for row in db.execute("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'test_i2_%'")
        }
    assert module.main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["passed"] and report["synthetic"]["calls"] == 6
    assert report["synthetic"]["total_tokens"] == 48
    assert report["synthetic"]["peak_concurrency"] == 2
    with settings._usage_store.connect() as db:
        after = {
            row[0]
            for row in db.execute("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'test_i2_%'")
        }
    assert after == before


@pytest.mark.parametrize("mismatch", [False, True])
async def test_manual_live_check_detects_ledger_mismatch(settings, monkeypatch, capsys, mismatch):
    module = manual_client()
    settings.llm_concurrency = 2  # The manual command's documented configuration.

    class FakeProvider:
        def __init__(self, _provider, _settings):
            pass

        async def assess(self, _task):
            usage = {"input_tokens": 9, "output_tokens": 2, "total_tokens": 11}
            settings._usage_store.record_llm_call(
                "live", "groq", "test", "structured", "succeeded", 0, 1, usage, None
            )
            return SimpleNamespace(usage={**usage, "total_tokens": 12} if mismatch else usage)

    monkeypatch.setattr(module, "LangChainProvider", FakeProvider)
    assert await module.check(settings, True) == (1 if mismatch else 0)
    report = json.loads(capsys.readouterr().out)
    assert report["live"]["ledger_matches"] is not mismatch
    assert report["passed"] is not mismatch


@pytest.mark.chat
async def test_chat_event_close_propagates_through_all_stream_layers(settings, monkeypatch):
    from app.chat import TABLES, ChatModel, answer_events

    closed = False
    settings._usage_store.install_module(TABLES)

    class Model:
        async def astream(self, _messages):
            nonlocal closed
            try:
                yield SimpleNamespace(
                    content="private", response_metadata={}, usage_metadata={"input_tokens": 6}
                )
                await asyncio.sleep(5)
            finally:
                closed = True

    metered = MeteredModel(Model(), settings, "groq", "test")
    monkeypatch.setattr("app.chat.chat_model", lambda *a, **k: metered)
    answer = ChatModel("groq", settings, "test")
    events = answer_events(settings._usage_store, answer, "unused", "groq", "test", [])
    assert (await anext(events))["event"] == "delta"
    await events.aclose()
    saved = rows(settings)[0]
    assert closed and saved["status"] == "cancelled" and saved["input_tokens"] == 6
    assert saved["usage_status"] == "partial"


async def test_manual_live_failure_reports_safe_attempt_metadata(settings, monkeypatch, capsys):
    from app.providers import ProviderFailure

    module = manual_client()
    settings.llm_concurrency = 2

    class FailedProvider:
        def __init__(self, _provider, _settings):
            pass

        async def assess(self, _task):
            settings._usage_store.record_llm_call(
                "failed",
                "groq",
                "test",
                "structured",
                "failed",
                0,
                1,
                {"input_tokens": 9, "output_tokens": 2, "total_tokens": 11},
                "invalid_provider_output",
            )
            raise ProviderFailure("invalid_provider_output")

    monkeypatch.setattr(module, "LangChainProvider", FailedProvider)
    assert await module.check(settings, True) == 1
    output = capsys.readouterr().out
    report = json.loads(output)
    assert report["synthetic"]["succeeded"] == 6
    assert report["live"]["error"] == "invalid_provider_output"
    assert report["live"]["attempts"][0]["total_tokens"] == 11
    assert not report["passed"] and not report["live"]["ledger_matches"]


def test_export_preserves_unknown_counts_and_rejects_untrusted_error_text(settings, tmp_path):
    module = manual_client("export_llm_usage")
    store = settings._usage_store
    store.record_llm_call(
        "export",
        "groq",
        "test",
        "stream",
        "failed",
        0,
        1,
        {"input_tokens": 0},
        "PRIVATE-RELAY-ERROR",
    )
    output = tmp_path / "reports" / "accounting.json"
    assert module.export(store, output) == 1
    text = output.read_text()
    report = json.loads(text)
    saved = report["calls"][0]
    assert report["format"] == "llm-calls-2"
    assert saved["input_tokens"] == 0 and saved["total_tokens"] is None
    assert saved["usage_status"] == "partial"
    assert saved["error_code"] == "provider_unavailable" and "PRIVATE" not in text
    assert isinstance(saved["created_at"], str) and isinstance(saved["finished_at"], str)
    assert not {"prompt", "response", "user_id", "key", "session_id"}.intersection(saved)


def test_empty_export_is_explicit_not_a_real_measurement(settings, tmp_path):
    module = manual_client("export_llm_usage")
    output = tmp_path / "empty.json"
    assert module.export(settings._usage_store, output) == 0
    assert json.loads(output.read_text()) == {"format": "llm-calls-2", "calls": []}


def test_export_failure_never_prints_database_credentials(monkeypatch, capsys, tmp_path):
    module = manual_client("export_llm_usage")
    monkeypatch.setattr(
        module.sys, "argv", ["export_llm_usage.py", "--output", str(tmp_path / "x")]
    )

    def broken(*args, **kwargs):
        raise RuntimeError("PRIVATE-DATABASE-CREDENTIAL")

    monkeypatch.setattr(module, "Storage", broken)
    assert module.main() == 1
    output = capsys.readouterr()
    assert "export failed" in output.err and "PRIVATE" not in output.out + output.err


@pytest.mark.parametrize(
    "workflow,job_name", [("quality-eval", "quality-eval"), ("measure-models", "measure")]
)
def test_evaluation_workflows_provide_and_preserve_accounting(workflow, job_name):
    from pathlib import Path

    import yaml

    path = Path(__file__).resolve().parents[2] / ".github/workflows" / (workflow + ".yml")
    job = yaml.safe_load(path.read_text())["jobs"][job_name]
    assert job["services"]["postgres"]["image"] == "postgres:17-bookworm"
    assert "127.0.0.1:55432" in job["env"]["ADAPTAI_DATABASE_URL"]
    exports = [
        step for step in job["steps"] if "scripts/export_llm_usage.py" in step.get("run", "")
    ]
    assert len(exports) == 1 and exports[0]["if"] == "always()"
    artifacts = [
        step for step in job["steps"] if step.get("uses", "").startswith("actions/upload-artifact@")
    ]
    assert any(
        step["if"] == "always()" and step["with"]["retention-days"] == 30 for step in artifacts
    )
