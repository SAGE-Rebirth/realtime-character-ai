"""How the worker talks to the platform API: its token, and collecting a conversation's settings.

The API refuses callers it doesn't know. The worker identifies itself with the service token, which
both sides work out from the LiveKit secret they already share (SERVICE_TOKEN overrides it). The
API side of this is `deriveServiceToken` in services/api/src/app.ts; the two must stay the same.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
from typing import Any

import aiohttp

log = logging.getLogger(__name__)


def derive_service_token(livekit_api_secret: str) -> str:
    return hmac.new(livekit_api_secret.encode(), b"metaavatar-service-token-v1", hashlib.sha256).hexdigest()


def auth_headers() -> dict[str, str]:
    """Headers for every request the worker makes to the platform API."""
    from .settings import load_settings

    return {"authorization": f"Bearer {load_settings().service_token}"}


async def fetch_session(api_url: str, session_id: str, attempts: int = 3) -> dict[str, Any] | None:
    """The settings of one conversation (agent, visitor, notes), or None when they can't be had."""
    url = f"{api_url.rstrip('/')}/internal/sessions/{session_id}"
    for attempt in range(1, attempts + 1):
        try:
            async with (
                aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=4)) as http,
                http.get(url, headers=auth_headers()) as res,
            ):
                if res.status in (401, 403, 404):
                    # Asking again won't change the answer: wrong token, or the conversation expired.
                    log.error("session %s: the API answered %s", session_id, res.status)
                    return None
                res.raise_for_status()
                body = await res.json()
                return body if isinstance(body, dict) else None
        except Exception as exc:  # noqa: BLE001 - network, timeout, bad JSON: try again, then give up
            log.warning("session %s: attempt %d failed: %s", session_id, attempt, exc)
            if attempt < attempts:
                await asyncio.sleep(0.4 * attempt)
    return None


async def resolve_metadata(metadata: str | None, api_url: str) -> dict[str, Any] | None:
    """Turns dispatch metadata into the conversation's settings.

    The API's dispatch only names the conversation ({"sessionId": ...}), because the visitor can
    read it; the settings are collected from the API. Metadata that already holds an agent (a
    manual dispatch, tests) is used as it is. None means the conversation can't start.
    """
    try:
        data = json.loads(metadata) if metadata else {}
    except ValueError:
        data = {}
    if not isinstance(data, dict):
        data = {}
    session_id = data.get("sessionId")
    if isinstance(session_id, str) and session_id and "agent" not in data:
        return await fetch_session(api_url, session_id)
    return data


TOOL_UNAVAILABLE = "That couldn't be done right now. Tell the user it didn't work; do not make up a result."


async def _post(api_url: str, path: str, body: dict[str, Any], timeout_s: float = 6) -> Any | None:
    """POSTs to the platform API as the worker. None means it didn't work."""
    try:
        async with (
            aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=timeout_s)) as http,
            http.post(f"{api_url.rstrip('/')}{path}", json=body, headers=auth_headers()) as res,
        ):
            res.raise_for_status()
            return await res.json() if res.status != 204 else {}
    except Exception as exc:  # noqa: BLE001 - network, timeout, refused: all mean "didn't work"
        log.warning("platform request %s failed: %s", path, exc)
        return None


async def call_tool(api_url: str, session_id: str, tool_id: str, arguments: dict[str, Any]) -> str:
    """Asks the API to run one of the workspace's tools. Returns what the model should be told."""
    # The API gives the tool 8 s; allow a little more before giving up on the API itself.
    got = await _post(
        api_url, f"/internal/sessions/{session_id}/tools/{tool_id}", {"arguments": arguments}, 12
    )
    text = got.get("text") if isinstance(got, dict) else None
    return text if isinstance(text, str) and text else TOOL_UNAVAILABLE


async def request_handoff(api_url: str, session_id: str, reason: str) -> bool | None:
    """Asks for a person. True: someone was told. False: nobody is set up to be told. None: failed."""
    got = await _post(api_url, f"/internal/sessions/{session_id}/handoff", {"reason": reason[:500]})
    return bool(got.get("notified")) if isinstance(got, dict) else None


async def report_ended(api_url: str, session_id: str, reason: str) -> None:
    await _post(api_url, f"/internal/sessions/{session_id}/ended", {"reason": reason})


async def report_activity(api_url: str, session_id: str, name: str, ok: bool, detail: str = "") -> None:
    """Records a call the worker made itself (a connector's tool) in the workspace's activity log."""
    await _post(
        api_url,
        f"/internal/sessions/{session_id}/activity",
        {"name": name, "ok": ok, "ms": 0, "detail": detail[:300]},
    )
