"""Put the judge's key and model in .env, typed by a person. Nothing is shown or sent anywhere.

    uv run python scripts/set_judge_key.py

The key is read hidden, written only to the local ``.env`` (ignored by git) and never printed.
Press Enter at a question to leave that line as it is. Use an evaluation key from an account
separate from production, and never paste a key into a chat or an issue.
"""

from __future__ import annotations

import getpass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KEY = "ADAPTAI_JUDGE_GROQ_API_KEY"
MODEL = "ADAPTAI_JUDGE_MODEL"


def write(path: Path, values: dict[str, str]) -> None:
    """Replace or add these lines; every other line stays as it is."""
    lines = path.read_text(encoding="utf-8-sig").splitlines() if path.exists() else []
    for name, value in values.items():
        if "\n" in value or "\r" in value:
            raise ValueError("a value must be one line")
        lines = [line for line in lines if not line.strip().startswith(f"{name}=")]
        lines.append(f"{name}={value}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(env: Path = ROOT / ".env") -> int:
    values = {}
    key = getpass.getpass("Judge Groq key (hidden, Enter to skip): ").strip()
    if key:
        values[KEY] = key
    model = input("Judge model id on Groq (Enter to skip): ").strip()
    if model:
        values[MODEL] = model
    if not values:
        print("Nothing changed.")
        return 0
    write(env, values)
    print(f"Saved {', '.join(values)} in {env}. Restart the API to use them.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
