"""CSV export of the group dashboard (WS3 T5, ADR-016).

The file holds exactly what the dashboard body holds: one row per week, then one ``total`` row.
A week under the minimum size keeps its row with ``enough_members`` false and empty figures, and
there is no total when no week is shown, as on the page. Aggregates only: no member, no task, no
text. The only free text a manager or admin chose (the group name) goes in the file name, made safe.
"""

from __future__ import annotations

import csv
import io
import re
import unicodedata
from datetime import date, timedelta
from urllib.parse import quote

from fastapi import Response

FIGURES = (
    "calls",
    "tokens_in",
    "tokens_out",
    "est_cost_eur",
    "tasks",
    "acceptance_rate",
    "over_sized_rate",
    "under_sized_rate",
    "feedback",
    "resolved_rate",
    "partly_rate",
    "clear_rate",
    "web_tasks",
    "ide_tasks",
)
COLUMNS = (
    "week_start",
    "week_end",
    "row",
    "enough_members",
    *FIGURES,
    "source",
    "usage_source",
    "price_catalog_date",
)


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def date_range(body: dict) -> tuple[str, str]:
    """First Monday and last Sunday of the weeks in the body."""
    weeks = [date.fromisoformat(week["week"]) for week in body["weeks"]]
    return weeks[0].isoformat(), (weeks[-1] + timedelta(days=6)).isoformat()


def rows(body: dict) -> list[dict]:
    common = {
        "source": body["source"],
        "usage_source": body.get("usage_source"),
        "price_catalog_date": body.get("price_catalog_date"),
    }
    result = []
    for week in body["weeks"]:
        start = date.fromisoformat(week["week"])
        result.append(
            {
                "week_start": start.isoformat(),
                "week_end": (start + timedelta(days=6)).isoformat(),
                "row": "open week" if week["open"] else "week",
                "enough_members": week["enough_members"],
                **{name: week.get(name) for name in FIGURES},
                **common,
            }
        )
    if body["totals"] is not None:
        first, last = date_range(body)
        result.append(
            {
                "week_start": first,
                "week_end": last,
                "row": "total",
                "enough_members": True,
                **{name: body["totals"].get(name) for name in FIGURES},
                **common,
            }
        )
    return result


def to_csv(body: dict) -> str:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(COLUMNS)
    for row in rows(body):
        writer.writerow([_cell(row[name]) for name in COLUMNS])
    return out.getvalue()


def _slug(name: str) -> str:
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Za-z0-9]+", "-", ascii_name).strip("-").lower() or "group"


def filename(body: dict) -> tuple[str, str]:
    """An ASCII name for every browser and the UTF-8 one (RFC 6266 ``filename*``)."""
    first, last = date_range(body)
    name = body["group"]["name"]
    plain = f"adaptai-{_slug(name)}-{first}-to-{last}.csv"
    unicode_name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "-", name).strip() or "group"
    return plain, f"adaptai-{unicode_name}-{first}-to-{last}.csv"


def csv_response(body: dict) -> Response:
    plain, full = filename(body)
    return Response(
        content=to_csv(body).encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{plain}\"; filename*=UTF-8''{quote(full)}"
            ),
            "Cache-Control": "no-store",
        },
    )
