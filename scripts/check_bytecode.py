"""I4: verify that the backend image ships precompiled bytecode for its slow imports.

Run inside the backend container (the CI containers job pipes it to ``python -``).
Prints only module names and found/missing; never reads application data.
"""

import importlib.util
import sys
from pathlib import Path

# Imports that dominate backend start-up, plus the application entry point.
MODULES = ("app.main", "app.workflow", "fastapi", "langgraph.graph", "langchain_core", "psycopg")


def cached(module):
    spec = importlib.util.find_spec(module)
    if spec is None or not spec.origin or not spec.origin.endswith(".py"):
        return None
    return Path(importlib.util.cache_from_source(spec.origin)).is_file()


def check(modules=MODULES):
    results = {}
    for module in modules:
        try:
            results[module] = cached(module)
        except (ImportError, ValueError):
            results[module] = None
    return results


def main(argv=None):
    root = Path.cwd() / "backend"
    if root.is_dir() and str(root) not in sys.path:
        sys.path.insert(0, str(root))
    modules = tuple(argv) if argv else MODULES
    results = check(modules)
    for module, found in results.items():
        print(f"{module}: {'precompiled' if found else 'missing' if found is False else 'absent'}")
    return 0 if all(results.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
