"""WS3 T7: create the Team Scope demo (1 organisation, 3 groups, 15 synthetic members).

    # Preview or demo only; the person who presents must already have an account:
    ADAPTAI_ENVIRONMENT=preview python scripts/seed_demo.py --admin-email you@example.com --yes
    # Also give the presenter 4 weeks of their own improving tasks, so My progress has levels,
    # patterns, a trend, a goal and achievements to show (removed again by --reset):
    ... --presenter-history
    # Also write the 4 weeks of synthetic C1 and C2 records, for the WS3 and WS4 test views:
    ... --export demo-history/
    # Remove the demo (organisation and synthetic members):
    ADAPTAI_ENVIRONMENT=preview python scripts/seed_demo.py --reset --yes

The history is the deterministic mock source (``app.team_data``): the dashboard shows it for these
members without storing usage. The learning panels (WS3 TL1 to TL5) read stored tasks, so the seed
also stores 12 analysed tasks per member over the last 4 closed weeks: request-quality scores, the
model choice and, for most, the feedback. Ids, scores and codes only; the tasks have no text.
The script refuses to run unless ADAPTAI_ENVIRONMENT is preview, demo
or local; production never sets it. Synthetic members have unusable passwords and
``.invalid`` emails.
Exit codes: 0 done, 2 refused or not possible.
"""

import argparse
import json
import os
import random
import secrets
import sys
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.learning_engine import DIMENSIONS  # noqa: E402
from app.providers import Settings  # noqa: E402
from app.storage import Storage  # noqa: E402
from app.team_data import MockSource, activity  # noqa: E402

ALLOWED_ENVIRONMENTS = ("preview", "demo", "local")
DEMO_DOMAIN = "demo.adaptai.invalid"
ORGANISATION = "AdaptAI demo organisation"
# Group name -> number of members. "Interns" stays below the minimum size of 5 on purpose.
GROUPS = {"Engineering": 6, "Support": 5, "Interns": 4}
HISTORY_DAYS = 28
DAY = 86400
# The mock source gives each user id a fixed activity, and about one id in five never uses
# AdaptAI. Synthetic members get ids of at least one task a day, so every week of the demo has
# its planned contributors and Engineering and Support show numbers on every seed.
MIN_DEMO_ACTIVITY = 1.0


def demo_user_id() -> str:
    """A new user id that the mock source makes active enough for the demo."""
    while True:
        user_id = str(uuid4())
        if activity(user_id) >= MIN_DEMO_ACTIVITY:
            return user_id


def refuse_unless_allowed(environ: dict[str, str]) -> str | None:
    """The reason to refuse, or None. Production never sets ADAPTAI_ENVIRONMENT."""
    value = environ.get("ADAPTAI_ENVIRONMENT", "").strip().lower()
    if value not in ALLOWED_ENVIRONMENTS:
        return (
            f"ADAPTAI_ENVIRONMENT is {value or 'not set'}: the demo seed runs only on "
            f"{', '.join(ALLOWED_ENVIRONMENTS)}, never on production"
        )
    return None


def plan(now: int) -> list[dict]:
    """The synthetic members: email, group, role and when they joined (all before the history,
    except one Engineering member who joined 10 days ago, to show the joining rule)."""
    members, number = [], 0
    for group, size in GROUPS.items():
        for index in range(size):
            number += 1
            members.append(
                {
                    "email": f"demo-member-{number:02d}@{DEMO_DOMAIN}",
                    "group": group,
                    "role": "manager" if index == 0 else "member",
                    "joined_at": now - (10 if (group, index) == ("Engineering", 5) else 35) * DAY,
                }
            )
    return members


TASKS_PER_WEEK = 3
LEARNING_WEEKS = 4
# A complete stored analysis, as the app stores one in demonstration mode (history form: no
# task text, no evidence, no rationale), so My progress and the history can open every demo task.
# Its candidates are the ones the demo choices refer to, with their gap to the recommendation
# (the shape app.learning.sizing reads): recommended 0, bigger +1, smaller -1.
DEMO_RESULT = json.loads((Path(__file__).parent / "demo_result.json").read_text("utf-8"))


# The presenter's older tasks were described less completely: each step of progress makes more
# of the profile determined, so the "Learning progress" panel (first analysis of each session)
# shows a rising completeness. Scores and flags only.
PROFILE_STEPS = (
    (),
    ("reasoning", "domain"),
    ("reasoning", "domain", "ambiguity", "risk"),
    ("reasoning", "domain", "ambiguity", "risk", "tools", "modality"),
)


class Refused(Exception):
    """The seed cannot run as asked; main() prints it and exits 2."""


def demo_result(analysis: str, session: str, progress: int | None = None) -> str:
    result = {**DEMO_RESULT, "id": analysis, "session_id": session}
    if progress is not None:
        profile = dict(result["profile"])
        for name in PROFILE_STEPS[progress]:
            profile[name] = (
                {**profile[name], "required": ["text"], "confidence": "medium"}
                if name == "modality"
                else {**profile[name], "score": 2, "confidence": "medium"}
            )
        result["profile"] = profile
        result.pop("completeness", None)  # recomputed by the app from the profile
    return json.dumps(result)


def learning_history(index: int, now: int) -> list[dict]:
    """12 tasks of one synthetic member in the last 4 closed weeks, deterministic per index.

    Each member leaves out two dimensions most of the time, so the group shows shared patterns;
    the rest are scored 1 or 2. Most choices follow the recommendation; 3 in 4 tasks get feedback.
    """
    rng = random.Random(f"demo-learning-{index}")
    weak = {DIMENSIONS[index % len(DIMENSIONS)], DIMENSIONS[(index + 3) % len(DIMENSIONS)]}
    today = datetime.fromtimestamp(now, UTC).date()
    monday = today - timedelta(days=today.weekday())
    tasks = []
    for week in range(LEARNING_WEEKS, 0, -1):
        start = monday - timedelta(weeks=week)
        for task in range(TASKS_PER_WEEK):
            day = start + timedelta(days=task * 2)
            tasks.append(
                {
                    "created_at": f"{day.isoformat()}T{10 + task:02d}:00:00.000Z",
                    "scores": {
                        name: (0 if rng.random() < 0.8 else 1)
                        if name in weak
                        else rng.choice((1, 2, 2))
                        for name in DIMENSIONS
                    },
                    "candidate": rng.choices(("recommended", "bigger", "smaller"), (7, 2, 1))[0],
                    "outcome": rng.choices(
                        ("resolved", "resolved_with_refinement", "not_resolved", None), (5, 2, 1, 3)
                    )[0],
                }
            )
    return tasks


PRESENTER_TITLE = "Demo tasks (presenter)"


def presenter_history(now: int) -> list[dict]:
    """16 tasks of the presenter over the last 4 closed weeks that clearly improve.

    Success criteria and audience/format start missing and become clear, so My progress shows a
    rising level, an 'improving' pattern and a trend; constraints stay weak in the last tasks, so
    there is also a 'to work on' pattern and a suggested goal. Most choices follow the
    recommendation and most tasks get feedback. Deterministic.
    """
    rng = random.Random("demo-presenter")
    today = datetime.fromtimestamp(now, UTC).date()
    monday = today - timedelta(days=today.weekday())
    improving = {"success_criteria", "audience_format"}
    tasks = []
    for week in range(LEARNING_WEEKS, 0, -1):
        start = monday - timedelta(weeks=week)
        progress = LEARNING_WEEKS - week  # 0 in the oldest week, 3 in the newest
        for task in range(4):
            day = start + timedelta(days=task + 1)
            scores = {}
            for name in DIMENSIONS:
                if name in improving:
                    scores[name] = (0, 0, 1, 2)[progress]
                elif name == "constraints":
                    scores[name] = 0 if progress >= 2 else rng.choice((1, 2))
                elif name == "risks":
                    scores[name] = None if task % 2 else rng.choice((1, 2))
                else:
                    scores[name] = rng.choice((1, 2, 2))
            tasks.append(
                {
                    "created_at": f"{day.isoformat()}T{9 + task:02d}:30:00.000Z",
                    "scores": scores,
                    "candidate": "recommended" if task != 3 else "bigger",
                    "outcome": "resolved" if task != 2 else "resolved_with_refinement",
                    "progress": progress,
                    # Two tasks per session: 8 dated sessions, enough for the progress trend.
                    "session": (LEARNING_WEEKS - week) * 2 + task // 2,
                }
            )
    return tasks


def store_learning(
    db, user_id: str, index: int, now: int, tasks: list[dict] | None = None, title="Demo tasks"
) -> None:
    sessions: dict[int, str] = {}
    columns = ",".join(DIMENSIONS)
    for task in tasks if tasks is not None else learning_history(index, now):
        key = task.get("session", 0)
        if key not in sessions:
            sessions[key] = str(uuid4())
            # Dated like its first task, so the history and the trend put it in its week.
            db.execute(
                "INSERT INTO sessions(id,user_id,title,created_at) VALUES (%s,%s,%s,%s)",
                (sessions[key], user_id, title, task["created_at"]),
            )
        session = sessions[key]
        analysis = str(uuid4())
        db.execute(
            "INSERT INTO analyses(id,session_id,request_json,result_json,created_at) "
            "VALUES (%s,%s,'{}',%s,%s)",
            (
                analysis,
                session,
                demo_result(analysis, session, task.get("progress")),
                task["created_at"],
            ),
        )
        db.execute(
            f"INSERT INTO request_quality(analysis_id,user_id,{columns},prompt_version,created_at) "
            f"VALUES (%s,%s,{','.join(['%s'] * len(DIMENSIONS))},'demo',%s)",
            (analysis, user_id, *task["scores"].values(), task["created_at"]),
        )
        db.execute(
            "INSERT INTO decisions(analysis_id,candidate_id,created_at) VALUES (%s,%s,%s)",
            (analysis, task["candidate"], task["created_at"]),
        )
        if task["outcome"]:
            db.execute(
                "INSERT INTO task_outcomes(analysis_id,user_id,outcome,created_at) "
                "VALUES (%s,%s,%s,%s)",
                (analysis, user_id, task["outcome"], task["created_at"]),
            )


def reset(store: Storage) -> int:
    with store.connect() as db:
        # The presenter's demo tasks (cascade to their analyses, scores, choices and feedback).
        db.execute("DELETE FROM sessions WHERE title=%s", (PRESENTER_TITLE,))
        organisations = db.execute("DELETE FROM organisations WHERE demo").rowcount
        users = db.execute("DELETE FROM users WHERE email LIKE %s", (f"%@{DEMO_DOMAIN}",)).rowcount
    print(f"removed {organisations} demo organisation(s) and {users} synthetic member(s)")
    return 0


def seed(store: Storage, admin_email: str, now: int, presenter: bool = False) -> dict:
    with store.connect() as db:
        admin = db.execute(
            "SELECT id FROM users WHERE email=%s", (admin_email.strip().lower(),)
        ).fetchone()
        if admin is None:
            raise Refused(f"no account with email {admin_email}: sign up first")
        if db.execute("SELECT 1 FROM organisations WHERE demo").fetchone():
            raise Refused("a demo organisation already exists: run --reset first")
        organisation = str(uuid4())
        db.execute(
            "INSERT INTO organisations(id,name,demo,created_at) VALUES (%s,%s,TRUE,%s)",
            (organisation, ORGANISATION, now),
        )
        db.execute(
            "INSERT INTO organisation_members(organisation_id,user_id,role,joined_at) "
            "VALUES (%s,%s,'admin',%s)",
            (organisation, admin["id"], now - 40 * DAY),
        )
        groups = {}
        for name in GROUPS:
            groups[name] = str(uuid4())
            db.execute(
                "INSERT INTO team_groups(id,organisation_id,name,created_at) VALUES (%s,%s,%s,%s)",
                (groups[name], organisation, name, now - 40 * DAY),
            )
        user_ids = []
        for index, member in enumerate(plan(now)):
            user_id = demo_user_id()
            user_ids.append(user_id)
            # "!" is never a valid scrypt hex digest: nobody can sign in as a synthetic member.
            db.execute(
                "INSERT INTO users(id,email,password_hash) VALUES (%s,%s,%s)",
                (user_id, member["email"], "!" + secrets.token_hex(16)),
            )
            db.execute(
                "INSERT INTO organisation_members(organisation_id,user_id,role,joined_at) "
                "VALUES (%s,%s,'member',%s)",
                (organisation, user_id, member["joined_at"]),
            )
            db.execute(
                "INSERT INTO group_members(group_id,user_id,role,joined_at) VALUES (%s,%s,%s,%s)",
                (groups[member["group"]], user_id, member["role"], member["joined_at"]),
            )
            store_learning(db, user_id, index, now)
        if presenter:
            store_learning(db, admin["id"], 0, now, presenter_history(now), title=PRESENTER_TITLE)
    return {"organisation": organisation, "groups": groups, "user_ids": user_ids}


def export(directory: Path, user_ids: list[str], now: int) -> None:
    end = datetime.fromtimestamp(now, UTC).date()
    usage, events = MockSource().records(user_ids, end - timedelta(days=HISTORY_DAYS - 1), end)
    directory.mkdir(parents=True, exist_ok=True)
    for name, rows in (("c1-usage.jsonl", usage), ("c2-events.jsonl", events)):
        with (directory / name).open("w", encoding="utf-8") as stream:
            stream.writelines(json.dumps(row) + "\n" for row in rows)
    print(f"wrote {len(usage)} C1 records and {len(events)} C2 events to {directory}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--admin-email", help="existing account that becomes the demo admin")
    parser.add_argument("--export", help="directory for the synthetic C1/C2 history (JSONL)")
    parser.add_argument(
        "--presenter-history",
        action="store_true",
        help="also give the admin 4 weeks of their own demo tasks for My progress",
    )
    parser.add_argument("--reset", action="store_true", help="remove the demo instead")
    parser.add_argument("--yes", action="store_true", help="confirm the change to the database")
    args = parser.parse_args()
    reason = refuse_unless_allowed(dict(os.environ))
    if reason:
        print(f"refused: {reason}", file=sys.stderr)
        return 2
    if not args.yes:
        print("refused: add --yes to change the database", file=sys.stderr)
        return 2
    settings = Settings()
    store = Storage(settings.database_url.get_secret_value(), settings.database_schema)
    store.migrate()
    if args.reset:
        return reset(store)
    if not args.admin_email:
        print("error: --admin-email is required", file=sys.stderr)
        return 2
    now = int(time.time())
    try:
        created = seed(store, args.admin_email, now, presenter=args.presenter_history)
    except Refused as reason:
        print(f"error: {reason}", file=sys.stderr)
        return 2
    print(
        f"created the demo organisation with {len(created['groups'])} groups and "
        f"{len(created['user_ids'])} synthetic members; {args.admin_email} is its admin"
    )
    if args.export:
        export(Path(args.export), created["user_ids"], now)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
