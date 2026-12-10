from functools import lru_cache
from typing import List
from urllib.parse import urlsplit
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    app_name: str = "SmartCivic AI Service"
    app_env: str = "development"
    host: str = "0.0.0.0"
    port: int = 8000
    allowed_origins: str = ""
    allowed_origin_regex: str = ""
    cors_origins: str = (
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000"
    )
    model_path: str = ""
    cv_model_path: str = ""

    supabase_url: str = ""
    supabase_service_role_key: str = ""
    openai_api_key: str = ""
    gemini_api_key: str = ""

    # Server-side SLA monitoring scheduler (set interval <= 0 to disable auto-loop in tests)
    sla_monitor_enabled: bool = True
    sla_monitor_interval_seconds: int = 60

    # API rate limiting & AI model metadata
    rate_limit_enabled: bool = True
    rate_limit_per_minute: int = 300
    rate_limit_heavy_per_minute: int = 120
    ai_nlp_model_version: str = "tfidf_logreg_v1"
    ai_risk_model_version: str = "hybrid_risk_v1"

    # Optional SMTP configuration for EmailNotificationService
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from_email: str = ""
    smtp_use_tls: bool = True

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        protected_namespaces=("settings_",),
    )

    @property
    def cors_origin_list(self) -> List[str]:
        raw = self.allowed_origins.strip().strip("'\"") or self.cors_origins
        normalized: List[str] = []
        for entry in raw.split(","):
            item = entry.strip().strip("'\"").rstrip("/")
            if not item:
                continue
            if item == "*":
                normalized.append(item)
                continue
            parsed = urlsplit(item if "://" in item else f"https://{item}")
            if parsed.scheme and parsed.netloc:
                normalized.append(f"{parsed.scheme}://{parsed.netloc}")
            else:
                normalized.append(item)
        return normalized


@lru_cache
def get_settings() -> Settings:
    return Settings()
