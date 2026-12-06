"""Export anonymous I2 accounting; never include credentials or content."""

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.storage import Storage  # noqa: E402


def export(store, output):
    with store.connect() as db:
        rows = [
            dict(row)
            for row in db.execute(
                "SELECT id,provider,model,operation,status,created_at,finished_at,"
                "wait_ms,duration_ms,"
                "input_tokens,output_tokens,total_tokens,usage_status,error_code,"
                "first_output_ms FROM llm_calls ORDER BY created_at,id"
            )
        ]
    for row in rows:
        for field in ("created_at", "finished_at"):
            row[field] = row[field].isoformat() if row[field] is not None else None
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps({"format": "llm-calls-2", "calls": rows}, indent=2) + "\n", encoding="utf-8"
    )
    return len(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        # Read only connection configuration, not model credentials or dotenv files.
        store = Storage(
            os.environ["ADAPTAI_DATABASE_URL"],
            os.environ.get("ADAPTAI_DATABASE_SCHEMA", "adaptai"),
        )
        count = export(store, args.output)
    except Exception:
        print(
            "LLM usage export failed; check the configured accounting database/output path.",
            file=sys.stderr,
        )
        return 1
    print(f"Exported {count} anonymous model-call records.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
