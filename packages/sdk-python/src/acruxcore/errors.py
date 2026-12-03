"""Error type raised by every AcruxCore SDK operation."""

from __future__ import annotations

from typing import Any, Optional

# Machine-readable error codes. Mirrors the TypeScript SDK's ``acruxcoreErrorCode``.
ErrorCode = str
MISSING_API_KEY: ErrorCode = "MISSING_API_KEY"
MISSING_BASE_URL: ErrorCode = "MISSING_BASE_URL"
NETWORK_ERROR: ErrorCode = "NETWORK_ERROR"
API_ERROR: ErrorCode = "API_ERROR"
MISSING_VARIABLES: ErrorCode = "MISSING_VARIABLES"
#: Arguments the SDK can reject before sending (e.g. a tool binding with no target).
VALIDATION_ERROR: ErrorCode = "VALIDATION_ERROR"
#: A decorated function's type hints could not be converted to a JSON Schema.
TOOL_SCHEMA_ERROR: ErrorCode = "TOOL_SCHEMA_ERROR"
#: A tool call needs a ``dispatch`` function and none was supplied.
MISSING_DISPATCH: ErrorCode = "MISSING_DISPATCH"
#: BYO: a non-2xx response from the caller's own provider endpoint.
PROVIDER_ERROR: ErrorCode = "PROVIDER_ERROR"
#: A pydantic model was passed as ``response_format`` but pydantic is not installed.
PYDANTIC_NOT_AVAILABLE: ErrorCode = "PYDANTIC_NOT_AVAILABLE"
#: ``acruxcore.otel.register()`` was called but the ``otel`` extra is not installed.
OTEL_NOT_AVAILABLE: ErrorCode = "OTEL_NOT_AVAILABLE"
#: ``instrument=[...]`` named a framework :mod:`acruxcore.otel` doesn't recognize.
UNKNOWN_INSTRUMENTOR: ErrorCode = "UNKNOWN_INSTRUMENTOR"
#: ``instrument=[...]`` named a framework whose OpenInference package isn't installed.
INSTRUMENTOR_NOT_INSTALLED: ErrorCode = "INSTRUMENTOR_NOT_INSTALLED"
#: ``agents.run`` / ``agents.stream``: the run's event stream closed or dropped before the run finished.
STREAM_ENDED: ErrorCode = "STREAM_ENDED"

#: How much of a server error message to carry into the raised one.
MAX_SERVER_DETAIL = 400


def server_detail(body: Any) -> str:
    """Format a server's own ``error.message`` for appending to a raised message.

    Both our API and every OpenAI-compatible provider answer errors as
    ``{"error": {"message", ...}}``, and that message is where the actionable detail
    lives — which tool, which alias, which model id. Truncated because a validation
    error can carry a long list; the full body stays on the exception's ``body``
    attribute either way.

    Lives here rather than in ``client.py`` because ``client`` imports ``gateway_api``,
    so the provider paths could not import it from there without a cycle.

    :param body: Parsed response body, or ``None`` when it was not JSON.
    :returns: ``": <message>"``, or an empty string when there is nothing to add.
    """
    if not isinstance(body, dict):
        return ""
    error = body.get("error")
    message = error.get("message") if isinstance(error, dict) else None
    if not isinstance(message, str) or not message.strip():
        return ""
    trimmed = message.strip()
    if len(trimmed) > MAX_SERVER_DETAIL:
        trimmed = trimmed[:MAX_SERVER_DETAIL] + "\u2026"
    return f": {trimmed}"

class AcruxCoreError(Exception):
    """Raised by every AcruxCore SDK operation.

    Always branch on :attr:`code` for programmatic handling. For
    ``MISSING_VARIABLES`` errors, ``error.body["error"]["missing"]`` holds the
    array of absent template-variable names.

    :param message: Human-readable description.
    :param code: Machine-readable code — one of ``MISSING_API_KEY``,
        ``MISSING_BASE_URL``, ``NETWORK_ERROR``, ``API_ERROR``,
        ``MISSING_VARIABLES``.
    :param status_code: HTTP status code, when the error came from an HTTP call.
        ``None`` for the constructor and network errors.
    :param body: Parsed API response body, when available.
    """

    def __init__(
        self,
        message: str,
        code: ErrorCode,
        status_code: Optional[int] = None,
        body: Any = None,
    ) -> None:
        super().__init__(message)
        self.code: ErrorCode = code
        self.status_code: Optional[int] = status_code
        self.body: Any = body

    def __repr__(self) -> str:  # pragma: no cover - cosmetic
        return (
            f"AcruxCoreError(code={self.code!r}, status_code={self.status_code!r}, "
            f"message={str(self)!r})"
        )


class ToolSchemaError(AcruxCoreError):
    """Raised at DECORATION time when a tool's interface cannot be derived.

    A subclass rather than a bare :class:`AcruxCoreError` because this one fires
    during import, far from any API call, and a reader of the traceback needs to
    see immediately that the problem is a type hint and not the network.

    :param message: What could not be derived, and which parameter caused it.
    """

    def __init__(self, message: str) -> None:
        super().__init__(message, TOOL_SCHEMA_ERROR)
