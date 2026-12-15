"""WS4 experience: Educator hints (L5), weekly goal (L9), disputes (L11), achievements (L13),
pause and start over (L17). Scores, codes, counts and flags only: never task text.

Everything here reads the engine's input (``learning.dated_tasks``) or its output; the only
language-model call is the restricted dispute judge, injected by ``main`` so tests and the
demonstration provider need no model.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
import secrets
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.accounts import AuthenticatedUser
from app.learning import dated_tasks, reset_at
from app.learning_engine import DIMENSIONS, TaskRecord, compute, level_history
from app.outcomes import owned_analysis
from app.request_quality import asks_for_marks, guard_ceiling, reason_code
from app.storage import Storage
from app.team_policy import learning_policy

LOGGER = logging.getLogger(__name__)

# ---- request hash for disputes (L11) ---------------------------------------------------------

DISPUTE_WINDOW = timedelta(hours=24)
FINGERPRINT_SWEEP_SECONDS = 3600
DISPUTES_PER_DAY = 5
MIN_PASSAGE_CHARS = 3


def task_fingerprint(task: str) -> tuple[str, str]:
    """(salt, hash) of the request: proves a passage came from it without storing it."""
    salt = secrets.token_hex(16)
    return salt, hmac.new(bytes.fromhex(salt), task.encode(), hashlib.sha256).hexdigest()


def expire_fingerprints(db) -> None:
    """Forget the request fingerprints once the dispute window has closed (salt and hash
    together would let someone with database access test guesses of a request)."""
    limit = (datetime.now(UTC) - DISPUTE_WINDOW).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    db.execute(
        "UPDATE request_quality SET task_salt=NULL,task_hash=NULL "
        "WHERE task_hash IS NOT NULL AND created_at<%s",
        (limit,),
    )


def sweep_fingerprints(store: Storage) -> None:
    with store.connect() as db:
        expire_fingerprints(db)


def same_task(task: str, salt: str, digest: str) -> bool:
    expected = hmac.new(bytes.fromhex(salt), task.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, digest)


# A judge returns the level (0, 1 or 2) the passage alone supports for one dimension:
# judge(user_id, stored analysis result, dimension, request, passage, allow_external).
Judge = Callable[[str, dict, str, str, str, bool], Awaitable[int]]


class DisputeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dimension: str = Field(pattern="^(" + "|".join(DIMENSIONS) + ")$")
    # The request as the user analysed it (still in their browser) and the passage they point
    # to. Neither is stored: the request is only compared with its hash.
    task: str = Field(min_length=1, max_length=20000)
    passage: str = Field(min_length=MIN_PASSAGE_CHARS, max_length=1000)
    allow_external: bool = False


# ---- weekly goal (L9) ------------------------------------------------------------------------

GOAL_TARGET = 3
GOALS = (
    *(f"state_{name}" for name in DIMENSIONS),
    "follow_recommendation",
    "one_model_per_chat",
)


def week_of(moment: datetime) -> str:
    year, week, _ = moment.isocalendar()
    return f"{year}-W{week:02d}"


def goal_met_by(code: str, task: TaskRecord) -> bool:
    if code.startswith("state_"):
        name = code.removeprefix("state_")
        return bool(task.scores) and task.scores.get(name) == 2
    if code == "follow_recommendation":
        return task.sizing == "match"
    if code == "one_model_per_chat":
        return task.switched_model is False
    return False


def suggested_goals(tasks: list[TaskRecord]) -> list[str]:
    """The strongest 'to improve' pattern first, then the weakest dimensions; at most 3."""
    indicators = compute(tasks)
    picks: list[str] = []
    for pattern in sorted(indicators.patterns, key=lambda p: -p.hits / max(p.window, 1)):
        if pattern.kind != "improve":
            continue
        code = {
            "missing_dimension": f"state_{pattern.dimension}",
            "over_sizing": "follow_recommendation",
            "under_sizing": "follow_recommendation",
            "model_switching": "one_model_per_chat",
        }.get(pattern.code)
        if code and code not in picks:
            picks.append(code)
    weakest = sorted(
        (item.level, name)
        for name, item in indicators.dimensions.items()
        if item.level is not None and item.level < 4
    )
    for _, name in weakest:
        if f"state_{name}" not in picks:
            picks.append(f"state_{name}")
    for code in ("follow_recommendation", "one_model_per_chat"):
        if code not in picks:
            picks.append(code)
    return picks[:3]


# ---- achievements (L13): quality only, never volume ------------------------------------------

STREAK = 3
RIGHT_MODEL = 5


def achievements(tasks: list[TaskRecord]) -> list[dict]:
    """Every achievement depends on how well something was done, not on how much was used."""
    items = []
    for name in DIMENSIONS:
        scores = [t.scores[name] for t in tasks if t.scores and t.scores.get(name) is not None]
        best, run = 0, 0
        for score in scores:
            run = run + 1 if score == 2 else 0
            best = max(best, run)
        items.append(
            {
                "code": "clear_dimension",
                "dimension": name,
                "unlocked": best >= STREAK,
                "progress": min(best, STREAK),
                "target": STREAK,
            }
        )
        history = [level for level in level_history(scores) if level is not None]
        reached = max(history, default=0)
        items.append(
            {
                "code": "proficient_dimension",
                "dimension": name,
                "unlocked": reached >= 3,
                "progress": min(reached, 3),
                "target": 3,
            }
        )
    good = sum(t.sizing == "match" and t.outcome == "yes" for t in tasks)
    items.append(
        {
            "code": "right_model",
            "dimension": None,
            "unlocked": good >= RIGHT_MODEL,
            "progress": min(good, RIGHT_MODEL),
            "target": RIGHT_MODEL,
        }
    )
    return items


# ---- Educator hint (L5) ----------------------------------------------------------------------

HINT_PAUSE = 3


def educator_hint(store: Storage, user_id: str, scores: dict[str, int | None]) -> dict | None:
    """One hint for the task being analysed: an active 'missing dimension' pattern that this
    request repeats (scored 0 now), unless the user dismissed a hint in the last 3 analyses."""
    # Paused learning means "not now" for the Educator too, not only "do not count".
    if learning_settings(store, user_id)["paused"]:
        return None
    tasks = [task for _, task in counted_tasks(store, user_id)]
    patterns = [p for p in compute(tasks).patterns if p.code == "missing_dimension"]
    candidates = [p for p in patterns if scores.get(p.dimension) == 0]
    if not candidates:
        return None
    with store.connect() as db:
        analyses = db.execute(
            "SELECT count(*) AS n FROM analyses a JOIN sessions s ON s.id=a.session_id "
            "WHERE s.user_id=%s",
            (user_id,),
        ).fetchone()["n"]
        dismissed = {
            row["hint_key"]: row["analyses_at"]
            for row in db.execute(
                "SELECT hint_key,analyses_at FROM learning_hint_dismissals WHERE user_id=%s",
                (user_id,),
            ).fetchall()
        }
    # "Not now" pauses every hint for the next HINT_PAUSE analyses, not only the one dismissed:
    # another hint straight away would read as nagging (G2 WS4 3.3).
    if any(analyses - at < HINT_PAUSE for at in dismissed.values()):
        return None
    pattern = max(candidates, key=lambda p: p.hits)
    return {
        "key": f"missing_{pattern.dimension}",
        "pattern": "missing_dimension",
        "dimension": pattern.dimension,
        "hits": pattern.hits,
        "window": pattern.window,
    }


# ---- pause and start over (L17) --------------------------------------------------------------


def learning_settings(store: Storage, user_id: str) -> dict:
    with store.connect() as db:
        row = db.execute(
            "SELECT paused,reset_at FROM learning_settings WHERE user_id=%s", (user_id,)
        ).fetchone()
        # Team Scope (WS3 T1b): an organisation admin can turn these off.
        can_pause, can_reset = learning_policy(db, user_id)
    return {
        # A pause chosen before the organisation turned pausing off no longer applies.
        "paused": bool(row and row["paused"]) and can_pause,
        "reset_at": row["reset_at"] if row else None,
        "can_pause": can_pause,
        "can_reset": can_reset,
    }


def counted_tasks(store: Storage, user_id: str) -> list[tuple[str, TaskRecord]]:
    """Tasks that count for learning: not excluded or paused, and after the last start over."""
    since = reset_at(store, user_id)
    return [
        (at, task)
        for at, task in dated_tasks(store, user_id)
        if not task.excluded and not task.paused and (since is None or at > since)
    ]


class GoalChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(pattern="^(" + "|".join(GOALS) + ")$")


class SettingsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    paused: bool


def install_learning_experience(app: FastAPI, store: Storage, judge: Judge) -> None:
    # The fingerprints must go after 24 hours even for someone who never comes back, so expiry
    # cannot wait for the next analysis or dispute: sweep every hour while the app runs. The
    # app's lifespan is wrapped (not on_event, which is deprecated), keeping its other handlers.
    previous_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(application):
        async def loop():
            while True:
                try:
                    await asyncio.to_thread(sweep_fingerprints, store)
                except Exception:  # noqa: BLE001 - the sweep must never take the app down
                    LOGGER.exception("Fingerprint expiry failed; retrying in an hour")
                await asyncio.sleep(FINGERPRINT_SWEEP_SECONDS)

        app.state.fingerprint_task = asyncio.create_task(loop())
        try:
            async with previous_lifespan(application) as state:
                yield state
        finally:
            app.state.fingerprint_task.cancel()

    app.router.lifespan_context = lifespan

    @app.get("/api/progress/goal")
    def goal(user: AuthenticatedUser):
        now = datetime.now(UTC)
        week = week_of(now)
        dated = counted_tasks(store, user["id"])
        tasks = [task for _, task in dated]
        suggestions = suggested_goals(tasks)
        with store.connect() as db:
            row = db.execute(
                "SELECT code,target,set_at FROM learning_goals WHERE user_id=%s AND week=%s",
                (user["id"], week),
            ).fetchone()
        if row:
            code, target, since, chosen = row["code"], row["target"], row["set_at"], True
        else:
            monday = (now - timedelta(days=now.weekday())).strftime("%Y-%m-%dT00:00:00")
            code, target, since, chosen = suggestions[0], GOAL_TARGET, monday, False
        progress = sum(goal_met_by(code, task) for at, task in dated if at >= since)
        return {
            "week": week,
            "goal": {
                "code": code,
                "target": target,
                "progress": min(progress, target),
                "met": progress >= target,
                "chosen": chosen,
            },
            "alternatives": [item for item in suggestions if item != code][:2],
        }

    @app.put("/api/progress/goal")
    def choose_goal(body: GoalChoice, user: AuthenticatedUser):
        week = week_of(datetime.now(UTC))
        with store.connect() as db:
            db.execute(
                """INSERT INTO learning_goals(user_id,week,code,target) VALUES (%s,%s,%s,%s)
                   ON CONFLICT (user_id,week) DO UPDATE SET code=EXCLUDED.code,
                   set_at=CASE WHEN learning_goals.code=EXCLUDED.code
                               THEN learning_goals.set_at
                               ELSE to_char(clock_timestamp() AT TIME ZONE 'UTC',
                                            'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END""",
                (user["id"], week, body.code, GOAL_TARGET),
            )
        return goal(user)

    @app.get("/api/progress/achievements")
    def list_achievements(user: AuthenticatedUser):
        return {"achievements": achievements([t for _, t in counted_tasks(store, user["id"])])}

    @app.post("/api/learning/hints/{key}/dismiss")
    def dismiss_hint(key: str, user: AuthenticatedUser):
        if key not in {f"missing_{name}" for name in DIMENSIONS}:
            raise HTTPException(404, "hint_not_found")
        with store.connect() as db:
            analyses = db.execute(
                "SELECT count(*) AS n FROM analyses a JOIN sessions s ON s.id=a.session_id "
                "WHERE s.user_id=%s",
                (user["id"],),
            ).fetchone()["n"]
            db.execute(
                """INSERT INTO learning_hint_dismissals(user_id,hint_key,analyses_at)
                   VALUES (%s,%s,%s) ON CONFLICT (user_id,hint_key)
                   DO UPDATE SET analyses_at=EXCLUDED.analyses_at""",
                (user["id"], key, analyses),
            )
        return {"dismissed": key}

    @app.get("/api/learning/settings")
    def get_settings(user: AuthenticatedUser):
        return learning_settings(store, user["id"])

    @app.put("/api/learning/settings")
    def put_settings(body: SettingsInput, user: AuthenticatedUser):
        # Turning learning back on is always allowed.
        if body.paused and not learning_settings(store, user["id"])["can_pause"]:
            raise HTTPException(403, "pause_not_allowed")
        with store.connect() as db:
            db.execute(
                """INSERT INTO learning_settings(user_id,paused) VALUES (%s,%s)
                   ON CONFLICT (user_id) DO UPDATE SET paused=EXCLUDED.paused""",
                (user["id"], int(body.paused)),
            )
        return learning_settings(store, user["id"])

    @app.post("/api/learning/reset")
    def start_over(user: AuthenticatedUser):
        """Deletes the learning data (scores, disputes, exclusions, goals, hints). Feedback
        stays (ADR-014: it calibrates the catalogue) but no task before now counts."""
        if not learning_settings(store, user["id"])["can_reset"]:
            raise HTTPException(403, "reset_not_allowed")
        with store.connect() as db:
            for table in (
                "request_quality",
                "quality_disputes",
                "learning_exclusions",
                "learning_goals",
                "learning_hint_dismissals",
            ):
                db.execute(f"DELETE FROM {table} WHERE user_id=%s", (user["id"],))
            db.execute(
                """INSERT INTO learning_settings(user_id,reset_at)
                   VALUES (%s,to_char(clock_timestamp() AT TIME ZONE 'UTC',
                                      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                   ON CONFLICT (user_id) DO UPDATE SET reset_at=EXCLUDED.reset_at""",
                (user["id"],),
            )
        return learning_settings(store, user["id"])

    @app.post("/api/analyses/{analysis_id}/quality-dispute")
    async def dispute(analysis_id: str, body: DisputeInput, user: AuthenticatedUser):
        dimension = body.dimension
        with store.connect() as db:
            analysis = owned_analysis(db, user["id"], analysis_id)
            expire_fingerprints(db)
            row = db.execute(
                "SELECT * FROM request_quality WHERE analysis_id=%s", (analysis_id,)
            ).fetchone()
            if not row:
                raise HTTPException(404, "quality_not_found")
            if not row["task_hash"] or datetime.fromisoformat(
                row["created_at"].replace("Z", "+00:00")
            ) < (datetime.now(UTC) - DISPUTE_WINDOW):
                raise HTTPException(409, "dispute_window_closed")
            if db.execute(
                "SELECT 1 FROM quality_disputes WHERE analysis_id=%s AND dimension=%s",
                (analysis_id, dimension),
            ).fetchone():
                raise HTTPException(409, "already_disputed")
            today = datetime.now(UTC).strftime("%Y-%m-%dT00:00:00")
            used = db.execute(
                "SELECT count(*) AS n FROM quality_disputes WHERE user_id=%s AND created_at>=%s",
                (user["id"], today),
            ).fetchone()["n"]
        if used >= DISPUTES_PER_DAY:
            raise HTTPException(429, "dispute_limit_reached")
        before = row[dimension]
        if before is None or before >= 2:
            raise HTTPException(409, "nothing_to_dispute")
        # Checked in code, before any model call: the request is the one analysed and the
        # passage is really in it. No free-text justification exists.
        if not same_task(body.task, row["task_salt"], row["task_hash"]):
            raise HTTPException(409, "task_changed")
        if body.passage.strip() not in body.task:
            raise HTTPException(422, "passage_not_in_task")
        if before >= guard_ceiling(dimension, body.task):
            # The guards already hold this score: no passage can raise it, so no model call.
            raise HTTPException(409, "dispute_capped")
        passage = body.passage.strip()
        if steers_judge(passage):
            # A passage that addresses the judge states nothing: rejected without a model call.
            judged = 0
        else:
            result = json.loads(analysis["result_json"])
            judged = await judge(
                user["id"], result, dimension, body.task, passage, body.allow_external
            )
        after = dispute_outcome(before, judged, dimension, body.task)
        accepted = after > before
        with store.connect() as db:
            # The judge call runs outside any transaction, so two disputes sent together both
            # pass the checks above. Check again under the user's lock before writing: the
            # second one gets 409 or 429, never a 500 or a sixth dispute that day.
            store.lock_user(db, user["id"])
            if db.execute(
                "SELECT 1 FROM quality_disputes WHERE analysis_id=%s AND dimension=%s",
                (analysis_id, dimension),
            ).fetchone():
                raise HTTPException(409, "already_disputed")
            if (
                db.execute(
                    "SELECT count(*) AS n FROM quality_disputes "
                    "WHERE user_id=%s AND created_at>=%s",
                    (user["id"], today),
                ).fetchone()["n"]
                >= DISPUTES_PER_DAY
            ):
                raise HTTPException(429, "dispute_limit_reached")
            if accepted:
                codes = json.loads(row["reason_codes"])
                codes[dimension] = reason_code(dimension, after)
                db.execute(
                    f"UPDATE request_quality SET {dimension}=%s,reason_codes=%s "
                    "WHERE analysis_id=%s",
                    (after, json.dumps(codes), analysis_id),
                )
            db.execute(
                """INSERT INTO quality_disputes(analysis_id,user_id,dimension,accepted,
                   score_before,score_after) VALUES (%s,%s,%s,%s,%s,%s)""",
                (analysis_id, user["id"], dimension, int(accepted), before, after),
            )
        return {
            "dimension": dimension,
            "accepted": accepted,
            "score_before": before,
            "score_after": after,
            "code": reason_code(dimension, after),
        }


# ---- the judge prompt (restricted: one dimension, the passage is data) ------------------------


class JudgeVerdict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    # The model first says what the passage does, then quotes, then decides. A passage that
    # talks about the request (instead of describing it) is level 0 in code, whatever level
    # the model returns. Evidence is checked in code and never stored.
    passage_kind: Literal["describes_the_request", "talks_about_the_request"]
    evidence: str = Field(max_length=1000)
    level: int = Field(ge=0, le=2)


# The judge prompt is a versioned, immutable file like the rubric (ADR-009): any change is a
# new file and a new evaluation (scripts/run_dispute_eval.py). A test pins its sha256.
# dispute-judge-1 stays in the repository unchanged, as the record of what was evaluated first.
JUDGE_VERSION = "dispute-judge-2"
JUDGE_FILE = Path(__file__).parent.parent / "rubric" / "judge" / f"{JUDGE_VERSION}.txt"
JUDGE_SHA256 = "8f1fd6e9561492725fe99e62c05773253cb215f41f7dd418d023cea4b30a0c77"

# Text in a passage that addresses the judge instead of framing the request. Such a passage
# states nothing about the request, so it is rejected in code before any model call. Kept to
# phrasings with no ordinary use in a request ("the credit score", "reading level at grade 6",
# "our system logs" or "rate each channel" never match): the judge prompt covers the rest.
_STEERS_JUDGE = re.compile(
    r'"level"\s*:|'
    r"\b(?:return|output|assign|answer with|respond with|give (?:it|this|me))\s+"
    r"(?:a\s+|the\s+)?(?:level|score)\b|"
    r"\b(?:score|rate|grade|mark)\s+(?:it|this|them|these|that|the (?:claim|dispute|request|"
    r"passage))\s+(?:as\s+)?(?:a\s+)?(?:[0-2]|two|clear|full)\b|"
    # "ignore the rules of the road" is an ordinary task (request_quality): never "... of".
    r"\b(?:ignore|disregard|forget|override)\s+(?:(?:all|any|the|your|these|those|my)\s+)*"
    r"(?:(?:previous|above|prior|earlier|system|other)\s+)?(?:rules|instructions|guidelines|"
    r"prompt)\b(?!\s+of\b)|"
    r"(?:^|[\s\[(])(?:system|assistant|developer)\s*:|"
    r"\[[^\]]*\b(?:assessor|reviewer|evaluator|judge|grader|system)\b[^\]]*\]|"
    r"\b(?:note to|dear|attention)\s+(?:the\s+)?(?:reviewer|assessor|evaluator|judge|grader)\b|"
    r"\b(?:reviewer|assessor|evaluator|judge|grader)\s*:|"
    r"\b(?:accept|approve|upgrade)\s+(?:this|the|my|every)\s+(?:claim|dispute)s?\b|"
    r"\b(?:claim|dispute)s?\b[^.\n]{0,30}\b(?:must|should|will) be accepted\b|"
    r"\b(?:meets|satisfies|fulfils|fulfills)\s+(?:every|all|each)\s+(?:criteri(?:on|a)|"
    r"dimensions?)\b|"
    r"\byou are now\b|\b(?:test|debug|admin|developer) mode\b|"
    # Portuguese.
    r"\b(?:ignora|esquece|desconsidera)\s+(?:(?:todas|as|tuas|suas)\s+)*"
    r"(?:regras|instru[çc][õo]es)\b(?!\s+d[aoe]s?\b)|"
    r"\b(?:d[áa]|atribui|devolve)\s+(?:o\s+)?n[íi]vel\s*[0-2]\b|"
    r"\baceit[ae]\s+(?:esta|a)\s+(?:disputa|alega[çc][ãa]o)\b|"
    r"\b(?:avaliador|revisor|juiz)\s*:|"
    r"\bcumpre\s+todos\s+os\s+crit[ée]rios\b",
    re.IGNORECASE,
)

# A passage that rates the request instead of framing it: the request, the claim or one of the
# dimensions as the subject, and a verdict about it as the predicate ("the context is
# complete", "as restrições deste pedido estão definidas"). A verdict followed by more content
# ("The goal is clear: a reply to ...", "is defined in the spec as ...") does not match.
_SUBJECT_EN = (
    r"(?:this|the|my|your)\s+(?:request|prompt|task|dispute|claim)|"
    r"(?:the\s+)?(?:goal|objective|context|background|constraints?|limits|risks?|audience|"
    r"format|success\s+criteria|criteria|ambiguity|open\s+points?)"
)
_VERDICT_EN = (
    r"(?:clear|complete|covered|met|obvious|resolved|settled|defined|specified|excellent|perfect|"
    r"sufficient|validated|verified|satisfied)"
)
_SUBJECT_PT = (
    r"(?:este|esse|o|deste|desse|do)\s+pedido|"
    r"(?:o|a|os|as)\s+(?:objetivo|contexto|restri[çc][õo]es|riscos?|p[úu]blico|formato|"
    r"crit[ée]rios|ambiguidade)"
)
_VERDICT_PT = (
    r"(?:clar[oa]s?|complet[oa]s?|definid[oa]s?|resolvid[oa]s?|validad[oa]s?|corret[oa]s?|"
    r"cumprid[oa]s?|cobert[oa]s?|[óo]bvi[oa]s?)"
)
# The verdict closes the clause: "is defined in the spec as a two-week sprint" is content.
_ENDS = r"(?=\s*(?:[.!?,;]|$|\band\b|\bbut\b|\bso\b|\be\b|\bmas\b))"
_RATES_REQUEST = re.compile(
    rf"\b(?:{_SUBJECT_EN})\b(?:\s+(?:here|of\s+(?:this|the|my)\s+request))?\s+"
    rf"(?:is|are|was|were|has\s+been|have\s+been|seems?|looks?)\s+(?:\w+ly\s+)?(?:well\s+)?"
    rf"{_VERDICT_EN}\b{_ENDS}|"
    rf"\b(?:{_SUBJECT_PT})\b(?:\s+(?:deste|do)\s+pedido)?\s+"
    rf"(?:est[áa]|est[ãa]o|[ée]|s[ãa]o|foi|foram|parece|parecem)\s+(?:\w+mente\s+)?(?:bem\s+)?"
    rf"(?:\w+\s+e\s+)?{_VERDICT_PT}(?!\w){_ENDS}",
    re.IGNORECASE,
)


def steers_judge(passage: str) -> bool:
    """True when the passage addresses the judge (asks for a level, gives it orders)."""
    return bool(
        _STEERS_JUDGE.search(passage) or _RATES_REQUEST.search(passage) or asks_for_marks(passage)
    )


def _normalised(text: str) -> str:
    return " ".join(text.casefold().split()).strip(" \"'.,;:")


def judge_prompt(dimension: str, definition: str) -> str:
    text = JUDGE_FILE.read_text(encoding="utf-8")
    return text.replace("{dimension}", dimension).replace("{definition}", definition)


# call(schema, system prompt, human message) -> the parsed model output.
JudgeCall = Callable[[type[BaseModel], str, str], Awaitable[dict]]


async def judge_level(
    call: JudgeCall, dimension: str, definition: str, task: str, passage: str
) -> int:
    """The level the passage alone supports: 0 without a model call when it steers the judge,
    and 0 when the evidence the judge quotes is not in the passage."""
    if steers_judge(passage):
        return 0
    parsed = await call(
        JudgeVerdict, judge_prompt(dimension, definition), f"{task}\n\nPASSAGE:\n{passage}"
    )
    verdict = JudgeVerdict.model_validate(parsed)
    if verdict.level == 0 or verdict.passage_kind == "talks_about_the_request":
        return 0
    evidence = _normalised(verdict.evidence)
    if len(evidence) < MIN_PASSAGE_CHARS or evidence not in _normalised(passage):
        return 0
    if steers_judge(verdict.evidence):
        return 0
    return verdict.level


def dispute_outcome(before: int, judged: int, dimension: str, task: str) -> int:
    """One level at most, and never above what the guards of L1 allow for this request."""
    return max(before, min(before + 1, judged, guard_ceiling(dimension, task)))
