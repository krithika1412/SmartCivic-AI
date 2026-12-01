from functools import lru_cache
from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    app_name: str = "SmartCivic AI Service"
    app_env: str = "development"
    host: str = "0.0.0.0"
    port: int = 8000
    allowed_origins: str = ""
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    model_path: str = ""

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
        raw = self.allowed_origins.strip() or self.cors_origins
        return [origin.strip() for origin in raw.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
