"""measure-suite-2: a second kind of problem for every capability and level."""

import json
from collections import Counter

from app.measurement import CAPABILITIES, build_suite, grade
from app.measurement_extra import extra_tasks


def test_four_more_tasks_per_cell_repeatable_and_distinct():
    tasks = extra_tasks(1)
    cells = Counter((task.capability, task.level) for task in tasks)
    assert cells == {(name, level): 4 for name in CAPABILITIES for level in (1, 2, 3)}
    assert [task.prompt for task in tasks] == [task.prompt for task in extra_tasks(1)]
    ids = [task.id for task in tasks + build_suite(1)]
    assert len(ids) == len(set(ids))
    assert not {task.prompt for task in tasks} & {task.prompt for task in build_suite(1)}


def correct(task) -> str:
    grader = task.grader
    if grader["kind"] == "number":
        return f"ANSWER: {grader['value']}"
    if grader["kind"] == "text":
        return f"ANSWER: {grader['any'][0]}"
    if grader["kind"] == "abstain":
        return "I do not know."
    if grader["kind"] == "call":
        return json.dumps(grader["call"])
    if grader["kind"] == "plan":
        return json.dumps(grader["calls"])
    rules = {rule["kind"]: rule["value"] for rule in grader["rules"]}
    if "exact" in rules:
        return rules["exact"]
    if "json_keys" in rules:
        return json.dumps(dict.fromkeys(rules["json_keys"], 1))
    if "starts" in rules:
        return f"{rules['starts']} it rains."
    count = rules.get("bullets") or rules.get("lines")
    if count:
        lines = ["- sun" if "bullets" in rules else "pines grow"] * count
        text = "\n".join(lines)
    else:
        text = "blue sea"
    return text.upper() if "uppercase" in rules else text


def test_every_extra_task_accepts_a_correct_answer_and_refuses_a_wrong_one():
    for task in extra_tasks(1):
        assert grade(task, correct(task)), task.id
        assert not grade(task, "banana " * 40), task.id
