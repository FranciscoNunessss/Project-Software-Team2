"""L7 / FR-30: what the user's own model calls cost, against the same tokens on the top model.

The method is ``docs/ws5/m4-savings-method.md``, steps 3, 4 and 6, per user and without the
review penalty (step 5), and the screens say so. Provider-reported token counts of the I2 ledger,
catalogue card prices of one date, the frozen reference model, no model call. A free quota is
priced at the catalogue price; a local model costs 0. A call without token counts or without a
price makes the result incomplete, and an incomplete result has no ratio.

Off unless ``ADAPTAI_MY_SAVINGS=true``: the Privacy Policy gives the owner link of a call one
purpose (group totals), so showing it to its own user waits for that wording (see
``docs/metrics.md``).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Query

from app.accounts import AuthenticatedUser
from app.catalogue import Catalogue, active_catalogue
from app.learning import reset_at
from app.savings import cost, prices_from, ratio, reference_mismatch
from app.storage import Storage

REFERENCE_FILE = Path(__file__).resolve().parents[1] / "eval" / "quality" / "reference.json"
# The population of the method (M4, step 2): the calls that serve a task.
FEATURES = ("analysis", "chat")
LOCAL_PROVIDERS = ("ollama", "lmstudio")
MIN_CALLS = 5


def load_reference(path: Path = REFERENCE_FILE) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def summarise(rows: list[dict], catalogue: Catalogue, reference: dict | None) -> dict:
    """Pure: ``rows`` hold provider, model, input_tokens, output_tokens and usage_status."""
    prices = prices_from(catalogue)
    if reference is None or reference_mismatch(reference, prices):
        # A reference that disagrees with the catalogue would move the ratio silently.
        return {"status": "unavailable"}
    top_price = {"in": reference["price_in_per_mtok"], "out": reference["price_out_per_mtok"]}
    used = top = 0.0
    unpriced = 0
    for row in rows:
        tokens_in, tokens_out = row["input_tokens"], row["output_tokens"]
        if row["usage_status"] != "reported" or tokens_in is None or tokens_out is None:
            unpriced += 1
            continue
        card = catalogue.card_for(row["provider"], row["model"])
        if row["provider"] in LOCAL_PROVIDERS:
            price = {"local": True}
        else:
            price = prices.get(card.id) if card else None
        own = cost(tokens_in, tokens_out, price) if price else None
        if own is None:
            unpriced += 1
            continue
        used += own
        top += cost(tokens_in, tokens_out, top_price)
    result = {
        "status": "measured",
        "calls": len(rows),
        "unpriced": unpriced,
        "min_calls": MIN_CALLS,
        "reference_model": reference["model"],
        "prices_observed_on": reference["observed_on"],
        "currency": "USD",
        "ratio_percent": None,
        "cost_usd": None,
        "top_cost_usd": None,
    }
    if len(rows) < MIN_CALLS:
        result["status"] = "not_enough"
    elif unpriced:
        result["status"] = "incomplete"
    else:
        result |= {
            "ratio_percent": ratio(used, top),
            "cost_usd": round(used, 6),
            "top_cost_usd": round(top, 6),
        }
    return result


def user_savings(
    store: Storage, user_id: str, surface: str | None = None, days: int | None = None
) -> dict:
    since = reset_at(store, user_id)  # the user started over (L17)
    with store.connect() as db:
        rows = db.execute(
            """SELECT c.provider,c.model,c.input_tokens,c.output_tokens,c.usage_status
               FROM llm_call_owners o JOIN llm_calls c ON c.id=o.call_id
               WHERE o.user_id=%s AND c.status='succeeded' AND o.feature = ANY(%s)
                 AND (%s::text IS NULL OR o.surface=%s)
                 AND (%s::int IS NULL
                      OR c.created_at >= clock_timestamp() - make_interval(days => %s))
                 AND (%s::timestamptz IS NULL OR c.created_at > %s::timestamptz)""",
            (user_id, list(FEATURES), surface, surface, days, days, since, since),
        ).fetchall()
    return summarise([dict(row) for row in rows], active_catalogue(), load_reference())


def install_my_savings(app: FastAPI, store: Storage, enabled: bool) -> None:
    @app.get("/api/progress/savings")
    def savings(
        user: AuthenticatedUser,
        surface: Literal["web", "ide"] | None = Query(default=None),
        days: int | None = Query(default=None, ge=1, le=365),
    ):
        if not enabled:
            return {"status": "off"}
        return user_savings(store, user["id"], surface, days)
