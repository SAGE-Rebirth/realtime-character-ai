"""What an agent can do besides talking: the workspace's tools, connectors and on-screen permission.

- A workspace tool is a web address of the customer's. The worker never sees the address: it asks
  the platform API to make the call (services/api/src/integrations.ts), which signs it and checks
  that this conversation's agent is allowed to use it.
- A connector is an MCP server. The worker connects to it directly, with the token the API hands it.
- Some tools need the viewer's permission each time. The question is shown on their screen and the
  call only goes ahead on a clear yes (see Confirmations).
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from livekit.agents import function_tool

log = logging.getLogger(__name__)

CONFIRM_TIMEOUT_S = 45.0
DECLINED = "The user did not give permission, so nothing was done. Tell them so and ask what they would like instead."
CLIENT_TOPIC = "avatar.v1.client"


@dataclass(frozen=True)
class ToolSpec:
    """One workspace tool, as the API describes it for a conversation."""

    id: str
    name: str
    description: str
    parameters: list[dict[str, Any]] = field(default_factory=list)
    confirm: bool = False


@dataclass(frozen=True)
class ConnectorSpec:
    name: str
    url: str
    token: str = ""
    allowed_tools: list[str] = field(default_factory=list)


def parse_tools(settings: dict[str, Any] | None) -> list[ToolSpec]:
    """Reads the conversation's tools. Anything malformed is left out rather than breaking the session."""
    out: list[ToolSpec] = []
    raw = settings.get("tools") if isinstance(settings, dict) else None
    for t in raw if isinstance(raw, list) else []:
        if not isinstance(t, dict) or not all(isinstance(t.get(k), str) and t.get(k) for k in ("id", "name")):
            continue
        params = [
            p for p in t.get("parameters") or [] if isinstance(p, dict) and isinstance(p.get("name"), str)
        ]
        out.append(
            ToolSpec(
                id=t["id"],
                name=t["name"],
                description=str(t.get("description") or ""),
                parameters=params,
                confirm=bool(t.get("confirm")),
            )
        )
    return out


def parse_connectors(settings: dict[str, Any] | None) -> list[ConnectorSpec]:
    out: list[ConnectorSpec] = []
    raw = settings.get("connectors") if isinstance(settings, dict) else None
    for c in raw if isinstance(raw, list) else []:
        if not isinstance(c, dict) or not isinstance(c.get("url"), str) or not c["url"]:
            continue
        allowed = [a for a in c.get("allowedTools") or [] if isinstance(a, str) and a]
        out.append(
            ConnectorSpec(
                name=str(c.get("name") or "connector"),
                url=c["url"],
                token=str(c.get("token") or ""),
                allowed_tools=allowed,
            )
        )
    return out


def tool_schema(spec: ToolSpec) -> dict[str, Any]:
    """The JSON schema the model is given for a workspace tool."""
    properties: dict[str, Any] = {}
    required: list[str] = []
    for p in spec.parameters:
        kind = p.get("type") if p.get("type") in ("string", "number", "boolean") else "string"
        properties[p["name"]] = {"type": kind, "description": str(p.get("description") or "")}
        if p.get("required", True):
            required.append(p["name"])
    description = spec.description
    if spec.confirm:
        description += (
            " The user gives permission for this on their screen, not out loud: say in one short sentence "
            "what you are about to do, then call it straight away. Do not ask them to confirm first."
        )
    return {
        "name": spec.name,
        "description": description,
        "parameters": {"type": "object", "properties": properties, "required": required},
    }


def describe_call(spec: ToolSpec, arguments: dict[str, Any]) -> str:
    """The values a tool is about to be called with, in plain words, for the permission question."""
    shown = [f"{k.replace('_', ' ')}: {v}" for k, v in arguments.items() if v not in (None, "")]
    return "; ".join(shown)[:600]


class Confirmations:
    """Asks the viewer for permission on screen and waits for their answer."""

    def __init__(
        self, ask: Callable[[str, str, str], Awaitable[None]], timeout_s: float = CONFIRM_TIMEOUT_S
    ) -> None:
        self._ask = ask
        self._timeout = timeout_s
        self._waiting: dict[str, asyncio.Future[bool]] = {}

    async def confirm(self, title: str, detail: str) -> bool:
        """True only on an explicit yes. No answer in time counts as no."""
        request_id = f"cf_{secrets.token_hex(6)}"
        answer: asyncio.Future[bool] = asyncio.get_running_loop().create_future()
        self._waiting[request_id] = answer
        try:
            await self._ask(request_id, title, detail)
            return await asyncio.wait_for(answer, self._timeout)
        except TimeoutError:
            return False
        finally:
            self._waiting.pop(request_id, None)

    def receive(self, payload: bytes | str) -> bool:
        """Handles a message from the viewer's side. Returns whether it answered a waiting question."""
        try:
            data = json.loads(payload)
        except ValueError:
            return False
        if not isinstance(data, dict) or data.get("type") != "tool.confirm.reply":
            return False
        answer = self._waiting.get(str(data.get("id")))
        if answer is None or answer.done():
            return False
        # Only a literal true is a yes.
        answer.set_result(data.get("ok") is True)
        return True


def build_workspace_tool(
    spec: ToolSpec,
    call: Callable[[str, dict[str, Any]], Awaitable[str]],
    confirmations: Confirmations | None,
) -> Any:
    """A tool the model can call; `call(tool_id, arguments)` asks the platform API to run it."""

    async def run(raw_arguments: dict[str, object]) -> str:
        arguments = dict(raw_arguments or {})
        if spec.confirm:
            if confirmations is None:
                return DECLINED
            title = f"Allow: {spec.name.replace('_', ' ')}?"
            if not await confirmations.confirm(title, describe_call(spec, arguments)):
                log.info("tool %s: permission not given", spec.name)
                return DECLINED
        result = await call(spec.id, arguments)
        log.info("tool %s -> %s", spec.name, result[:80])
        return result

    return function_tool(run, raw_schema=tool_schema(spec))
