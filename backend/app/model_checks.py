"""Quick model check: a few tasks, judged by the user, for a first impression of a model.

One level-2 task per capability, taken from the measurement tasks. The user reads each answer and
says whether it is good before seeing what the program grader says, so the grader does not lead
the judgement and a disagreement between the two is visible.

It is an indication, not a measurement (one task per capability):

- the levels it can give are 1 (answer judged bad) or 2 (judged good), never 3;
- they are provisional, only for the user who judged, and used only when no other source of
  levels exists for the model (see ``evaluations.Ratings``);
- they appear only when all five capabilities were judged good or bad.

Stored: task ids and verdicts. The model's answers are returned to the screen and not kept.
"""

from __future__ import annotations

import json
import random
import secrets
from types import SimpleNamespace
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from app.accounts import AuthenticatedUser
from app.measurement import CAPABILITIES, build_suite, grade, rejected_generation
from app.measurement_extra import extra_tasks
from app.openrouter import CatalogueUnavailable
from app.providers import chat_model, provider_error_code
from app.storage import Storage

CHECK_LEVEL = 2
MAX_CHECKS_PER_DAY = 10
MAX_TOKENS = 4096
MAX_ANSWER = 4000
EXTERNAL = {"openai", "claude", "groq", "openrouter"}


def tasks_for(seed: int) -> list:
    """One task per capability, the same for the same seed."""
    rng = random.Random(f"check-{seed}")
    pool = build_suite(seed) + extra_tasks(seed)
    return [
        rng.choice([t for t in pool if t.capability == name and t.level == CHECK_LEVEL])
        for name in CAPABILITIES
    ]


def summary(items: list[dict]) -> dict:
    judged = [item for item in items if item["verdict"] in ("good", "bad")]
    both = [item for item in judged if item["automatic"] is not None]
    return {
        "total": len(items),
        "answered": sum(item["automatic"] is not None for item in items),
        "judged": len(judged),
        "good": sum(item["verdict"] == "good" for item in judged),
        "agreed_with_automatic": sum(
            (item["verdict"] == "good") == item["automatic"] for item in both
        ),
        "compared_with_automatic": len(both),
        "complete": len(judged) == len(items),
    }


def levels_from(items: list[dict]) -> dict[str, int] | None:
    """The user's provisional levels, or None while any capability is not judged good or bad."""
    if not all(item["verdict"] in ("good", "bad") for item in items):
        return None
    return {item["capability"]: CHECK_LEVEL if item["verdict"] == "good" else 1 for item in items}


def user_levels(store: Storage, user_id: str) -> dict[tuple[str, str], tuple[dict, str]]:
    """(provider, model) -> (levels, date) of the user's latest complete check of each model."""
    with store.connect() as db:
        rows = db.execute(
            "SELECT provider,model,items_json,created_at FROM model_checks WHERE user_id=%s "
            "ORDER BY sequence_id",
            (user_id,),
        ).fetchall()
    found = {}
    for row in rows:
        levels = levels_from(json.loads(row["items_json"]))
        if levels:
            found[(row["provider"], row["model"])] = (levels, row["created_at"][:10])
    return found


def public(row: dict) -> dict:
    items = json.loads(row["items_json"])
    prompts = {task.id: task.prompt for task in tasks_for(row["seed"])}
    return {
        "id": row["id"],
        "provider": row["provider"],
        "model": row["model"],
        "configuration_id": row["configuration_id"],
        "created_at": row["created_at"],
        "items": [
            {
                "index": index,
                "capability": item["capability"],
                "prompt": prompts.get(item["task_id"], ""),
                "answered": item["automatic"] is not None,
                "verdict": item["verdict"],
                # Shown only after the user judged, so the grader does not lead the judgement.
                "automatic": item["automatic"] if item["verdict"] else None,
            }
            for index, item in enumerate(items)
        ],
        "summary": summary(items),
        "levels": levels_from(items),
    }


class Start(BaseModel):
    model_config = ConfigDict(extra="forbid")
    configuration_id: str = Field(min_length=1, max_length=200)
    # Only for OpenRouter: a model picked from its catalogue with this configuration.
    model: str | None = Field(default=None, max_length=200)
    allow_external: bool = False


class Run(BaseModel):
    model_config = ConfigDict(extra="forbid")
    allow_external: bool = False


class Verdict(BaseModel):
    model_config = ConfigDict(extra="forbid")
    verdict: Literal["good", "bad", "unsure"]


def install_model_checks(
    app: FastAPI, store: Storage, configurations, enabled: dict[str, bool], router
) -> None:
    app.state.check_model_factory = chat_model

    def resolve(user_id: str, configuration_id: str, model: str | None):
        provider, settings, actual, identifier = configurations.resolve(
            user_id,
            SimpleNamespace(provider="auto", configuration_id=configuration_id),
            enabled,
        )
        if identifier.startswith("server:") and not enabled.get(provider):
            raise HTTPException(409, "provider_not_configured")
        if model and model != actual:
            if provider != "openrouter":
                raise HTTPException(422, "model_override_not_supported")
            settings = settings.model_copy(update={"openrouter_model": model})
            actual = model
        if not actual:
            raise HTTPException(409, "provider_not_configured")
        return provider, settings, actual, identifier

    def owned(db, user_id: str, check_id: str, lock: bool = False) -> dict:
        row = db.execute(
            "SELECT * FROM model_checks WHERE id=%s AND user_id=%s"
            + (" FOR UPDATE" if lock else ""),
            (check_id, user_id),
        ).fetchone()
        if not row:
            raise HTTPException(404, "model_check_not_found")
        return dict(row)

    def change(user_id: str, check_id: str, index: int, **fields) -> dict:
        with store.connect() as db:
            row = owned(db, user_id, check_id, lock=True)
            items = json.loads(row["items_json"])
            if not 0 <= index < len(items):
                raise HTTPException(404, "model_check_task_not_found")
            items[index].update(fields)
            row["items_json"] = json.dumps(items)
            db.execute(
                "UPDATE model_checks SET items_json=%s WHERE id=%s", (row["items_json"], check_id)
            )
        return public(row)

    def item_of(user_id: str, check_id: str, index: int) -> tuple[dict, dict]:
        with store.connect() as db:
            row = owned(db, user_id, check_id)
        items = json.loads(row["items_json"])
        if not 0 <= index < len(items):
            raise HTTPException(404, "model_check_task_not_found")
        return row, items[index]

    @app.get("/api/model-checks")
    def list_checks(user: AuthenticatedUser):
        with store.connect() as db:
            rows = db.execute(
                "SELECT * FROM model_checks WHERE user_id=%s ORDER BY sequence_id DESC LIMIT 20",
                (user["id"],),
            ).fetchall()
        return {"checks": [public(dict(row)) for row in rows]}

    @app.post("/api/model-checks", status_code=201)
    async def start(body: Start, user: AuthenticatedUser):
        provider, _, model, identifier = resolve(user["id"], body.configuration_id, body.model)
        if provider in EXTERNAL and not body.allow_external:
            raise HTTPException(403, "external_processing_requires_consent")
        if provider == "openrouter":
            try:
                await router.check(model)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
            except CatalogueUnavailable as exc:
                raise HTTPException(502, exc.code) from None
        seed = secrets.randbelow(1_000_000)
        items = [
            {"capability": t.capability, "task_id": t.id, "automatic": None, "verdict": None}
            for t in tasks_for(seed)
        ]
        check_id = str(uuid4())
        with store.connect() as db:
            recent = db.execute(
                "SELECT count(*) FROM model_checks WHERE user_id=%s AND created_at > "
                "to_char((clock_timestamp() - interval '1 day') AT TIME ZONE 'UTC',"
                '\'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"\')',
                (user["id"],),
            ).fetchone()[0]
            if recent >= MAX_CHECKS_PER_DAY:
                raise HTTPException(429, "model_check_daily_limit")
            db.execute(
                "INSERT INTO model_checks(id,user_id,provider,model,configuration_id,seed,"
                "items_json) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                (check_id, user["id"], provider, model, identifier, seed, json.dumps(items)),
            )
            return public(owned(db, user["id"], check_id))

    @app.post("/api/model-checks/{check_id}/tasks/{index}/run")
    async def run(check_id: str, index: int, body: Run, user: AuthenticatedUser):
        row, item = item_of(user["id"], check_id, index)
        if item["automatic"] is not None:
            # One answer per task: asking again until it is good would tell nothing.
            raise HTTPException(409, "model_check_task_already_answered")
        provider, settings, model, _ = resolve(
            user["id"],
            row["configuration_id"],
            row["model"] if row["provider"] == "openrouter" else None,
        )
        if (provider, model) != (row["provider"], row["model"]):
            raise HTTPException(409, "model_configuration_changed")
        if provider in EXTERNAL and not body.allow_external:
            raise HTTPException(403, "external_processing_requires_consent")
        task = next(t for t in tasks_for(row["seed"]) if t.id == item["task_id"])
        try:
            llm = app.state.check_model_factory(provider, settings, MAX_TOKENS)
            reply = await llm.ainvoke([("human", task.prompt)])
        except Exception as exc:  # noqa: BLE001 - provider errors vary; only the code is shown
            reply = rejected_generation(exc)
            if not reply:
                raise HTTPException(502, provider_error_code(exc)) from None
        content = getattr(reply, "content", reply)
        if isinstance(content, list):
            content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
        answer = str(content).strip()
        if not answer:
            raise HTTPException(502, "provider_output_truncated")
        check = change(user["id"], check_id, index, automatic=bool(grade(task, answer)))
        return {"answer": answer[:MAX_ANSWER], "check": check}

    @app.post("/api/model-checks/{check_id}/tasks/{index}/verdict")
    def judge(check_id: str, index: int, body: Verdict, user: AuthenticatedUser):
        _, item = item_of(user["id"], check_id, index)
        if item["automatic"] is None:
            raise HTTPException(409, "model_check_task_not_answered")
        if item["verdict"] is not None:
            # The program's verdict is visible now: a changed answer would follow it.
            raise HTTPException(409, "model_check_task_already_judged")
        return change(user["id"], check_id, index, verdict=body.verdict)

    @app.delete("/api/model-checks/{check_id}", status_code=204)
    def delete(check_id: str, user: AuthenticatedUser):
        with store.connect() as db:
            owned(db, user["id"], check_id)
            db.execute("DELETE FROM model_checks WHERE id=%s", (check_id,))
        return Response(status_code=204)
