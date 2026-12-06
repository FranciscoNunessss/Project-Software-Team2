"""Real usage records (contract C1) for the group dashboard (WS3 T2).

Reads the I2 ledger (``llm_calls``, migration 018) joined to its owners (``llm_call_owners``,
migration 019) and turns each call into the C1 shape the dashboard already reads from
``app.team_data.MockSource``. Tokens are the provider-reported counts; a count the provider did
not report is 0 here and the record says ``usage_status`` so nothing is invented. The estimated
cost uses the active catalogue: the alias price when the provider has its own, else the card's;
free and local models cost 0; a model not in the catalogue has no price and costs 0, marked
``priced: False``. USD is converted to EUR at ``EUR_PER_USD``, an estimate shown as such.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

from app.catalogue import Catalogue, active_catalogue
from app.storage import Storage

SOURCE = "stored"
# Same estimate the synthetic source uses, so switching sources does not move the scale.
EUR_PER_USD = 0.92
# Calls that may have used tokens; queued, running and rejected ones never reached a model.
COUNTED = ("succeeded", "failed", "cancelled")


def prices(catalogue: Catalogue, provider: str, model: str) -> tuple[float, float, bool] | None:
    """(USD per million tokens in, out, free) for a provider model, or None if unknown."""
    card = catalogue.card_for(provider, model)
    if card is None:
        return None
    if card.facts.free or card.facts.local:
        return 0.0, 0.0, True
    alias = catalogue.alias(provider, model)
    if alias is not None and alias.price_in_per_mtok is not None:
        return alias.price_in_per_mtok, alias.price_out_per_mtok, False
    if card.facts.price_in_per_mtok is None or card.facts.price_out_per_mtok is None:
        return None
    return card.facts.price_in_per_mtok, card.facts.price_out_per_mtok, False


def to_c1(row: dict, catalogue: Catalogue) -> dict:
    tokens_in, tokens_out = row["input_tokens"] or 0, row["output_tokens"] or 0
    price = prices(catalogue, row["provider"], row["model"])
    cost_usd = (tokens_in * price[0] + tokens_out * price[1]) / 1_000_000 if price else 0.0
    return {
        "call_id": row["id"],
        "created_at": int(row["created_at"].timestamp()),
        "user_id": row["user_id"],
        "surface": row["surface"],
        "feature": row["feature"],
        "provider": row["provider"],
        "model": row["model"],
        "key_owner": None,  # not recorded by I2; the dashboard does not use it
        "tokens_in": tokens_in,
        "tokens_out": tokens_out,
        "latency_ms": row["duration_ms"],
        "queued_ms": row["wait_ms"] or 0,
        "est_cost_eur": round(cost_usd * EUR_PER_USD, 6),
        "price_catalog_date": catalogue.observed_on,
        "status": "ok" if row["status"] == "succeeded" else "error",
        "usage_status": row["usage_status"],
        "priced": price is not None,
    }


class StoredUsage:
    """The dashboard's token and cost source for real organisations."""

    name = SOURCE

    def __init__(self, store: Storage, catalogue=active_catalogue):
        self.store = store
        self.catalogue = catalogue

    def records(self, user_ids: list[str], start: date, end: date) -> tuple[list[dict], list[dict]]:
        """C1 records of these users from ``start`` to ``end`` inclusive; no C2 events here
        (those come from ``app.team_learning.stored_events``)."""
        if not user_ids:
            return [], []
        since = datetime(start.year, start.month, start.day, tzinfo=UTC)
        until = datetime(end.year, end.month, end.day, tzinfo=UTC) + timedelta(days=1)
        with self.store.connect() as db:
            rows = db.execute(
                """SELECT c.id,c.created_at,c.provider,c.model,c.status,c.wait_ms,c.duration_ms,
                          c.input_tokens,c.output_tokens,c.usage_status,
                          o.user_id,o.surface,o.feature
                   FROM llm_call_owners o JOIN llm_calls c ON c.id=o.call_id
                   WHERE o.user_id = ANY(%s) AND c.status = ANY(%s)
                     AND c.created_at >= %s AND c.created_at < %s
                   ORDER BY c.created_at""",
                (list(user_ids), list(COUNTED), since, until),
            ).fetchall()
        catalogue = self.catalogue()
        return [to_c1(dict(row), catalogue) for row in rows], []
