"""Try the judge on answers whose quality is known, and see each verdict.

    uv run python scripts/check_judge.py --list          # the models your judge key can use
    uv run python scripts/check_judge.py                 # judge-1 with the Groq model of .env
    uv run python scripts/check_judge.py --lmstudio <id> # the same with a local model, no key

Run it yourself: it reads the key from ``.env`` and never prints it. Only synthetic tasks and
fixed answers are sent. Passing shows the judge tells a clearly good answer from a clearly bad
one, not that it judges close cases well (docs/model-evaluation.md, 5.5).
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

import httpx  # noqa: E402
from app import judge  # noqa: E402
from app.providers import Settings, chat_model  # noqa: E402
from app.quick_test import judge_settings  # noqa: E402

MODELS_URL = "https://api.groq.com/openai/v1/models"


async def check(llm, runs: int = 1) -> bool:
    """Print every verdict; True when each run is good enough for the judge to be used."""
    usable = True
    for run in range(1, runs + 1):
        right = 0
        separated = True
        for task in judge.OPEN_TASKS:
            for label, answer, expected in (("good", task.good, True), ("bad", task.bad, False)):
                verdicts = await judge.judge(llm, task, answer)
                ok = verdicts is not None and judge.passed(verdicts) == expected
                right += ok
                separated &= ok
                shown = "no usable verdict" if verdicts is None else verdicts
                print(f"run {run}  {task.id:17} {label:4}  {'ok   ' if ok else 'WRONG'} {shown}")
        total = 2 * len(judge.OPEN_TASKS)
        good_enough = separated or right / total >= judge.MIN_CALIBRATION
        usable &= good_enough
        print(f"run {run}: {right} of {total} right, {'usable' if good_enough else 'NOT usable'}")
    return usable


def list_models(key: str) -> int:
    response = httpx.get(MODELS_URL, headers={"Authorization": f"Bearer {key}"}, timeout=30)
    if response.status_code != 200:
        print(f"Groq answered {response.status_code}: check the key.")
        return 1
    for model in sorted(item["id"] for item in response.json()["data"]):
        print(model)
    return 0


def main(argv: list[str] | None = None, env: Path = ROOT / ".env") -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--list", action="store_true", help="models of the judge key")
    parser.add_argument("--lmstudio", metavar="MODEL", help="judge with a local model")
    parser.add_argument("--runs", type=int, default=2, choices=range(1, 6))
    args = parser.parse_args(argv)
    if args.lmstudio:
        local = Settings(_env_file=None, lmstudio_model=args.lmstudio, timeout_seconds=120)
        llm = chat_model("lmstudio", local, judge.JUDGE_MAX_TOKENS)
        return 0 if asyncio.run(check(llm, args.runs)) else 1
    settings = Settings(_env_file=env)
    key = settings.judge_groq_api_key.get_secret_value()
    if args.list and key:
        return list_models(key)
    configured = judge_settings(settings)
    if configured is None:
        print("No judge configured. Run: uv run python scripts/set_judge_key.py")
        return 2
    print(f"Judge: groq {configured.groq_model} ({judge.JUDGE_VERSION})")
    llm = chat_model("groq", configured, judge.JUDGE_MAX_TOKENS)
    return 0 if asyncio.run(check(llm, args.runs)) else 1


if __name__ == "__main__":
    raise SystemExit(main())
