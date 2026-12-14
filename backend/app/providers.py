import asyncio
from dataclasses import dataclass
from json import JSONDecodeError
from typing import Literal, Protocol

from pydantic import BaseModel, Field, PrivateAttr, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.assessment import ASSESSMENT_PROMPT
from app.models import Assessment, Dimension, Modality, Profile, ProfileWithQuality
from app.openrouter import BASE_URL as OPENROUTER_BASE_URL
from app.prompt_builder import active_rubric
from app.request_quality import demonstration_quality


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="ADAPTAI_", env_file=".env", extra="ignore")
    # I2 admission is process-local; these are operational caps, not provider quotas.
    llm_concurrency: int = Field(default=2, ge=1, le=64)
    llm_queue_capacity: int = Field(default=20, ge=0, le=10000)
    llm_queue_timeout_seconds: float = Field(default=30, gt=0, le=300)
    llm_min_interval_seconds: float = Field(default=0, ge=0, le=300)
    llm_rate_limit_cooldown_seconds: float = Field(default=30, ge=0, le=300)
    _usage_store: object = PrivateAttr(default=None)
    openai_model: str = ""
    openai_api_key: SecretStr = SecretStr("")
    openai_use_responses_api: bool = False
    claude_model: str = ""
    anthropic_api_key: SecretStr = SecretStr("")
    groq_model: str = "openai/gpt-oss-20b"
    groq_api_key: SecretStr = SecretStr("")
    # IAedu is a server-configured agent, selectable only in the chat. The channel
    # chooses its underlying model; no token quota or usage is reported by the API.
    iaedu_model: str = "gpt-5.5"
    iaedu_endpoint: str = ""
    iaedu_channel_id: str = ""
    iaedu_api_key: SecretStr = SecretStr("")
    # OpenRouter is never a project model: these fields only carry a user's personal
    # configuration (their own key and model) into the adapter.
    openrouter_model: str = ""
    openrouter_api_key: SecretStr = SecretStr("")
    ollama_model: str = ""
    ollama_base_url: str = "http://127.0.0.1:11434"
    # LM Studio's local OpenAI-compatible server. The address is server configuration only; it
    # can never be set by an API request.
    lmstudio_model: str = ""
    lmstudio_base_url: str = "http://127.0.0.1:1234/v1"
    # Set per request for a configuration that runs on its owner's client (ADR-015).
    lmstudio_relay_user: str = ""
    # Optional comma-separated lists of server models per provider (ADR-014), for example
    # ADAPTAI_GROQ_MODELS=openai/gpt-oss-20b,openai/gpt-oss-120b. The first one is the model
    # used by the analysis; the others can be chosen in the chat and recommended.
    openai_models: str = ""
    claude_models: str = ""
    groq_models: str = ""
    ollama_models: str = ""
    lmstudio_models: str = ""
    # Background evaluation of configured models (ADR-014); off in tests and scripts.
    evaluations_worker: bool = True
    # ADR-016 (Proposed): the individual view with consent stays off until the client confirms.
    team_member_view: bool = False
    # FR-30: each user's own cost against the top model. Off until the Privacy Policy says so.
    my_savings: bool = False
    # A second model that judges the open tasks of the quick test (app/judge.py). Both are needed;
    # the key is for evaluations only, never the production key. Empty: no judge, no quick test.
    judge_groq_api_key: SecretStr = SecretStr("")
    judge_model: str = ""
    # Days without activity after which a session is deleted (app/retention.py); 0 = never.
    retention_days: int = Field(default=0, ge=0)
    # The project's own OpenRouter key, only for evaluating models no public source rates
    # (ADR-014 A10, layer 3). Never used for chats or analyses. Empty: layer 3 is off.
    evaluation_openrouter_key: SecretStr = SecretStr("")
    # Calls a day with that key (OpenRouter's free models allow few without bought credit).
    evaluation_daily_calls: int = Field(default=50, ge=0)
    # Paid models with that key: off unless the account has credit; total spend cap in USD.
    evaluation_paid: bool = False
    evaluation_budget_usd: float = Field(default=5.0, ge=0)
    timeout_seconds: float = Field(default=30, gt=0, le=120)
    database_url: SecretStr = SecretStr("postgresql://adaptai:adaptai@127.0.0.1:55432/adaptai")
    database_schema: str = "adaptai"
    # Refuse to start when Row Level Security is off on any table (see docs/cloud-setup.md).
    require_rls: bool = False
    credentials_key_path: str = ""
    credentials_key: SecretStr = SecretStr("")
    session_days: int = Field(default=7, ge=1, le=30)
    cookie_secure: bool = False
    browser_origin: str = "http://127.0.0.1:8443"
    auth_mode: Literal["local", "supabase"] = "local"
    # On: the API refuses a user who has not accepted the current Privacy Policy (403).
    require_policy_acceptance: bool = True
    database_pool_size: int = Field(default=4, ge=0)
    supabase_url: str = ""
    supabase_publishable_key: SecretStr = SecretStr("")
    # Optional, backend only, never sent to a browser: used for one call, removing a user's
    # sign-in from Supabase Auth when that user deletes the account. Without it the
    # application data is still erased and the user is told the sign-in was kept.
    supabase_service_role_key: SecretStr = SecretStr("")


SERVER_MODEL_PROVIDERS = ("openai", "claude", "groq", "ollama", "lmstudio")


def server_models(settings: Settings, provider: str) -> list[str]:
    """The server's models for a provider: ``*_models`` when set, else the single ``*_model``."""
    if provider == "iaedu":
        return [settings.iaedu_model] if settings.iaedu_model else []
    if provider not in SERVER_MODEL_PROVIDERS:
        return []
    listed = [item.strip() for item in getattr(settings, f"{provider}_models").split(",")]
    listed = [item for item in listed if item]
    if listed:
        return list(dict.fromkeys(listed))
    single = getattr(settings, f"{provider}_model")
    return [single] if single else []


def with_server_models(settings: Settings) -> Settings:
    """Settings whose ``*_model`` is the first of ``*_models`` when a list is given."""
    update = {
        f"{provider}_model": server_models(settings, provider)[0]
        for provider in SERVER_MODEL_PROVIDERS
        if getattr(settings, f"{provider}_models").strip() and server_models(settings, provider)
    }
    return settings.model_copy(update=update) if update else settings


class AssessmentProvider(Protocol):
    async def assess(self, task: str) -> Assessment: ...


class ProviderFailure(Exception):
    def __init__(self, code: str):
        self.code = code


class DemonstrationProvider:
    async def assess(self, task: str) -> Assessment:
        words = len(task.split())
        unknown = Dimension(
            score=None,
            confidence="undetermined",
            evidence="A word-count demonstration cannot determine this semantic dimension.",
        )
        return Assessment(
            profile=Profile(
                reasoning=unknown,
                context=Dimension(
                    score=1 if words < 80 else 2 if words < 300 else 3,
                    confidence="low",
                    evidence=f"Size proxy: {words} submitted words; not semantic context.",
                ),
                ambiguity=unknown,
                domain=unknown,
                risk=unknown,
                tools=unknown,
                modality=Modality(
                    required=None,
                    confidence="undetermined",
                    evidence="Submission format does not establish execution modalities.",
                ),
                explanation="Local demonstration only. Semantic dimensions remain undetermined; "
                "the context score is an unvalidated word-count proxy.",
                request_quality=demonstration_quality(task)
                if active_rubric().request_quality is not None
                else None,
            )
        )


@dataclass(frozen=True)
class RoleParameters:
    temperature: float | None
    max_tokens: int
    responses_max_tokens: int


# Per-role generation parameters. A temperature of None means "do not send one".
ROLE_PARAMETERS: dict[str, RoleParameters] = {
    "assessment": RoleParameters(temperature=None, max_tokens=2048, responses_max_tokens=4096),
    "coach": RoleParameters(temperature=0, max_tokens=1600, responses_max_tokens=1600),
    "educator": RoleParameters(temperature=None, max_tokens=4096, responses_max_tokens=4096),
}

_STATUS_CODES = {
    401: "provider_authentication",
    402: "provider_insufficient_credits",
    403: "provider_authentication",
    429: "provider_rate_limit",
    400: "provider_unsupported_request",
    404: "provider_model_unavailable",
}

# (provider, model) pairs that answered HTTP 400 to a request carrying a temperature and then
# succeeded without one. Per process and best effort: unbounded but tiny (one entry per
# configured model); concurrent first requests may each pay one retry before it is filled.
_TEMPERATURE_REFUSED: set[tuple[str, str]] = set()


def _invalid_generation(exc: BaseException) -> bool:
    """Groq answers HTTP 400 ``json_validate_failed`` when the model's own JSON breaks the
    schema. It is intermittent model output, not an unsupported request."""
    body = getattr(exc, "body", None)
    error = body.get("error", body) if isinstance(body, dict) else None
    return (
        getattr(exc, "status_code", None) == 400
        and isinstance(error, dict)
        and error.get("code") == "json_validate_failed"
    )


def provider_error_code(exc: BaseException) -> str:
    """Map any provider-side exception to the application's error code."""
    from anthropic import APITimeoutError as AnthropicTimeoutError
    from langchain_core.exceptions import OutputParserException
    from openai import APITimeoutError as OpenAITimeoutError
    from openai import LengthFinishReasonError
    from pydantic import ValidationError

    if isinstance(exc, ProviderFailure):
        return exc.code
    from app.llm_runtime import LedgerUnavailable, QueueFull, QueueTimeout

    if isinstance(exc, QueueFull):
        # Local backpressure is not a provider quota event: do not quarantine the
        # model for an hour through limits.mark (ADR-014 A11).
        return "provider_unavailable"
    if isinstance(exc, QueueTimeout):
        return "provider_timeout"
    if isinstance(exc, LedgerUnavailable):
        return "provider_unavailable"
    # The relay (ADR-015) raises its own codes, and the OpenAI client wraps them.
    from app.relay import RelayError

    cause: BaseException | None = exc
    for _ in range(6):
        if isinstance(cause, RelayError):
            return cause.code
        cause = cause.__cause__ or cause.__context__ if cause else None
    if isinstance(exc, (TimeoutError, OpenAITimeoutError, AnthropicTimeoutError)):
        return "provider_timeout"
    if getattr(exc, "status_code", None) == 404 and "No endpoints found" in str(exc):
        # OpenRouter: no endpoint of the chosen model supports the strict JSON schema.
        return "model_not_compatible"
    if isinstance(exc, LengthFinishReasonError):
        # The model spent its whole output budget (typically reasoning) before the JSON ended.
        return "provider_output_truncated"
    if isinstance(exc, (ValidationError, OutputParserException, JSONDecodeError)):
        return "invalid_provider_output"
    if _invalid_generation(exc):
        return "invalid_provider_output"
    return _STATUS_CODES.get(getattr(exc, "status_code", None), "provider_unavailable")


def _model_id(provider: str, settings: Settings) -> str:
    return {
        "openai": settings.openai_model,
        "groq": settings.groq_model,
        "openrouter": settings.openrouter_model,
        "claude": settings.claude_model,
        "ollama": settings.ollama_model,
        "lmstudio": settings.lmstudio_model,
        "iaedu": settings.iaedu_model,
    }[provider]


def _build_model(
    provider: str,
    settings: Settings,
    max_tokens: int,
    temperature: float | None,
    *,
    structured: bool = False,
):
    """``structured`` is true only for the assessment calls (strict JSON schema), never the chat."""
    use_responses = provider == "openai" and settings.openai_use_responses_api
    sampling = {} if temperature is None else {"temperature": temperature}
    if provider in {"openai", "groq", "openrouter"}:
        from langchain_openai import ChatOpenAI

        from app.llm_runtime import groq_stream_model

        key, base_url = {
            "openai": (settings.openai_api_key, None),
            "groq": (settings.groq_api_key, "https://api.groq.com/openai/v1"),
            "openrouter": (settings.openrouter_api_key, OPENROUTER_BASE_URL),
        }[provider]
        model_class = (
            groq_stream_model(ChatOpenAI) if provider == "groq" and not structured else ChatOpenAI
        )
        return model_class(
            model=_model_id(provider, settings),
            api_key=key.get_secret_value(),
            base_url=base_url,
            max_retries=0,
            timeout=settings.timeout_seconds,
            max_tokens=max_tokens,
            use_responses_api=use_responses,
            **({"store": False, "reasoning_effort": "low"} if use_responses else {}),
            **(
                # The assessment needs the strict JSON schema: require_parameters keeps OpenRouter
                # to endpoints that support it instead of silently ignoring the schema. The chat
                # is plain text and never sends it, so a model that cannot do structured output
                # still answers there.
                {"extra_body": {"provider": {"require_parameters": True}}}
                if provider == "openrouter" and structured
                else {}
            ),
            **sampling,
        )
    if provider == "claude":
        from langchain_anthropic import ChatAnthropic

        return ChatAnthropic(
            model=settings.claude_model,
            api_key=settings.anthropic_api_key.get_secret_value(),
            max_tokens=max_tokens,
            max_retries=0,
            timeout=settings.timeout_seconds,
            **sampling,
        )
    if provider == "lmstudio":
        from langchain_openai import ChatOpenAI

        relayed = {}
        if settings.lmstudio_relay_user:
            # ADR-015: the model runs on the owner's machine; the request goes through their client.
            from app.relay import relay_client

            relayed = {
                "http_async_client": relay_client(
                    settings.lmstudio_relay_user, settings.timeout_seconds
                )
            }
        return ChatOpenAI(
            model=settings.lmstudio_model,
            api_key="lm-studio",  # LM Studio ignores the key but the client requires one
            base_url=settings.lmstudio_base_url,
            max_retries=0,
            timeout=settings.timeout_seconds,
            max_tokens=max_tokens,
            use_responses_api=False,  # LM Studio serves Chat Completions
            **relayed,
            **sampling,
        )
    from langchain_ollama import ChatOllama

    return ChatOllama(
        model=settings.ollama_model,
        base_url=settings.ollama_base_url,
        num_predict=max_tokens,
        **sampling,
    )


def chat_model(provider: str, settings: Settings, max_tokens: int):
    """A plain chat model for free-text answers (optional chat module, ADR-011)."""
    from app.llm_runtime import MeteredModel

    if provider == "iaedu":
        from app.iaedu import IAeduChat

        model = IAeduChat(settings)
    else:
        model = _build_model(provider, settings, max_tokens, None)
    return MeteredModel(
        model,
        settings,
        provider,
        _model_id(provider, settings),
    )


async def _invoke(
    provider: str,
    settings: Settings,
    schema: type[BaseModel],
    prompt: list[tuple[str, str]],
    max_tokens: int,
    temperature: float | None,
) -> tuple[dict, dict[str, int] | None]:
    from langsmith import tracing_context

    use_responses = provider == "openai" and settings.openai_use_responses_api
    model = _build_model(provider, settings, max_tokens, temperature, structured=True)
    structured_options = {"include_raw": True}
    if provider in {"groq", "openrouter"} or use_responses:
        structured_options.update(method="json_schema", strict=True)
    elif provider in {"claude", "lmstudio"}:
        structured_options.update(method="json_schema")
    from app.llm_runtime import attempt

    async with attempt(settings, provider, _model_id(provider, settings), "structured") as record:
        with tracing_context(enabled=False):
            result = await asyncio.wait_for(
                model.with_structured_output(schema, **structured_options).ainvoke(prompt),
                timeout=settings.timeout_seconds,
            )
        record.observe(result)
        parsed = result.get("parsed")
        if result.get("parsing_error") or parsed is None:
            raise ProviderFailure("invalid_provider_output")
        raw_usage = getattr(result.get("raw"), "usage_metadata", None)
        usage = (
            None
            if raw_usage is None
            else {
                key: raw_usage[key]
                for key in ("input_tokens", "output_tokens", "total_tokens")
                if isinstance(raw_usage.get(key), int)
            }
        )
        # Validate inside the mapped region so schema violations become invalid_provider_output.
        return schema.model_validate(parsed).model_dump(), usage


async def structured_call(
    provider: str,
    settings: Settings,
    schema: type[BaseModel],
    system: str,
    human: str,
    role: Literal["assessment", "coach", "educator"],
) -> tuple[dict, dict[str, int] | None]:
    """Run one structured-output call and return ``(parsed, usage)``.

    Every failure surfaces as ``ProviderFailure`` with a code from ``provider_error_code``,
    raised ``from None`` so no provider response body is ever chained.

    Any HTTP 400 on a request that carried a temperature triggers exactly one retry without
    it (worst case 2x ``timeout_seconds``). If that retry succeeds, temperature is disabled
    for that (provider, model) for the rest of the process. Groq's ``json_validate_failed``
    (the model's JSON broke the schema) is retried once as it was; a second failure is
    ``invalid_provider_output``. At most one retry per call either way.
    """
    if (
        provider not in {"openai", "groq", "openrouter", "claude", "ollama", "lmstudio"}
        or role not in ROLE_PARAMETERS
    ):
        raise ProviderFailure("unsupported_provider")
    parameters = ROLE_PARAMETERS[role]
    use_responses = provider == "openai" and settings.openai_use_responses_api
    max_tokens = parameters.responses_max_tokens if use_responses else parameters.max_tokens
    key = (provider, _model_id(provider, settings))
    temperature = None if use_responses or key in _TEMPERATURE_REFUSED else parameters.temperature
    prompt = [("system", system), ("human", human)]
    try:
        return await _invoke(provider, settings, schema, prompt, max_tokens, temperature)
    except Exception as exc:
        if _invalid_generation(exc):
            # Intermittent invalid JSON from the model: the same request usually succeeds.
            retry_temperature, refused = temperature, False
        elif temperature is not None and getattr(exc, "status_code", None) == 400:
            # The model rejected the request while a temperature was set: retry without it.
            retry_temperature, refused = None, True
        else:
            raise ProviderFailure(provider_error_code(exc)) from None
    try:
        result = await _invoke(provider, settings, schema, prompt, max_tokens, retry_temperature)
    except Exception as exc:
        raise ProviderFailure(provider_error_code(exc)) from None
    if refused:
        _TEMPERATURE_REFUSED.add(key)
    return result


class LangChainProvider:
    def __init__(self, provider: str, settings: Settings):
        self.provider = provider
        self.settings = settings

    async def assess(self, task: str) -> Assessment:
        # rubric-2.2 and later also ask for request quality (WS4 L1), in the same call.
        asks_quality = active_rubric().request_quality is not None
        schema = ProfileWithQuality if asks_quality else Profile
        parsed, usage = await structured_call(
            self.provider, self.settings, schema, ASSESSMENT_PROMPT, task, "assessment"
        )
        if not asks_quality:
            # Profile keeps request_quality optional (stored analyses may carry it), so its schema
            # still offers the field and a model sometimes fills it in unasked. Without the rubric's
            # request-quality anchors those scores grade nothing: drop them, or a few random tasks
            # count as assessed and My progress shows a radar with no levels.
            parsed = {**parsed, "request_quality": None}
        return Assessment(profile=Profile.model_validate(parsed), usage=usage)
