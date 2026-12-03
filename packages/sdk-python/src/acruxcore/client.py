"""The async AcruxCore client — resource-based namespace pattern."""

from __future__ import annotations

import hashlib
import json
import os
import warnings
from typing import Any, AsyncIterator, Dict, Optional, Set
from urllib.parse import urlparse

import httpx

from .cache import get_cache
from .errors import (
    API_ERROR,
    MISSING_API_KEY,
    MISSING_BASE_URL,
    NETWORK_ERROR,
    AcruxCoreError,
    server_detail,
)
from .evaluations import DatasetsNamespace, ExperimentsNamespace, RunsNamespace, OptimizeNamespace
from .gateway_api import GatewayNamespace
from .http import request_with_retry
from .prompts_api import PromptsNamespace
from .sessions_api import SessionsNamespace
from .agents_api import AgentRun, AgentRunEvent, AgentsNamespace
from .knowledge_bases_api import KnowledgeBasesNamespace
from .models_api import ModelsNamespace
from .span_queue import DEFAULT_MAX_QUEUED_SPANS, SpanQueue
from .tools_api import ToolsNamespace
from .traces_api import TracesNamespace
from .types import ProviderConfig

DEFAULT_MAX_CACHE_SIZE = 500
DEFAULT_MAX_RETRIES = 1
DEFAULT_RETRY_INTERVAL = 500


def _hash_api_key(api_key: str) -> str:
    """Short, non-reversible fingerprint of an API key for use in cache keys."""
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:16]


def _is_loopback_host(hostname: Optional[str]) -> bool:
    """True for local-dev hosts where a plaintext base_url is not a security issue."""
    return hostname in ("localhost", "127.0.0.1", "::1")


#: URLs already warned about.
_warned_cleartext_urls: Set[str] = set()


def _warn_if_cleartext_url(url: str, what: str) -> None:
    """Warn, once per URL, when an Authorization-bearing request is about to travel
    over cleartext HTTP to a non-loopback host.
    """
    parsed = urlparse(url)
    if not parsed.scheme or not parsed.hostname:
        return
    if parsed.scheme == "https" or _is_loopback_host(parsed.hostname):
        return
    key = f"{what}:{url}"
    if key in _warned_cleartext_urls:
        return
    _warned_cleartext_urls.add(key)
    warnings.warn(
        f'acruxcore: {what} "{url}" is not HTTPS — the API key and request/response '
        "bodies sent to it will travel in cleartext. Use an https:// URL outside local "
        "development.",
        stacklevel=3,
    )


class AcruxCore:
    """Async client for AcruxCore — resource-based namespace pattern.

    Every method is accessed through its domain namespace:
    - ``client.prompts.*`` — prompt lifecycle + render
    - ``client.gateway.*`` — chat, stream, run_tool_loop, flush, aclose
    - ``client.traces.*`` — trace CRUD, analytics, feedback
    - ``client.tools.*`` — tool catalog operations
    - ``client.sessions.*`` — session listing
    - ``client.datasets.*`` / ``client.experiments.*`` / ``client.runs.*`` / ``client.optimize.*`` — evaluations

    Create one instance at process startup and reuse it — the render cache is a
    process-wide singleton and ``max_cache_size`` is set by the first instance.
    Close it with :meth:`aclose` or use it as an async context manager.

    Config resolution per field: constructor arg → environment variable → default.

    :param api_key: API key. Fallback: ``ACRUXCORE_API_KEY``.
    :param base_url: API base URL. Fallback: ``ACRUXCORE_BASE_URL``.
    :param cache_ttl: Milliseconds before a cached render is stale. Default 60000.
    :param max_cache_size: Max LRU entries. Default 500 (first instance wins).
    :param max_retries: Retries on transient failure. Default 1 (2 attempts).
    :param retry_interval: Milliseconds between retries. Default 500.
    :param timeout: Per-request timeout in seconds. Default 30.
    :param max_queued_spans: Most trace spans held in memory while the server is
        unreachable, before the oldest are dropped. Default 20,000; raise it to cover
        longer outages, at the cost of memory.
    :param transport: An httpx transport (for testing/injection). Optional.
    :param provider: Client-level BYO default.
    :raises AcruxCoreError: ``MISSING_API_KEY`` / ``MISSING_BASE_URL`` if required
        config is absent.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        *,
        cache_ttl: int = 60_000,
        max_cache_size: int = DEFAULT_MAX_CACHE_SIZE,
        max_retries: int = DEFAULT_MAX_RETRIES,
        retry_interval: int = DEFAULT_RETRY_INTERVAL,
        timeout: float = 30.0,
        max_queued_spans: int = DEFAULT_MAX_QUEUED_SPANS,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        provider: Optional[ProviderConfig] = None,
    ) -> None:
        resolved_key = api_key or os.environ.get("ACRUXCORE_API_KEY")
        if not resolved_key:
            raise AcruxCoreError(
                "acruxcore: api_key is required. Pass it in the constructor or set "
                "ACRUXCORE_API_KEY.",
                MISSING_API_KEY,
            )

        resolved_base = base_url or os.environ.get("ACRUXCORE_BASE_URL")
        if not resolved_base:
            raise AcruxCoreError(
                "acruxcore: base_url is required. Pass it in the constructor or set "
                "ACRUXCORE_BASE_URL.",
                MISSING_BASE_URL,
            )

        self._api_key = resolved_key
        self._base_url = resolved_base.rstrip("/")
        self._cache_ttl = cache_ttl
        self._max_retries = max_retries
        self._retry_interval = retry_interval
        self._provider_default: Optional[ProviderConfig] = provider
        self._timeout = timeout
        self._client = httpx.AsyncClient(timeout=timeout, transport=transport)

        _warn_if_cleartext_url(self._base_url, "base_url")
        if self._provider_default and self._provider_default.get("base_url"):
            _warn_if_cleartext_url(self._provider_default["base_url"], "provider.base_url")

        get_cache(max_cache_size)

        # Span queue — the gateway owns it, but the client creates it here so the
        # exit-flush hook can reach it.
        self._span_queue = SpanQueue(self._send_trace_batch, max_queued_spans=max_queued_spans)

        # Namespace instances
        self.tools = ToolsNamespace(self)
        self.prompts = PromptsNamespace(self, cache_ttl, max_cache_size)
        self.datasets = DatasetsNamespace(self)
        self.experiments = ExperimentsNamespace(self)
        self.runs = RunsNamespace(self)
        self.optimize = OptimizeNamespace(self)
        self.traces = TracesNamespace(self)
        self.sessions = SessionsNamespace(self)
        self.gateway = GatewayNamespace(self)
        self.agents = AgentsNamespace(self)
        self.knowledge_bases = KnowledgeBasesNamespace(self)
        self.models = ModelsNamespace(self)

    # ── host interface ─────────────────────────────────────────────────────

    def _api_key_fingerprint(self) -> str:
        """Short, non-reversible fingerprint of this client's key, for cache keys."""
        return _hash_api_key(self._api_key)

    def _auth_headers(
        self, extra_headers: Optional[Dict[str, str]] = None
    ) -> Dict[str, str]:
        """Shared header shape for every authenticated request this client makes."""
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }
        if extra_headers:
            headers.update(extra_headers)
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]],
        error_context: str,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> httpx.Response:
        """Authenticated request that maps transport errors to ``NETWORK_ERROR``."""
        url = f"{self._base_url}{path}"
        headers = self._auth_headers(extra_headers)
        content = json.dumps(body).encode("utf-8") if body is not None else None
        try:
            return await request_with_retry(
                self._client, method, url, headers=headers, content=content,
                max_retries=self._max_retries, retry_interval_ms=self._retry_interval,
            )
        except httpx.TransportError as err:
            raise AcruxCoreError(
                f"acruxcore: network error {error_context} — {err}", NETWORK_ERROR
            )

    async def _request_raw(
        self,
        method: str,
        path: str,
        content: bytes,
        content_type: str,
        error_context: str,
    ) -> httpx.Response:
        """Authenticated request with a pre-encoded body (e.g. multipart), retried like
        :meth:`_request`, that maps transport errors to ``NETWORK_ERROR``."""
        url = f"{self._base_url}{path}"
        headers = self._auth_headers({"Content-Type": content_type})
        try:
            return await request_with_retry(
                self._client, method, url, headers=headers, content=content,
                max_retries=self._max_retries, retry_interval_ms=self._retry_interval,
            )
        except httpx.TransportError as err:
            raise AcruxCoreError(
                f"acruxcore: network error {error_context} — {err}", NETWORK_ERROR
            )

    def _parse_json_or_throw(self, response: httpx.Response, error_context: str) -> Any:
        """Raise ``API_ERROR`` for a non-2xx response; otherwise return parsed JSON.

        The API's own ``error.message`` is appended when there is one. Without it the
        raised message was only a status and a gerund — ``acruxcore API error 404
        resolving tools`` — while the sentence naming the tool and the cause sat unread
        in ``body`` (issue #349). A 413 with no JSON body (a proxy's HTML page) says the
        request body was too large.
        """
        if response.status_code >= 400:
            body = self._safe_json(response)
            # A 413 that is not our JSON came from a proxy in front of the API (nginx
            # answers with HTML), so there is no server message: say what it means instead.
            detail = (
                ": the request body is too large for a proxy between this client and AcruxCore"
                if response.status_code == 413 and body is None
                else server_detail(body)
            )
            raise AcruxCoreError(
                f"acruxcore API error {response.status_code} {error_context}{detail}",
                API_ERROR,
                response.status_code,
                body,
            )
        return response.json()

    async def _raw_request(
        self, method: str, path: str, body: Optional[Dict[str, Any]] = None
    ) -> httpx.Response:
        """Authenticated request that lets :class:`httpx.TransportError` propagate."""
        url = f"{self._base_url}{path}"
        headers = self._auth_headers()
        content = json.dumps(body).encode("utf-8") if body is not None else None
        return await request_with_retry(
            self._client, method, url, headers=headers, content=content,
            max_retries=self._max_retries, retry_interval_ms=self._retry_interval,
        )

    @staticmethod
    def _safe_json(response: httpx.Response) -> Any:
        try:
            return response.json()
        except (ValueError, json.JSONDecodeError):
            return None

    async def _send_trace_batch(self, batch: list) -> None:
        """Sender the span queue drives. Failures propagate so the queue can warn and drop."""
        response = await request_with_retry(
            self._client,
            "POST",
            f"{self._base_url}/traces",
            headers=self._auth_headers(),
            content=json.dumps({"traces": batch}).encode("utf-8"),
            max_retries=self._max_retries,
            retry_interval_ms=self._retry_interval,
        )
        if response.status_code >= 400:
            raise AcruxCoreError(
                f"acruxcore API error {response.status_code} reporting traces",
                API_ERROR,
                response.status_code,
                self._safe_json(response),
            )

    # ── lifecycle ──────────────────────────────────────────────────────────

    async def run_agent(
        self,
        agent: str,
        *,
        message: Optional[str] = None,
        variables: Optional[Dict[str, Any]] = None,
        conversation_id: Optional[str] = None,
        new_conversation: bool = False,
    ) -> AgentRun:
        """Runs a server-side agent and waits for its answer. Same as ``client.agents.run``.

        :raises AcruxCoreError: ``API_ERROR`` when the run is refused before it starts;
            ``STREAM_ENDED`` when the connection closes before the run finishes.
        """
        return await self.agents.run(
            agent, message=message, variables=variables, conversation_id=conversation_id, new_conversation=new_conversation
        )

    def stream_agent(
        self,
        agent: str,
        *,
        message: Optional[str] = None,
        variables: Optional[Dict[str, Any]] = None,
        conversation_id: Optional[str] = None,
        new_conversation: bool = False,
    ) -> AsyncIterator[AgentRunEvent]:
        """Runs a server-side agent and yields each step. Same as ``client.agents.stream``."""
        return self.agents.stream(
            agent, message=message, variables=variables, conversation_id=conversation_id, new_conversation=new_conversation
        )

    async def __aenter__(self) -> "AcruxCore":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        """Flush pending traces, then close the HTTP connection pool. Idempotent.

        ``async with AcruxCore() as hub`` calls this for you. Call it by hand from code
        that cannot use ``async with`` — a notebook cell, a REPL, or a server whose
        shutdown hook owns the client's lifetime. Skipping it leaks the pool: a process
        that builds one client per request or per job accumulates open sockets, and httpx
        reports that only as a ``ResourceWarning``, which is off by default.

        Order matters. The flush is first because it sends a final ``POST /traces`` over
        the very pool being closed; closing first would drop those spans silently.
        """
        await self.gateway.aclose()
        await self._client.aclose()
