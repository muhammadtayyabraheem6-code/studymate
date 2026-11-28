"""Settings, read once from environment variables (backend/.env is loaded first)."""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent

DEFAULT_MODEL = "gemini-3.8-flash"
DEFAULT_FALLBACKS = ["gemini-3.5-flash"]  # when all are busy, background work also finds other flash models
# Groq, the backup. Each model has its own free limits, so the second one helps when the first is used up.
DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b"
DEFAULT_GROQ_FALLBACKS = ["openai/gpt-oss-20b"]


def _csv(value: str) -> list[str]:
    return [v.strip() for v in value.split(",") if v.strip()]


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, "").strip() or default)
    except ValueError:
        return default


def _secret_from_file(path: Path) -> str:
    """Keep logins valid across restarts even when JWT_SECRET is not set in .env."""
    try:
        if path.exists():
            value = path.read_text(encoding="utf-8").strip()
            if len(value) >= 32:
                return value
        value = secrets.token_hex(32)
        path.write_text(value, encoding="utf-8")
        return value
    except OSError:
        return secrets.token_hex(32)


@dataclass
class Settings:
    gemini_api_key: str = ""
    gemini_model: str = DEFAULT_MODEL
    gemini_fallbacks: list[str] = field(default_factory=lambda: list(DEFAULT_FALLBACKS))
    # How long Gemini "thinks" before answering: minimal, low, medium, high, or default (the
    # model's own choice). Gemini 3 thinks a lot by default, which can turn a 10-second answer
    # into several minutes, so StudyMate asks for low.
    gemini_thinking: str = "low"
    # "gemini" talks to Google. "mock" returns canned, clearly labelled output
    # so the test suite and UI work can run without a key or internet.
    ai_mode: str = "gemini"
    # Groq answers when Gemini is busy. Empty key: no backup.
    groq_api_key: str = ""
    groq_model: str = DEFAULT_GROQ_MODEL
    groq_fallbacks: list[str] = field(default_factory=lambda: list(DEFAULT_GROQ_FALLBACKS))
    # Tokens one Groq model may use per minute on your plan (free: 8000). A request can be no bigger,
    # so longer material is shortened to fit.
    groq_tpm: int = 8000
    # Who may open the admin page. Empty: the oldest account, which on your own laptop is you.
    admin_emails: list[str] = field(default_factory=list)
    database_url: str = f"sqlite:///{(BASE_DIR / 'studymate.db').as_posix()}"
    jwt_secret: str = field(default_factory=lambda: secrets.token_hex(32))
    jwt_days: int = 14
    frontend_dir: Path = BASE_DIR.parent / "frontend"
    cors_origins: list[str] = field(default_factory=lambda: ["*"])
    max_upload_mb: int = 60
    host: str = "127.0.0.1"
    port: int = 8000

    @classmethod
    def from_env(cls) -> "Settings":
        load_dotenv(BASE_DIR / ".env")
        env = os.getenv
        fallbacks = env("GEMINI_FALLBACK_MODELS")
        groq_fallbacks = env("GROQ_FALLBACK_MODELS")
        return cls(
            gemini_api_key=(env("GEMINI_API_KEY") or "").strip(),
            gemini_model=(env("GEMINI_MODEL") or "").strip() or DEFAULT_MODEL,
            gemini_fallbacks=_csv(fallbacks) if fallbacks is not None else list(DEFAULT_FALLBACKS),
            gemini_thinking=(env("GEMINI_THINKING") or "low").strip().lower(),
            ai_mode=(env("AI_MODE") or "gemini").strip().lower(),
            groq_api_key=(env("GROQ_API_KEY") or "").strip(),
            groq_model=(env("GROQ_MODEL") or "").strip() or DEFAULT_GROQ_MODEL,
            groq_fallbacks=_csv(groq_fallbacks) if groq_fallbacks is not None else list(DEFAULT_GROQ_FALLBACKS),
            groq_tpm=_int("GROQ_TPM", 8000),
            admin_emails=[e.lower() for e in _csv(env("ADMIN_EMAILS") or "")],
            database_url=(env("DATABASE_URL") or "").strip() or cls.database_url,
            jwt_secret=(env("JWT_SECRET") or "").strip() or _secret_from_file(BASE_DIR / ".secret_key"),
            jwt_days=_int("JWT_DAYS", 14),
            frontend_dir=Path(env("FRONTEND_DIR") or BASE_DIR.parent / "frontend"),
            cors_origins=_csv(env("CORS_ORIGINS") or "*"),
            max_upload_mb=_int("MAX_UPLOAD_MB", 60),
            host=(env("HOST") or "127.0.0.1").strip(),
            port=_int("PORT", 8000),
        )
