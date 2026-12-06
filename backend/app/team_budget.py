"""Group budget alerts (WS3 T6, Plus; ADR-016).

A manager of a group, or an admin of its organisation, sets a monthly budget in estimated cost
(EUR, the dashboard's currency) and/or tokens, with a warning threshold (80% by default). The page
shows the calendar month's spend against it, and the Team page tells the group's managers when the
threshold or the budget is crossed. No email: AdaptAI has no notification channel, so the alert is
computed on each request and shown in the app.

Spend comes from the same usage sources as the dashboard (``app.state.team_usage_sources``, set by
``app.team_dashboard``), chosen per organisation: synthetic records for a demo organisation, the
stored C1 records (``app.team_usage.StoredUsage``) for the others, so a real group never gets a
state or an alert from synthetic numbers. Read through ``records(user_ids, start, end)`` only.
Same rules as the dashboard: a member's records count
only from the first full week after they joined (ADR-016 rule 7), removed members are in no new
figure, and nothing is shown, not even the alert state, unless at least ``k`` members used
AdaptAI this month. Budgets are group aggregates only: numbers, never task text.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from fastapi import APIRouter, FastAPI, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.accounts import AuthenticatedUser, SessionUser
from app.storage import Storage
from app.team_dashboard import MIN_GROUP_SIZE, monday
from app.team_data import MockSource
from app.team_usage import StoredUsage
from app.teams import ADMIN, MANAGER, managed_groups, members_of, require_group

DEFAULT_WARN_PERCENT = 80
STATES = ("ok", "warning", "over")


class BudgetBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # The column is NUMERIC(12, 2): round to cents first, so a value that would be stored as 0.00
    # (and break the CHECK > 0) is refused with a 422 instead of failing in the database.
    cost_limit_eur: float | None = Field(default=None, ge=0.01, le=10_000_000)
    token_limit: int | None = Field(default=None, gt=0, le=10**15)
    warn_percent: int = Field(default=DEFAULT_WARN_PERCENT, ge=1, le=100)

    @field_validator("cost_limit_eur", mode="before")
    @classmethod
    def to_cents(cls, value):
        if isinstance(value, int | float) and not isinstance(value, bool):
            return round(value, 2)
        return value

    @model_validator(mode="after")
    def one_limit(self):
        if self.cost_limit_eur is None and self.token_limit is None:
            raise ValueError("Set a cost limit, a token limit or both")
        return self


def month_start(today: date) -> date:
    return today.replace(day=1)


def _epoch(day: date) -> int:
    return int(datetime(day.year, day.month, day.day, tzinfo=UTC).timestamp())


def month_spend(members: list[dict], usage: list[dict], today: date, k: int) -> dict | None:
    """This month's cost and tokens of ``members``; None when fewer than ``k`` contributed."""
    first = month_start(today)
    start, end = _epoch(first), _epoch(today + timedelta(days=1))
    joined = {m["user_id"]: m["joined_at"] for m in members}
    counted = []
    for record in usage:
        at = record["created_at"]
        if not start <= at < end or record["user_id"] not in joined:
            continue
        week = monday(datetime.fromtimestamp(at, UTC).date())
        if joined[record["user_id"]] < _epoch(week):
            counted.append(record)
    if len({record["user_id"] for record in counted}) < k:
        return None
    return {
        "cost_eur": round(sum(r["est_cost_eur"] for r in counted), 4),
        "tokens": sum(r["tokens_in"] + r["tokens_out"] for r in counted),
    }


def _state(used: float, limit: float, warn_percent: int) -> str:
    if used > limit:
        return "over"
    return "warning" if used * 100 >= limit * warn_percent else "ok"


def budget_status(budget: dict | None, spend: dict | None) -> dict:
    """Spend against each limit set, and the overall state.

    ``state``: ``none`` (no budget), ``unknown`` (not enough members), else the worst of the
    limits: ``ok``, ``warning`` (at or past the threshold) or ``over`` (past the budget).
    """
    if budget is None:
        return {"state": "none", "cost": None, "tokens": None}
    if spend is None:
        return {"state": "unknown", "cost": None, "tokens": None}
    result: dict = {"cost": None, "tokens": None}
    states = []
    for key, used, limit in (
        ("cost", spend["cost_eur"], budget["cost_limit_eur"]),
        ("tokens", spend["tokens"], budget["token_limit"]),
    ):
        if limit is None:
            continue
        state = _state(used, limit, budget["warn_percent"])
        states.append(state)
        result[key] = {
            "used": used,
            "limit": limit,
            "percent": round(100 * used / limit, 1),
            "state": state,
        }
    result["state"] = max(states, key=STATES.index)
    return result


def _budget_row(db, group_id: str) -> dict | None:
    row = db.execute(
        "SELECT cost_limit_eur,token_limit,warn_percent FROM group_budgets WHERE group_id=%s",
        (group_id,),
    ).fetchone()
    if row is None:
        return None
    cost = row["cost_limit_eur"]
    return {
        "cost_limit_eur": float(cost) if isinstance(cost, Decimal) else cost,
        "token_limit": row["token_limit"],
        "warn_percent": row["warn_percent"],
    }


def install_team_budget(app: FastAPI, store: Storage, source=None, clock=None) -> None:
    """Install after ``install_team_dashboard`` so the same usage sources are used. Tests can set
    one source for every organisation (``source`` or ``app.state.team_usage_source``) and swap
    ``app.state.team_budget_clock``."""
    router = APIRouter(prefix="/api")

    def usage_source(demo: bool):
        override = source or getattr(app.state, "team_usage_source", None)
        if override is not None:
            return override
        sources = getattr(app.state, "team_usage_sources", None) or {}
        if demo:
            return sources.get("demo") or MockSource()
        return sources.get("real") or StoredUsage(store)

    def is_demo(db, organisation_id: str) -> bool:
        row = db.execute(
            "SELECT demo FROM organisations WHERE id=%s", (organisation_id,)
        ).fetchone()
        return bool(row and row["demo"])

    def today() -> date:
        now = clock or getattr(app.state, "team_budget_clock", None)
        return now() if now else datetime.now(UTC).date()

    def body(budget: dict | None, members: list[dict], demo: bool) -> dict:
        day = today()
        spend = None
        src = usage_source(demo)
        if budget is not None and len(members) >= MIN_GROUP_SIZE:
            usage, _ = src.records([m["user_id"] for m in members], month_start(day), day)
            spend = month_spend(members, usage, day, MIN_GROUP_SIZE)
        return {
            "month": month_start(day).strftime("%Y-%m"),
            "min_group_size": MIN_GROUP_SIZE,
            "usage_source": src.name,
            "budget": budget,
            "enough_members": spend is not None,
            "spent": spend,
            **budget_status(budget, spend),
        }

    def load(group_id: str, user: dict) -> tuple[dict | None, list[dict], bool]:
        with store.connect() as db:
            group = require_group(db, user["id"], group_id, {ADMIN, MANAGER})
            members = [dict(row) for row in members_of(db, group_id)]
            return _budget_row(db, group_id), members, is_demo(db, group["organisation_id"])

    @router.get("/groups/{group_id}/budget")
    def read_budget(group_id: str, response: Response, user: AuthenticatedUser):
        response.headers["Cache-Control"] = "no-store"
        return body(*load(group_id, user))

    @router.put("/groups/{group_id}/budget")
    def set_budget(group_id: str, choice: BudgetBody, user: SessionUser):
        with store.connect() as db:
            require_group(db, user["id"], group_id, {ADMIN, MANAGER})
            db.execute(
                "INSERT INTO group_budgets(group_id,cost_limit_eur,token_limit,warn_percent) "
                "VALUES (%s,%s,%s,%s) ON CONFLICT (group_id) DO UPDATE SET "
                "cost_limit_eur=EXCLUDED.cost_limit_eur, token_limit=EXCLUDED.token_limit, "
                "warn_percent=EXCLUDED.warn_percent",
                (group_id, choice.cost_limit_eur, choice.token_limit, choice.warn_percent),
            )
        return body(*load(group_id, user))

    @router.delete("/groups/{group_id}/budget")
    def clear_budget(group_id: str, user: SessionUser):
        with store.connect() as db:
            require_group(db, user["id"], group_id, {ADMIN, MANAGER})
            db.execute("DELETE FROM group_budgets WHERE group_id=%s", (group_id,))
        return body(*load(group_id, user))

    @router.get("/teams/budget-alerts")
    def budget_alerts(response: Response, user: AuthenticatedUser):
        """Groups the caller runs whose budget is at the threshold or past it this month."""
        response.headers["Cache-Control"] = "no-store"
        with store.connect() as db:
            groups = [
                (dict(group), _budget_row(db, group["id"]))
                for group in managed_groups(db, user["id"])
            ]
            loaded = [
                (
                    group,
                    budget,
                    [dict(row) for row in members_of(db, group["id"])],
                    is_demo(db, group["organisation_id"]),
                )
                for group, budget in groups
                if budget is not None
            ]
        alerts = []
        for group, budget, members, demo in loaded:
            status = body(budget, members, demo)
            if status["state"] in ("warning", "over"):
                alerts.append(
                    {
                        "id": group["id"],
                        "name": group["name"],
                        "state": status["state"],
                        "month": status["month"],
                        "cost": status["cost"],
                        "tokens": status["tokens"],
                    }
                )
        return {"alerts": alerts}

    app.include_router(router)
