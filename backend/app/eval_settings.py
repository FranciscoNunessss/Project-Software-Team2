"""Configuration for explicit evaluation clients, never the production Groq quota."""

import os

from pydantic import SecretStr

from app.providers import Settings
from app.quality_eval import dev_key


def evaluation_settings(
    provider: str, *, environ: dict[str, str] | None = None, **overrides
) -> Settings:
    """Require the process evaluation key before loading any Groq configuration.

    Other providers retain their existing configuration. Groq ignores .env; explicit
    constructor values override production environment values in pydantic-settings.
    """
    key = dev_key(provider, dict(os.environ) if environ is None else environ)
    if key is not None:
        return Settings(
            _env_file=None,
            **{**overrides, "groq_api_key": SecretStr(key), "evaluations_worker": False},
        )
    return Settings(**overrides)
