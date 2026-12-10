import asyncio
from contextlib import asynccontextmanager, suppress
import logging
import httpx
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.routes import admin, complaints, duplicates, feedback, health, risk, sla, vision
from app.core.config import Settings, get_settings
from app.core.security import RateLimitMiddleware, SlidingWindowRateLimiter
from app.core.supabase_client import SupabaseBackendClient
from app.services.sla_monitor_service import SlaMonitoringService

logger = logging.getLogger(__name__)


async def _sla_scheduler_loop(settings: Settings) -> None:
    monitor = SlaMonitoringService(settings)
    client = SupabaseBackendClient(settings)
    interval = max(10, int(settings.sla_monitor_interval_seconds))
    while True:
        try:
            await monitor.run_cycle(client=client)
        except Exception as exc:  # pragma: no cover - keep daemon resilient
            logger.warning("Scheduled SLA sweep encountered an error: %s", exc)
        await asyncio.sleep(interval)


def create_app() -> FastAPI:
    """Create and configure the SmartCivic AI FastAPI application."""
    settings = get_settings()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        task = None
        client = SupabaseBackendClient(settings)
        if (
            settings.sla_monitor_enabled
            and settings.sla_monitor_interval_seconds > 0
            and client.is_configured
        ):
            task = asyncio.create_task(_sla_scheduler_loop(settings))
        try:
            yield
        finally:
            if task is not None:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        description="AI complaint analysis, department routing, ward mapping, SLA monitoring, and duplicate detection service for SmartCivic AI.",
        lifespan=lifespan,
    )

    limiter = SlidingWindowRateLimiter(
        general_limit=settings.rate_limit_per_minute,
        heavy_limit=settings.rate_limit_heavy_per_minute,
    )
    app.state.rate_limiter = limiter
    app.add_middleware(
        RateLimitMiddleware,
        limiter=limiter,
        enabled=settings.rate_limit_enabled,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=settings.allowed_origin_regex.strip() or None,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.exception_handler(httpx.HTTPStatusError)
    async def upstream_http_exception_handler(_request: Request, exc: httpx.HTTPStatusError) -> JSONResponse:
        logger.warning("Upstream HTTP error (%s) on %s", exc.response.status_code, _request.url.path)
        return JSONResponse(
            status_code=status.HTTP_502_BAD_GATEWAY,
            content={"detail": "Upstream backend service request failed."},
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error processing %s: %s", request.url.path, type(exc).__name__)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"detail": "An internal error occurred. Please retry or contact support."},
        )

    app.include_router(health.router)
    app.include_router(complaints.nlp_router)
    app.include_router(vision.router)
    app.include_router(risk.router)
    app.include_router(duplicates.router)
    app.include_router(complaints.router)
    app.include_router(admin.router)
    app.include_router(sla.router)
    app.include_router(feedback.router)
    return app


app = create_app()
