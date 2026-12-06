"""TH1: every screen takes its colours from the theme tokens, so every theme reaches every screen.

A screen that names a variable no theme defines falls back to a fixed light colour: it ignores
dark mode and the other themes (and can print dark text on a dark page). The contrast of the
tokens themselves is checked in the browser by e2e/themes.spec.ts.
"""

import re
from pathlib import Path

SRC = Path(__file__).resolve().parents[2] / "frontend" / "src"
SCREENS = sorted(SRC.glob("*.css"))
SHARED = sorted((SRC / "ui").glob("*.css"))
COLOUR_LITERAL = re.compile(r"#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(")


def defined_properties():
    names = set()
    for file in SCREENS + SHARED:
        names.update(re.findall(r"(--[a-zA-Z0-9-]+)\s*:", file.read_text(encoding="utf-8")))
    return names


def test_every_variable_a_screen_uses_is_defined_by_the_tokens():
    defined = defined_properties()
    missing = {}
    for file in SCREENS:
        for name in re.findall(r"var\((--[a-zA-Z0-9-]+)", file.read_text(encoding="utf-8")):
            if name not in defined:
                missing.setdefault(file.name, set()).add(name)
    assert not missing, (
        f"undefined variables fall back to one fixed colour in every theme: {missing}"
    )


def test_no_screen_hard_codes_a_colour():
    found = []
    for file in SCREENS:
        for number, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
            if COLOUR_LITERAL.search(line):
                found.append(f"{file.name}:{number}")
    assert not found, f"colours must come from the theme tokens: {found}"
