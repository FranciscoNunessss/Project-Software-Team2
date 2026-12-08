"""User-scoped model configurations and a bounded, deterministic Auto selector."""

import json
import os
from pathlib import Path
from typing import Literal
from uuid import uuid4

from cryptography.fernet import Fernet, InvalidToken
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator

from app.accounts import AuthenticatedUser
from app.openrouter import BASE_URL as OPENROUTER_BASE_URL
from app.providers import (
    Settings,
    chat_model,
    provider_error_code,
    server_models,
)
from app.recommendation import Option
from app.storage import Storage

PROVIDERS = ("openai", "claude", "groq", "openrouter", "ollama", "lmstudio", "iaedu")
# Run on the backend machine: no API key, and nothing leaves it.
LOCAL_PROVIDERS = {"ollama", "lmstudio"}
# Providers whose server models give a strict JSON answer for the task assessment (A11).
ASSESSMENT_PROVIDERS = ("groq", "openai", "claude")
LABELS = {
    "openai": "OpenAI / Codex",
    "claude": "Claude",
    "groq": "Groq",
    "openrouter": "OpenRouter",
    "ollama": "Ollama",
    "lmstudio": "LM Studio",
    "iaedu": "IAedu",
}
MODEL_FIELDS = {
    "openai": "openai_model",
    "claude": "claude_model",
    "groq": "groq_model",
    "openrouter": "openrouter_model",
    "ollama": "ollama_model",
    "lmstudio": "lmstudio_model",
    "iaedu": "iaedu_model",
}
KEY_FIELDS = {
    "openai": "openai_api_key",
    "claude": "anthropic_api_key",
    "groq": "groq_api_key",
    "openrouter": "openrouter_api_key",
}


class Configuration(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    label: str = Field(min_length=1, max_length=80)
    provider: Literal["openai", "claude", "groq", "openrouter", "ollama", "lmstudio"]
    # OpenRouter (a catalogue behind one key): the model is only the default and may be
    # empty; the user picks any model in the chat. Every other provider needs it.
    model: str = Field(default="", max_length=200, pattern=r"^$|^[A-Za-z0-9][A-Za-z0-9._:/@+\-]*$")
    api_key: SecretStr | None = Field(default=None, max_length=4096)
    responses_api: bool = False
    enabled: bool = True
    is_default: bool = False
    # ADR-015: "client" runs the model on the owner's machine through their VS Code extension.
    execution: Literal["server", "client"] = "server"

    @model_validator(mode="after")
    def model_needed(self):
        if not self.model and self.provider != "openrouter":
            raise ValueError("model is required for this provider")
        if self.execution == "client" and self.provider != "lmstudio":
            raise ValueError("only LM Studio can run on the client")
        return self

    @field_validator("api_key")
    @classmethod
    def valid_key(cls, value):
        if value and any(char.isspace() for char in value.get_secret_value()):
            raise ValueError("API key must not contain whitespace")
        return value


def public_config(row):
    return {key: row[key] for key in ("id", "label", "provider", "model", "created_at")} | {
        "has_key": bool(row["key_ciphertext"]),
        "responses_api": bool(row["responses_api"]),
        "enabled": bool(row["enabled"]),
        "is_default": bool(row["is_default"]),
        "execution": row["execution"],
        "external": row["provider"] not in LOCAL_PROVIDERS,
        "source": "personal",
    }


class ModelConfigurations:
    def __init__(self, store: Storage, settings: Settings):
        self.store = store
        self.settings = settings
        self.key_path = Path(
            settings.credentials_key_path or "backend/data/adaptai.credentials.key"
        )

    def cipher(self, *, create=False):
        if self.settings.credentials_key.get_secret_value():
            try:
                return Fernet(self.settings.credentials_key.get_secret_value().encode())
            except ValueError:
                raise HTTPException(503, "credentials_key_unavailable") from None
        if not self.key_path.exists() and create:
            with self.store.connect() as db:
                if db.execute(
                    "SELECT 1 FROM llm_configs WHERE key_ciphertext IS NOT NULL"
                ).fetchone():
                    raise HTTPException(503, "credentials_key_missing")
            self.key_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                descriptor = os.open(self.key_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                with os.fdopen(descriptor, "wb") as stream:
                    stream.write(Fernet.generate_key())
            except FileExistsError:
                pass
        try:
            return Fernet(self.key_path.read_bytes())
        except (OSError, ValueError):
            raise HTTPException(503, "credentials_key_unavailable") from None

    def owned(self, user_id, identifier):
        with self.store.connect() as db:
            row = db.execute(
                "SELECT * FROM llm_configs WHERE id=%s AND user_id=%s", (identifier, user_id)
            ).fetchone()
        if not row:
            raise HTTPException(404, "configuration_not_found")
        return dict(row)

    def list(self, user_id):
        with self.store.connect() as db:
            return [
                public_config(row)
                for row in db.execute(
                    "SELECT * FROM llm_configs WHERE user_id=%s ORDER BY created_at,sequence_id",
                    (user_id,),
                )
            ]

    def save(self, user_id, body, identifier=None):
        previous = self.owned(user_id, identifier) if identifier else None
        identifier = identifier or str(uuid4())
        encrypted = (
            previous["key_ciphertext"]
            if previous and previous["provider"] == body.provider
            else None
        )
        supplied = body.api_key.get_secret_value() if body.api_key else ""
        if body.provider in LOCAL_PROVIDERS:
            encrypted = None
        elif supplied:
            encrypted = (
                self.cipher(create=True)
                .encrypt(
                    json.dumps({"user_id": user_id, "id": identifier, "key": supplied}).encode()
                )
                .decode()
            )
        if body.provider not in LOCAL_PROVIDERS and not encrypted:
            raise HTTPException(422, "api_key_required")
        if body.is_default and not body.enabled:
            raise HTTPException(422, "default_must_be_enabled")
        with self.store.connect() as db:
            self.store.lock_user(db, user_id)
            if body.is_default:
                db.execute("UPDATE llm_configs SET is_default=0 WHERE user_id=%s", (user_id,))
            if previous:
                cursor = db.execute(
                    """UPDATE llm_configs SET label=%s,provider=%s,model=%s,key_ciphertext=%s,
                       responses_api=%s,enabled=%s,is_default=%s,execution=%s
                       WHERE id=%s AND user_id=%s""",
                    (
                        body.label,
                        body.provider,
                        body.model,
                        encrypted,
                        int(body.responses_api),
                        int(body.enabled),
                        int(body.is_default),
                        body.execution,
                        identifier,
                        user_id,
                    ),
                )
                if cursor.rowcount != 1:
                    raise HTTPException(404, "configuration_not_found")
            else:
                db.execute(
                    """INSERT INTO llm_configs(id,user_id,label,provider,model,key_ciphertext,
                       responses_api,enabled,is_default,execution)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                    (
                        identifier,
                        user_id,
                        body.label,
                        body.provider,
                        body.model,
                        encrypted,
                        int(body.responses_api),
                        int(body.enabled),
                        int(body.is_default),
                        body.execution,
                    ),
                )
        return public_config(self.owned(user_id, identifier))

    def configured_settings(self, row):
        update = {MODEL_FIELDS[row["provider"]]: row["model"]}
        if row["provider"] not in LOCAL_PROVIDERS:
            try:
                decrypted = json.loads(self.cipher().decrypt(row["key_ciphertext"].encode()))
                if decrypted["user_id"] != row["user_id"] or decrypted["id"] != row["id"]:
                    raise ValueError("Mismatched credential owner")
                update[KEY_FIELDS[row["provider"]]] = SecretStr(decrypted["key"])
            except (InvalidToken, ValueError, KeyError, TypeError, AttributeError):
                raise HTTPException(503, "credentials_unavailable") from None
        update["openai_use_responses_api"] = bool(row["responses_api"])
        if row.get("execution") == "client" and row["provider"] == "lmstudio":
            update["lmstudio_relay_user"] = row["user_id"]
        return self.settings.model_copy(update=update)

    def resolve(self, user_id, body, enabled):
        identifier = body.configuration_id
        automatic = body.provider == "auto" and not identifier
        if automatic:
            if not enabled.get("groq"):
                raise HTTPException(409, "project_default_not_configured")
            identifier = "server:groq"
        if identifier and not identifier.startswith("server:"):
            row = self.owned(user_id, identifier)
            if not row["enabled"]:
                raise HTTPException(409, "configuration_disabled")
            return row["provider"], self.configured_settings(row), row["model"], identifier
        provider = identifier.removeprefix("server:") if identifier else body.provider
        model_name = None
        if ":" in provider:
            # server:<provider>:<model>, one of the server's listed models (ADR-014).
            provider, model_name = provider.split(":", 1)
            if model_name not in server_models(self.settings, provider):
                raise HTTPException(404, "configuration_not_found")
        if provider not in {"demo", *PROVIDERS}:
            raise HTTPException(404, "configuration_not_found")
        if model_name is not None:
            settings = self.settings.model_copy(update={MODEL_FIELDS[provider]: model_name})
            return provider, settings, model_name, f"server:{provider}:{model_name}"
        return (
            provider,
            self.settings,
            (getattr(self.settings, MODEL_FIELDS[provider]) if provider != "demo" else None),
            "server:" + provider,
        )

    def server_options(self, enabled) -> "list[dict]":
        """One entry per server model; the first model of a provider keeps ``server:<p>``."""
        result = []
        for key in (
            "groq",
            "openrouter",
            "openai",
            "claude",
            "ollama",
            "lmstudio",
            "iaedu",
            "demo",
        ):
            if not enabled.get(key):
                continue
            models = server_models(self.settings, key) if key != "demo" else [None]
            if key != "demo" and not models:
                models = [getattr(self.settings, MODEL_FIELDS[key]) or None]
            for index, model in enumerate(models):
                result.append(
                    {
                        "id": "server:" + key if index == 0 else f"server:{key}:{model}",
                        "provider": key,
                        "label": LABELS.get(key, "Demonstration"),
                        "model": model,
                        "external": key != "demo" and key not in LOCAL_PROVIDERS,
                        "source": "server",
                    }
                )
        return result

    def assessment_chain(self, enabled) -> "list[dict]":
        """The project's models that assess tasks, in order (ADR-014 A11).

        The analysis always uses these, never the chat model: it needs a strict JSON answer
        that only some models give, and the same assessor keeps every analysis comparable.
        The first is the default; the next ones answer when it hits a limit or fails.
        """
        return [
            item
            for item in self.server_options(enabled)
            if item["provider"] in ASSESSMENT_PROVIDERS and item["model"]
        ]

    def send_options(self, user_id, enabled) -> "list[Option]":
        """Every model the user can send to, for the recommendation (available_cards)."""
        personal = [item for item in self.list(user_id) if item["enabled"]]
        with self.store.connect() as db:
            picked = db.execute(
                "SELECT configuration_id,model FROM user_models WHERE user_id=%s", (user_id,)
            ).fetchall()
        by_id = {item["id"]: item for item in personal}
        # Models picked from OpenRouter's catalogue with an enabled configuration (ADR-014).
        extra = [
            Option(
                provider="openrouter",
                model=row["model"],
                configuration_id=row["configuration_id"],
                label=f"{by_id[row['configuration_id']]['label']} · {row['model']}",
            )
            for row in picked
            if row["configuration_id"] in by_id
            and by_id[row["configuration_id"]]["model"] != row["model"]
        ]
        return extra + [
            Option(
                provider=item["provider"],
                model=item["model"],
                configuration_id=item["id"],
                label=f"{item['label']} · {item['model']}" if item["model"] else item["label"],
            )
            for item in [*self.server_options(enabled), *personal]
            # IAedu is only a manual chat choice: its configured agent is not part
            # of the comparison or the analysis's list of unrated models.
            if item["provider"] not in {"demo", "iaedu"} and item["model"]
        ]


def install_routes(app: FastAPI, configurations: ModelConfigurations, enabled):
    @app.get("/api/llm-configs")
    def list_configs(user: AuthenticatedUser):
        return configurations.list(user["id"])

    async def evaluate(user_id: str, saved: dict) -> dict:
        # A new or changed model is evaluated (or waits for consent) right away (ADR-014).
        hook = getattr(app.state, "on_configuration_saved", None)
        if hook is not None:
            await hook(user_id, saved)
        return saved

    @app.post("/api/llm-configs", status_code=201)
    async def create(body: Configuration, user: AuthenticatedUser):
        return await evaluate(user["id"], configurations.save(user["id"], body))

    @app.put("/api/llm-configs/{identifier}")
    async def update(identifier: str, body: Configuration, user: AuthenticatedUser):
        return await evaluate(user["id"], configurations.save(user["id"], body, identifier))

    @app.delete("/api/llm-configs/{identifier}")
    def remove(identifier: str, user: AuthenticatedUser):
        configurations.owned(user["id"], identifier)
        with configurations.store.connect() as db:
            db.execute(
                "DELETE FROM llm_configs WHERE id=%s AND user_id=%s", (identifier, user["id"])
            )
        return {"status": "deleted"}

    @app.get("/api/llm-options")
    def options(user: AuthenticatedUser):
        personal = [item for item in configurations.list(user["id"]) if item["enabled"]]
        server = configurations.server_options(enabled)
        all_options = [*personal, *server]
        chain = configurations.assessment_chain(enabled)
        return {
            "options": all_options,
            "auto_configuration_id": "server:groq" if enabled.get("groq") else None,
            # ADR-014 A11: Analyse always uses the project's assessor; the picker is the chat
            # model only. The next model of the chain answers if the first one fails.
            "assessment": chain[0] if chain else None,
            "assessment_chain": [item["id"] for item in chain],
            "auto_policy": "Analyses use the project's assessment model (Groq first, then the "
            "next project model if it hits a limit). The chat uses the model you pick.",
        }

    @app.post("/api/llm-configs/{identifier}/test")
    async def test(identifier: str, user: AuthenticatedUser):
        """Checks the key and, when there is a model, one short chat answer (ADR-014 A11).

        Personal models only answer in the chat; the project's assessor analyses tasks, so
        a model without structured output passes. OpenRouter without a default model:
        only the key is checked (no model is called, no quota is used).
        """
        row = configurations.owned(user["id"], identifier)
        settings = configurations.configured_settings(row)
        if row["provider"] == "openrouter" and not row["model"]:
            ok = await openrouter_key_ok(settings)
            if ok is None:
                raise HTTPException(502, "provider_unavailable")
            if not ok:
                raise HTTPException(502, "provider_authentication")
            return {"status": "ok", "model": None, "checked": "key"}
        try:
            reply = await chat_model(row["provider"], settings, 512).ainvoke(
                [("human", "Reply with the word OK. This is a synthetic connectivity test.")]
            )
        except Exception as exc:  # noqa: BLE001 - every provider error becomes its code
            raise HTTPException(502, provider_error_code(exc)) from None
        if not str(getattr(reply, "content", "") or "").strip():
            raise HTTPException(502, "empty_answer")
        return {"status": "ok", "model": row["model"], "checked": "chat"}


async def openrouter_key_ok(settings) -> bool | None:
    """True for a valid OpenRouter key, False for a refused one, None when unreachable."""
    import httpx

    key = settings.openrouter_api_key.get_secret_value()
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            response = await client.get(
                f"{OPENROUTER_BASE_URL.rstrip('/')}/key",
                headers={"Authorization": f"Bearer {key}"},
            )
    except httpx.HTTPError:
        return None
    return response.status_code == 200
