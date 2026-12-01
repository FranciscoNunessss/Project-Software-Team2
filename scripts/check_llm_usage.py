"""I2 manual check: disposable local ledger and synthetic concurrency; --live opts into Groq."""

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.llm_runtime import MeteredModel  # noqa: E402
from app.providers import LangChainProvider, Settings, provider_error_code  # noqa: E402
from app.quality_eval import NoDevKey, dev_key  # noqa: E402
from app.storage import Storage  # noqa: E402
from psycopg import sql  # noqa: E402


async def check(settings, live):
    active, peak = 0, 0

    class SyntheticModel:
        async def ainvoke(self, _messages):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            try:
                await asyncio.sleep(0.05)
                return SimpleNamespace(
                    usage_metadata={"input_tokens": 5, "output_tokens": 3, "total_tokens": 8}
                )
            finally:
                active -= 1

    model = MeteredModel(SyntheticModel(), settings, "groq", "i2-synthetic")
    await asyncio.gather(*(model.ainvoke([("human", "Synthetic test")]) for _ in range(6)))
    with settings._usage_store.connect() as db:
        row = db.execute("""SELECT count(*),sum(total_tokens),count(*) FILTER (WHERE wait_ms>0),
                            count(*) FILTER (WHERE status='succeeded')
                            FROM llm_calls WHERE model='i2-synthetic'""").fetchone()
    report = {
        "synthetic": {
            "calls": row[0],
            "total_tokens": int(row[1]) if row[1] is not None else None,
            "queued_calls": row[2],
            "succeeded": row[3],
            "peak_concurrency": peak,
        }
    }
    ok = row[0] == 6 and row[1] == 48 and row[2] >= 1 and row[3] == 6 and peak == 2
    if live:
        result, error = None, None
        try:
            result = await LangChainProvider("groq", settings).assess(
                "Compare two API designs for a small library catalogue. Explain trade-offs."
            )
        except Exception as failure:
            error = provider_error_code(failure)
        with settings._usage_store.connect() as db:
            attempts = [
                dict(row)
                for row in db.execute(
                    "SELECT status,error_code,input_tokens,output_tokens,total_tokens,usage_status,"
                    "wait_ms,duration_ms FROM llm_calls WHERE operation='structured' "
                    "ORDER BY created_at"
                )
            ]
        saved = attempts[-1] if attempts else None
        usage = result.usage if result is not None else None
        matched = bool(
            saved
            and usage is not None
            and all(
                usage.get(field) == saved[field]
                for field in ("input_tokens", "output_tokens", "total_tokens")
            )
        )
        report["live"] = {
            "provider": "groq",
            "model": settings.groq_model,
            "usage": usage,
            "ledger_matches": matched,
            "status": saved["status"] if saved else "not_recorded",
            "error": error,
            "attempts": attempts,
        }
        ok = ok and error is None and matched and saved["status"] == "succeeded"
    report["passed"] = ok
    print(json.dumps(report, indent=2))
    return 0 if ok else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--live", action="store_true", help="Explicit real evaluation-key Groq call"
    )
    args = parser.parse_args()
    try:
        # Validate before creating a schema or a provider client. Never read a dotenv file.
        key = (
            dev_key("groq", {"EVAL_GROQ_API_KEY": os.environ.get("EVAL_GROQ_API_KEY", "")})
            if args.live
            else ""
        )
    except NoDevKey as error:
        print(f"NOT RUN: {error}", file=sys.stderr)
        return 3
    schema = "test_i2_" + uuid4().hex
    settings = Settings(
        _env_file=None,
        database_url=os.environ.get(
            "ADAPTAI_TEST_DATABASE_URL", "postgresql://adaptai:adaptai@127.0.0.1:55432/adaptai"
        ),
        database_schema=schema,
        groq_api_key=key,
        evaluations_worker=False,
        llm_concurrency=2,
        llm_queue_capacity=20,
        llm_min_interval_seconds=0,
    )
    store = None
    exit_code = 1
    try:
        store = Storage(settings.database_url.get_secret_value(), schema)
        settings._usage_store = store
        exit_code = asyncio.run(check(settings, args.live))
    except Exception as error:
        code = provider_error_code(error) if store else "local_test_database_unavailable"
        print(json.dumps({"passed": False, "error": code}))
    finally:
        # Only this invocation's generated test schema, never an application's schema.
        if not schema.startswith("test_i2_"):
            raise RuntimeError("Refusing non-test schema cleanup")
        if store is not None:
            try:
                with store.connect() as db:
                    db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))
            except Exception:
                print(json.dumps({"passed": False, "error": "local_test_cleanup_failed"}))
                exit_code = 1
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
