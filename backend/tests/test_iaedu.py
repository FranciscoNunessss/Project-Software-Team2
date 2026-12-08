"""IAedu's documented wire contract, with synthetic credentials and no real inference."""

import asyncio
import json
from email.parser import BytesParser
from email.policy import default
from uuid import UUID

import httpx
import pytest
from app import iaedu
from app.providers import ProviderFailure, Settings


def settings(**overrides):
    values = {
        "iaedu_endpoint": "https://agent.example.invalid/messages",
        "iaedu_channel_id": "synthetic-channel",
        "iaedu_api_key": "synthetic-iaedu-key",
    }
    return Settings(_env_file=None, **(values | overrides))


def mock_http(monkeypatch, handler):
    original = httpx.AsyncClient

    def factory(**kwargs):
        assert kwargs["follow_redirects"] is False
        return original(**kwargs, transport=httpx.MockTransport(handler))

    monkeypatch.setattr(iaedu.httpx, "AsyncClient", factory)


def events(*items):
    return "\n".join(json.dumps(item) for item in items) + "\n"


@pytest.mark.parametrize(
    "values",
    [
        {"iaedu_endpoint": ""},
        {"iaedu_endpoint": "http://agent.example.invalid/messages"},
        {"iaedu_endpoint": "https://user:password@agent.example.invalid/messages"},
        {"iaedu_endpoint": "https://agent.example.invalid/messages?key=private"},
        {"iaedu_endpoint": "https://[invalid"},
        {"iaedu_channel_id": ""},
        {"iaedu_api_key": ""},
        {"iaedu_model": ""},
    ],
)
def test_incomplete_or_unsafe_configuration_is_disabled(values):
    assert not iaedu.configured(settings(**values))


async def test_multipart_history_is_explicit_and_each_call_gets_a_new_thread(monkeypatch):
    forms = []

    async def handler(request):
        assert request.url == settings().iaedu_endpoint
        assert request.headers["x-api-key"] == "synthetic-iaedu-key"
        body = await request.aread()
        parsed = BytesParser(policy=default).parsebytes(
            f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode() + body
        )
        forms.append(
            {
                part.get_param("name", header="content-disposition"): part.get_payload(
                    decode=True
                ).decode("utf-8")
                for part in parsed.iter_parts()
            }
        )
        return httpx.Response(
            200,
            text=events(
                {"type": "start"},
                {"type": "token", "content": "Olá"},
                {"type": "token", "content": "!"},
                {"type": "message", "content": "Olá!"},
                {"type": "done"},
            ),
        )

    mock_http(monkeypatch, handler)
    model = iaedu.IAeduChat(settings())
    history = [("system", "Be concise."), ("human", "Earlier"), ("ai", "Answer"), ("human", "Olá")]
    for _ in range(2):
        reply = await model.ainvoke(history)
        assert reply.content == "Olá!"  # message event never duplicates streamed tokens
        assert reply.usage_metadata is None
    assert set(forms[0]) == {"channel_id", "thread_id", "user_info", "message"}
    assert forms[0]["user_info"] == "{}"  # no account identity goes to IAedu
    assert forms[0]["channel_id"] == "synthetic-channel"
    assert "system:\nBe concise." in forms[0]["message"]
    assert "human:\nEarlier\n\nai:\nAnswer\n\nhuman:\nOlá" in forms[0]["message"]
    assert UUID(forms[0]["thread_id"]) != UUID(forms[1]["thread_id"])


class TwoChunks(httpx.AsyncByteStream):
    def __init__(self):
        self.allow_second = asyncio.Event()
        self.closed = False

    async def __aiter__(self):
        yield events({"type": "token", "content": "First"}).encode()
        await self.allow_second.wait()
        yield events({"type": "token", "content": " second"}, {"type": "done"}).encode()

    async def aclose(self):
        self.closed = True


async def test_first_text_arrives_before_the_rest_and_stop_closes_http(monkeypatch):
    wire = TwoChunks()
    mock_http(monkeypatch, lambda _: httpx.Response(200, stream=wire))
    stream = iaedu.IAeduChat(settings()).astream([("human", "Hello")])
    first = await asyncio.wait_for(anext(stream), 1)
    assert first.content == "First" and not wire.allow_second.is_set()
    await stream.aclose()
    assert wire.closed


@pytest.mark.parametrize(
    "status,code",
    [
        (401, "provider_authentication"),
        (403, "provider_authentication"),
        (402, "provider_insufficient_credits"),
        (429, "provider_rate_limit"),
        (404, "provider_model_unavailable"),
        (500, "provider_unavailable"),
        (302, "provider_unavailable"),
    ],
)
async def test_http_errors_are_sanitized_and_not_retried(monkeypatch, status, code):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(
            status,
            text="private upstream body synthetic-iaedu-key",
            headers={"Location": "https://elsewhere.example.invalid"},
        )

    mock_http(monkeypatch, handler)
    with pytest.raises(ProviderFailure) as caught:
        await iaedu.IAeduChat(settings()).ainvoke([("human", "Private task")])
    assert caught.value.code == code
    assert "private upstream" not in str(caught.value)
    assert "synthetic-iaedu-key" not in str(caught.value)
    assert len(calls) == 1


@pytest.mark.parametrize(
    "body,code",
    [
        ("not-json\n", "invalid_provider_output"),
        ("[]\n", "invalid_provider_output"),
        (events({"type": "token", "content": {"text": "bad"}}), "invalid_provider_output"),
        (events({"type": "error", "message": "private error"}), "provider_unavailable"),
        (events({"type": "done"}), "empty_answer"),
        (events({"type": "token", "content": "Interrupted"}), "provider_unavailable"),
    ],
)
async def test_invalid_or_empty_stream_is_an_explicit_failure(monkeypatch, body, code):
    mock_http(monkeypatch, lambda _: httpx.Response(200, text=body))
    with pytest.raises(ProviderFailure) as caught:
        await iaedu.IAeduChat(settings()).ainvoke([("human", "Hello")])
    assert caught.value.code == code


async def test_overall_deadline_closes_a_stream_that_never_finishes(monkeypatch):
    wire = TwoChunks()
    mock_http(monkeypatch, lambda _: httpx.Response(200, stream=wire))
    with pytest.raises(ProviderFailure) as caught:
        await iaedu.IAeduChat(settings(timeout_seconds=0.05)).ainvoke([("human", "Hello")])
    assert caught.value.code == "provider_timeout"
    assert wire.closed


async def test_missing_configuration_never_sends_a_request(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("incomplete configuration must not send a request")

    monkeypatch.setattr(iaedu.httpx, "AsyncClient", forbidden)
    with pytest.raises(ProviderFailure, match="provider_not_configured"):
        await iaedu.IAeduChat(settings(iaedu_api_key="")).ainvoke([("human", "Hello")])


async def test_output_is_bounded_even_without_an_upstream_token_limit(monkeypatch):
    monkeypatch.setattr(iaedu, "MAX_OUTPUT_CHARS", 4)
    mock_http(
        monkeypatch,
        lambda _: httpx.Response(
            200,
            text=events(
                {"type": "token", "content": "Too long"},
                {"type": "done"},
            ),
        ),
    )
    with pytest.raises(ProviderFailure, match="provider_output_truncated"):
        await iaedu.IAeduChat(settings()).ainvoke([("human", "Hello")])
