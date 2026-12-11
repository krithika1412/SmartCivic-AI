from typing import Any, Optional
import httpx

from app.core.config import Settings


class SupabaseBackendClient:
    """
    Lightweight async PostgREST client for backend-only FastAPI operations.
    Uses SUPABASE_SERVICE_ROLE_KEY strictly on the server side.
    """

    def __init__(self, settings: Settings) -> None:
        self.base_url = settings.supabase_url.rstrip("/")
        self.service_key = settings.supabase_service_role_key

    @property
    def is_configured(self) -> bool:
        return bool(self.base_url and self.service_key)

    def _headers(self) -> dict[str, str]:
        return {
            "apikey": self.service_key,
            "Authorization": f"Bearer {self.service_key}",
            "Content-Type": "application/json",
        }

    async def select(
        self,
        table: str,
        select_cols: str = "*",
        filters: Optional[dict[str, str]] = None,
        order: Optional[str] = None,
        limit: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        if not self.is_configured:
            raise RuntimeError("Supabase backend credentials are not configured in ai-service/.env.")

        params: dict[str, str] = {"select": select_cols}
        if filters:
            params.update(filters)
        if order:
            params["order"] = order
        if limit is not None:
            params["limit"] = str(limit)

        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(
                f"{self.base_url}/rest/v1/{table}",
                headers=self._headers(),
                params=params,
            )
            response.raise_for_status()
            return response.json()

    async def get_user_from_token(self, access_token: str) -> Optional[dict[str, Any]]:
        """Validate a caller's Supabase access token against Auth /auth/v1/user."""
        if not self.is_configured or not access_token:
            return None

        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(
                f"{self.base_url}/auth/v1/user",
                headers={
                    "apikey": self.service_key,
                    "Authorization": f"Bearer {access_token}",
                },
            )
            if response.status_code != 200:
                return None
            return response.json()

    async def create_auth_user(
        self,
        *,
        email: str,
        password: str,
        full_name: str,
        phone: Optional[str] = None,
    ) -> dict[str, Any]:
        """Create an email-confirmed Supabase Auth user via the Admin API."""
        if not self.is_configured:
            raise RuntimeError("Supabase backend credentials are not configured in ai-service/.env.")

        payload: dict[str, Any] = {
            "email": email,
            "password": password,
            "email_confirm": True,
            "user_metadata": {
                "full_name": full_name,
                "phone": phone,
            },
        }
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                f"{self.base_url}/auth/v1/admin/users",
                headers=self._headers(),
                json=payload,
            )
            response.raise_for_status()
            return response.json()

    async def list_auth_users(self, *, per_page: int = 1000, max_pages: int = 5) -> list[dict[str, Any]]:
        """List Supabase Auth users via the Admin API without exposing credentials."""
        if not self.is_configured:
            raise RuntimeError("Supabase backend credentials are not configured in ai-service/.env.")

        collected: list[dict[str, Any]] = []
        async with httpx.AsyncClient(timeout=15.0) as client:
            for page in range(1, max_pages + 1):
                response = await client.get(
                    f"{self.base_url}/auth/v1/admin/users",
                    headers=self._headers(),
                    params={"page": str(page), "per_page": str(per_page)},
                )
                response.raise_for_status()
                payload = response.json()
                users = payload.get("users", []) if isinstance(payload, dict) else []
                collected.extend(users)
                if len(users) < per_page:
                    break
        return collected

    async def verify_password_login(self, *, email: str, password: str) -> Optional[dict[str, Any]]:
        """Verify email/password login via Supabase Auth token endpoint without logging secrets."""
        if not self.is_configured or not email or not password:
            return None

        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                f"{self.base_url}/auth/v1/token",
                params={"grant_type": "password"},
                headers={
                    "apikey": self.service_key,
                    "Content-Type": "application/json",
                },
                json={"email": email, "password": password},
            )
            if response.status_code != 200:
                return None
            return response.json()

    async def select_with_user_token(
        self,
        table: str,
        *,
        access_token: str,
        select_cols: str = "*",
        filters: Optional[dict[str, str]] = None,
        limit: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        """Execute a PostgREST SELECT using a specific user's Bearer JWT to verify RLS permissions."""
        if not self.is_configured or not access_token:
            raise RuntimeError("Supabase URL/key and user access token are required.")

        params: dict[str, str] = {"select": select_cols}
        if filters:
            params.update(filters)
        if limit is not None:
            params["limit"] = str(limit)

        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(
                f"{self.base_url}/rest/v1/{table}",
                headers={
                    "apikey": self.service_key,
                    "Authorization": f"Bearer {access_token}",
                    "Content-Type": "application/json",
                },
                params=params,
            )
            response.raise_for_status()
            return response.json()

    async def send_password_recovery(self, email: str) -> None:
        """Trigger a secure Supabase Auth password recovery email for a user."""
        if not self.is_configured:
            raise RuntimeError("Supabase backend credentials are not configured in ai-service/.env.")

        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                f"{self.base_url}/auth/v1/recover",
                headers=self._headers(),
                json={"email": email},
            )
            response.raise_for_status()

    async def update_rows(
        self,
        table: str,
        values: dict[str, Any],
        filters: dict[str, str],
    ) -> list[dict[str, Any]]:
        if not self.is_configured:
            raise RuntimeError("Supabase backend credentials are not configured in ai-service/.env.")

        headers = {**self._headers(), "Prefer": "return=representation"}
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.patch(
                f"{self.base_url}/rest/v1/{table}",
                headers=headers,
                params=filters,
                json=values,
            )
            response.raise_for_status()
            return response.json()

    async def insert_row(
        self,
        table: str,
        values: dict[str, Any],
    ) -> list[dict[str, Any]]:
        if not self.is_configured:
            raise RuntimeError("Supabase backend credentials are not configured in ai-service/.env.")

        headers = {**self._headers(), "Prefer": "return=representation"}
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                f"{self.base_url}/rest/v1/{table}",
                headers=headers,
                json=values,
            )
            response.raise_for_status()
            return response.json()

    async def upsert_rows(
        self,
        table: str,
        values: dict[str, Any],
        on_conflict: str,
    ) -> list[dict[str, Any]]:
        if not self.is_configured:
            raise RuntimeError("Supabase backend credentials are not configured in ai-service/.env.")

        headers = {
            **self._headers(),
            "Prefer": "resolution=merge-duplicates,return=representation",
        }
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                f"{self.base_url}/rest/v1/{table}",
                headers=headers,
                params={"on_conflict": on_conflict},
                json=values,
            )
            response.raise_for_status()
            return response.json()
