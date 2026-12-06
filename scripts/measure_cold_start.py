"""I4: time the first requests after an idle period, then warm repeats, for before/after.

An operator runs this by hand after a verified quiet window (see docs/ws1/I4-cold-start.md).
It never runs in CI, never calls a model and never keeps response bodies or headers.

Requests:
- ``health``: public ``GET /api/health``.
- ``chats``: ``GET /api/chats`` as a test account, only when the environment variable
  ``ADAPTAI_MEASURE_TOKEN`` holds a personal API token (``adaptai_pat_...``). The token is
  never accepted on the command line and never printed or written.

Usage:
  python scripts/measure_cold_start.py measure --origin https://example.onrender.com \
      --label before --idle-minutes 30 --output reports/i4-before.json
  python scripts/measure_cold_start.py compare reports/i4-before.json reports/i4-after.json
"""

import argparse
import ipaddress
import json
import math
import os
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

import httpx

FORMAT = "cold-start-1"
TOKEN_VARIABLE = "ADAPTAI_MEASURE_TOKEN"
TOKEN_PREFIX = "adaptai_pat_"
PATHS = {"health": "/api/health", "chats": "/api/chats"}
OUTCOMES = ("ok", "http_error", "timeout", "network_error")
LABELS = ("before", "after")


def checked_origin(origin):
    """An origin only: HTTPS for remote hosts, no credentials, path, query or fragment."""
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


def read_token(environ):
    token = (environ.get(TOKEN_VARIABLE) or "").strip()
    if not token:
        return None
    if not token.startswith(TOKEN_PREFIX):
        raise ValueError(f"{TOKEN_VARIABLE} must hold a personal API token")
    return token


def timed_request(client, origin, request, token, timeout):
    """One GET; returns timing and status only. The body is read and discarded."""
    headers = {"Authorization": "Bearer " + token} if request == "chats" else {}
    started = time.perf_counter()
    try:
        with client.stream(
            "GET", origin + PATHS[request], headers=headers, timeout=timeout
        ) as response:
            first_byte = time.perf_counter()
            for _ in response.iter_bytes():
                pass
            status = response.status_code
        outcome = "ok" if status == 200 else "http_error"
    except httpx.TimeoutException:
        return {
            "request": request,
            "status": None,
            "outcome": "timeout",
            "first_byte_ms": None,
            "total_ms": round((time.perf_counter() - started) * 1000),
        }
    except httpx.HTTPError:
        return {
            "request": request,
            "status": None,
            "outcome": "network_error",
            "first_byte_ms": None,
            "total_ms": round((time.perf_counter() - started) * 1000),
        }
    return {
        "request": request,
        "status": status,
        "outcome": outcome,
        "first_byte_ms": round((first_byte - started) * 1000),
        "total_ms": round((time.perf_counter() - started) * 1000),
    }


def measure(client, origin, *, token, warm_repeats, timeout, pause=0.5):
    """The first request of each kind is the cold one; repeats show the warm level."""
    requests = ["health", *(["chats"] if token else [])]
    samples = []
    for request in requests:
        samples.append({**timed_request(client, origin, request, token, timeout), "phase": "first"})
    for _ in range(warm_repeats):
        time.sleep(pause)
        for request in requests:
            samples.append(
                {**timed_request(client, origin, request, token, timeout), "phase": "warm"}
            )
    return samples


def median(values):
    ordered = sorted(values)
    if not ordered:
        return None
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return round((ordered[middle - 1] + ordered[middle]) / 2)


def summary(report):
    rows = {}
    for request in PATHS:
        for phase in ("first", "warm"):
            found = [
                s for s in report["samples"] if s["request"] == request and s["phase"] == phase
            ]
            if not found:
                continue
            ok = [s["total_ms"] for s in found if s["outcome"] == "ok"]
            rows[f"{request}/{phase}"] = {
                "attempts": len(found),
                "ok": len(ok),
                "median_total_ms": median(ok),
                "max_total_ms": max(ok) if ok else None,
            }
    return rows


def validate(report):
    if not isinstance(report, dict) or report.get("format") != FORMAT:
        raise ValueError("Not a cold-start-1 report")
    if report.get("label") not in LABELS:
        raise ValueError("Unknown label")
    for sample in report.get("samples", []):
        if sample.get("request") not in PATHS or sample.get("outcome") not in OUTCOMES:
            raise ValueError("Unknown request or outcome")
        total = sample.get("total_ms")
        if type(total) is not int or total < 0:
            raise ValueError("Durations must be non-negative integers")
    return report


def compare(before, after):
    """Refuse to compare different targets, idle windows or request sets."""
    before, after = validate(before), validate(after)
    differences = []
    if (before["label"], after["label"]) != ("before", "after"):
        differences.append("labels")
    for key in ("origin_host", "idle_minutes_declared", "token_used"):
        if before.get(key) != after.get(key):
            differences.append(key)
    first, second = summary(before), summary(after)
    if set(first) != set(second):
        differences.append("request_set")
    rows = {}
    for key in sorted(set(first) & set(second)):
        a, b = first[key]["median_total_ms"], second[key]["median_total_ms"]
        rows[key] = {
            "before_ms": a,
            "after_ms": b,
            "change_ms": None if a is None or b is None else b - a,
        }
    return {"comparable": not differences, "differences": differences, "rows": rows}


def build_report(*, label, origin, idle_minutes, build, token_used, samples):
    return {
        "format": FORMAT,
        "label": label,
        "origin_host": urlsplit(origin).hostname,
        "idle_minutes_declared": idle_minutes,
        "build": build,
        "token_used": token_used,
        "measured_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "samples": samples,
    }


def main(argv=None, environ=None, client_factory=httpx.Client):
    environ = os.environ if environ is None else environ
    parser = argparse.ArgumentParser(description="I4 cold-start measurement (manual only).")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("measure")
    run.add_argument("--origin", required=True)
    run.add_argument("--label", choices=LABELS, required=True)
    run.add_argument(
        "--idle-minutes",
        type=int,
        required=True,
        help="Verified quiet window before this run (declared, not waited for).",
    )
    run.add_argument("--build", default="not_recorded", help="Deployed commit, if known.")
    run.add_argument("--warm-repeats", type=int, default=5)
    run.add_argument("--timeout", type=float, default=120.0)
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
        token = read_token(environ)
        if args.idle_minutes < 0 or not 0 <= args.warm_repeats <= 20:
            raise ValueError("Idle minutes must be >= 0 and warm repeats between 0 and 20")
        if not math.isfinite(args.timeout) or not 1 <= args.timeout <= 300:
            raise ValueError("Timeout must be between 1 and 300 seconds")
    except ValueError as exc:
        print(f"Not run: {exc}", file=sys.stderr)
        return 3
    with client_factory(follow_redirects=False) as client:
        samples = measure(
            client, origin, token=token, warm_repeats=args.warm_repeats, timeout=args.timeout
        )
    report = build_report(
        label=args.label,
        origin=origin,
        idle_minutes=args.idle_minutes,
        build=args.build,
        token_used=token is not None,
        samples=samples,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary(report), indent=2))
    return 0 if all(s["outcome"] == "ok" for s in samples) else 1


if __name__ == "__main__":
    raise SystemExit(main())
