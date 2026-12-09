"""Who a model call is for (WS3 T2, contract C1), without touching any caller.

The I2 ledger (``llm_calls``) is anonymous. To give a group its real tokens and cost, each call
made while serving a signed-in request also gets a row in ``llm_call_owners``: the user, web or
IDE, and which feature asked. Nothing else: no text, no session, no credential.

How the owner reaches the ledger: ``OwnerMiddleware`` puts an empty holder in a context variable
for every HTTP request, with the feature taken from the path. ``current_user`` fills it in once it
knows who is calling (``claim``). The holder is a mutable dict, so filling it in from the thread
pool that runs sync dependencies is seen by the endpoint, its background tasks and any model call
they make. ``llm_runtime.Attempt`` reads it with ``current``. A request nobody signed in to, or
work outside a request, has no owner, and the call is recorded without one.
"""

from __future__ import annotations

import re
from contextvars import ContextVar

FEATURES = ("analysis", "coach", "educator", "chat", "dispute", "evaluation", "other")

_OWNER: ContextVar[dict | None] = ContextVar("llm_owner", default=None)

# First match wins; paths are the routes that can call a model.
_PATHS = (
    (re.compile(r"^/api/analyze(/|$)"), "analysis"),
    (re.compile(r"^/api/prompt-coach(/|$)"), "coach"),
    (re.compile(r"^/api/progress/coaching(/|$)"), "educator"),
    (re.compile(r"^/api/chats?(/|$)"), "chat"),
    (re.compile(r"^/api/analyses/[^/]+/quality-dispute(/|$)"), "dispute"),
    (re.compile(r"^/api/(evaluations|model-checks)(/|$)"), "evaluation"),
)


def feature_of(path: str) -> str:
    for pattern, feature in _PATHS:
        if pattern.match(path):
            return feature
    return "other"


def claim(user_id: str, surface: str) -> None:
    """Record who the current request is for; a no-op outside a request."""
    holder = _OWNER.get()
    if holder is not None:
        holder["user_id"] = user_id
        holder["surface"] = "ide" if surface == "ide" else "web"


def current() -> dict | None:
    """``{user_id, surface, feature}`` of the request being served, or None."""
    holder = _OWNER.get()
    if not holder or "user_id" not in holder:
        return None
    return {
        "user_id": holder["user_id"],
        "surface": holder["surface"],
        "feature": holder["feature"],
    }


class OwnerMiddleware:
    """Pure ASGI, so the variable is set in the task that runs the endpoint and its streaming."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        token = _OWNER.set({"feature": feature_of(scope.get("path", ""))})
        try:
            await self.app(scope, receive, send)
        finally:
            _OWNER.reset(token)
