"""Publishes protocol events to the room's data channel (topic avatar.v1)."""

from __future__ import annotations

import asyncio
import logging
import time

from livekit import rtc

from .protocol_models import (
    AgentState,
    AgentStateEvent,
    CardEvent,
    Code,
    ConfirmEvent,
    Emotion,
    EmotionEvent,
    FlushEvent,
    Gesture,
    GestureEvent,
    Kind,
    Role,
    SessionEndEvent,
    SessionWarningEvent,
    Source,
    SourcesEvent,
    TranscriptEvent,
)

TOPIC = "avatar.v1"
log = logging.getLogger(__name__)


def _now_ms() -> float:
    return time.time() * 1000


class EventPublisher:
    def __init__(self, room: rtc.Room) -> None:
        self._room = room
        # Events are fired from sync callbacks as separate tasks. The lock (FIFO) keeps them on the
        # wire in the order they were fired, so a flush can't overtake the state change before it.
        self._order = asyncio.Lock()

    async def _send(self, event: object) -> None:
        payload = event.model_dump_json(exclude_none=True)  # type: ignore[attr-defined]
        async with self._order:
            try:
                await self._room.local_participant.publish_data(payload, reliable=True, topic=TOPIC)
            except Exception:  # never let a cosmetic event break the conversation
                log.exception("failed to publish %s", type(event).__name__)

    async def state(self, state: str) -> None:
        try:
            s = AgentState(state)
        except ValueError:
            return
        await self._send(AgentStateEvent(v=1, ts=_now_ms(), type="agent.state", state=s))

    async def emotion(self, emotion: Emotion, intensity: float = 0.7) -> None:
        await self._send(
            EmotionEvent(v=1, ts=_now_ms(), type="agent.emotion", emotion=emotion, intensity=intensity)
        )

    async def gesture(self, gesture: Gesture, intensity: float = 0.7) -> None:
        await self._send(
            GestureEvent(v=1, ts=_now_ms(), type="agent.gesture", gesture=gesture, intensity=intensity)
        )

    async def flush(self) -> None:
        await self._send(FlushEvent(v=1, ts=_now_ms(), type="agent.flush"))

    async def transcript(self, role: str, text: str, final: bool) -> None:
        await self._send(
            TranscriptEvent(v=1, ts=_now_ms(), type="transcript", role=Role(role), text=text, final=final)
        )

    async def warning(self, code: str, message: str) -> None:
        await self._send(
            SessionWarningEvent(v=1, ts=_now_ms(), type="session.warning", code=Code(code), message=message)
        )

    async def sources(self, documents: list[tuple[str, str]]) -> None:
        """Documents the current answer draws on, as (id, title)."""
        items = [Source(id=i, title=t, kind=Kind.document) for i, t in documents[:8]]
        await self._send(SourcesEvent(v=1, ts=_now_ms(), type="agent.sources", sources=items))

    async def web_sources(self, pages: list[tuple[str, str]]) -> None:
        """Web pages the current answer draws on, as (title, url)."""
        items = [Source(id=url, title=title, kind=Kind.web, url=url) for title, url in pages[:8]]
        await self._send(SourcesEvent(v=1, ts=_now_ms(), type="agent.sources", sources=items))

    async def card(
        self,
        card_id: str,
        title: str,
        body: str = "",
        options: list[str] | None = None,
        link: str = "",
        link_label: str = "",
    ) -> None:
        """Something to read or pick on screen: a note, choices, or a link."""
        # Only web links: anything else (javascript:, data:) must never reach a page as a link.
        safe_link = link.strip() if link.strip().lower().startswith(("https://", "http://")) else ""
        await self._send(
            CardEvent(
                v=1,
                ts=_now_ms(),
                type="agent.card",
                id=card_id,
                title=title.strip()[:120] or "Note",
                body=body.strip()[:1200],
                options=[o.strip()[:80] for o in (options or []) if isinstance(o, str) and o.strip()][:6],
                link=safe_link[:500] or None,
                linkLabel=(link_label.strip()[:40] or None) if safe_link else None,
            )
        )

    async def confirm(self, request_id: str, title: str, detail: str = "") -> None:
        """Asks the viewer for permission before the agent does something."""
        await self._send(
            ConfirmEvent(
                v=1, ts=_now_ms(), type="tool.confirm", id=request_id, title=title[:160], detail=detail[:600]
            )
        )

    async def session_end(self, reason: str = "") -> None:
        """Tells the viewer's side the agent has ended the conversation."""
        await self._send(SessionEndEvent(v=1, ts=_now_ms(), type="session.end", reason=reason[:200]))
