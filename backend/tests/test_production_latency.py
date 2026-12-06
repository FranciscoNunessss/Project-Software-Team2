"""I8: the manual production-latency runner, against a fake backend only (no network)."""

import importlib.util
import json
import threading
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[2]
TOKENS = [f"adaptai_pat_SECRET{i}" for i in range(20)]


@pytest.fixture
def runner():
    path = ROOT / "scripts" / "measure_production.py"
    spec = importlib.util.spec_from_file_location("measure_production_i8", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Fake:
    """A minimal AdaptAI API: chats, analyze, SSE messages and delete, per token."""

    def __init__(self, *, analyze_status=200, analyze_detail=None, stream=None, delay=0.0):
        self.lock = threading.Lock()
        self.created, self.deleted, self.calls = [], [], []
        self.active = self.peak = 0
        self.analyze_status, self.analyze_detail = analyze_status, analyze_detail
        self.stream = stream or [
            ("message", {"answer_id": "private-answer-id"}),
            ("delta", {"text": ""}),
            ("delta", {"text": "PRIVATE-ANSWER"}),
            ("done", {"title": "PRIVATE-TITLE"}),
        ]
        self.delay = delay

    async def handler(self, request):
        import asyncio

        token = request.headers.get("authorization", "")
        assert token.startswith("Bearer adaptai_pat_")
        path, method = request.url.path, request.method
        with self.lock:
            self.calls.append((method, path))
        if method == "POST" and path == "/api/chats":
            with self.lock:
                chat_id = f"chat-{len(self.created)}"
                self.created.append(chat_id)
            return httpx.Response(201, json={"id": chat_id, "title": "New chat"})
        if method == "POST" and path == "/api/analyze":
            body = json.loads(request.content)
            assert body["session_id"].startswith("chat-") and body["allow_external"] is True
            with self.lock:
                self.active += 1
                self.peak = max(self.peak, self.active)
            await asyncio.sleep(self.delay)
            with self.lock:
                self.active -= 1
            if self.analyze_status != 200:
                return httpx.Response(self.analyze_status, json={"detail": self.analyze_detail})
            return httpx.Response(200, json={"id": "private-analysis", "task": "PRIVATE-TASK"})
        if method == "POST" and path.endswith("/messages"):
            assert request.headers["accept"] == "text/event-stream"
            text = "".join(f"event: {e}\ndata: {json.dumps(d)}\n\n" for e, d in self.stream)
            return httpx.Response(200, text=text, headers={"content-type": "text/event-stream"})
        if method == "DELETE" and path.startswith("/api/chats/"):
            with self.lock:
                self.deleted.append(path.rsplit("/", 1)[1])
            return httpx.Response(204)
        return httpx.Response(404)

    def factory(self):
        return lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(self.handler), **kw)


def measure(runner, fake, tmp_path, *extra, users="5", tokens=TOKENS):
    output = tmp_path / "report.json"
    args = ["measure", "--origin", "https://api.example.com", "--users", users]
    args += ["--rounds", "2", "--label", "before", "--model", "groq/test", "--pause", "0"]
    args += ["--output", str(output), *extra]
    code = runner.main(
        args, environ={runner.TOKEN_VARIABLE: ",".join(tokens)}, client_factory=fake.factory()
    )
    return code, output


def test_concurrent_users_measure_three_journeys_and_clean_up(runner, tmp_path, capsys):
    fake = Fake(delay=0.02)
    code, output = measure(runner, fake, tmp_path, users="5")
    assert code == 0
    text = output.read_text()
    report = json.loads(text)
    assert report["users"] == 5 and report["rounds"] == 2 and report["stopped"] is None
    assert len(report["samples"]) == 5 * 2 * 3
    assert {s["outcome"] for s in report["samples"]} == {"ok"}
    by_round = {}
    for s in report["samples"]:
        by_round.setdefault((s["user"], s["round"]), {})[s["journey"]] = s["ms"]
    for timings in by_round.values():
        assert timings["chat_first_text"] <= timings["chat_total"]
    # Users really overlapped, and every chat created was deleted.
    assert fake.peak > 1
    assert sorted(fake.created) == sorted(fake.deleted) and len(fake.created) == 10
    printed = capsys.readouterr().out
    for leaked in ("PRIVATE", "SECRET", "chat-", "private-"):
        assert leaked not in text and leaked not in printed


def test_rate_limit_stops_new_rounds_and_is_reported(runner, tmp_path):
    fake = Fake(analyze_status=502, analyze_detail="provider_rate_limit")
    code, output = measure(runner, fake, tmp_path, users="5")
    report = json.loads(output.read_text())
    assert code == 1 and report["stopped"] == "rate_limited"
    analyses = [s for s in report["samples"] if s["journey"] == "analysis"]
    assert {"rate_limited", "skipped"} >= {s["outcome"] for s in analyses}
    assert any(s["outcome"] == "rate_limited" for s in analyses)
    # No user started a second round after the first rate limit.
    assert all(s["outcome"] == "skipped" for s in report["samples"] if s["round"] == 2)
    assert ("POST", "/api/chats/chat-0/messages") not in fake.calls
    assert sorted(fake.created) == sorted(fake.deleted)


def test_sse_rate_limit_error_also_stops(runner, tmp_path):
    fake = Fake(stream=[("message", {}), ("error", {"code": "provider_rate_limit"})])
    code, output = measure(runner, fake, tmp_path, users="1")
    report = json.loads(output.read_text())
    assert code == 1 and report["stopped"] == "rate_limited"
    chat = [s for s in report["samples"] if s["journey"] == "chat_total" and s["round"] == 1]
    assert chat[0]["outcome"] == "rate_limited"


def test_answer_without_text_is_an_error_not_a_first_text(runner, tmp_path):
    fake = Fake(stream=[("message", {}), ("delta", {"text": ""}), ("done", {})])
    code, output = measure(runner, fake, tmp_path, users="1")
    samples = json.loads(output.read_text())["samples"]
    first = [s for s in samples if s["journey"] == "chat_first_text"]
    assert code == 1 and all(s["outcome"] == "error" and s["ms"] is None for s in first)


def test_other_failures_are_errors_and_the_run_continues(runner, tmp_path):
    fake = Fake(analyze_status=500, analyze_detail="internal")
    code, output = measure(runner, fake, tmp_path, users="1")
    report = json.loads(output.read_text())
    analyses = [s for s in report["samples"] if s["journey"] == "analysis"]
    assert code == 1 and report["stopped"] is None
    assert [s["outcome"] for s in analyses] == ["error", "error"]


def test_timeouts_are_recorded_and_the_chat_is_still_deleted(runner, tmp_path):
    fake = Fake()
    original = fake.handler

    async def slow(request):
        if request.url.path == "/api/analyze":
            raise httpx.ReadTimeout("slow")
        return await original(request)

    fake.handler = slow
    code, output = measure(runner, fake, tmp_path, users="1")
    samples = json.loads(output.read_text())["samples"]
    assert code == 1 and {s["outcome"] for s in samples} == {"timeout"}
    assert sorted(fake.created) == sorted(fake.deleted)


@pytest.mark.parametrize(
    ("tokens", "users", "message"),
    [
        ([], "5", "Set ADAPTAI_MEASURE_TOKENS"),
        (["sk-provider-key"], "1", "personal API tokens only"),
        (TOKENS[:1] * 2, "1", "different test account"),
        (TOKENS[:4], "5", "5 users need 5"),
    ],
)
def test_tokens_are_checked_before_any_request(runner, tmp_path, capsys, tokens, users, message):
    fake = Fake()
    code, output = measure(runner, fake, tmp_path, users=users, tokens=tokens)
    assert code == 3 and not output.exists() and fake.calls == []
    err = capsys.readouterr().err
    assert message in err and "SECRET" not in err


@pytest.mark.parametrize(
    "extra",
    [["--rounds", "11"], ["--timeout", "1"], ["--pause", "-1"], ["--origin", "http://x.example"]],
)
def test_invalid_settings_stop_before_any_request(runner, tmp_path, extra):
    fake = Fake()
    code, _ = measure(runner, fake, tmp_path, *extra, users="1")
    assert code == 3 and fake.calls == []


def test_only_1_5_or_20_users(runner, tmp_path):
    with pytest.raises(SystemExit):
        measure(runner, Fake(), tmp_path, users="7")


def report(runner, label, analysis_ms, **overrides):
    samples = [
        {"journey": j, "user": 0, "round": 1, "outcome": "ok", "status": 200, "ms": ms}
        for j, ms in zip(runner.JOURNEYS, (analysis_ms, 900, 2500), strict=True)
    ]
    base = {
        "format": runner.FORMAT,
        "label": label,
        "origin_host": "api.example.com",
        "users": 5,
        "rounds": 1,
        "model": "groq/test",
        "build": "abc",
        "task_set": "i8-fixed-1",
        "stopped": None,
        "samples": samples,
    }
    return {**base, **overrides}


def test_compare_matching_runs(runner):
    result = runner.compare(report(runner, "before", 8000), report(runner, "after", 6000))
    assert result["comparable"] is True
    assert result["rows"]["analysis"]["before_p50_ms"] == 8000
    assert result["rows"]["analysis"]["after_p50_ms"] == 6000


def test_compare_refuses_different_load_model_or_stopped_runs(runner):
    result = runner.compare(
        report(runner, "before", 8000),
        report(runner, "after", 6000, users=20, model="not_recorded", stopped="rate_limited"),
    )
    assert result["comparable"] is False
    assert {"users", "model", "unverified_model", "run_stopped_early"} <= set(result["differences"])


def test_compare_rejects_reports_with_extra_fields(runner):
    tampered = report(runner, "before", 8000)
    tampered["samples"][0]["answer"] = "PRIVATE"
    with pytest.raises(ValueError):
        runner.compare(tampered, report(runner, "after", 6000))


def test_compare_command_exit_codes(runner, tmp_path, capsys):
    before, after = tmp_path / "b.json", tmp_path / "a.json"
    before.write_text(json.dumps(report(runner, "before", 8000)))
    after.write_text(json.dumps(report(runner, "after", 6000)))
    assert runner.main(["compare", str(before), str(after)]) == 0
    after.write_text(json.dumps(report(runner, "after", 6000, users=20)))
    assert runner.main(["compare", str(before), str(after)]) == 1
    assert runner.main(["compare", str(before), str(tmp_path / "none.json")]) == 2
    capsys.readouterr()
