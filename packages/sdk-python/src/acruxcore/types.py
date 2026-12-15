"""Type definitions for the AcruxCore SDK.

Wire-facing structures you *pass in* (messages, tool definitions, spans) are
``TypedDict``\\s — plain dicts at runtime, so they serialize straight to JSON.
Structures the SDK *returns* are ``dataclass``\\es with attribute access and a
``from_dict`` builder that maps the API's camelCase JSON keys to snake_case
Python attributes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Union

try:  # Python 3.11+
    from typing import TypedDict, Literal
except ImportError:  # pragma: no cover
    from typing_extensions import TypedDict, Literal  # type: ignore

# --- Enums (as string literals, mirroring the API) -------------------------

SpanKind = Literal["llm", "tool", "retrieval", "embedding", "agent", "chain", "other", "rerank", "decision"]
SpanStatus = Literal["ok", "error", "unset"]
#: How a span failed, as ``traces.list(error_type=...)`` filters it.
SpanErrorType = Literal[
    "transport", "http_status", "tool_declared", "schema_mismatch", "transform", "provider_error"
]
Role = Literal["system", "user", "assistant", "tool"]
#: Which prompt→tool binding decided a resolved tool: the prompt alias's own row
#: (``"alias"``) or the prompt default it would otherwise inherit (``"default"``).
BindingSource = Literal["alias", "default"]


# --- Wire-in TypedDicts ----------------------------------------------------


class ToolCallFunction(TypedDict):
    """The ``function`` payload of a tool call. ``arguments`` is a JSON string."""

    name: str
    arguments: str


class _ToolCallRequired(TypedDict):
    id: str
    type: Literal["function"]
    function: ToolCallFunction


class ToolCall(_ToolCallRequired, total=False):
    """A tool call emitted by the model.

    ``extra_content`` carries provider data that must go back with the call on the next
    turn. Today that is only Gemini's ``{"google": {"thought_signature": ...}}``: a
    Gemini 3 model refuses a follow-up turn whose function call has lost it. Keep the
    tool call as you received it and the SDK and the gateway send it back for you.
    """

    extra_content: Dict[str, Any]


class CacheControl(TypedDict):
    """Anthropic's prompt-cache marker. ``type`` is always ``"ephemeral"``."""

    type: Literal["ephemeral"]


class TextPart(TypedDict):
    """A text part of a message's ``content`` list."""

    type: Literal["text"]
    text: str


class _ImageUrlRequired(TypedDict):
    # The required half of ImageUrl. ``typing.Required`` needs Python 3.11, and the
    # SDK supports 3.9, so the required and optional keys sit in two classes.
    url: str


class ImageUrl(_ImageUrlRequired, total=False):
    """The ``image_url`` of an :class:`ImagePart`.

    ``url`` is required: an http(s) link the model's provider downloads, or a
    ``data:image/<type>;base64,...`` URL that carries the bytes. ``detail`` is an
    OpenAI-only hint. In a stored prompt, ``url`` can be a template such as
    ``{{ receipt_url }}``.
    """

    detail: Literal["auto", "low", "high"]


class ImagePart(TypedDict):
    """An image part of a message's ``content`` list."""

    type: Literal["image_url"]
    image_url: ImageUrl


#: One part of a message's ``content`` list: text or an image.
ContentPart = Union[TextPart, ImagePart]


class Message(TypedDict, total=False):
    """A single chat message.

    ``role`` and ``content`` are always present (``content`` may be ``None`` for
    an assistant turn that only calls tools). A ``user`` message can instead hold
    a list of text and image parts, to send an image to a vision model. A reply
    from the model is always text or ``None``. ``tool_calls`` appears on assistant
    turns that call tools; ``tool_call_id`` on ``tool`` result messages.
    ``cache_control`` asks an Anthropic model to cache the prompt up to and
    including this message; the gateway drops it for every other model.
    """

    role: Role
    content: Union[str, List[ContentPart], None]
    tool_calls: List[ToolCall]
    tool_call_id: str
    cache_control: CacheControl


class ToolFunctionDef(TypedDict, total=False):
    name: str
    description: str
    parameters: Dict[str, Any]


class ToolDefinition(TypedDict):
    """An OpenAI-shaped tool (function) definition."""

    type: Literal["function"]
    function: ToolFunctionDef


class ToolRef(TypedDict, total=False):
    """A reference to a catalog tool by name, naming one build in one of two ways.

    Either ``alias`` (the alias to follow, defaulting to ``production`` server-side)
    or ``version`` (one exact version to pin) — never both, which the API rejects
    with a 400 rather than picking one, since a ref carrying both names two
    different builds.
    """

    name: str
    alias: str
    #: Pin one exact version instead of following an alias.
    version: int


#: What kind of server a BYO provider is. Mirrors the gateway's connection types.
ProviderKind = Literal["openai", "openai_compatible", "anthropic", "gemini"]


class _ProviderConfigRequired(TypedDict):
    api_key: str


class ProviderConfig(_ProviderConfigRequired, total=False):
    """BYO (bring-your-own-key) provider config.

    Present on a ``chat()``/``run_tool_loop()`` call (or the client's default)
    routes the call directly to ``base_url`` instead of our gateway — the gateway
    hop is skipped entirely, and ``api_key`` is sent only to ``base_url``, never
    to us.

    ``kind`` says what kind of server ``base_url`` is, and so which API the SDK
    speaks to it:

    - ``"anthropic"`` calls Anthropic's native Messages API (``POST {base_url}/messages``,
      key sent as ``x-api-key``). ``base_url`` defaults to ``https://api.anthropic.com/v1``.
    - ``"gemini"`` calls Gemini's native API
      (``POST {base_url}/models/{model}:generateContent``, key sent as
      ``x-goog-api-key``). ``base_url`` defaults to
      ``https://generativelanguage.googleapis.com/v1beta``.
    - ``"openai"`` calls OpenAI chat completions and sends ``max_tokens=`` as
      ``max_completion_tokens``, which OpenAI's reasoning models (gpt-5, the o-series)
      require. Set it for Azure OpenAI or a proxy in front of OpenAI.
    - ``"openai_compatible"`` calls OpenAI chat completions and sends ``max_tokens``, the
      only name many compatible servers know (OpenRouter, Groq, Together, vLLM, ...).

    For the two native kinds, the SDK translates the request and the reply, so
    ``chat()``, ``stream()`` and the tool loops take and return the same
    OpenAI-shaped messages for every provider. Leave ``kind`` out and the host
    decides: ``api.anthropic.com`` is ``"anthropic"``, Google's ``generativelanguage``
    host is ``"gemini"`` (unless the path ends in ``/openai``), OpenAI's own hosts are
    ``"openai"``, and every other host is ``"openai_compatible"``.
    """

    base_url: str
    kind: ProviderKind


class GatewayControl(TypedDict, total=False):
    """Per-call gateway controls, sent as the request body's ``gateway`` object.

    These govern what the **gateway** does with your call upstream. They are a
    different layer from the client's own ``max_retries``, which only retries this
    SDK's HTTP request to AcruxCore and never changes how many times a provider is
    called.

    ``max_retries``
        How many extra times the gateway may call the **same model on the same
        credential** after a transient failure (a ``429``, a ``5xx``, or a network
        error). ``0`` to ``5``; the gateway's own default is 1. ``0`` turns
        same-model retries off without touching the fallback chain — the setting for
        a call that is not safe to repeat. Not honoured on a streaming call, where a
        stream commits to a deployment as soon as its first chunk arrives.

    ``fallback``
        Whether a failed model may hand off to the next model in its fallback chain
        (default ``True``). ``False`` means "this model or nothing": the failure
        comes back as an error instead of a different model's answer. It does not
        disable retries, because a retry is the same model.

    Ignored on a BYO-provider call, which never reaches an AcruxCore gateway.
    """

    max_retries: int
    fallback: bool


# ``ToolChoice`` — how the model should use tools.
ToolChoice = Union[Literal["auto", "none", "required"], Dict[str, Any]]

# ``ResponseFormat`` — structured-output response format (OpenAI-shaped
# ``response_format``), passed straight through to the gateway. ``"json_schema"``
# asks the model for a specific typed shape: the gateway translates the format to
# each provider's native structured-output mode (OpenAI/Gemini natively; Anthropic
# via a forced tool call under the hood, invisible to the caller) and relies on the
# *provider* to honor it. The gateway does NOT validate the model's returned
# content against ``json_schema["schema"]`` itself, so if schema conformance is
# load-bearing, parse and validate the returned content on your side.
#
# Mutually exclusive with ``tools``/``tool_choice``/``tool_refs`` on the same gateway
# request — the gateway rejects a request carrying both with a 400
# ``VALIDATION_ERROR``, whether the tools are inline, resolved from ``tool_refs``, or
# auto-attached from a stored prompt version (the gateway re-checks after resolving
# all three, so there's no combination that slips through). Pass both to
# ``acruxcore.run_tool_loop`` and the SDK handles it for you: it gathers with ``tools``
# and no ``response_format``, then makes one follow-up call with ``response_format`` set
# and no tools to shape the final typed answer, both on one trace. Only ``chat()``
# callers — who manage their own messages — must keep the two apart manually.
#
# Two ways to build one. Either hand-write the OpenAI-shaped dict directly (zero
# dependencies), or build it from a pydantic v2 ``BaseModel`` via
# :func:`acruxcore.pydantic_response_format` — typed, with ``Field(description=...)``
# guidance the model reads per-field. The dict form is the wire shape; the pydantic
# helper just produces that same dict, so the two are interchangeable.
ResponseFormat = Dict[str, Any]


class SpanUsage(TypedDict, total=False):
    """Token counts on a span. ``cachedTokens`` is the part of ``promptTokens`` served from
    the provider's prompt cache; the server prices it at the cached input rate, so leaving
    it out bills every prompt token at the full rate. It may not exceed ``promptTokens``."""

    promptTokens: int
    completionTokens: int
    totalTokens: int
    cachedTokens: int


class IngestSpan(TypedDict, total=False):
    """One OTel-shaped span to report via :meth:`AcruxCore.trace`.

    ``span_id`` is a caller-chosen opaque id, unique within its trace;
    ``parentSpanId`` links to another span's ``spanId``. Keys are camelCase
    because they are sent to the API verbatim.
    """

    spanId: str
    parentSpanId: str
    name: str
    kind: SpanKind
    status: SpanStatus
    startTime: str  # ISO-8601 with tz offset or Z
    endTime: str
    model: str
    provider: str
    usage: SpanUsage
    costUsd: float
    promptVersionId: str
    #: The prompt variables behind this span's ``input``. Stored beside the payload and
    #: read back when feedback on the trace is turned into an evaluation dataset example,
    #: which is why a self-reported ``llm`` span wants it whenever ``promptVersionId``
    #: is set.
    variables: Any
    input: Any
    output: Any
    attributes: Dict[str, Any]
    error: str


class TraceInput(TypedDict, total=False):
    """Input to :meth:`AcruxCore.trace`.

    Omit ``traceId`` to mint a new trace; pass one to append spans to it.
    """

    traceId: str
    sessionId: str
    userId: str
    name: str
    capturePayloads: bool
    tags: List[str]
    metadata: Dict[str, Any]
    spans: List[IngestSpan]


class PromptMessage(TypedDict):
    """A single chat message in a prompt version's template, for
    :meth:`~acruxcore.prompts_api.PromptsNamespace.commit_version`.

    Purpose-built and narrower than the gateway's :class:`Message`: a prompt
    version's messages are a nunjucks template string, or a list of text and
    image parts whose text and image ``url`` are each a template (only a
    ``user`` message may hold an image). The role is one of the three
    template-eligible roles — never ``"tool"``, never ``None`` content, never
    ``tool_calls`` — matching the API's ``MessageSchema`` enum. Reusing the
    gateway ``Message`` TypedDict here would type-check a shape the server
    rejects with a 400 at runtime.
    """

    role: Literal["system", "user", "assistant"]
    content: Union[str, List[ContentPart]]


# --- Returned dataclasses --------------------------------------------------


@dataclass
class ChatUsage:
    """Token usage from the gateway's OpenAI-shaped ``usage`` object."""

    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    total_tokens: Optional[int] = None
    #: The part of ``prompt_tokens`` the provider served from its prompt cache — a subset,
    #: not an addition. Set only when the provider reported a count above zero.
    cached_tokens: Optional[int] = None
    #: The part of ``completion_tokens`` a reasoning model spent thinking before it
    #: answered — a subset, not an addition. Set only when reported above zero.
    reasoning_tokens: Optional[int] = None


@dataclass
class GatewayCallMeta:
    """Metadata the gateway stamps on every ``/gateway/chat/completions`` call."""

    request_id: Optional[str] = None
    provider: Optional[str] = None
    model: Optional[str] = None
    #: Parsed from ``x-gateway-cost-usd``; ``None`` when absent (streaming, unpriced).
    cost_usd: Optional[float] = None
    cache: Optional[str] = None
    #: The trace this call's ``llm`` span landed in (``x-gateway-trace-id``).
    trace_id: Optional[str] = None
    #: Opaque ref of the ``llm`` span the gateway recorded (``x-gateway-span-id``).
    span_ref: Optional[str] = None


@dataclass
class ToolResolution:
    """Per-tool resolution metadata returned alongside :attr:`RenderResult.tools` —
    parallel to it, never merged into it, since a ``tools`` entry is sometimes
    forwarded as-is into a provider's ``tools`` array and must stay exactly
    OpenAI-shaped. Reports which tool alias (or pin) each binding actually
    resolved through, and which binding decided it. See
    :func:`with_tool_override`.
    """

    #: The tool's catalog name — matches ``function["name"]`` on the paired ``tools`` entry.
    name: str
    #: The tool alias actually followed, or ``None`` when the binding is pinned.
    alias: Optional[str] = None
    #: The pinned version number, or ``None`` when the binding follows an alias.
    pinned_version_number: Optional[int] = None
    #: The tool version number this render actually resolved to, either way.
    version_number: int = 0
    #: Which binding decided this entry: ``"alias"`` when the prompt alias being
    #: rendered has a binding of its own for this tool, ``"default"`` when it
    #: inherited the prompt's default binding.
    source: BindingSource = "default"


@dataclass
class RenderResult:
    """Result of :meth:`AcruxCore.render_prompt`."""

    messages: List[Message]
    tools: List[ToolDefinition] = field(default_factory=list)
    #: Per-tool resolution metadata, parallel to ``tools`` — see :class:`ToolResolution`.
    tool_resolutions: List[ToolResolution] = field(default_factory=list)
    #: The prompt version's bound default model, or ``None`` when none is set.
    #: Pass it to :meth:`AcruxCore.chat` / :meth:`AcruxCore.run_tool_loop` to run
    #: the prompt on its bound model instead of hardcoding one.
    model: Optional[str] = None
    #: The resolved prompt version's id, or ``None`` if the server response omitted it
    #: (defensive default; the render endpoint always includes it). Pass to
    #: :meth:`AcruxCore.chat` / :meth:`AcruxCore.run_tool_loop` as ``prompt_version_id``
    #: for trace lineage.
    version_id: Optional[str] = None
    #: The resolved prompt version's number (matches version_id 1:1), or ``None``.
    version_number: Optional[int] = None
    #: The variables this render was performed with — exactly what was passed to
    #: :meth:`AcruxCore.render_prompt`, echoed back so a caller holding only the result
    #: still has them. :meth:`AcruxCore.run_prompt_with_tools` forwards them for you;
    #: pass them yourself as ``variables=`` whenever you hand the rendered messages over
    #: by hand, or the run cannot become an evaluation dataset example.
    variables: Dict[str, Any] = field(default_factory=dict)


@dataclass
class ChatResult:
    """Result of a non-streaming :meth:`AcruxCore.chat` call."""

    id: str
    model: str
    #: The assistant's text; ``None`` when the turn only calls tools.
    content: Optional[str]
    #: The full assistant message, including any ``tool_calls`` (never dispatched).
    message: Message
    finish_reason: Optional[str]
    gateway: GatewayCallMeta
    usage: Optional[ChatUsage] = None


@dataclass
class ChatChunk:
    """One SSE chunk from a streaming :meth:`AcruxCore.chat` call."""

    id: str
    model: str
    delta: Dict[str, Any]
    finish_reason: Optional[str]


@dataclass
class RunToolLoopResult:
    """Result of :meth:`AcruxCore.run_tool_loop`."""

    content: str
    messages: List[Message]
    iterations: int
    stopped_at_limit: bool
    #: The trace id spans were reported under, or ``None`` when ``trace=False``.
    trace_id: Optional[str] = None


@dataclass
class ToolLoopContentEvent:
    """Model text, as it arrives, from a streaming tool loop.

    Deltas from *every* round are emitted, not only the final one — whether a round
    turns out to be the last is only known once its ``finish_reason`` arrives, so
    holding a round back would withhold the final answer, which is the one thing
    streaming exists to deliver. Use :attr:`round` to tell a mid-loop preamble
    ("let me check the weather") apart from the answer: a preamble is followed by a
    ``tool_call`` event on the same round.
    """

    #: The text fragment. Concatenate these to rebuild the round's message.
    delta: str
    #: 0-based loop round this fragment came from.
    round: int
    type: Literal["content"] = "content"


@dataclass
class ToolLoopToolCallEvent:
    """The model asked for a tool, and the SDK is about to run it."""

    #: The tool call's id, matching the ``tool_result`` event that follows.
    id: str
    #: Catalog name of the tool being called.
    name: str
    #: The model's arguments, already parsed from their JSON string.
    arguments: Dict[str, Any]
    #: 0-based loop round that asked for this call.
    round: int
    type: Literal["tool_call"] = "tool_call"


@dataclass
class ToolLoopToolResultEvent:
    """A tool finished — successfully, or with the error that ends the loop."""

    #: The id of the ``tool_call`` event this answers.
    id: str
    #: Catalog name of the tool that ran.
    name: str
    #: 0-based loop round this call belonged to.
    round: int
    #: Whatever the tool returned; ``None`` when it raised.
    result: Any = None
    #: The failure message when the tool raised. The loop then stops and the
    #: exception is re-raised out of the iteration, so this event is the last
    #: chance to show what went wrong before that.
    error: Optional[str] = None
    type: Literal["tool_result"] = "tool_result"


@dataclass
class ToolLoopDoneEvent:
    """The loop finished. Always the last event of a successful stream."""

    #: Exactly what the non-streaming :meth:`AcruxCore.run_tool_loop` would return —
    #: final content, the full message list, iteration count and trace id.
    result: "RunToolLoopResult"
    type: Literal["done"] = "done"


#: One event from a streaming tool loop, discriminated on ``.type``. A union rather
#: than raw text deltas because a UI needs to render "running get_weather…" as its
#: own state, not as more model text.
ToolLoopEvent = Union[
    ToolLoopContentEvent,
    ToolLoopToolCallEvent,
    ToolLoopToolResultEvent,
    ToolLoopDoneEvent,
]


@dataclass
class TraceResult:
    """Result of :meth:`AcruxCore.trace` — the resolved trace id."""

    trace_id: str


@dataclass
class FeedbackResult:
    """A feedback row as returned by the traces feedback endpoints."""

    id: str
    trace_id: Optional[str]
    span_id: Optional[str]
    rating: Optional[int]
    label: Optional[str]
    comment: Optional[str]
    source: Optional[str]
    created_by: Optional[str]
    created_at: Optional[str]
    updated_at: Optional[str]
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "FeedbackResult":
        return cls(
            id=d.get("id"),
            trace_id=d.get("traceId"),
            span_id=d.get("spanId"),
            rating=d.get("rating"),
            label=d.get("label"),
            comment=d.get("comment"),
            source=d.get("source"),
            created_by=d.get("createdBy"),
            created_at=d.get("createdAt"),
            updated_at=d.get("updatedAt"),
            raw=d,
        )


@dataclass
class TraceSummary:
    """Trace header, as returned by ``GET /traces/:id`` and ``GET /traces``."""

    id: str
    name: Optional[str]
    session_id: Optional[str]
    status: Optional[str]
    started_at: Optional[str]
    ended_at: Optional[str]
    span_count: Optional[int]
    total_cost_usd: Optional[float]
    total_tokens: Optional[int]
    duration_ms: Optional[int] = None
    user_id: Optional[str] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "TraceSummary":
        return cls(
            id=d.get("id"),
            name=d.get("name"),
            session_id=d.get("sessionId"),
            status=d.get("status"),
            started_at=d.get("startedAt"),
            ended_at=d.get("endedAt"),
            span_count=d.get("spanCount"),
            total_cost_usd=d.get("totalCostUsd"),
            total_tokens=d.get("totalTokens"),
            duration_ms=d.get("durationMs"),
            user_id=d.get("userId"),
            raw=d,
        )


@dataclass
class TraceSpan:
    """One span in the tree returned by ``GET /traces/:id``, nested via ``children``."""

    span_id: str
    parent_span_id: Optional[str]
    kind: Optional[str]
    name: Optional[str]
    status: Optional[str]
    started_at: Optional[str]
    ended_at: Optional[str]
    latency_ms: Optional[int]
    model: Optional[str]
    provider: Optional[str]
    prompt_tokens: Optional[int]
    completion_tokens: Optional[int]
    total_tokens: Optional[int]
    cost_usd: Optional[float]
    prompt_version_id: Optional[str]
    gateway_request_id: Optional[str]
    error_message: Optional[str]
    attributes: Dict[str, Any] = field(default_factory=dict)
    tags: List[str] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)
    payload: Optional[Dict[str, Any]] = None
    children: List["TraceSpan"] = field(default_factory=list)
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "TraceSpan":
        return cls(
            span_id=d.get("spanId"),
            parent_span_id=d.get("parentSpanId"),
            kind=d.get("kind"),
            name=d.get("name"),
            status=d.get("status"),
            started_at=d.get("startedAt"),
            ended_at=d.get("endedAt"),
            latency_ms=d.get("latencyMs"),
            model=d.get("model"),
            provider=d.get("provider"),
            prompt_tokens=d.get("promptTokens"),
            completion_tokens=d.get("completionTokens"),
            total_tokens=d.get("totalTokens"),
            cost_usd=d.get("costUsd"),
            prompt_version_id=d.get("promptVersionId"),
            gateway_request_id=d.get("gatewayRequestId"),
            error_message=d.get("errorMessage"),
            attributes=d.get("attributes") or {},
            tags=d.get("tags") or [],
            metadata=d.get("metadata") or {},
            payload=d.get("payload"),
            children=[cls.from_dict(c) for c in (d.get("children") or [])],
            raw=d,
        )


@dataclass
class GetTraceResult:
    """Result of :meth:`AcruxCore.get_trace` — the trace header plus its span tree."""

    trace: TraceSummary
    spans: List[TraceSpan]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "GetTraceResult":
        return cls(
            trace=TraceSummary.from_dict(d.get("trace") or {}),
            spans=[TraceSpan.from_dict(s) for s in (d.get("spans") or [])],
        )


@dataclass
class ListTracesResult:
    """Result of :meth:`AcruxCore.list_traces` — a page of trace summaries.

    :param total: Matching traces, counted up to the page's offset plus 10,000. When
        more match, this is that limit and ``total_capped`` is ``True``.
    :param total_capped: ``True`` when more traces match than ``total``, which is then a
        lower bound.
    """

    data: List[TraceSummary]
    total: int
    page: int
    limit: int
    total_capped: bool = False

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ListTracesResult":
        return cls(
            data=[TraceSummary.from_dict(t) for t in (d.get("data") or [])],
            total=d.get("total", 0),
            page=d.get("page", 1),
            limit=d.get("limit", 0),
            total_capped=bool(d.get("totalCapped", False)),
        )


@dataclass
class ToolSyncResult:
    """Outcome of one ``POST /tools/sync`` call.

    :param tool_id: The catalog tool, created by the call if the name was new.
    :param version_number: The version the alias points at after the call.
    :param committed: ``False`` when the submitted spec already matched the live one.
    :param alias: The alias that now points at ``version_number``.
    :param superseded_source: ``'dashboard'`` when this commit replaced a
        dashboard-authored version — a hand edit has stopped being live. ``None``
        otherwise.
    :param version_id: The id of that version — the value a tool span records as
        ``toolVersionId``. ``None`` only from an API older than this field.
    """

    tool_id: str
    version_number: int
    committed: bool
    alias: str
    superseded_source: Optional[str] = None
    version_id: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolSyncResult":
        return cls(
            tool_id=d["toolId"],
            version_number=d["versionNumber"],
            committed=bool(d["committed"]),
            alias=d["alias"],
            superseded_source=d.get("supersededSource"),
            version_id=d.get("versionId"),
        )


@dataclass
class ResolvedTool:
    """One resolved catalog tool, from ``POST /tools/resolve``.

    :param tool_id: The tool's id — what :meth:`AcruxCore.tools.execute` needs.
    :param version_number: The version the ref's alias resolved to.
    :param executor_type: ``'client'`` (you run it) or ``'http'`` (the platform can).
    :param function: The OpenAI-shaped ``{name, description?, parameters}``.
    :param result_schema: The shape the tool promises to return, when its version
        declares one. Present so a CLIENT-side tool is checked against the same contract
        the platform applies to an ``http`` one — otherwise the same tool would be
        validated or not depending on who ran it (issue #452).
    :param result_schema_severity: ``'warn'`` or ``'error'`` — what a mismatch means.
    :param version_id: The resolved version's id — the value a tool span records as
        ``toolVersionId``. ``None`` only from an API older than this field.
    """

    tool_id: str
    version_number: int
    executor_type: str
    function: Dict[str, Any]
    result_schema: Optional[Dict[str, Any]] = None
    result_schema_severity: Optional[str] = None
    version_id: Optional[str] = None

    @property
    def name(self) -> str:
        """The function name the model calls."""
        return str(self.function["name"])

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ResolvedTool":
        return cls(
            tool_id=d["toolId"],
            version_number=d["versionNumber"],
            executor_type=d["executorType"],
            function=d["function"],
            result_schema=d.get("resultSchema"),
            result_schema_severity=d.get("resultSchemaSeverity"),
            version_id=d.get("versionId"),
        )


@dataclass
class ToolExecuteResult:
    """Outcome of a server-side tool execution (``POST /tools/:id/execute``).

    :param result: The tool's (possibly response-transformed) return value.
    :param status: The upstream HTTP status the executor saw.
    :param latency_ms: Server-measured wall-clock duration.
    :param tool_version_id: The version that actually ran.
    :param error: Present when a detector classified this call as failed. Note that this
        does NOT mean the call raised — a tool whose upstream answered 503, or whose own
        ``failureWhen`` predicate fired, still returns its body here while its span is
        already red. Whether that stops the agent is the caller's decision.
    :param warning: Present when a detector fired but did not consider the call failed.
    """

    result: Any
    status: int
    latency_ms: int
    tool_version_id: str
    error: Optional[Dict[str, str]] = None
    warning: Optional[Dict[str, str]] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolExecuteResult":
        return cls(
            result=d.get("result"),
            status=d["status"],
            latency_ms=d["latencyMs"],
            tool_version_id=d["toolVersionId"],
            error=d.get("error"),
            warning=d.get("warning"),
        )


# --- client.traces / client.sessions -----------------------------------------
#
# Result dataclasses for TracesNamespace and SessionsNamespace (see traces_api.py
# and sessions_api.py). Unlike the TypeScript SDK's `AnalyticsOptions`/
# `FeedbackSummaryOptions`/`ListFeedbackOptions`/`SessionListOptions`, no options
# dataclasses exist here — the Python methods take the same fields as ordinary
# keyword arguments instead, matching this SDK's existing style (see
# `list_traces` in client.py).


@dataclass
class LatencyPercentiles:
    """p50/p95/p99 latency in milliseconds. Each is ``None`` when the group has
    no timed spans."""

    p50: Optional[float]
    p95: Optional[float]
    p99: Optional[float]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "LatencyPercentiles":
        return cls(p50=d.get("p50"), p95=d.get("p95"), p99=d.get("p99"))


@dataclass
class AnalyticsTotals:
    """Aggregate metrics shared by the range-wide totals and each grouped bucket."""

    requests: int
    #: Fraction (0..1) of spans with ``status == 'error'`` — NOT a percentage.
    error_rate: float
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    #: Null-cost spans sum as 0, so this is never ``None`` itself.
    cost_usd: float
    latency_ms: LatencyPercentiles

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "AnalyticsTotals":
        return cls(
            requests=d.get("requests", 0),
            error_rate=d.get("errorRate", 0.0),
            prompt_tokens=d.get("promptTokens", 0),
            completion_tokens=d.get("completionTokens", 0),
            total_tokens=d.get("totalTokens", 0),
            cost_usd=d.get("costUsd", 0.0),
            latency_ms=LatencyPercentiles.from_dict(d.get("latencyMs") or {}),
        )


@dataclass
class AnalyticsBucket:
    """One grouped bucket — ``key`` is a day string, model name, session id, or
    prompt-version label. Carries the same metrics as :class:`AnalyticsTotals`."""

    key: str
    requests: int
    error_rate: float
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    cost_usd: float
    latency_ms: LatencyPercentiles

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "AnalyticsBucket":
        return cls(
            key=d["key"],
            requests=d.get("requests", 0),
            error_rate=d.get("errorRate", 0.0),
            prompt_tokens=d.get("promptTokens", 0),
            completion_tokens=d.get("completionTokens", 0),
            total_tokens=d.get("totalTokens", 0),
            cost_usd=d.get("costUsd", 0.0),
            latency_ms=LatencyPercentiles.from_dict(d.get("latencyMs") or {}),
        )


@dataclass
class CostPerTrace:
    """Median and p99 of one trace's summed span cost (USD). Each is ``None``
    when the window has no trace."""

    p50: Optional[float]
    p99: Optional[float]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "CostPerTrace":
        return cls(p50=d.get("p50"), p99=d.get("p99"))


@dataclass
class AnalyticsResult:
    """Result of :meth:`~acruxcore.traces_api.TracesNamespace.analytics`."""

    #: Resolved window start, ``YYYY-MM-DD``. Attribute is ``from_`` (with the
    #: trailing underscore) because ``from`` is a Python keyword.
    from_: str
    #: Resolved window end, ``YYYY-MM-DD``.
    to: str
    group_by: str
    totals: AnalyticsTotals
    #: One entry per distinct group key that occurred in the window. A bucket
    #: whose group key is null (e.g. a span with no model) is omitted here
    #: entirely, even though it is still counted in ``totals``.
    buckets: List[AnalyticsBucket] = field(default_factory=list)
    #: The distribution of cost per trace, over spans that match the same window
    #: and filters. ``None`` from a server older than this SDK.
    cost_per_trace: Optional[CostPerTrace] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "AnalyticsResult":
        cpt = d.get("costPerTrace")
        return cls(
            from_=d["from"],
            to=d["to"],
            group_by=d["groupBy"],
            totals=AnalyticsTotals.from_dict(d.get("totals") or {}),
            buckets=[AnalyticsBucket.from_dict(b) for b in (d.get("buckets") or [])],
            cost_per_trace=CostPerTrace.from_dict(cpt) if cpt is not None else None,
        )


@dataclass
class TraceFacets:
    """Result of :meth:`~acruxcore.traces_api.TracesNamespace.list_facets` — the
    team's distinct tags and metadata keys."""

    tags: List[str] = field(default_factory=list)
    metadata_keys: List[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "TraceFacets":
        return cls(tags=d.get("tags") or [], metadata_keys=d.get("metadataKeys") or [])


@dataclass
class FacetValuesResult:
    """Result of :meth:`~acruxcore.traces_api.TracesNamespace.get_facet_values` —
    the team's distinct values for one metadata key. Note the response (and this
    dataclass) carries no ``key`` field, only ``values``."""

    values: List[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "FacetValuesResult":
        return cls(values=d.get("values") or [])


@dataclass
class TraceSettings:
    """Result of :meth:`~acruxcore.traces_api.TracesNamespace.get_settings` /
    :meth:`~acruxcore.traces_api.TracesNamespace.update_settings`."""

    capture_payloads: bool
    #: ``None`` until the team's settings row has ever been written (lazy default).
    updated_at: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "TraceSettings":
        return cls(capture_payloads=bool(d["capturePayloads"]), updated_at=d.get("updatedAt"))


@dataclass
class FeedbackBucket:
    """One grouped bucket in :class:`FeedbackSummaryResult`."""

    key: str
    count: int
    #: Mean of non-null ratings in the bucket; ``None`` when the bucket has no ratings.
    avg_rating: Optional[float]
    #: Count of feedback rows with ``rating < 0`` (thumbs-down).
    down_count: int
    #: Readable name: the model, or ``"<prompt name> v<n>"`` for a prompt
    #: version (``key`` stays the raw version UUID). Defaulted and placed last
    #: so positional construction from before this field existed still works.
    label: str = ""
    #: Prompt owning this version, for linking a bucket back to its prompt.
    #: ``None`` when grouping by model, or when the version id no longer resolves.
    prompt_id: Optional[str] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "FeedbackBucket":
        return cls(
            key=d["key"],
            count=d.get("count", 0),
            avg_rating=d.get("avgRating"),
            down_count=d.get("downCount", 0),
            label=d.get("label", d["key"]),
            prompt_id=d.get("promptId"),
        )


@dataclass
class FeedbackSummaryResult:
    """Result of :meth:`~acruxcore.traces_api.TracesNamespace.get_feedback_summary`.
    A group key with no feedback yet is simply absent from ``buckets``, never a
    zeroed entry."""

    group_by: str
    buckets: List[FeedbackBucket] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "FeedbackSummaryResult":
        return cls(
            group_by=d["groupBy"],
            buckets=[FeedbackBucket.from_dict(b) for b in (d.get("buckets") or [])],
        )


@dataclass
class FeedbackListResult:
    """Result of :meth:`~acruxcore.traces_api.TracesNamespace.list_feedback` —
    team-wide, newest-first, paginated. ``data`` reuses :class:`FeedbackResult`
    (the same row shape the flat ``submit_feedback``/``update_feedback`` methods
    return) rather than a duplicate feedback type."""

    data: List[FeedbackResult]
    total: int
    page: int
    limit: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "FeedbackListResult":
        return cls(
            data=[FeedbackResult.from_dict(f) for f in (d.get("data") or [])],
            total=d.get("total", 0),
            page=d.get("page", 1),
            limit=d.get("limit", 0),
        )


@dataclass
class TraceFeedbackResult:
    """Result of :meth:`~acruxcore.traces_api.TracesNamespace.get_trace_feedback`
    — every feedback row for one trace. Unlike :class:`FeedbackListResult`, this
    envelope carries no ``total``/``page``/``limit``: it is a full, unpaginated
    list scoped to a single trace, despite returning the same row shape
    (:class:`FeedbackResult`)."""

    data: List[FeedbackResult] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "TraceFeedbackResult":
        return cls(data=[FeedbackResult.from_dict(f) for f in (d.get("data") or [])])


@dataclass
class SessionSummary:
    """One rolled-up session — a distinct ``sessionId`` for the team, with its
    trace count, summed cost/tokens, and activity time span."""

    session_id: str
    trace_count: int
    #: ``None`` when none of the session's traces carried a cost.
    total_cost_usd: Optional[float]
    total_tokens: int
    #: ISO — earliest ``startedAt`` among the session's traces.
    first_at: str
    #: ISO — latest ``startedAt`` among the session's traces.
    last_at: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "SessionSummary":
        return cls(
            session_id=d["sessionId"],
            trace_count=d.get("traceCount", 0),
            total_cost_usd=d.get("totalCostUsd"),
            total_tokens=d.get("totalTokens", 0),
            first_at=d["firstAt"],
            last_at=d["lastAt"],
        )


@dataclass
class SessionTraceItem:
    """One trace inside a session, as returned nested in
    :class:`SessionDetailResult`. Deliberately NOT :class:`TraceSummary`: this
    shape additionally carries ``tags``, which ``TraceSummary`` (from
    ``GET /traces`` / ``GET /traces/:id``) does not have."""

    id: str
    name: Optional[str]
    session_id: Optional[str]
    status: str
    started_at: str
    ended_at: Optional[str]
    span_count: int
    total_cost_usd: Optional[float]
    total_tokens: int
    tags: List[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "SessionTraceItem":
        return cls(
            id=d["id"],
            name=d.get("name"),
            session_id=d.get("sessionId"),
            status=d["status"],
            started_at=d["startedAt"],
            ended_at=d.get("endedAt"),
            span_count=d.get("spanCount", 0),
            total_cost_usd=d.get("totalCostUsd"),
            total_tokens=d.get("totalTokens", 0),
            tags=d.get("tags") or [],
        )


@dataclass
class SessionListResult:
    """Result of :meth:`~acruxcore.sessions_api.SessionsNamespace.list` —
    paginated, one entry per session."""

    data: List[SessionSummary]
    total: int
    page: int
    limit: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "SessionListResult":
        return cls(
            data=[SessionSummary.from_dict(s) for s in (d.get("data") or [])],
            total=d.get("total", 0),
            page=d.get("page", 1),
            limit=d.get("limit", 0),
        )


@dataclass
class SessionDetailResult:
    """Result of :meth:`~acruxcore.sessions_api.SessionsNamespace.get` — one
    session's summary plus its traces."""

    session: SessionSummary
    traces: List[SessionTraceItem] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "SessionDetailResult":
        return cls(
            session=SessionSummary.from_dict(d.get("session") or {}),
            traces=[SessionTraceItem.from_dict(t) for t in (d.get("traces") or [])],
        )


@dataclass
class PromptDetail:
    """Shape of a prompt returned by ``create``/``get``/``update``."""

    id: str
    name: str
    description: Optional[str]
    team_id: str
    created_by: str
    created_at: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "PromptDetail":
        return cls(
            id=d["id"],
            name=d["name"],
            description=d.get("description"),
            team_id=d["teamId"],
            created_by=d["createdBy"],
            created_at=d["createdAt"],
        )


@dataclass
class PromptListItem:
    """Shape of a prompt in :class:`PromptListResult` — narrower than
    :class:`PromptDetail` (no ``team_id``/``created_by``)."""

    id: str
    name: str
    description: Optional[str]
    created_at: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "PromptListItem":
        return cls(
            id=d["id"],
            name=d["name"],
            description=d.get("description"),
            created_at=d["createdAt"],
        )


@dataclass
class PromptListResult:
    """Result of :meth:`~acruxcore.prompts_api.PromptsNamespace.list` — a page of prompts."""

    data: List[PromptListItem]
    total: int
    page: int
    limit: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "PromptListResult":
        return cls(
            data=[PromptListItem.from_dict(p) for p in (d.get("data") or [])],
            total=d.get("total", 0),
            page=d.get("page", 1),
            limit=d.get("limit", 0),
        )


@dataclass
class AliasDetail:
    """An alias pointing at one immutable version, from a promote or list call."""

    id: str
    alias: str
    version_id: str
    version_number: int
    updated_at: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "AliasDetail":
        return cls(
            id=d["id"],
            alias=d["alias"],
            version_id=d["versionId"],
            version_number=d["versionNumber"],
            updated_at=d["updatedAt"],
        )


@dataclass
class ToolBindingDetail:
    """One prompt→tool binding as the API reports it. ``tool_alias`` and
    ``pinned_version_number`` are mutually exclusive; both ``None`` means
    :attr:`off` is ``True``."""

    #: UUID of the bound catalog tool.
    tool_id: str
    #: The tool's current catalog name, for display.
    tool_name: str
    #: Tool alias this binding follows, or ``None`` when pinned or off.
    tool_alias: Optional[str] = None
    #: Pinned tool version number, or ``None`` when following an alias or off.
    pinned_version_number: Optional[int] = None
    #: ``True`` when both of the above are ``None`` — the tool is deliberately excluded.
    off: bool = False
    #: The tool version this binding resolves to right now, so you can show what
    #: will actually run without a second request. ``None`` when off, or when the
    #: followed tool alias has since disappeared.
    resolved_version_number: Optional[int] = None
    #: Stable ordering within this alias's list.
    position: int = 0

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolBindingDetail":
        return cls(
            tool_id=d["toolId"],
            tool_name=d["toolName"],
            tool_alias=d.get("toolAlias"),
            pinned_version_number=d.get("pinnedVersionNumber"),
            off=bool(d.get("off", False)),
            resolved_version_number=d.get("resolvedVersionNumber"),
            position=d.get("position", 0),
        )


@dataclass
class AliasToolBindings:
    """One prompt alias and the bindings it owns, if any."""

    #: The prompt alias name, e.g. ``"production"``.
    alias: str
    #: Prompt version this alias currently serves — the template, not the tools.
    version_number: int
    #: ``False`` when this alias has no rows of its own and therefore simply
    #: inherits :attr:`PromptToolBindings.default`.
    customised: bool = False
    #: Only this alias's own rows — never the inherited default.
    bindings: List[ToolBindingDetail] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "AliasToolBindings":
        return cls(
            alias=d["alias"],
            version_number=d["versionNumber"],
            customised=bool(d.get("customised", False)),
            bindings=[ToolBindingDetail.from_dict(b) for b in (d.get("bindings") or [])],
        )


@dataclass
class PromptToolBindings:
    """The full binding picture for one prompt — the default plus every alias."""

    #: Bindings every alias inherits unless it has a row of its own.
    default: List[ToolBindingDetail] = field(default_factory=list)
    #: Every prompt alias that exists today, customised or not.
    aliases: List[AliasToolBindings] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "PromptToolBindings":
        return cls(
            default=[ToolBindingDetail.from_dict(b) for b in (d.get("default") or [])],
            aliases=[AliasToolBindings.from_dict(a) for a in (d.get("aliases") or [])],
        )


@dataclass
class VersionListItem:
    """Shape of a version in :class:`VersionListResult` — omits ``messages``/
    ``prompt_id`` to keep list pages small."""

    id: str
    version_number: int
    variables: List[str]
    created_by: str
    created_at: str
    #: The bound default model's current ``publicName``, or ``None`` if unbound.
    model: Optional[str]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "VersionListItem":
        return cls(
            id=d["id"],
            version_number=d["versionNumber"],
            variables=d.get("variables") or [],
            created_by=d["createdBy"],
            created_at=d["createdAt"],
            model=d.get("model"),
        )


@dataclass
class VersionListResult:
    """Result of :meth:`~acruxcore.prompts_api.PromptsNamespace.list_versions` —
    a page of versions."""

    data: List[VersionListItem]
    total: int
    page: int
    limit: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "VersionListResult":
        return cls(
            data=[VersionListItem.from_dict(v) for v in (d.get("data") or [])],
            total=d.get("total", 0),
            page=d.get("page", 1),
            limit=d.get("limit", 0),
        )


@dataclass
class VersionDetail:
    """Shape of a version from
    :meth:`~acruxcore.prompts_api.PromptsNamespace.commit_version` or
    :meth:`~acruxcore.prompts_api.PromptsNamespace.get_version`.

    :param aliases: Every alias created alongside this version. Present ONLY
        when this is the prompt's first version (both ``production`` and
        ``staging`` are minted and point at it) — every later commit returns
        ``None``, since committing never moves an alias by itself. Also always
        ``None`` from :meth:`~acruxcore.prompts_api.PromptsNamespace.get_version`,
        which never includes it.
    """

    id: str
    prompt_id: str
    version_number: int
    messages: List[Dict[str, Any]]
    variables: List[str]
    #: The bound default model's current ``publicName``, or ``None`` if unbound.
    model: Optional[str]
    created_by: str
    created_at: str
    aliases: Optional[List[AliasDetail]] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "VersionDetail":
        aliases_raw = d.get("aliases")
        return cls(
            id=d["id"],
            prompt_id=d["promptId"],
            version_number=d["versionNumber"],
            messages=d.get("messages") or [],
            variables=d.get("variables") or [],
            model=d.get("model"),
            created_by=d["createdBy"],
            created_at=d["createdAt"],
            aliases=(
                [AliasDetail.from_dict(a) for a in aliases_raw]
                if aliases_raw is not None
                else None
            ),
        )


@dataclass
class DiffResult:
    """Result of :meth:`~acruxcore.prompts_api.PromptsNamespace.diff` — a unified
    diff between two versions."""

    #: Unified diff string.
    diff: str
    from_version: int
    to_version: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "DiffResult":
        return cls(
            diff=d["diff"],
            from_version=d["fromVersion"],
            to_version=d["toVersion"],
        )


@dataclass
class ExportedPromptDetail:
    """The ``prompt`` sub-object of an :class:`ExportedPromptVersion`."""

    name: str
    description: Optional[str]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ExportedPromptDetail":
        return cls(name=d["name"], description=d.get("description"))


@dataclass
class ExportedVersionDetail:
    """The ``version`` sub-object of an :class:`ExportedPromptVersion`."""

    version_number: int
    messages: List[Dict[str, Any]]
    variables: List[str]
    created_at: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ExportedVersionDetail":
        return cls(
            version_number=d["versionNumber"],
            messages=d.get("messages") or [],
            variables=d.get("variables") or [],
            created_at=d["createdAt"],
        )


@dataclass
class ExportedPromptVersion:
    """The portable export format for a single prompt version, from
    :meth:`~acruxcore.prompts_api.PromptsNamespace.export_version`
    (``schema_version`` is always ``1``).
    """

    schema_version: int
    exported_at: str
    prompt: ExportedPromptDetail
    version: ExportedVersionDetail

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ExportedPromptVersion":
        return cls(
            schema_version=d["schemaVersion"],
            exported_at=d["exportedAt"],
            prompt=ExportedPromptDetail.from_dict(d.get("prompt") or {}),
            version=ExportedVersionDetail.from_dict(d.get("version") or {}),
        )

    def to_import_body(self) -> Dict[str, Any]:
        """Rebuilds the API's wire-shape (camelCase) dict that
        :meth:`~acruxcore.prompts_api.PromptsNamespace.import_prompt` expects.

        This dataclass's own attributes are snake_case (this codebase's
        convention for every wire-facing response type), so a plain
        ``dataclasses.asdict()`` on an :class:`ExportedPromptVersion` would
        produce ``schema_version``/``exported_at``/``version_number`` keys
        instead of the ``schemaVersion``/``exportedAt``/``versionNumber`` keys
        the import endpoint's ``ImportBodySchema`` actually requires — this
        method is the correct bridge instead.
        """
        return {
            "schemaVersion": self.schema_version,
            "exportedAt": self.exported_at,
            "prompt": {"name": self.prompt.name, "description": self.prompt.description},
            "version": {
                "versionNumber": self.version.version_number,
                "messages": self.version.messages,
                "variables": self.version.variables,
                "createdAt": self.version.created_at,
            },
        }


@dataclass
class ImportPromptResultPrompt:
    """The ``prompt`` sub-object of an :class:`ImportPromptResult`."""

    id: str
    name: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ImportPromptResultPrompt":
        return cls(id=d["id"], name=d["name"])


@dataclass
class ImportPromptResultVersion:
    """The ``version`` sub-object of an :class:`ImportPromptResult`."""

    id: str
    version_number: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ImportPromptResultVersion":
        return cls(id=d["id"], version_number=d["versionNumber"])


@dataclass
class ImportPromptResult:
    """Result of :meth:`~acruxcore.prompts_api.PromptsNamespace.import_prompt`.
    ``prompt.name`` may differ from the input on a name collision — the server
    appends ``-imported-<unix_ms>`` rather than rejecting the import.
    """

    prompt: ImportPromptResultPrompt
    version: ImportPromptResultVersion

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ImportPromptResult":
        return cls(
            prompt=ImportPromptResultPrompt.from_dict(d.get("prompt") or {}),
            version=ImportPromptResultVersion.from_dict(d.get("version") or {}),
        )


@dataclass
class ToolAliasTarget:
    """Where one of a tool's aliases currently points, from the tool's own readiness
    (not from a promote call — see :class:`ToolAliasDetail` for that shape)."""

    alias: str
    version_number: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolAliasTarget":
        return cls(alias=d["alias"], version_number=d["versionNumber"])


@dataclass
class ToolDetail:
    """A catalog tool's shell (no schema/executor — those live on its versions) plus
    its readiness: whether it can actually be called, and what a caller gets when it is.

    A tool's name and description say nothing about readiness. Creating a tool makes a
    shell with no version, and a shell resolves to nothing — so a prompt bound to one
    silently runs with one tool fewer than its author intended.

    :param id: The tool's id.
    :param name: Matches ``^[a-zA-Z0-9_-]{1,64}$``, unique per team.
    :param description: Human-readable description, or ``None``.
    :param team_id: The owning team.
    :param created_by: The user id that created it.
    :param created_at: ISO-8601 creation timestamp.
    :param callable: True once a version exists and ``production`` points at one —
        the resolvable state.
    :param version_count: How many versions have been committed. Zero means the tool
        is a name only.
    :param latest_version_number: Highest committed version number, or ``None`` when
        there are none.
    :param executor_type: Executor of the version ``production`` currently serves —
        ``None`` when the tool is not callable. Production's, not the latest
        version's, because that is what an unqualified tool ref and a newly connected
        binding both resolve to.
    :param aliases: Every alias on the tool with the version it points at,
        ``production`` first.
    """

    id: str
    name: str
    description: Optional[str]
    team_id: str
    created_by: str
    created_at: str
    callable: bool
    version_count: int
    latest_version_number: Optional[int]
    executor_type: Optional[str]
    aliases: List[ToolAliasTarget]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolDetail":
        return cls(
            id=d["id"],
            name=d["name"],
            description=d.get("description"),
            team_id=d["teamId"],
            created_by=d["createdBy"],
            created_at=d["createdAt"],
            callable=bool(d.get("callable", False)),
            version_count=d.get("versionCount", 0),
            latest_version_number=d.get("latestVersionNumber"),
            executor_type=d.get("executorType"),
            aliases=[ToolAliasTarget.from_dict(a) for a in (d.get("aliases") or [])],
        )


@dataclass
class ToolListResult:
    """A page of tools, from ``GET /tools``.

    List items carry the SAME full shape as ``GET``/``POST`` — unlike prompts,
    there is no narrower list-item DTO for tools.
    """

    data: List[ToolDetail]
    total: int
    page: int
    limit: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolListResult":
        return cls(
            data=[ToolDetail.from_dict(t) for t in (d.get("data") or [])],
            total=d.get("total", 0),
            page=d.get("page", 1),
            limit=d.get("limit", 0),
        )


@dataclass
class ToolAliasDetail:
    """An alias's current state, from a promote call or embedded in a version commit."""

    id: str
    alias: str
    version_id: str
    version_number: int
    updated_at: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolAliasDetail":
        return cls(
            id=d["id"],
            alias=d["alias"],
            version_id=d["versionId"],
            version_number=d["versionNumber"],
            updated_at=d["updatedAt"],
        )


@dataclass
class ToolVersionDetail:
    """One immutable tool version, with its full schema and executor.

    :param source: ``'dashboard'``, ``'api'``, or ``'code'`` — mirrors the API's
        ``ToolVersionSource`` enum; only :meth:`~acruxcore.tools_api.ToolsNamespace.sync`
        (``POST /tools/sync``) can write ``'code'``.
    :param aliases: Present ONLY when this is the tool's first version — both
        ``production`` and ``staging`` are minted and point at it. Every later
        commit's response has no ``aliases`` at all (``None``, not empty).
    :param warnings: Present only when this commit has a ``changelog`` but no
        ``description`` (a likely omission, not an error). Absent otherwise.
    """

    id: str
    tool_id: str
    version_number: int
    description: Optional[str]
    changelog: Optional[str]
    source: str
    parameters_schema: Dict[str, Any]
    executor: Dict[str, Any]
    created_by: str
    created_at: str
    aliases: Optional[List["ToolAliasDetail"]] = None
    warnings: Optional[List[str]] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolVersionDetail":
        aliases = d.get("aliases")
        return cls(
            id=d["id"],
            tool_id=d["toolId"],
            version_number=d["versionNumber"],
            description=d.get("description"),
            changelog=d.get("changelog"),
            source=d["source"],
            parameters_schema=d.get("parametersSchema") or {},
            executor=d.get("executor") or {},
            created_by=d["createdBy"],
            created_at=d["createdAt"],
            aliases=[ToolAliasDetail.from_dict(a) for a in aliases] if aliases is not None else None,
            warnings=d.get("warnings"),
        )


@dataclass
class ToolVersionListItem:
    """One version as it appears in :class:`ToolVersionListResult` — omits
    ``parameters_schema``/``executor`` to keep pages small."""

    id: str
    tool_id: str
    version_number: int
    description: Optional[str]
    changelog: Optional[str]
    source: str
    created_by: str
    created_at: str

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolVersionListItem":
        return cls(
            id=d["id"],
            tool_id=d["toolId"],
            version_number=d["versionNumber"],
            description=d.get("description"),
            changelog=d.get("changelog"),
            source=d["source"],
            created_by=d["createdBy"],
            created_at=d["createdAt"],
        )


@dataclass
class ToolVersionListResult:
    """A page of a tool's versions, newest first."""

    data: List[ToolVersionListItem]
    total: int
    page: int
    limit: int

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolVersionListResult":
        return cls(
            data=[ToolVersionListItem.from_dict(v) for v in (d.get("data") or [])],
            total=d.get("total", 0),
            page=d.get("page", 1),
            limit=d.get("limit", 0),
        )


@dataclass
class ToolStat:
    """Aggregated call stats for one tool, from ``GET /tools/analytics``."""

    tool_name: str
    calls: int
    error_rate: float
    p50_ms: Optional[int]
    p95_ms: Optional[int]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolStat":
        return cls(
            tool_name=d["toolName"],
            calls=d["calls"],
            error_rate=d["errorRate"],
            p50_ms=d.get("p50Ms"),
            p95_ms=d.get("p95Ms"),
        )


@dataclass
class ToolAnalyticsResult:
    """Result of ``GET /tools/analytics`` — one entry per tool with calls in the window."""

    data: List[ToolStat]

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "ToolAnalyticsResult":
        return cls(data=[ToolStat.from_dict(s) for s in (d.get("data") or [])])
