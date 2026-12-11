import asyncio
from dataclasses import dataclass
from email.message import EmailMessage
import logging
import smtplib
from typing import Any, Dict, Optional

from app.core.config import Settings, get_settings
from app.core.supabase_client import SupabaseBackendClient

logger = logging.getLogger(__name__)


@dataclass
class EmailDeliveryResult:
    sent: bool
    provider: str
    reason: Optional[str] = None


class BaseEmailSender:
    """Abstract email notification interface for replaceable providers (SMTP, SES, SendGrid, etc.)."""

    async def send_email(self, *, to_email: str, subject: str, body_text: str) -> EmailDeliveryResult:
        raise NotImplementedError


class NoopFallbackEmailSender(BaseEmailSender):
    """Graceful fallback when SMTP/email credentials are not configured."""

    async def send_email(self, *, to_email: str, subject: str, body_text: str) -> EmailDeliveryResult:
        logger.debug("Email skipped for %s (%s): credentials unavailable.", to_email, subject)
        return EmailDeliveryResult(
            sent=False,
            provider="noop",
            reason="email_credentials_unavailable",
        )


class SmtpEmailSender(BaseEmailSender):
    """SMTP email implementation using configured server credentials."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def _send_sync(self, to_email: str, subject: str, body_text: str) -> None:
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = self.settings.smtp_from_email or self.settings.smtp_username
        msg["To"] = to_email
        msg.set_content(body_text)

        with smtplib.SMTP(self.settings.smtp_host, self.settings.smtp_port, timeout=10) as server:
            if self.settings.smtp_use_tls:
                server.starttls()
            if self.settings.smtp_username and self.settings.smtp_password:
                server.login(self.settings.smtp_username, self.settings.smtp_password)
            server.send_message(msg)

    async def send_email(self, *, to_email: str, subject: str, body_text: str) -> EmailDeliveryResult:
        try:
            await asyncio.to_thread(self._send_sync, to_email, subject, body_text)
            return EmailDeliveryResult(sent=True, provider="smtp")
        except Exception as exc:  # pragma: no cover - defensive fallback
            logger.warning("SMTP send failed for %s: %s", to_email, exc)
            return EmailDeliveryResult(sent=False, provider="smtp", reason=str(exc))


def build_email_sender(settings: Optional[Settings] = None) -> BaseEmailSender:
    cfg = settings or get_settings()
    if cfg.smtp_host.strip() and (cfg.smtp_from_email.strip() or cfg.smtp_username.strip()):
        return SmtpEmailSender(cfg)
    return NoopFallbackEmailSender()


class NotificationDispatcher:
    """
    Dispatches deduplicated in-app Supabase notifications (with Realtime push)
    and optional email alerts using the EmailNotificationService abstraction.
    """

    def __init__(
        self,
        settings: Optional[Settings] = None,
        email_sender: Optional[BaseEmailSender] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.email_sender = email_sender or build_email_sender(self.settings)

    async def dispatch_event(
        self,
        *,
        client: SupabaseBackendClient,
        complaint_id: str,
        event_key: str,
        recipient_user_id: str,
        recipient_email: Optional[str],
        title: str,
        message: str,
        notification_type: str,
        notify_in_app: bool = True,
        notify_email: bool = False,
        target_role: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None,
    ) -> bool:
        """
        Send a notification once per (complaint_id, event_key, recipient_user_id).
        Returns True if a new in-app or email dispatch occurred, False if already sent.
        """
        existing = await client.select(
            "notification_dispatch_log",
            select_cols="id,channel",
            filters={
                "complaint_id": f"eq.{complaint_id}",
                "event_key": f"eq.{event_key}",
                "recipient_user_id": f"eq.{recipient_user_id}",
            },
        )
        sent_channels = {row.get("channel") for row in existing}
        did_dispatch = False

        if notify_in_app and "in_app" not in sent_channels:
            notif_row: Dict[str, Any] = {
                "user_id": recipient_user_id,
                "complaint_id": complaint_id,
                "title": title,
                "message": message,
                "notification_type": notification_type,
                "is_read": False,
            }
            if target_role:
                notif_row["target_role"] = target_role
            await client.insert_row("notifications", notif_row)
            await client.insert_row(
                "notification_dispatch_log",
                {
                    "complaint_id": complaint_id,
                    "event_key": event_key,
                    "recipient_user_id": recipient_user_id,
                    "channel": "in_app",
                    "details": details or {},
                },
            )
            did_dispatch = True

        if notify_email and recipient_email and "email" not in sent_channels:
            email_res = await self.email_sender.send_email(
                to_email=recipient_email,
                subject=title,
                body_text=message,
            )
            if email_res.sent:
                await client.insert_row(
                    "notification_dispatch_log",
                    {
                        "complaint_id": complaint_id,
                        "event_key": event_key,
                        "recipient_user_id": recipient_user_id,
                        "channel": "email",
                        "details": {"provider": email_res.provider, **(details or {})},
                    },
                )
                did_dispatch = True

        return did_dispatch
