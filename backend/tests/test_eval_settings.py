"""Evaluation isolation: synthetic credentials only, no outbound calls."""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from app.eval_settings import evaluation_settings
from app.quality_eval import NoDevKey

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("value", [None, "", "  "])
def test_missing_eval_never_uses_production(monkeypatch, value):
    monkeypatch.setenv("ADAPTAI_GROQ_API_KEY", "synthetic-production")
    monkeypatch.delenv("EVAL_GROQ_API_KEY", raising=False)
    if value is not None:
        monkeypatch.setenv("EVAL_GROQ_API_KEY", value)
    with pytest.raises(NoDevKey, match="EVAL_GROQ_API_KEY") as error:
        evaluation_settings("groq")
    assert "synthetic-production" not in str(error.value)


def test_eval_wins_and_dotenv_is_not_loaded(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    # This file is a synthetic fixture, not a developer's .env.
    (tmp_path / ".env").write_text("ADAPTAI_GROQ_MODEL=from-fixture\n")
    monkeypatch.delenv("ADAPTAI_GROQ_MODEL", raising=False)
    monkeypatch.setenv("ADAPTAI_GROQ_API_KEY", "synthetic-production")
    monkeypatch.setenv("EVAL_GROQ_API_KEY", " synthetic-evaluation ")
    settings = evaluation_settings("groq", timeout_seconds=19)
    assert settings.groq_api_key.get_secret_value() == "synthetic-evaluation"
    assert settings.groq_model != "from-fixture"
    assert settings.timeout_seconds == 19
    assert settings.evaluations_worker is False
    assert "synthetic-evaluation" not in repr(settings)


def test_local_provider_needs_no_eval_key(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("EVAL_GROQ_API_KEY", raising=False)
    assert evaluation_settings("ollama", ollama_model="synthetic-local").ollama_model == (
        "synthetic-local"
    )


@pytest.mark.parametrize(
    "arguments",
    [
        ["measure_models.py"],
        ["run_calibration.py", "run", "--provider", "groq", "--model", "synthetic"],
        ["run_educator_eval.py", "--provider", "groq", "--model", "synthetic"],
        ["check_coaching.py", "--live"],
        pytest.param(["check_prompt_coach.py"], marks=pytest.mark.prompt_coach),
        ["check_llm.py"],
        pytest.param(["check_chat.py"], marks=pytest.mark.chat),
        ["run_quality_eval.py", "run", "--provider", "groq", "--model", "synthetic"],
        ["run_dispute_eval.py", "--provider", "groq", "--model", "synthetic"],
    ],
)
def test_cli_refuses_before_network_or_reports(arguments, tmp_path):
    # Allowlist the child environment: never forward real credentials to a smoke test.
    environ = {name: os.environ[name] for name in ("SystemRoot", "PATH") if name in os.environ}
    environ["ADAPTAI_GROQ_API_KEY"] = "synthetic-production"
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / arguments[0]), *arguments[1:]],
        cwd=tmp_path,
        env=environ,
        capture_output=True,
        text=True,
        timeout=40,
    )
    assert result.returncode == 3, result.stderr
    assert "EVAL_GROQ_API_KEY" in result.stderr
    assert "synthetic-production" not in result.stdout + result.stderr
    assert "Traceback" not in result.stderr
    assert not list(tmp_path.iterdir())


def test_workflow_uses_eval_secret():
    workflow = (ROOT / ".github/workflows/measure-models.yml").read_text()
    assert "EVAL_GROQ_API_KEY: ${{ secrets.EVAL_GROQ_API_KEY }}" in workflow
    assert "secrets.GROQ_API_KEY" not in workflow


@pytest.mark.chat
def test_remote_groq_refused_before_http(monkeypatch, capsys):
    import importlib.util

    spec = importlib.util.spec_from_file_location("i3_chat_check", ROOT / "scripts/check_chat.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(sys, "argv", ["check_chat.py", "--url", "http://127.0.0.1:1"])

    def forbidden(*args, **kwargs):
        pytest.fail("Remote HTTP client must not be constructed")

    monkeypatch.setattr(module.httpx, "Client", forbidden)
    assert module.main() == 3
    assert "cannot guarantee EVAL_GROQ_API_KEY isolation" in capsys.readouterr().out
