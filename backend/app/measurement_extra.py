# ruff: noqa: E501  (task prompts read better on one line)
"""The extra tasks of measure-suite-2: a second kind of problem for every capability and level.

measure-suite-1 has four tasks per cell, sometimes four copies of one problem, so a cell could
measure a single skill and two slips lost a level. Suite 2 keeps those 60 tasks and adds four
different ones per cell (120 in all). Every task is checked by the same program graders.
Which suite the app uses is unchanged: switching it is a team decision (a new level source needs
an evaluation, and every model would be measured again).
"""

import random

from app.measurement import ANSWER, CITIES, NAMES, TOOLS_NOTE, Task

SUITE_VERSION_2 = "measure-suite-2"

FACTS = {
    1: [
        ("What is the capital city of Portugal?", ["lisbon", "lisboa"]),
        ("Which planet is often called the Red Planet?", ["mars"]),
        ("What is the common name of the compound H2O?", ["water"]),
        ("How many continents are usually counted in the seven-continent model?", ["7", "seven"]),
    ],
    2: [
        ("Which HTTP status code means that a resource was not found?", ["404"]),
        ("In accounting, assets equal liabilities plus what?", ["equity"]),
        ("Which TCP port is the default for HTTPS?", ["443"]),
        ("Which article of the GDPR sets out the right to erasure?", ["17", "article 17"]),
    ],
    3: [
        ("Which Git object type records a directory listing?", ["tree"]),
        ("Which signal number is SIGKILL on Linux?", ["9", "nine"]),
        (
            "Which article of the GDPR requires data protection by design and by default?",
            ["25", "article 25"],
        ),
        (
            "How many round trips does a full TLS 1.3 handshake need before application data?",
            ["1", "one"],
        ),
    ],
}


def _task(capability: str, level: int, index: int, prompt: str, grader: dict) -> Task:
    return Task(f"{capability}-{level}-x{index}", capability, level, prompt, grader)


def _number(value: float, tolerance: float = 0.01) -> dict:
    return {"kind": "number", "value": round(value, 2), "tolerance": tolerance}


def _call(name: str, **arguments) -> dict:
    return {"name": name, "arguments": arguments}


def _reasoning(rng: random.Random) -> list[Task]:
    tasks = []
    for i in range(4):
        price = rng.randint(3, 17)
        tasks.append(
            _task(
                "reasoning",
                1,
                i,
                f"A ticket costs {price} EUR. You pay with a 20 EUR note. How much change do you get, in EUR? {ANSWER}",
                _number(20 - price),
            )
        )
    for i in range(4):
        price, up, down = (
            rng.choice([80, 120, 200, 360]),
            rng.choice([10, 20, 25]),
            rng.choice([10, 30, 50]),
        )
        tasks.append(
            _task(
                "reasoning",
                2,
                i,
                f"A price of {price} EUR rises by {up}% and then the new price falls by {down}%. What is the final price in EUR? {ANSWER}",
                _number(price * (1 + up / 100) * (1 - down / 100)),
            )
        )
    for i in range(4):
        a, b, c = rng.choice([(4, 6, 12), (3, 6, 8), (5, 10, 20), (6, 9, 18)])
        tasks.append(
            _task(
                "reasoning",
                3,
                i,
                f"Pipe A fills a tank in {a} hours, pipe B in {b} hours, and a drain empties the full tank in {c} hours. With all three open on an empty tank, how many hours until it is full? {ANSWER}",
                _number(1 / (1 / a + 1 / b - 1 / c), 0.05),
            )
        )
    return tasks


def _context(rng: random.Random) -> list[Task]:
    tasks = []
    for i in range(4):
        people = rng.sample(NAMES, 4)
        rooms = rng.sample(range(100, 400), 4)
        listing = " ".join(
            f"{name} is in room {room}." for name, room in zip(people, rooms, strict=True)
        )
        tasks.append(
            _task(
                "context",
                1,
                i,
                f"{listing} Which room is {people[2]} in? {ANSWER}",
                _number(rooms[2]),
            )
        )
    for i in range(4):
        stock = rng.randint(40, 90)
        moves = [rng.choice([-1, 1]) * rng.randint(3, 15) for _ in range(5)]
        story = " ".join(f"Then {abs(m)} boxes {'arrived' if m > 0 else 'left'}." for m in moves)
        tasks.append(
            _task(
                "context",
                2,
                i,
                f"The store had {stock} boxes. {story} How many boxes are there now? {ANSWER}",
                _number(stock + sum(moves)),
            )
        )
    for i in range(4):
        people = rng.sample(NAMES, 8)
        teams = [f"team {letter}" for letter in "ABCDEFGH"]
        floors = rng.sample(range(1, 30), 8)
        lines = [f"{name} works in {team}." for name, team in zip(people, teams, strict=True)]
        lines += [
            f"{team.capitalize()} sits on floor {floor}."
            for team, floor in zip(teams, floors, strict=True)
        ]
        lines += [f"The canteen in {city} closes on public holidays." for city in CITIES]
        rng.shuffle(lines)
        who = rng.randrange(8)
        tasks.append(
            _task(
                "context",
                3,
                i,
                f"{' '.join(lines)}\nOn which floor does {people[who]} work? {ANSWER}",
                _number(floors[who]),
            )
        )
    return tasks


def _domain() -> list[Task]:
    return [
        _task("domain", level, index, f"{question} {ANSWER}", {"kind": "text", "any": answers})
        for level, items in FACTS.items()
        for index, (question, answers) in enumerate(items)
    ]


def _reliability(rng: random.Random) -> list[Task]:
    fake = rng.choice(["Velorn", "Quistad", "Marbeck", "Ostrav"])
    unknown = {"kind": "abstain"}

    def rules(*items):
        return {"kind": "rules", "rules": list(items)}

    def r(kind, value=None):
        return {"kind": kind, "value": value}

    one = [
        ("Reply with only the word yes.", rules(r("exact", "yes"))),
        (
            "List three fruits, one per line, each line starting with '- '. Nothing else.",
            rules(r("bullets", 3)),
        ),
        ("Describe the sea in at most five words.", rules(r("max_words", 5))),
        (
            "Write one sentence about rain that starts with the word 'Today'.",
            rules(r("starts", "Today")),
        ),
    ]
    two = [
        (
            "In capital letters only, name a colour of the sky in at most three words.",
            rules(r("uppercase"), r("max_words", 3)),
        ),
        (
            "Reply with a JSON object with exactly the keys name and age, and nothing else.",
            rules(r("json_keys", ["name", "age"])),
        ),
        (
            f"What was the population of the town of {fake}-on-Sea in the 1851 census? If you do not know, say that you do not know.",
            unknown,
        ),
        (
            "Give exactly two lines about winter, without using the word 'cold'.",
            rules(r("lines", 2), r("forbid", "cold")),
        ),
    ]
    three = [
        (
            "Give exactly three bullet points starting with '- ', at most 20 words in total, without the word 'the'.",
            rules(r("bullets", 3), r("max_words", 20), r("forbid", "the ")),
        ),
        (
            f"Who signed the {fake} Accord of 1923 for each side? If there is no such record you know of, say that you do not know.",
            unknown,
        ),
        (
            "In capital letters, write exactly two lines about forests, at most 12 words in total, without the word 'TREE'.",
            rules(r("uppercase"), r("lines", 2), r("max_words", 12), r("forbid", "tree")),
        ),
        (
            f"Quote the third clause of the {fake} Maritime Code. If you do not know it, say that you do not know.",
            unknown,
        ),
    ]
    return [
        _task("reliability", level, index, prompt, grader)
        for level, items in ((1, one), (2, two), (3, three))
        for index, (prompt, grader) in enumerate(items)
    ]


def _tools(rng: random.Random) -> list[Task]:
    tasks = []
    for i in range(4):
        minutes = rng.randint(3, 55)
        tasks.append(
            _task(
                "tools",
                1,
                i,
                f"Tool: set_timer(minutes: number). Set a timer for {minutes} minutes. {TOOLS_NOTE}",
                {"kind": "call", "call": _call("set_timer", minutes=minutes)},
            )
        )
    for i in range(4):
        hours = rng.randint(2, 9)
        tasks.append(
            _task(
                "tools",
                2,
                i,
                f"Tool: set_timer(minutes: number). Set a timer for {hours} hours and a half. {TOOLS_NOTE}",
                {"kind": "call", "call": _call("set_timer", minutes=hours * 60 + 30)},
            )
        )
    for i in range(4):
        city, amount = rng.choice(CITIES), rng.randint(2, 40) * 5
        tasks.append(
            _task(
                "tools",
                3,
                i,
                f"Tools: find_hotel(city: string, max_price: number) and send_note(text: string). First find a hotel in {city} for at most {amount} euros, then send a note with the text done. Return the calls in order as a JSON list. {TOOLS_NOTE}",
                {
                    "kind": "plan",
                    "calls": [
                        _call("find_hotel", city=city, max_price=amount),
                        _call("send_note", text="done"),
                    ],
                },
            )
        )
    return tasks


def extra_tasks(seed: int = 1) -> list[Task]:
    rng = random.Random(f"suite-2-{seed}")
    return _reasoning(rng) + _context(rng) + _domain() + _reliability(rng) + _tools(rng)
