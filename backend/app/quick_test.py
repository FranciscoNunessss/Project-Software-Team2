"""The quick automatic test: first levels for a free model while its full evaluation runs.

Nothing is asked of the user. One closed task per capability (program graded) and four open ones
(judged by ``app.judge``): nine calls. A capability gets level 2 when everything asked about it
passed and 1 otherwise, never 3. The levels are provisional, below every public source, and the
full measurement replaces them.

It runs only when a judge is configured, only in a run that starts without asking anyone (free,
local or one of the server's models: a user's paid model has no calls before its consent, and its
estimate does not include these), and only when the model has no levels yet.
"""

from __future__ import annotations

import asyncio

from app import judge as judging
from app.measurement import CAPABILITIES, grade, rejected_generation
from app.model_checks import tasks_for

QUICK_VERSION = "quick-1"
SEED = 1
# Waits before asking again: free tiers limit calls per minute.
RETRY_WAITS = (10.0, 30.0)
# One calibration per judge model and process.
_CALIBRATED: dict[str, dict] = {}


def judge_settings(settings):
    """The settings that reach the judge, or None when none is configured."""
    key = settings.judge_groq_api_key
    if not key.get_secret_value() or not settings.judge_model:
        return None
    return settings.model_copy(update={"groq_api_key": key, "groq_model": settings.judge_model})


def _text(reply) -> str:
    content = getattr(reply, "content", reply)
    if isinstance(content, list):
        content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
    return str(content).strip()


async def quick_test(
    llm, judge_llm, judge_note: str | None = None, wait_turn=None, sleep=asyncio.sleep
) -> dict | None:
    """``{version, levels, judge}``, or None when an answer or a verdict could not be had.

    A missing verdict never counts as passed: the levels would come out too high.

    ``judge_llm`` None (or one that fails its calibration) leaves the closed tasks only, and the
    result says why.
    """

    async def ask(prompt: str) -> str | None:
        for wait in (*RETRY_WAITS, None):
            if wait_turn is not None:
                await wait_turn()
            try:
                return _text(await llm.ainvoke([("human", prompt)])) or None
            except Exception as exc:  # noqa: BLE001 - the full evaluation reports provider errors
                if written := rejected_generation(exc):
                    return written
                if wait is not None:
                    await sleep(wait)
        return None

    passes: dict[str, list[bool]] = {name: [] for name in CAPABILITIES}
    for task in tasks_for(SEED):
        answer = await ask(task.prompt)
        if answer is None:
            return None
        passes[task.capability].append(bool(grade(task, answer)))
    judged = 0
    if judge_llm is not None:
        for task in judging.OPEN_TASKS:
            answer = await ask(task.prompt)
            if answer is None:
                return None
            for wait in (*RETRY_WAITS, None):
                verdicts = await judging.judge(judge_llm, task, answer)
                if verdicts is not None or wait is None:
                    break
                await sleep(wait)
            if verdicts is None:
                return None
            judged += 1
            passes[task.capability].append(judging.passed(verdicts))
    return {
        "version": QUICK_VERSION,
        "levels": {name: 2 if all(passes[name]) else 1 for name in CAPABILITIES},
        "judge": {"open_answers_judged": judged, "note": judge_note},
    }


async def calibrated_judge(model_factory, settings) -> tuple[object | None, str | None]:
    """(judge, None) when it passes its calibration, else (None, why)."""
    llm = model_factory("groq", settings, judging.JUDGE_MAX_TOKENS)
    name = settings.groq_model
    if name not in _CALIBRATED:
        result = await judging.calibrate(llm)
        if not result["usable"] and result["right"] == 0:
            # Nothing at all: probably the key or the network. Try again next time.
            return None, "the judge did not answer"
        _CALIBRATED[name] = result
    result = _CALIBRATED[name]
    if not result["usable"]:
        return None, f"the judge failed its check ({result['right']} of {result['total']})"
    return llm, None
