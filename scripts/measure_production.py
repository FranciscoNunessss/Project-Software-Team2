"""I8: real latency with 5 or 20 concurrent users against a deployed AdaptAI backend.

Manual only, run by an operator on the frozen production version (see
docs/ws1/I8-production-latency.md). It calls the real model through the product, so it uses
the production provider quota: it stops launching new work at the first rate-limit sign.

Each simulated user is a test account with its own personal API token. Tokens come only
from the environment variable ADAPTAI_MEASURE_TOKENS (comma separated); they are never
accepted on the command line, printed or written. Per user and round it:

1. creates a chat (``POST /api/chats``),
2. analyses a fixed synthetic task in it (``POST /api/analyze``)            -> ``analysis``
3. sends a fixed synthetic question with SSE (``POST /api/chats/{id}/messages``)
   and times the first ``delta`` with text                                    -> ``chat_first_text``
   and the ``done`` event                                                     -> ``chat_total``
4. deletes the chat (``DELETE /api/chats/{id}``), which also removes its analysis.

The report keeps journey, user index, round, outcome, HTTP status and milliseconds only:
no task or answer text, chat ids, account ids or tokens.

Usage:
  python scripts/measure_production.py measure --origin https://api.example --users 5 \
      --rounds 3 --label before --model openai/gpt-oss-20b --build <commit> \
      --output reports/i8-before-5.json
  python scripts/measure_production.py compare reports/i8-before-5.json reports/i8-after-5.json
"""

import argparse
import asyncio
import ipaddress
import json
import math
import os
import sys
import time
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

import httpx

FORMAT = "production-latency-1"
TOKEN_VARIABLE = "ADAPTAI_MEASURE_TOKENS"
TOKEN_PREFIX = "adaptai_pat_"
USERS = (1, 5, 20)
LABELS = ("before", "after")
JOURNEYS = ("analysis", "chat_first_text", "chat_total")
OUTCOMES = ("ok", "error", "timeout", "rate_limited", "skipped")
RATE_LIMIT_CODES = {"provider_rate_limit", "provider_insufficient_credits"}
# Fixed, synthetic and non-personal so before/after runs send the same work.
TASK = "Write a Python function that returns the n-th Fibonacci number, with a short docstring."
QUESTION = "In two sentences: what is the difference between a list and a tuple in Python?"


def checked_origin(origin):
    parts = urlsplit(origin)
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("Credentials, query strings and fragments are not allowed")
    if parts.path not in ("", "/") or not parts.hostname:
        raise ValueError("Give an origin such as https://host, not a path")
    try:
        local = ipaddress.ip_address(parts.hostname).is_loopback
    except ValueError:
        local = parts.hostname == "localhost"
    if parts.scheme != "https" and not (parts.scheme == "http" and local):
        raise ValueError("Remote targets require HTTPS")
    return origin.rstrip("/")


def read_tokens(environ):
    tokens = [part.strip() for part in (environ.get(TOKEN_VARIABLE) or "").split(",")]
    tokens = [token for token in tokens if token]
    if not tokens:
        raise ValueError(f"Set {TOKEN_VARIABLE} to the test accounts' personal API tokens")
    if any(not token.startswith(TOKEN_PREFIX) for token in tokens):
        raise ValueError(f"{TOKEN_VARIABLE} must hold personal API tokens only")
    if len(set(tokens)) != len(tokens):
        raise ValueError("Each token must belong to a different test account")
    return tokens


class Stop:
    """Shared flag: after a rate-limit sign no user starts a new round."""

    def __init__(self):
        self.reason = None

    def set(self, reason):
        self.reason = self.reason or reason

    def __bool__(self):
        return self.reason is not None


def detail_of(response):
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        return None
    return detail if isinstance(detail, str) else None


def failure(response):
    if response.status_code == 429 or detail_of(response) in RATE_LIMIT_CODES:
        return "rate_limited"
    return "error"


def sample(journey, user, round_, outcome, status, ms):
    return {
        "journey": journey,
        "user": user,
        "round": round_,
        "outcome": outcome,
        "status": status,
        "ms": None if ms is None else round(ms),
    }


async def chat_stream(client, chat_id, headers, timeout):
    """Returns (status, outcome, first_text_ms, total_ms); reads SSE without keeping text."""
    started = time.perf_counter()
    first = None
    async with client.stream(
        "POST",
        f"/api/chats/{chat_id}/messages",
        json={"content": QUESTION, "provider": "auto", "allow_external": True},
        headers={**headers, "Accept": "text/event-stream"},
        timeout=timeout,
    ) as response:
        if response.status_code != 200:
            await response.aread()
            return response.status_code, failure(response), None, None
        buffer, event, outcome = "", None, None
        async for text in response.aiter_text():
            buffer += text
            while "\n\n" in buffer:
                block, buffer = buffer.split("\n\n", 1)
                event = data = None
                for line in block.split("\n"):
                    if line.startswith("event: "):
                        event = line[7:]
                    elif line.startswith("data: "):
                        data = line[6:]
                if event == "delta" and first is None:
                    try:
                        if json.loads(data or "{}").get("text"):
                            first = time.perf_counter()
                    except ValueError:
                        pass
                elif event == "error":
                    try:
                        code = json.loads(data or "{}").get("code")
                    except ValueError:
                        code = None
                    outcome = "rate_limited" if code in RATE_LIMIT_CODES else "error"
                elif event == "done":
                    total = (time.perf_counter() - started) * 1000
                    first_ms = None if first is None else (first - started) * 1000
                    return 200, outcome or ("ok" if first else "error"), first_ms, total
        # The stream ended without "done": keep a reported rate limit, otherwise an error.
        return 200, outcome or "error", None if first is None else (first - started) * 1000, None


async def one_round(client, token, user, round_, stop, timeout):
    headers = {"Authorization": "Bearer " + token}
    samples, chat_id = [], None
    try:
        created = await client.post("/api/chats", json={}, headers=headers, timeout=timeout)
        if created.status_code not in (200, 201):
            outcome = failure(created)
            if outcome == "rate_limited":
                stop.set("rate_limited")
            return [sample(j, user, round_, outcome, created.status_code, None) for j in JOURNEYS]
        chat_id = created.json()["id"]

        started = time.perf_counter()
        analysed = await client.post(
            "/api/analyze",
            json={"task": TASK, "provider": "auto", "allow_external": True, "session_id": chat_id},
            headers=headers,
            timeout=timeout,
        )
        ms = (time.perf_counter() - started) * 1000
        outcome = "ok" if analysed.status_code == 200 else failure(analysed)
        samples.append(sample("analysis", user, round_, outcome, analysed.status_code, ms))
        if outcome == "rate_limited":
            stop.set("rate_limited")
            return samples + [
                sample(j, user, round_, "skipped", None, None)
                for j in ("chat_first_text", "chat_total")
            ]

        status, outcome, first_ms, total_ms = await chat_stream(client, chat_id, headers, timeout)
        if outcome == "rate_limited":
            stop.set("rate_limited")
        samples.append(
            sample(
                "chat_first_text",
                user,
                round_,
                outcome if first_ms is not None or outcome != "ok" else "error",
                status,
                first_ms,
            )
        )
        samples.append(sample("chat_total", user, round_, outcome, status, total_ms))
        return samples
    except httpx.TimeoutException:
        done = {s["journey"] for s in samples}
        return samples + [
            sample(j, user, round_, "timeout", None, None) for j in JOURNEYS if j not in done
        ]
    except (httpx.HTTPError, ValueError, KeyError):
        done = {s["journey"] for s in samples}
        return samples + [
            sample(j, user, round_, "error", None, None) for j in JOURNEYS if j not in done
        ]
    finally:
        if chat_id is not None:
            try:
                await client.delete(f"/api/chats/{chat_id}", headers=headers, timeout=timeout)
            except httpx.HTTPError:
                pass


async def run_users(client, tokens, *, users, rounds, timeout, pause):
    stop = Stop()
    start = asyncio.Event()

    async def user_loop(index):
        token = tokens[index]
        collected = []
        await start.wait()
        for round_ in range(1, rounds + 1):
            if stop:
                collected += [sample(j, index, round_, "skipped", None, None) for j in JOURNEYS]
                continue
            collected += await one_round(client, token, index, round_, stop, timeout)
            if round_ < rounds:
                await asyncio.sleep(pause)
        return collected

    tasks = [asyncio.create_task(user_loop(index)) for index in range(users)]
    start.set()  # Every user starts together: this is the concurrent load being measured.
    results = await asyncio.gather(*tasks)
    return [item for user_samples in results for item in user_samples], stop.reason


def percentile(values, percent):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(0, math.ceil(len(ordered) * percent / 100) - 1)]


def summary(report):
    rows = {}
    for journey in JOURNEYS:
        found = [s for s in report["samples"] if s["journey"] == journey]
        ok = [s["ms"] for s in found if s["outcome"] == "ok" and s["ms"] is not None]
        rows[journey] = {
            "attempts": len([s for s in found if s["outcome"] != "skipped"]),
            "outcomes": dict(Counter(s["outcome"] for s in found)),
            "p50_ms": percentile(ok, 50),
            "p95_ms": percentile(ok, 95),
            "limitation": "no_successful_samples"
            if not ok
            else ("small_sample" if len(ok) < 20 else "descriptive_only"),
        }
    return rows


def validate(report):
    if not isinstance(report, dict) or report.get("format") != FORMAT:
        raise ValueError("Not a production-latency-1 report")
    if report.get("label") not in LABELS or report.get("users") not in USERS:
        raise ValueError("Unknown label or user count")
    allowed = {"journey", "user", "round", "outcome", "status", "ms"}
    for item in report.get("samples", []):
        if not isinstance(item, dict) or set(item) != allowed:
            raise ValueError("Samples must contain only the documented timing fields")
        if item["journey"] not in JOURNEYS or item["outcome"] not in OUTCOMES:
            raise ValueError("Unknown journey or outcome")
        if item["ms"] is not None and (type(item["ms"]) is not int or item["ms"] < 0):
            raise ValueError("Durations must be non-negative integers")
    return report


def compare(before, after):
    before, after = validate(before), validate(after)
    differences = []
    if (before["label"], after["label"]) != ("before", "after"):
        differences.append("labels")
    for key in ("origin_host", "users", "rounds", "model", "task_set"):
        if before.get(key) != after.get(key):
            differences.append(key)
    if "not_recorded" in (before.get("model"), after.get("model")):
        differences.append("unverified_model")
    if before.get("stopped") or after.get("stopped"):
        differences.append("run_stopped_early")
    first, second = summary(before), summary(after)
    rows = {
        journey: {
            "before_p50_ms": first[journey]["p50_ms"],
            "after_p50_ms": second[journey]["p50_ms"],
            "before_p95_ms": first[journey]["p95_ms"],
            "after_p95_ms": second[journey]["p95_ms"],
        }
        for journey in JOURNEYS
    }
    return {"comparable": not differences, "differences": differences, "rows": rows}


def main(argv=None, environ=None, client_factory=httpx.AsyncClient):
    environ = os.environ if environ is None else environ
    parser = argparse.ArgumentParser(description="I8 production latency (manual only).")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("measure")
    run.add_argument("--origin", required=True)
    run.add_argument("--users", type=int, choices=USERS, required=True)
    run.add_argument("--rounds", type=int, default=3)
    run.add_argument("--label", choices=LABELS, required=True)
    run.add_argument("--model", default="not_recorded", help="Production chat/analysis model.")
    run.add_argument("--build", default="not_recorded", help="Deployed commit.")
    run.add_argument("--timeout", type=float, default=120.0)
    run.add_argument("--pause", type=float, default=2.0, help="Seconds between a user's rounds.")
    run.add_argument("--output", type=Path, required=True)
    both = commands.add_parser("compare")
    both.add_argument("before", type=Path)
    both.add_argument("after", type=Path)
    args = parser.parse_args(argv)

    if args.command == "compare":
        try:
            result = compare(
                json.loads(args.before.read_text(encoding="utf-8")),
                json.loads(args.after.read_text(encoding="utf-8")),
            )
        except (OSError, ValueError) as exc:
            print(f"Cannot compare: {exc}", file=sys.stderr)
            return 2
        print(json.dumps(result, indent=2))
        return 0 if result["comparable"] else 1

    try:
        origin = checked_origin(args.origin)
        tokens = read_tokens(environ)
        if len(tokens) < args.users:
            raise ValueError(f"{args.users} users need {args.users} test-account tokens")
        if not 1 <= args.rounds <= 10:
            raise ValueError("Rounds must be between 1 and 10")
        if not math.isfinite(args.timeout) or not 5 <= args.timeout <= 300:
            raise ValueError("Timeout must be between 5 and 300 seconds")
        if not math.isfinite(args.pause) or not 0 <= args.pause <= 60:
            raise ValueError("Pause must be between 0 and 60 seconds")
    except ValueError as exc:
        print(f"Not run: {exc}", file=sys.stderr)
        return 3

    async def execute():
        async with client_factory(base_url=origin, follow_redirects=False) as client:
            return await run_users(
                client,
                tokens,
                users=args.users,
                rounds=args.rounds,
                timeout=args.timeout,
                pause=args.pause,
            )

    samples, stopped = asyncio.run(execute())
    report = {
        "format": FORMAT,
        "label": args.label,
        "origin_host": urlsplit(origin).hostname,
        "users": args.users,
        "rounds": args.rounds,
        "model": args.model,
        "build": args.build,
        "task_set": "i8-fixed-1",
        "stopped": stopped,
        "measured_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "samples": samples,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"stopped": stopped, "summary": summary(report)}, indent=2))
    return 0 if not stopped and all(s["outcome"] == "ok" for s in samples) else 1


if __name__ == "__main__":
    raise SystemExit(main())
