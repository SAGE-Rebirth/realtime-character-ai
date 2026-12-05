"""MetaAvatar agent worker.

One job per LiveKit room: collects the conversation's settings from the API, opens a Gemini Live
session, and publishes avatar events (state, emotion, gesture, flush, transcripts) on the data
channel so the browser runtime can animate the avatar.

Run locally:  uv run python -m agent_worker.main dev
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import secrets
from collections.abc import Callable, Coroutine
from typing import Any, Literal

from google.genai import types as genai_types
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    AgentStateChangedEvent,
    CloseEvent,
    ConversationItemAddedEvent,
    FunctionToolsExecutedEvent,
    JobContext,
    SpeechCreatedEvent,
    UserInputTranscribedEvent,
    cli,
    function_tool,
    mcp,
    room_io,
)
from livekit.agents.voice import SpeechHandle
from livekit.plugins import google

from .agent_config import parse_agent_config
from .events import EventPublisher
from .grounding import watch_grounding
from .knowledge import format_passages, search_documents, unique_sources
from .memory import Visitor, parse_visitor, recall, remember
from .platform_api import call_tool, report_activity, report_ended, request_handoff, resolve_metadata
from .protocol_models import AgentConfig, Emotion, Gesture
from .safety import build_instructions
from .settings import AGENT_NAME, livekit_proxy, load_settings
from .tools import (
    CLIENT_TOPIC,
    Confirmations,
    ConnectorSpec,
    ToolSpec,
    build_workspace_tool,
    parse_connectors,
    parse_tools,
)

log = logging.getLogger("agent_worker")

EmotionName = Literal["neutral", "happy", "sad", "angry", "surprised", "relaxed", "thinking"]
GestureName = Literal["none", "wave", "nod", "shake_head", "shrug", "explain", "point", "celebrate", "think"]


# The model calling `express` before each answer costs a full extra round trip (~1 s per turn), so it
# is opt-in. By default gestures and emotions come from the reply text (gestures.plan_cues).
EXPRESS_TOOL_ENABLED = os.environ.get("AVATAR_EXPRESS_TOOL") == "1"


async def reachable_connectors(specs: list[ConnectorSpec]) -> list[mcp.MCPServer]:
    """Connects to each connector and keeps the ones that answer.

    A connector that is down must not stop the conversation, so it is tried here first and left out
    (with a line in the log) when it can't be reached.
    """
    servers: list[mcp.MCPServer] = []
    for spec in specs:
        server = mcp.MCPServerHTTP(
            url=spec.url,
            headers={"Authorization": f"Bearer {spec.token}"} if spec.token else None,
            allowed_tools=spec.allowed_tools or None,
            timeout=5,
        )
        try:
            await asyncio.wait_for(server.initialize(), 8)
            tools = await asyncio.wait_for(server.list_tools(), 8)
            log.info("connector %s: %d tools", spec.name, len(tools))
            servers.append(server)
        except Exception as exc:  # noqa: BLE001 - any failure means "leave this connector out"
            log.warning("connector %s is unavailable and was left out: %s", spec.name, exc)
            with contextlib.suppress(Exception):  # nothing to clean up if it never connected
                await server.aclose()
    return servers


class AvatarAgent(Agent):
    def __init__(
        self,
        config: AgentConfig,
        publisher: EventPublisher,
        visitor: Visitor | None = None,
        *,
        session_id: str = "",
        tools: list[ToolSpec] | None = None,
        connectors: list[mcp.MCPServer] | None = None,
        confirmations: Confirmations | None = None,
        end_conversation: Callable[[], None] | None = None,
    ) -> None:
        own: list[Any] = [function_tool(self._express, name="express")] if EXPRESS_TOOL_ENABLED else []
        if config.knowledge:
            own.append(function_tool(self._search_knowledge_base, name="search_knowledge_base"))
        # Memory needs both the agent's setting and a visitor to remember (the API sends one only
        # when memory is allowed for this session).
        self._visitor = visitor if config.memory else None
        if self._visitor:
            own.append(function_tool(self._remember, name="remember"))
            own.append(function_tool(self._recall, name="recall"))
        actions = {str(a.value) for a in config.actions or []}
        if "show_card" in actions:
            own.append(function_tool(self._show_card, name="show_card"))
        # Asking for a person and running workspace tools go through the API, which needs to know
        # which conversation this is.
        if "handoff_to_human" in actions and session_id:
            own.append(function_tool(self._handoff_to_human, name="handoff_to_human"))
        if "end_session" in actions and end_conversation:
            own.append(function_tool(self._end_session, name="end_session"))
        api_url = load_settings().platform_api_url
        workspace = [
            build_workspace_tool(
                spec, lambda tool_id, args: call_tool(api_url, session_id, tool_id, args), confirmations
            )
            for spec in (tools or [])
            if session_id
        ]
        # Names the platform's own tools use; anything else the model calls came from a connector.
        self.own_tool_names = {t.info.name for t in own} | {spec.name for spec in (tools or [])}
        provider: list[Any] = [google.tools.GoogleSearch()] if config.groundingSearch else []
        super().__init__(
            instructions=build_instructions(
                config,
                EXPRESS_TOOL_ENABLED,
                self._visitor.memories if self._visitor else None,
                has_tools=bool(workspace or connectors),
            ),
            tools=own
            + workspace
            + provider
            + [
                mcp.MCPToolset(id=f"connector_{i}", mcp_server=server)
                for i, server in enumerate(connectors or [])
            ],
        )
        self._config = config
        self._pub = publisher
        self._session_id = session_id
        self._end_conversation = end_conversation

    async def _show_card(
        self,
        title: str,
        body: str = "",
        options: list[str] | None = None,
        link: str = "",
        link_label: str = "",
    ) -> str:
        """Show a card on the user's screen: a short note, a few choices to pick from, or a link.

        Args:
            title: A short heading, a few words.
            body: The text of the card. Leave empty when the choices say it all.
            options: Up to six short answers the user can pick by clicking. Their pick is sent to you as their reply.
            link: A full web address (https://...) for a button on the card, or empty.
            link_label: The words on the link button, for example "Open the form".
        """
        await self._pub.card(f"card_{secrets.token_hex(4)}", title, body, options, link, link_label)
        return "The card is on the user's screen."

    async def _handoff_to_human(self, reason: str) -> str:
        """Ask for a person from the team to take over or follow up.

        Args:
            reason: One sentence saying what the user needs and why a person is needed.
        """
        notified = await request_handoff(load_settings().platform_api_url, self._session_id, reason)
        log.info("handoff requested -> %s", notified)
        if notified:
            await self._pub.card(
                f"card_{secrets.token_hex(4)}",
                "A person has been asked to help",
                "The team has your request and will follow up.",
            )
            return "The team has been notified. Tell the user a person will follow up, and keep helping where you can meanwhile."
        if notified is False:
            return (
                "Nobody is set up to receive this request, so no one was told. Say honestly that you can't "
                "bring in a person from here; do not promise that someone will follow up."
            )
        return "The request couldn't be sent right now. Say so honestly; do not promise that someone will follow up."

    async def _end_session(self) -> str:
        """End the conversation. Call this when the user says goodbye or has nothing more to ask."""
        assert self._end_conversation is not None
        self._end_conversation()
        return "Say one short goodbye now. The conversation closes right after it."

    async def _express(self, emotion: EmotionName, gesture: GestureName = "none") -> None:
        """Set the avatar's facial emotion and optionally play a body gesture. Call silently.

        Args:
            emotion: Facial emotion to show.
            gesture: Body gesture to play, or "none".
        """
        await self._pub.emotion(Emotion(emotion))
        if gesture != "none":
            await self._pub.gesture(Gesture(gesture))

    async def _search_knowledge_base(self, query: str) -> str:
        """Search the organisation's documents and return the most relevant passages.

        Args:
            query: A short search phrase describing what to look up, in the user's language.
        """
        passages = await search_documents(
            load_settings().platform_api_url, list(self._config.knowledge or []), query
        )
        log.info("knowledge search %r -> %s passages", query, "failed" if passages is None else len(passages))
        if passages:
            await self._pub.sources(unique_sources(passages))
        return format_passages(passages)

    async def _remember(self, fact: str) -> str:
        """Save one short note about the person you are talking to, for future conversations.

        Args:
            fact: One short sentence in the third person, for example "Their name is Priya."
        """
        assert self._visitor is not None
        result = await remember(
            load_settings().platform_api_url, self._config.id, self._visitor.end_user, fact
        )
        log.info("remember -> %s", result)
        return result

    async def _recall(self, query: str) -> str:
        """Look in your notes about this person from earlier conversations.

        Args:
            query: A few words about what you want to recall, for example "their project".
        """
        assert self._visitor is not None
        return await recall(load_settings().platform_api_url, self._config.id, self._visitor.end_user, query)


def build_model(config: AgentConfig) -> google.realtime.RealtimeModel:
    s = load_settings()
    if not s.gemini_api_key:
        raise RuntimeError("LIVE_MODEL_API_KEY (or GEMINI_API_KEY) is not set (see .env.example)")
    return google.realtime.RealtimeModel(
        model=s.gemini_model,
        api_key=s.gemini_api_key,
        api_version=s.gemini_api_version,
        voice=config.voice or s.default_voice,
        temperature=0.8,
        # Long conversations: Gemini trims old context instead of hitting the session limit, and the
        # plugin reconnects with the resumption handle when the server recycles the connection.
        # Decide the user has finished after ~500 ms of silence instead of Gemini's slower default.
        realtime_input_config=genai_types.RealtimeInputConfig(
            automatic_activity_detection=genai_types.AutomaticActivityDetection(
                end_of_speech_sensitivity=genai_types.EndSensitivity.END_SENSITIVITY_HIGH,
                silence_duration_ms=int(os.environ.get("TURN_SILENCE_MS", "500")),
                prefix_padding_ms=100,
            ),
        ),
        context_window_compression=genai_types.ContextWindowCompressionConfig(
            sliding_window=genai_types.SlidingWindow(),
        ),
        session_resumption=genai_types.SessionResumptionConfig(),
        # Thinking before speaking adds latency to every turn; a conversation rarely needs it.
        # GEMINI_THINKING_LEVEL: minimal (default) | low | medium | high.
        thinking_config=genai_types.ThinkingConfig(
            thinking_level=genai_types.ThinkingLevel(
                os.environ.get("GEMINI_THINKING_LEVEL", "minimal").upper()
            ),
        ),
        # Default (blocking) tool behaviour on purpose: with NON_BLOCKING + SILENT the model treated an
        # `express` call as its whole turn and never spoke. `express` returns instantly, so the pause is
        # negligible.
    )


def user_message_for(error: object, web_search: bool = False) -> str:
    """Short, non-technical explanation for the viewer; details stay in the worker log."""
    text = str(getattr(error, "error", error)).lower()
    quota = "credit" in text or "quota" in text or "429" in text or "resource_exhausted" in text
    if quota and web_search:
        # Seen 13 Nov 2026: sessions with Google Search were refused with "quota exceeded" while
        # sessions without it still worked on the same key, so name the likely cause.
        return (
            "The AI service is out of quota for web search right now. Switch off 'Search the web' "
            "in the agent's Knowledge settings, or try again later or with another Gemini key."
        )
    if quota:
        return "The AI service is out of quota right now. Please try again later."
    if "404" in text or "not found" in text or "permission" in text or "api key" in text:
        return "The AI service rejected this app's key or model. Check GEMINI_API_KEY and GEMINI_LIVE_MODEL."
    return "The AI service disconnected. Please start the conversation again."


server = AgentServer(http_proxy=livekit_proxy(load_settings().livekit_url))


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext) -> None:
    settings = await resolve_metadata(ctx.job.metadata, load_settings().platform_api_url)
    if settings is None:
        # Never fall back to another agent here: a visitor would be talking to the wrong character.
        log.error("room=%s: no settings for this conversation, ending it", ctx.room.name)
        await ctx.connect()
        await EventPublisher(ctx.room).warning(
            "ending", "This conversation couldn't be set up. Please start it again."
        )
        ctx.shutdown(reason="no session settings")
        return
    config = parse_agent_config(settings)
    visitor = parse_visitor(settings)
    session_id = str(settings.get("sessionId") or "")
    tool_specs = parse_tools(settings)
    connector_specs = parse_connectors(settings)
    api_url = load_settings().platform_api_url
    log.info(
        "starting session room=%s agent=%s voice=%s language=%s audience=%s search=%s documents=%d memory=%s "
        "actions=%s tools=%d connectors=%d vision=%s",
        ctx.room.name,
        config.id,
        config.voice,
        config.language,
        config.audience,
        config.groundingSearch,
        len(config.knowledge or []),
        f"{len(visitor.memories)} notes" if visitor and config.memory else "off",
        ",".join(str(a.value) for a in config.actions or []) or "none",
        len(tool_specs),
        len(connector_specs),
        bool(config.vision),
    )

    await ctx.connect()
    pub = EventPublisher(ctx.room)
    model = build_model(config)
    session: AgentSession = AgentSession(llm=model)

    # asyncio keeps only weak references to tasks, so hold them until they finish.
    background: set[asyncio.Future[Any]] = set()

    def fire(coro: Coroutine[Any, Any, Any]) -> None:
        task = asyncio.ensure_future(coro)
        background.add(task)
        task.add_done_callback(background.discard)

    if config.groundingSearch:
        watch_grounding(model, lambda pages: fire(pub.web_sources(pages)))

    ending = False
    end_reported = False

    async def report_end(reason: str) -> None:
        """Reports the end of the conversation to the platform, once."""
        nonlocal end_reported
        if end_reported or not session_id:
            return
        end_reported = True
        await report_ended(api_url, session_id, "ended by agent" if ending else reason)

    speeches: list[SpeechHandle] = []

    @session.on("speech_created")
    def _on_speech(ev: SpeechCreatedEvent) -> None:
        speeches[:] = [h for h in speeches if not h.done()] + [ev.speech_handle]

    @session.on("agent_state_changed")
    def _on_agent_state(ev: AgentStateChangedEvent) -> None:
        # Barge-in: the agent stopped because the user talked over it, so the client must drop
        # queued audio and close the avatar's mouth now. (With Gemini's server-side turn detection,
        # LiveKit's user_state is not reliable for this; the speech handle's interrupted flag is.)
        if ev.old_state == "speaking" and any(h.interrupted for h in speeches):
            log.info("barge-in: agent speech interrupted")
            fire(pub.flush())
            speeches.clear()
        fire(pub.state(ev.new_state))

    @session.on("user_input_transcribed")
    def _on_user_text(ev: UserInputTranscribedEvent) -> None:
        if ev.is_final:
            fire(pub.transcript("user", ev.transcript, True))

    @session.on("conversation_item_added")
    def _on_item(ev: ConversationItemAddedEvent) -> None:
        item = ev.item
        if getattr(item, "role", None) != "assistant":
            return
        text = getattr(item, "text_content", None) or ""
        if not text:
            return
        fire(pub.transcript("agent", text, True))
        # Gestures and expressions for the reply are chosen in the browser from the captions as they
        # stream (avatar-runtime/src/animation/cues.ts), so they land while the words are spoken.
        # Choosing them here, from the finished reply, made them arrive after the speech had ended.

    @session.on("close")
    def _on_close(ev: CloseEvent) -> None:
        # Tell the platform the conversation is over (for the workspace's webhook) as soon as it
        # closes; the job itself can linger a while after the visitor has gone.
        fire(report_end("the AI service failed" if ev.error else "visitor left"))
        if ev.error is None:
            return
        log.error("session closed with error: %s", ev.error)
        # Tell the viewer instead of leaving them talking to a silent avatar.
        fire(pub.warning("ending", user_message_for(ev.error, bool(config.groundingSearch))))

    # Answers to on-screen permission questions arrive on the data channel from the viewer's side.
    confirmations = Confirmations(pub.confirm)

    @ctx.room.on("data_received")
    def _on_data(packet: Any) -> None:
        sender = getattr(packet, "participant", None)
        if getattr(packet, "topic", None) != CLIENT_TOPIC or sender is None:
            return
        if sender.identity == ctx.room.local_participant.identity:
            return
        confirmations.receive(packet.data)

    async def close_after_goodbye() -> None:
        # Let the goodbye start (up to 5 s) and finish (up to 20 s), then hang up.
        for _ in range(20):
            if session.agent_state == "speaking":
                break
            await asyncio.sleep(0.25)
        for _ in range(80):
            if session.agent_state != "speaking":
                break
            await asyncio.sleep(0.25)
        await asyncio.sleep(0.6)
        await pub.session_end("The conversation was ended by the agent.")
        await asyncio.sleep(2)
        ctx.shutdown(reason="ended by agent")

    def end_conversation() -> None:
        nonlocal ending
        if not ending:
            ending = True
            fire(close_after_goodbye())

    connectors = await reachable_connectors(connector_specs)
    agent = AvatarAgent(
        config,
        pub,
        visitor,
        session_id=session_id,
        tools=tool_specs,
        connectors=connectors,
        confirmations=confirmations,
        end_conversation=end_conversation,
    )

    @session.on("function_tools_executed")
    def _on_tools(ev: FunctionToolsExecutedEvent) -> None:
        # Calls to a connector's tools happen in this process, so they are reported for the
        # workspace's activity log here. The platform's own tools are logged by the API.
        if not session_id:
            return
        for call, output in zip(ev.function_calls, ev.function_call_outputs, strict=False):
            if call.name not in agent.own_tool_names:
                failed = bool(output and output.is_error)
                fire(report_activity(api_url, session_id, call.name, not failed, "failed" if failed else ""))

    # In case the job is shut down without the session closing first.
    ctx.add_shutdown_callback(lambda: report_end("ended"))

    # The viewer's camera or screen reaches the model only for agents with vision switched on.
    await session.start(
        agent=agent,
        room=ctx.room,
        room_options=room_io.RoomOptions(video_input=bool(config.vision)),
    )

    if config.greeting:
        session.generate_reply(instructions=f"Greet the user warmly. Say something like: {config.greeting}")


def main() -> None:
    if os.environ.get("SKIP_GEMINI_PREFLIGHT") != "1":
        from .preflight import check_gemini

        # Keep running even if the check fails, so the viewer still gets a clear warning.
        check_gemini(load_settings())
    cli.run_app(server)


if __name__ == "__main__":
    main()
