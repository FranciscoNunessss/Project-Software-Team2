"""IAedu's agent API, used only for explicitly selected chat answers.

Wire format: https://docs.iaedu.pt/books/funcionalidade-api/page/exemplo-python
The configured agent chooses its model; this endpoint is not the OpenAI API.
"""

import asyncio
import json
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from langchain_core.messages import AIMessage, AIMessageChunk

from app.providers import ProviderFailure

MAX_OUTPUT_CHARS = 100_000
MAX_EVENT_CHARS = 200_000


def configured(settings) -> bool:
    try:
        endpoint = urlsplit(settings.iaedu_endpoint)
    except ValueError:
        return False
    return bool(
        endpoint.scheme == "https"
        and endpoint.hostname
        and not endpoint.username
        and not endpoint.password
        and not endpoint.query
        and not endpoint.fragment
        and settings.iaedu_channel_id.strip()
        and settings.iaedu_api_key.get_secret_value().strip()
        and settings.iaedu_model.strip()
    )


class IAeduChat:
    """One isolated upstream thread per call; history is supplied explicitly by AdaptAI."""

    def __init__(self, settings):
        self.settings = settings

    async def astream(self, messages):
        if not configured(self.settings):
            raise ProviderFailure("provider_not_configured")
        # IAedu has a single message field, not separate system/history fields.
        message = "\n\n".join(f"{role}:\n{text}" for role, text in messages)
        files = {
            "channel_id": (None, self.settings.iaedu_channel_id),
            "thread_id": (None, str(uuid4())),
            "user_info": (None, "{}"),
            "message": (None, message),
        }
        try:
            # An overall deadline also bounds streams that keep sending empty/metadata events.
            async with asyncio.timeout(self.settings.timeout_seconds):
                async with httpx.AsyncClient(
                    timeout=self.settings.timeout_seconds, follow_redirects=False
                ) as client:
                    async with client.stream(
                        "POST",
                        self.settings.iaedu_endpoint,
                        headers={"x-api-key": self.settings.iaedu_api_key.get_secret_value()},
                        files=files,
                    ) as response:
                        if response.status_code != 200:
                            code = {
                                401: "provider_authentication",
                                403: "provider_authentication",
                                402: "provider_insufficient_credits",
                                429: "provider_rate_limit",
                                404: "provider_model_unavailable",
                            }.get(response.status_code, "provider_unavailable")
                            raise ProviderFailure(code)
                        output_size = 0
                        finished = False
                        async for line in response.aiter_lines():
                            if not line.strip():
                                continue
                            if len(line) > MAX_EVENT_CHARS:
                                raise ProviderFailure("invalid_provider_output")
                            try:
                                event = json.loads(line)
                            except ValueError:
                                raise ProviderFailure("invalid_provider_output") from None
                            if not isinstance(event, dict):
                                raise ProviderFailure("invalid_provider_output")
                            kind = event.get("type")
                            if kind == "error":
                                # Never copy agent messages, which may contain private content.
                                raise ProviderFailure("provider_unavailable")
                            if kind == "done":
                                finished = True
                                break
                            if kind != "token":
                                continue
                            text = event.get("content")
                            if not isinstance(text, str):
                                raise ProviderFailure("invalid_provider_output")
                            output_size += len(text)
                            if output_size > MAX_OUTPUT_CHARS:
                                raise ProviderFailure("provider_output_truncated")
                            if text:
                                # IAedu reports no token usage. Leave it unknown in the ledger.
                                yield AIMessageChunk(content=text)
                        if not output_size:
                            raise ProviderFailure("empty_answer")
                        if not finished:
                            raise ProviderFailure("provider_unavailable")
        except (TimeoutError, httpx.TimeoutException):
            raise ProviderFailure("provider_timeout") from None
        except httpx.HTTPError:
            raise ProviderFailure("provider_unavailable") from None

    async def ainvoke(self, messages):
        parts = [chunk.content async for chunk in self.astream(messages)]
        return AIMessage(content="".join(parts))
