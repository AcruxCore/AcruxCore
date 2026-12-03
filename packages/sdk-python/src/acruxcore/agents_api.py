"""``client.agents`` — create and manage server-side agents, run one, or stream its steps."""

from __future__ import annotations

import codecs
import json
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, AsyncIterator, Dict, List, Optional, Sequence
from urllib.parse import quote

from .errors import API_ERROR, AcruxCoreError, NETWORK_ERROR, STREAM_ENDED

if TYPE_CHECKING:  # avoids a circular import at runtime
    from .client import AcruxCore


@dataclass
class AgentRun:
    """A server-side agent run, as ``POST /agents/:ref/runs`` returns it.

    ``status`` is ``succeeded``, ``failed``, ``max_steps`` (the model was still calling
    tools when the agent's step limit was reached) or ``running``.
    """

    id: str
    agent_id: str
    status: str
    conversation_id: Optional[str] = None
    source: Optional[str] = None
    input: Dict[str, Any] = field(default_factory=dict)
    output: Optional[str] = None
    step_count: int = 0
    trace_id: Optional[str] = None
    prompt_version_id: Optional[str] = None
    model: Optional[str] = None
    total_tokens: Optional[int] = None
    cost_usd: Optional[float] = None
    error: Optional[Dict[str, str]] = None
    started_at: Optional[str] = None
    ended_at: Optional[str] = None
    #: One entry per model call and tool result: ``{"kind": "llm", "content", "toolCalls"}``
    #: or ``{"kind": "tool", "name", "ok", "preview"}``.
    steps: List[Dict[str, Any]] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "AgentRun":
        """Builds a run from the API's camelCase JSON."""
        return cls(
            id=d["id"],
            agent_id=d.get("agentId", ""),
            status=d.get("status", ""),
            conversation_id=d.get("conversationId"),
            source=d.get("source"),
            input=d.get("input") or {},
            output=d.get("output"),
            step_count=d.get("stepCount", 0),
            trace_id=d.get("traceId"),
            prompt_version_id=d.get("promptVersionId"),
            model=d.get("model"),
            total_tokens=d.get("totalTokens"),
            cost_usd=d.get("costUsd"),
            error=d.get("error"),
            started_at=d.get("startedAt"),
            ended_at=d.get("endedAt"),
            steps=d.get("steps") or [],
        )


@dataclass
class AgentRunEvent:
    """One event of a streaming run: ``run.started``, ``step.llm``, ``step.tool``,
    ``run.completed`` or ``run.failed``. ``data`` is the event's JSON; ``run`` is set on
    the last two, except on a ``run.failed`` the server sends when it failed after the
    stream opened: that one carries only ``data["error"]``."""

    type: str
    data: Dict[str, Any]
    run: Optional[AgentRun] = None


@dataclass
class AgentKnowledgeBase:
    """A knowledge base attached to an agent. ``tool_name`` is the function the model
    searches it by, e.g. ``search_trip_itineraries``."""

    id: str
    name: str
    tool_name: str
    top_k: int
    #: The rerank model (kind ``rerank``) applied to this base's hits, or ``None``.
    rerank_model_id: Optional[str] = None
    #: The rerank model's public name.
    rerank_model: Optional[str] = None
    #: The decision model that drops irrelevant chunks, or ``None``.
    decider_model_id: Optional[str] = None
    #: The decision model's public name.
    decider_model: Optional[str] = None
    #: Chunks the decider rates below this (0–1) are dropped.
    decider_threshold: float = 0.5

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "AgentKnowledgeBase":
        """Builds one from the API's camelCase JSON."""
        return cls(
            id=d["id"],
            name=d.get("name", ""),
            tool_name=d.get("toolName", ""),
            top_k=d.get("topK", 5),
            rerank_model_id=d.get("rerankModelId"),
            rerank_model=d.get("rerankModel"),
            decider_model_id=d.get("deciderModelId"),
            decider_model=d.get("deciderModel"),
            decider_threshold=d.get("deciderThreshold", 0.5),
        )


@dataclass
class Agent:
    """A server-side agent: a prompt (through ``prompt_alias``), the tools bound to that
    prompt, and its knowledge bases. ``model_id`` ``None`` runs the prompt version's
    default model; ``warnings`` says why the agent cannot run as configured."""

    id: str
    name: str
    prompt_id: str
    description: str = ""
    prompt_name: str = ""
    prompt_alias: str = "production"
    model_id: Optional[str] = None
    model: Optional[str] = None
    max_steps: int = 8
    knowledge_bases: List[AgentKnowledgeBase] = field(default_factory=list)
    #: The prompt's bound tools: ``{"name", "executorType", "versionNumber"}``.
    tools: List[Dict[str, Any]] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    created_at: Optional[str] = None
    updated_at: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "Agent":
        """Builds an agent from the API's camelCase JSON."""
        return cls(
            id=d["id"],
            name=d.get("name", ""),
            prompt_id=d.get("promptId", ""),
            description=d.get("description", ""),
            prompt_name=d.get("promptName", ""),
            prompt_alias=d.get("promptAlias", "production"),
            model_id=d.get("modelId"),
            model=d.get("model"),
            max_steps=d.get("maxSteps", 8),
            knowledge_bases=[AgentKnowledgeBase.from_dict(k) for k in d.get("knowledgeBases") or []],
            tools=d.get("tools") or [],
            warnings=d.get("warnings") or [],
            created_at=d.get("createdAt"),
            updated_at=d.get("updatedAt"),
        )


@dataclass
class AgentRunPage:
    """One page of an agent's runs, newest first."""

    data: List[AgentRun]
    total: int
    page: int
    limit: int


#: Marks an argument the caller left out, so ``model_id=None`` can mean "clear it".
_UNSET: Any = object()


def _kb_refs(refs: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``[{"knowledge_base_id", "top_k"?, "rerank_model_id"?, "decider_model_id"?,
    "decider_threshold"?}]`` → the API's camelCase shape. ``rerank_model_id`` and
    ``decider_model_id`` pass ``None`` through, which turns the stage off."""
    out: List[Dict[str, Any]] = []
    for r in refs:
        item: Dict[str, Any] = {"knowledgeBaseId": r["knowledge_base_id"]}
        for src, dst in (("top_k", "topK"), ("decider_threshold", "deciderThreshold")):
            if r.get(src) is not None:
                item[dst] = r[src]
        for src, dst in (("rerank_model_id", "rerankModelId"), ("decider_model_id", "deciderModelId")):
            if src in r:
                item[dst] = r[src]
        out.append(item)
    return out


def _run_hint(run_id: Optional[str]) -> str:
    """`` (run … is still recorded; …)`` for a run whose stream stopped early, or ``""``
    when no ``run.started`` arrived."""
    return f" (run {run_id} is still recorded; fetch it from GET /agents/:id/runs/{run_id})" if run_id else ""


def _sse_data(frame: str) -> Optional[str]:
    """The joined ``data:`` lines of one SSE frame, or ``None`` for a comment-only frame."""
    lines = [line[5:].lstrip(" ") if line.startswith("data:") else None for line in frame.split("\n")]
    parts = [p for p in lines if p is not None]
    return "\n".join(parts) if parts else None


class AgentsNamespace:
    """Server-side agents, reached as ``client.agents``. The agent's tool loop runs on
    AcruxCore, not in this process, and the whole run is one trace.

    ``run`` and ``stream`` use the streaming form of the endpoint, so a long run is never
    cut off by a proxy's idle timeout: the server sends a heartbeat while a step is slow.

    :param client: The owning client.
    """

    def __init__(self, client: "AcruxCore") -> None:
        self._client = client

    async def run(
        self,
        agent: str,
        *,
        message: Optional[str] = None,
        variables: Optional[Dict[str, Any]] = None,
        conversation_id: Optional[str] = None,
        new_conversation: bool = False,
    ) -> AgentRun:
        """Runs an agent and waits for it to finish.

        :param agent: The agent's id or exact name.
        :param message: The user's turn.
        :param variables: Values for the agent prompt's template variables.
        :param conversation_id: Continue this conversation; the agent sees its earlier turns.
        :param new_conversation: Start a conversation; its id comes back on the run.
        :returns: The finished :class:`AgentRun`. A run that failed after it started is
            returned with ``status == "failed"``, not raised.
        :raises AcruxCoreError: ``API_ERROR`` when the run is refused before it starts, or
            when the server fails after the run started and sends no run (``body`` holds
            its error); ``STREAM_ENDED`` when the connection closes or drops before the
            run finishes.
        """
        run_id: Optional[str] = None
        async for event in self.stream(
            agent, message=message, variables=variables, conversation_id=conversation_id, new_conversation=new_conversation
        ):
            if event.type == "run.started":
                run_id = event.data.get("runId")
            if event.run is not None:
                return event.run
            if event.type == "run.failed":
                # The server's fallback frame: it failed after the stream opened and has no
                # run to send. Its error is all there is, so it is raised rather than lost.
                error = event.data.get("error") or {}
                raise AcruxCoreError(
                    f"acruxcore: the agent run failed on the server: {error.get('message', 'no detail')}{_run_hint(run_id)}.",
                    API_ERROR,
                    None,
                    {"error": error},
                )
        raise AcruxCoreError(f"acruxcore: the agent run stream ended before the run finished{_run_hint(run_id)}.", STREAM_ENDED)

    async def stream(
        self,
        agent: str,
        *,
        message: Optional[str] = None,
        variables: Optional[Dict[str, Any]] = None,
        conversation_id: Optional[str] = None,
        new_conversation: bool = False,
    ) -> AsyncIterator[AgentRunEvent]:
        """Runs an agent and yields each step as it happens.

        :param agent: The agent's id or exact name.
        :returns: An async iterator of :class:`AgentRunEvent`, ending with ``run.completed``
            or ``run.failed``.
        :raises AcruxCoreError: ``API_ERROR`` when the run is refused before it starts;
            ``NETWORK_ERROR`` when the server cannot be reached; ``STREAM_ENDED``, naming
            the run, when the connection drops after the stream opened.
        """
        body: Dict[str, Any] = {}
        if message is not None:
            body["message"] = message
        if variables is not None:
            body["variables"] = variables
        if conversation_id is not None:
            body["conversationId"] = conversation_id
        if new_conversation:
            body["newConversation"] = True
        body["stream"] = True

        host = self._client
        url = f"{host._base_url}/agents/{quote(agent, safe='')}/runs"
        headers = host._auth_headers({"Accept": "text/event-stream"})
        run_id: Optional[str] = None
        opened = False
        try:
            async with host._client.stream("POST", url, headers=headers, content=json.dumps(body).encode("utf-8")) as response:
                if response.status_code >= 400:
                    await response.aread()
                    host._parse_json_or_throw(response, "running agent")
                opened = True
                decoder = codecs.getincrementaldecoder("utf-8")()
                buffer = ""
                async for chunk in response.aiter_bytes():
                    buffer = (buffer + decoder.decode(chunk)).replace("\r\n", "\n")
                    while "\n\n" in buffer:
                        frame, buffer = buffer.split("\n\n", 1)
                        event = self._event(frame)
                        if event is not None:
                            if event.type == "run.started":
                                run_id = event.data.get("runId")
                            yield event
                # A frame is complete only once its blank line arrives; what is left was cut
                # off mid-way (a dropped connection), so it is dropped, not parsed.
                try:
                    tail = self._event(buffer.strip())
                except json.JSONDecodeError:
                    tail = None
                if tail is not None:
                    yield tail
        except AcruxCoreError:
            raise
        except Exception as err:  # httpx transport errors
            import httpx

            if isinstance(err, httpx.TransportError):
                if opened:
                    # A dropped connection after the run started: the run goes on and is
                    # recorded on the server, so the caller gets its id, as on a clean EOF.
                    raise AcruxCoreError(
                        f"acruxcore: the agent run stream broke off ({err}){_run_hint(run_id)}.", STREAM_ENDED
                    ) from err
                raise AcruxCoreError(f"acruxcore: network error running agent — {err}", NETWORK_ERROR)
            raise

    async def _json(self, method: str, path: str, body: Optional[Dict[str, Any]], context: str) -> Any:
        response = await self._client._request(method, path, body, context)
        return self._client._parse_json_or_throw(response, context)

    async def create(
        self,
        name: str,
        *,
        prompt_id: str,
        description: Optional[str] = None,
        prompt_alias: Optional[str] = None,
        model_id: Optional[str] = None,
        max_steps: Optional[int] = None,
        knowledge_bases: Optional[Sequence[Dict[str, Any]]] = None,
    ) -> Agent:
        """Creates an agent: a prompt (through one of its aliases), the tools bound to that
        prompt, and the knowledge bases listed here. Knowledge bases need no tool binding.

        :param name: Unique per team; :meth:`run` accepts it in place of the id.
        :param prompt_id: The prompt whose messages and bound tools the agent uses.
        :param prompt_alias: The prompt alias to follow. Server default ``production``.
        :param model_id: A gateway model id; omitted runs the prompt version's default model.
        :param max_steps: Most model calls in one run, 1–25. Server default 8.
        :param knowledge_bases: Up to 5 of ``{"knowledge_base_id": ..., "top_k": 1–20, "rerank_model_id"?, "decider_model_id"?, "decider_threshold"?}``;
            each becomes a ``search_<name>`` tool.
        :returns: The new agent.
        :raises AcruxCoreError: 404 for an unknown prompt, alias, model or knowledge base;
            409 ``AGENT_NAME_TAKEN`` or ``AGENT_TOOL_NAME_CLASH``.
        """
        body: Dict[str, Any] = {"name": name, "promptId": prompt_id}
        for key, value in (("description", description), ("promptAlias", prompt_alias), ("modelId", model_id), ("maxSteps", max_steps)):
            if value is not None:
                body[key] = value
        if knowledge_bases is not None:
            body["knowledgeBases"] = _kb_refs(knowledge_bases)
        return Agent.from_dict(await self._json("POST", "/agents", body, "creating agent"))

    async def list(self) -> List[Agent]:
        """Lists the team's agents.

        :raises AcruxCoreError: ``API_ERROR`` on a non-2xx response.
        """
        data = await self._json("GET", "/agents", None, "listing agents")
        return [Agent.from_dict(a) for a in data["data"]]

    async def get(self, agent_id: str) -> Agent:
        """Fetches one agent.

        :raises AcruxCoreError: 404 for an unknown agent.
        """
        return Agent.from_dict(await self._json("GET", f"/agents/{quote(agent_id, safe='')}", None, "fetching agent"))

    async def update(
        self,
        agent_id: str,
        *,
        name: Optional[str] = None,
        description: Optional[str] = None,
        prompt_id: Optional[str] = None,
        prompt_alias: Optional[str] = None,
        model_id: Optional[str] = _UNSET,
        max_steps: Optional[int] = None,
        knowledge_bases: Optional[Sequence[Dict[str, Any]]] = None,
    ) -> Agent:
        """Updates an agent; only the arguments you pass change. ``model_id=None`` clears
        the model override; ``knowledge_bases`` replaces the whole list.

        :raises AcruxCoreError: 404 / 409 as for :meth:`create`.
        """
        body: Dict[str, Any] = {}
        for key, value in (("name", name), ("description", description), ("promptId", prompt_id), ("promptAlias", prompt_alias), ("maxSteps", max_steps)):
            if value is not None:
                body[key] = value
        if model_id is not _UNSET:
            body["modelId"] = model_id
        if knowledge_bases is not None:
            body["knowledgeBases"] = _kb_refs(knowledge_bases)
        return Agent.from_dict(await self._json("PATCH", f"/agents/{quote(agent_id, safe='')}", body, "updating agent"))

    async def delete(self, agent_id: str) -> None:
        """Deletes an agent.

        :raises AcruxCoreError: 404 for an unknown agent.
        """
        response = await self._client._request("DELETE", f"/agents/{quote(agent_id, safe='')}", None, "deleting agent")
        if response.status_code >= 400:
            self._client._parse_json_or_throw(response, "deleting agent")

    async def list_runs(self, agent_id: str, *, page: Optional[int] = None, limit: Optional[int] = None) -> AgentRunPage:
        """Lists an agent's runs, newest first.

        :param page: From 1.
        :param limit: 1–100.
        :raises AcruxCoreError: 404 for an unknown agent.
        """
        params = [(k, str(v)) for k, v in (("page", page), ("limit", limit)) if v is not None]
        qs = "?" + "&".join(f"{k}={v}" for k, v in params) if params else ""
        data = await self._json("GET", f"/agents/{quote(agent_id, safe='')}/runs{qs}", None, "listing agent runs")
        return AgentRunPage(
            data=[AgentRun.from_dict(r) for r in data["data"]],
            total=data.get("total", 0),
            page=data.get("page", 1),
            limit=data.get("limit", 0),
        )

    async def get_run(self, agent_id: str, run_id: str) -> AgentRun:
        """Fetches one run with its steps. Use it for a run whose stream ended early.

        :returns: The run; ``status == "running"`` while it is still going.
        :raises AcruxCoreError: 404 for an unknown run.
        """
        path = f"/agents/{quote(agent_id, safe='')}/runs/{quote(run_id, safe='')}"
        return AgentRun.from_dict(await self._json("GET", path, None, "fetching agent run"))

    @staticmethod
    def _event(frame: str) -> Optional[AgentRunEvent]:
        data = _sse_data(frame)
        if data is None:
            return None
        parsed = json.loads(data)
        run = AgentRun.from_dict(parsed["run"]) if isinstance(parsed.get("run"), dict) else None
        return AgentRunEvent(type=parsed.get("type", ""), data=parsed, run=run)
