"""Bounded process-local admission and anonymous, durable provider-attempt accounting."""

import asyncio
import hashlib
import hmac
import logging
import secrets
import threading
import time
from collections import OrderedDict, deque
from contextlib import asynccontextmanager
from functools import lru_cache
from uuid import uuid4

from app import llm_owner
from app.storage import Storage

LOG = logging.getLogger(__name__)
_SALT = secrets.token_bytes(32)
_GATES = OrderedDict()
_LOCK = threading.Lock()
TOKEN_FIELDS = ("input_tokens", "output_tokens", "total_tokens")


@lru_cache(maxsize=8)
def groq_stream_model(base):
    """Bridge Groq's x_groq.usage to the pinned OpenAI-compatible SDK's usage parser."""

    class GroqModel(base):
        def _convert_chunk_to_generation_chunk(self, chunk, *args, **kwargs):
            groq = chunk.get("x_groq") or {}
            if not chunk.get("usage") and isinstance(groq, dict) and groq.get("usage"):
                chunk = {**chunk, "usage": groq["usage"]}
            return super()._convert_chunk_to_generation_chunk(chunk, *args, **kwargs)

    return GroqModel


class QueueFull(Exception):
    pass


class QueueTimeout(Exception):
    pass


class LedgerUnavailable(Exception):
    pass


class Gate:
    """FIFO admission shared safely by threads/event loops in one process.

    No event-loop-bound semaphore is retained across the app's background workers,
    test clients or CLI asyncio.run invocations. Cancellation removes its ticket.
    """

    def __init__(self):
        self.lock = threading.Lock()
        self.waiters = deque()
        self.active = 0
        self.next_start = 0.0
        self.users = 0

    async def acquire(self, concurrency, capacity, timeout, interval):
        ticket = object()
        started = time.monotonic()
        with self.lock:
            if self.active < concurrency and not self.waiters and started >= self.next_start:
                self.active += 1
                self.next_start = started + interval
                return
            if len(self.waiters) >= capacity:
                raise QueueFull
            self.waiters.append(ticket)
        try:
            while True:
                with self.lock:
                    now = time.monotonic()
                    if now - started >= timeout:
                        raise QueueTimeout
                    if (
                        self.waiters[0] is ticket
                        and self.active < concurrency
                        and now >= self.next_start
                    ):
                        self.waiters.popleft()
                        self.active += 1
                        self.next_start = now + interval
                        return
                await asyncio.sleep(min(0.01, timeout))
        finally:
            with self.lock:
                if ticket in self.waiters:
                    self.waiters.remove(ticket)

    def release(self):
        with self.lock:
            self.active -= 1

    def cool_down(self, seconds):
        with self.lock:
            self.next_start = max(self.next_start, time.monotonic() + seconds)


def gate_for(provider, settings):
    field = {
        "groq": "groq_api_key",
        "openai": "openai_api_key",
        "openrouter": "openrouter_api_key",
        "claude": "anthropic_api_key",
        "iaedu": "iaedu_api_key",
    }.get(provider)
    credential = getattr(settings, field).get_secret_value() if field else ""
    # Only a process-salted digest stays in memory. Never persist or log it.
    scope = "\0".join(
        (settings.database_url.get_secret_value(), settings.database_schema, provider, credential)
    )
    key = hmac.new(_SALT, scope.encode(), hashlib.sha256).digest()
    with _LOCK:
        if key not in _GATES:
            if len(_GATES) >= 512:
                for old_key, old in list(_GATES.items()):
                    with old.lock:
                        if not old.users and old.next_start <= time.monotonic():
                            del _GATES[old_key]
                            break
                else:
                    raise QueueFull
            _GATES[key] = Gate()
        _GATES.move_to_end(key)
        _GATES[key].users += 1
        return _GATES[key]


def reported_usage(raw):
    """Provider-reported counts only: missing is never a fabricated zero/estimate."""
    raw = raw if isinstance(raw, dict) else {}
    return {key: raw[key] for key in TOKEN_FIELDS if type(raw.get(key)) is int and raw[key] >= 0}


class Attempt:
    def __init__(self, settings, provider, model, operation):
        self.settings = settings
        self.provider, self.model, self.operation = provider, model, operation
        self.id = str(uuid4())
        self.usage = {}
        self.store = None
        # WS3 T2: the signed-in user this call serves, if any; written with the first row only.
        self.owner = llm_owner.current()
        # I7: monotonic admission time and ms from it to the first visible streamed text.
        self.admitted = None
        self.first_output_ms = None

    def write(self, status, wait_ms=None, duration_ms=None, error=None):
        try:
            if self.store is None:
                if self.settings._usage_store is None:
                    self.settings._usage_store = Storage(
                        self.settings.database_url.get_secret_value(), self.settings.database_schema
                    )
                self.store = self.settings._usage_store
            self.store.record_llm_call(
                self.id,
                self.provider,
                self.model,
                self.operation,
                status,
                wait_ms,
                duration_ms,
                self.usage,
                error,
                self.first_output_ms,
                **({"owner": self.owner} if self.owner and status == "queued" else {}),
            )
        except Exception:
            # Never include exception text: a database error may carry credentials.
            LOG.error("LLM accounting unavailable; attempt %s", self.id)
            raise LedgerUnavailable from None

    def observe(self, reply, *, stream=False):
        if isinstance(reply, dict):
            reply = reply.get("raw")
        usage = reported_usage(getattr(reply, "usage_metadata", None))
        for key, value in usage.items():
            self.usage[key] = self.usage.get(key, 0) + value if stream else value

    def observe_output(self, chunk):
        """Record once when the first visible text arrives; reasoning-only chunks do not count."""
        if self.first_output_ms is not None or self.admitted is None:
            return
        if visible_text(getattr(chunk, "content", None)):
            self.first_output_ms = round((time.monotonic() - self.admitted) * 1000)


def visible_text(content):
    """True when a chunk carries answer text a user would see (string or text parts)."""
    if isinstance(content, str):
        return bool(content)
    if isinstance(content, list):
        return any(isinstance(part, dict) and part.get("text") for part in content)
    return False


@asynccontextmanager
async def attempt(settings, provider, model, operation):
    from app.providers import provider_error_code

    record = Attempt(settings, provider, model, operation)
    # Write queued intent before allowing any outbound inference. Synchronous short DB
    # transactions avoid cancellation leaving an unobserved background writer running.
    record.write("queued")
    started = time.monotonic()
    admitted = None
    gate = None
    try:
        gate = gate_for(provider, settings)
        await gate.acquire(
            settings.llm_concurrency,
            settings.llm_queue_capacity,
            settings.llm_queue_timeout_seconds,
            settings.llm_min_interval_seconds,
        )
        admitted = record.admitted = time.monotonic()
        record.write("running", round((admitted - started) * 1000))
        yield record
    except BaseException as exc:
        if isinstance(exc, (asyncio.CancelledError, GeneratorExit)):
            status, code = "cancelled", None
        elif isinstance(exc, (QueueFull, QueueTimeout)):
            status = "rejected"
            code = "provider_unavailable" if isinstance(exc, QueueFull) else "provider_timeout"
        else:
            status, code = "failed", provider_error_code(exc)
        if admitted is not None and gate is not None and code == "provider_rate_limit":
            gate.cool_down(settings.llm_rate_limit_cooldown_seconds)
        record.write(
            status,
            round(((admitted or time.monotonic()) - started) * 1000),
            round((time.monotonic() - admitted) * 1000) if admitted else 0,
            code,
        )
        raise
    else:
        record.write(
            "succeeded",
            round((admitted - started) * 1000),
            round((time.monotonic() - admitted) * 1000),
        )
    finally:
        if admitted is not None:
            gate.release()
        if gate is not None:
            with _LOCK:
                gate.users -= 1


class MeteredModel:
    """Plain completion/stream adapter; structured validation uses attempt directly."""

    def __init__(self, model, settings, provider, model_id):
        self.model, self.settings, self.provider, self.model_id = (
            model,
            settings,
            provider,
            model_id,
        )

    async def ainvoke(self, *args, **kwargs):
        async with attempt(self.settings, self.provider, self.model_id, "completion") as record:
            reply = await asyncio.wait_for(
                self.model.ainvoke(*args, **kwargs), timeout=self.settings.timeout_seconds
            )
            record.observe(reply)
            return reply

    async def astream(self, *args, **kwargs):
        async with attempt(self.settings, self.provider, self.model_id, "stream") as record:
            stream = self.model.astream(*args, **kwargs)
            try:
                async for chunk in stream:
                    record.observe(chunk, stream=True)
                    record.observe_output(chunk)
                    yield chunk
            finally:
                await stream.aclose()
