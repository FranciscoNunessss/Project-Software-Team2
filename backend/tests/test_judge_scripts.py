"""The scripts a person runs to set the judge's key and to try the judge."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

import check_judge  # noqa: E402
import set_judge_key  # noqa: E402
from test_judge import Judge  # noqa: E402


def test_the_key_is_saved_without_touching_other_lines_or_being_printed(
    tmp_path, monkeypatch, capsys
):
    env = tmp_path / ".env"
    env.write_text("OTHER=1\nADAPTAI_JUDGE_GROQ_API_KEY=old\n", encoding="utf-8")
    monkeypatch.setattr(set_judge_key.getpass, "getpass", lambda _: " synthetic-value ")
    monkeypatch.setattr("builtins.input", lambda _: "some/model")
    assert set_judge_key.main(env) == 0
    assert env.read_text(encoding="utf-8").splitlines() == [
        "OTHER=1",
        "ADAPTAI_JUDGE_GROQ_API_KEY=synthetic-value",
        "ADAPTAI_JUDGE_MODEL=some/model",
    ]
    assert "synthetic-value" not in capsys.readouterr().out


def test_enter_changes_nothing(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    monkeypatch.setattr(set_judge_key.getpass, "getpass", lambda _: "")
    monkeypatch.setattr("builtins.input", lambda _: "")
    assert set_judge_key.main(env) == 0 and not env.exists()


def test_the_check_says_whether_the_judge_is_usable(tmp_path, monkeypatch, capsys):
    assert asyncio.run(check_judge.check(Judge(), runs=2))
    assert "8 of 8 right, usable" in capsys.readouterr().out
    assert not asyncio.run(check_judge.check(Judge(reply="no idea")))
    assert "NOT usable" in capsys.readouterr().out
    for name in ("ADAPTAI_JUDGE_GROQ_API_KEY", "ADAPTAI_JUDGE_MODEL"):
        monkeypatch.delenv(name, raising=False)
    assert check_judge.main([], env=tmp_path / "missing.env") == 2
