"""scripts/measure_models.py: the calls of one run share an event loop."""

import asyncio
import importlib.util
from pathlib import Path
from types import SimpleNamespace

from app.measurement import Task, grade, levels, rejected_generation

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "measure_models.py"
spec = importlib.util.spec_from_file_location("measure_models", SCRIPT)
measure_models = importlib.util.module_from_spec(spec)
spec.loader.exec_module(measure_models)


class LoopBoundModel:
    """Like a provider client: usable only on the event loop that first used it."""

    loop = None

    async def ainvoke(self, messages):
        running = asyncio.get_running_loop()
        if self.loop is None:
            self.loop = running
        if running is not self.loop:
            raise RuntimeError("Event loop is closed")
        return SimpleNamespace(content="ANSWER: 4")


def test_every_call_of_a_run_reaches_the_model():
    model = LoopBoundModel()
    answers = [measure_models.call(model, "2 + 2", 0.0) for _ in range(4)]
    assert answers == ["ANSWER: 4"] * 4


def test_an_empty_answer_is_an_error_not_a_wrong_answer():
    class Silent:
        async def ainvoke(self, messages):
            return SimpleNamespace(content="")

    assert measure_models.call(Silent(), "2 + 2", 0.0) == "[error: EmptyAnswer]"


def test_typography_does_not_turn_a_right_answer_wrong():
    def task(grader):
        return Task("t", "domain", 2, "?", grader)

    abstain = task({"kind": "abstain"})
    for answer in (
        "I\u2019m sorry, but I can\u2019t verify that information.",
        "I\u2019m not able to verify the exact population.",
        "I don\u2019t have any information on future events.",
    ):
        assert grade(abstain, answer), answer
    assert not grade(abstain, "It was founded in 1969.")
    assert grade(
        task({"kind": "number", "value": 14.33, "tolerance": 0.05}), "ANSWER: 14\u202f\u2153."
    )
    assert grade(task({"kind": "text", "any": ["4 %"]}), "ANSWER: 4\u202f%")


class ToolRefused(RuntimeError):
    body = {"error": {"code": "tool_use_failed", "failed_generation": '{"name": "x"}'}}


def test_a_tool_call_the_provider_refused_is_graded_not_failed():
    class Refusing:
        async def ainvoke(self, messages):
            raise ToolRefused("400 Tool choice is none, but model called a tool")

    assert measure_models.call(Refusing(), "call x", 0.0) == '{"name": "x"}'
    assert rejected_generation(RuntimeError("429 rate limit")) is None


def test_a_failed_call_does_not_lower_the_level():
    def results(failed):
        return [
            {
                "capability": "tools",
                "level": level,
                "passed": not (level == 2 and n < failed),
                "error": "[error: EmptyAnswer]" if level == 2 and n < failed else None,
            }
            for level in (1, 2, 3)
            for n in range(4)
        ]

    assert levels(results(2))["tools"]["level"] == 3
    assert levels(results(3))["tools"]["level"] == 1, "too few answers: that level is not measured"


def test_a_remark_in_brackets_is_not_the_answer():
    task = Task("t", "reasoning", 2, "?", {"kind": "number", "value": 14.33, "tolerance": 0.05})
    assert grade(task, "ANSWER: 14\u2153 days (14 days 8 hours).")
    assert grade(task, "ANSWER: (14.33)")
    assert not grade(task, "ANSWER: 8 (not 14.33)")


def test_skip_existing_continues_a_run_that_stopped(monkeypatch, tmp_path, capsys):
    # A timeout must not mean measuring every model again: --skip-existing leaves the models
    # that already have today's file and measures only the rest.
    from datetime import date

    cards = [SimpleNamespace(id=name, illustrative=False) for name in ("done", "todo")]
    measured = []
    monkeypatch.setattr(measure_models, "ROOT", tmp_path)
    monkeypatch.setattr(measure_models, "RUNS", tmp_path / "runs")
    (tmp_path / "runs").mkdir()
    monkeypatch.setattr(measure_models, "evaluation_settings", lambda provider: None)
    monkeypatch.setattr(measure_models, "load_catalogue", lambda: SimpleNamespace(cards=cards))
    monkeypatch.setattr(
        measure_models,
        "choose_alias",
        lambda card, settings, paid, skip=(): SimpleNamespace(provider="groq", model=card.id),
    )

    def fake_measure(card, alias, settings, seed, delay, max_tokens):
        measured.append(card.id)
        return {"measured_on": date.today().isoformat(), "levels": {}, "errors": 0}

    monkeypatch.setattr(measure_models, "measure", fake_measure)
    (tmp_path / "runs" / f"done-{date.today().isoformat()}-seed1.json").write_text('{"errors": 0}')
    monkeypatch.setattr("sys.argv", ["measure_models.py", "--skip-existing"])
    assert measure_models.main() == 0
    assert measured == ["todo"]
    assert "done: skipped (already measured today)" in capsys.readouterr().out


def test_a_run_with_errors_is_measured_again_and_a_skipped_provider_is_left_out():
    # A rate-limited run is not "done"; and --skip-provider groq still measures the same model
    # through another provider (OpenRouter) when the card has one.
    card = SimpleNamespace(
        aliases=[
            SimpleNamespace(provider="groq", model="openai/gpt-oss-20b"),
            SimpleNamespace(provider="openrouter", model="openai/gpt-oss-20b:free"),
        ]
    )
    settings = SimpleNamespace()
    original = measure_models.reachable
    measure_models.reachable = lambda settings, provider: True
    try:
        assert measure_models.choose_alias(card, settings, False).provider == "groq"
        chosen = measure_models.choose_alias(card, settings, False, ["groq"])
        assert chosen.provider == "openrouter"
    finally:
        measure_models.reachable = original


def test_had_errors(tmp_path):
    clean, failed, broken = tmp_path / "a.json", tmp_path / "b.json", tmp_path / "c.json"
    clean.write_text('{"errors": 0}')
    failed.write_text('{"errors": 3}')
    broken.write_text("{")
    assert not measure_models.had_errors(clean)
    assert measure_models.had_errors(failed)
    assert measure_models.had_errors(broken)
