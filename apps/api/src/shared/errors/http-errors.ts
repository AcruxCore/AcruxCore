import { AppError } from './app-error';

/**
 * 400 — Request body or query params failed Zod validation.
 * Pass the Zod issue message as `message`.
 */
export class ValidationError extends AppError {
  constructor(message: string) {
    super(message, 400, 'VALIDATION_ERROR');
  }
}

/**
 * 401 — Caller is not authenticated, or credentials are invalid.
 * Use the same generic message whether it's "no session" or "wrong password"
 * to avoid leaking which factor failed.
 */
export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required.') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

/**
 * 403 — Caller is authenticated but lacks the required role for this action.
 * Can be called as `new ForbiddenError(message)` or `new ForbiddenError(code, message)`.
 */
export class ForbiddenError extends AppError {
  constructor(codeOrMessage = 'Insufficient permissions.', message?: string) {
    if (message === undefined) {
      super(codeOrMessage, 403, 'FORBIDDEN');
    } else {
      super(message, 403, codeOrMessage);
    }
  }
}

/**
 * 404 — Resource not found, or found but not accessible to the caller.
 * Use the same message for both cases to avoid leaking existence of private resources.
 */
export class NotFoundError extends AppError {
  constructor(message = 'Resource not found.') {
    super(message, 404, 'NOT_FOUND');
  }
}

/**
 * 409 — Duplicate resource or conflicting state.
 * Can be called as `new ConflictError(message)` or `new ConflictError(code, message)`.
 */
export class ConflictError extends AppError {
  constructor(codeOrMessage: string, message?: string) {
    if (message === undefined) {
      super(codeOrMessage, 409, 'CONFLICT');
    } else {
      super(message, 409, codeOrMessage);
    }
  }
}

/**
 * 410 — Resource existed but is no longer available (e.g. expired invite token).
 */
export class GoneError extends AppError {
  constructor(code: string, message: string) {
    super(message, 410, code);
  }
}

/**
 * 402 — Caller is out of money (budget cap reached). Introduced in G2, enforced in G4.
 * Call as `new PaymentRequiredError(message)` or `new PaymentRequiredError(code, message)`.
 */
export class PaymentRequiredError extends AppError {
  constructor(codeOrMessage = 'Payment required.', message?: string) {
    if (message === undefined) super(codeOrMessage, 402, 'PAYMENT_REQUIRED');
    else super(message, 402, codeOrMessage);
  }
}

/**
 * 429 — Rate limit (RPM/TPM) exceeded. Introduced in G2, enforced in G4.
 * `retryAfter` (seconds) is read by the controller to set the `Retry-After` header.
 */
export class RateLimitedError extends AppError {
  constructor(message = 'Rate limit exceeded.', public readonly retryAfter?: number) {
    super(message, 429, 'RATE_LIMITED');
  }
}

/**
 * 429 — The *upstream provider* rate-limited or refused on quota, not our own limiter.
 *
 * Kept distinct from {@link RateLimitedError} because the two need different fixes and
 * callers branch on `code`: `RATE_LIMITED` means the team's own AcruxCore RPM/TPM window
 * is exhausted, while `PROVIDER_RATE_LIMITED` means OpenAI (or whoever) said no — raise
 * the upstream plan, or slow down against it. Reporting either as the other sends the
 * reader to the wrong dashboard.
 *
 * `retryAfter` (seconds) is the provider's own backoff, forwarded verbatim by the
 * controller as `Retry-After`.
 */
export class ProviderRateLimitedError extends AppError {
  constructor(message: string, public readonly retryAfter?: number) {
    super(message, 429, 'PROVIDER_RATE_LIMITED');
  }
}

/**
 * The HTTP status for an upstream provider failure that a retry may fix: 503, not the
 * textbook 502/504. A failure no retry can fix is a 409 {@link ProviderPermanentError}
 * instead, so that retry-on-5xx clients do not send it again (issue #737).
 *
 * The hosted gateway sits behind Cloudflare, which replaces any origin 502 or 504 with
 * its own HTML error page. The caller then loses our JSON body — the `code` that tells
 * "bad key" from "provider down", the provider's message, and the `traceId` of the
 * error trace (issue #732). A 503 passes through unchanged and is retried by the same
 * retry-on-5xx clients a 502 was. The `code` carries the distinction the status no
 * longer does.
 */
export const PROVIDER_FAILURE_STATUS = 503;

/**
 * 503 — Upstream provider returned an error, or could not be reached, and we surface it.
 * Call as `new ProviderFailedError(message)` or `new ProviderFailedError(code, message)`.
 * See {@link PROVIDER_FAILURE_STATUS} for why this is not a 502.
 *
 * `upstreamFault` is true when the provider (or the address a team's own base URL points
 * at) answered, and its answer was the failure: an HTTP 5xx, a 200 with no completion. The
 * gateway worked; the team sees the failure on its own error trace. False, the default,
 * when the gateway could not reach the provider at all, which can mean the gateway's own
 * network is down. Only the false case is worth an operator alert (Sentry).
 */
export class ProviderFailedError extends AppError {
  public readonly upstreamFault: boolean;

  constructor(codeOrMessage = 'Upstream provider error.', message?: string, upstreamFault = false) {
    // One `super` call: TypeScript cannot initialize a field after a conditional one.
    super(
      message ?? codeOrMessage,
      PROVIDER_FAILURE_STATUS,
      message === undefined ? 'PROVIDER_ERROR' : codeOrMessage,
    );
    this.upstreamFault = upstreamFault;
  }
}

/**
 * 503 — Upstream provider call timed out before responding.
 * See {@link PROVIDER_FAILURE_STATUS} for why this is not a 504.
 *
 * `upstreamReplied` tells the two kinds apart: false when the gateway's own clock ran out
 * (the call held its caller for the whole deadline), true when the provider answered a
 * 504 or 408 itself, which can take a second and usually passes.
 */
export class ProviderTimeoutError extends AppError {
  constructor(
    message = 'Upstream provider timed out.',
    public readonly upstreamReplied = false,
  ) {
    super(message, PROVIDER_FAILURE_STATUS, 'PROVIDER_TIMEOUT');
  }
}

/**
 * 413 — The request batch is larger than the endpoint accepts (e.g. more than
 * the per-request span cap on trace ingestion). A Phase-3 guard, not silent —
 * callers log the offending count before throwing.
 */
export class PayloadTooLargeError extends AppError {
  constructor(message = 'Payload too large.') {
    super(message, 413, 'PAYLOAD_TOO_LARGE');
  }
}

/** The `code` of a {@link ProviderPermanentError}: which permanent provider failure it was. */
export type ProviderPermanentCode =
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_ADDRESS_BLOCKED'
  | 'PROVIDER_FORBIDDEN'
  | 'PROVIDER_REJECTED';

/**
 * 409 — Every provider attempt failed in a way a retry cannot fix. `code` says how:
 * `PROVIDER_AUTH_FAILED` (the provider refused the stored key, 401),
 * `PROVIDER_ADDRESS_BLOCKED` (the connection's `base_url` points at an address the
 * gateway will not call), `PROVIDER_FORBIDDEN` (a provider 403, which is not always
 * about the key: OpenRouter sends it for flagged input, OpenAI for an unsupported
 * region), or `PROVIDER_REJECTED` (any other failure the provider marked as not
 * retriable, such as OpenRouter's 402 for an empty balance).
 *
 * Deliberately **not** a 5xx, unlike {@link ProviderFailedError}. Both SDKs retry every
 * 5xx, so each such failure was recorded twice: two error rows, two red traces (issue
 * #737). The OpenAI clients retry a 409 too, so the controller also sends
 * `x-should-retry: false`, which they obey. 409 for the same reason as
 * {@link CredentialUnusableError}: the request is well formed, something on the
 * provider side must change first. Cloudflare passes a 409 through, so the JSON body
 * survives (issue #732).
 */
export class ProviderPermanentError extends AppError {
  constructor(code: ProviderPermanentCode, message: string) {
    super(message, 409, code);
  }
}

/**
 * 409 — A stored secret cannot be decrypted, so the request cannot be served until
 * someone re-enters it.
 *
 * Deliberately **not** a 5xx. The master key no longer matching the ciphertext is a
 * permanent state, and 5xx invites clients to retry a request that can never succeed
 * (the same reasoning as the body-parser mapping in FAQ Q6). Deliberately not a 400/422
 * either: nothing about the request is wrong, so blaming its shape would send the caller
 * looking in the wrong place. 409 is the honest fit — the target resource is in a state
 * that must change first.
 */
export class CredentialUnusableError extends AppError {
  constructor(message: string) {
    super(message, 409, 'CREDENTIAL_UNUSABLE');
  }
}

/**
 * 422 — Request was well-formed but semantically unprocessable (e.g. building
 * a dataset from feedback rows that yield zero eligible examples). Distinct
 * from 400 `ValidationError`, which is for malformed request shape.
 */
export class UnprocessableError extends AppError {
  constructor(message = 'Request could not be processed.') {
    super(message, 422, 'UNPROCESSABLE');
  }
}

/**
 * 422 — A trace content search ran past its per-statement time budget and Postgres
 * stopped it.
 *
 * A free-text search scans captured payloads that no index serves, so its cost grows with
 * the team's data and with the term itself. A 4xx rather than a 5xx because repeating the
 * same search would only time out again: the caller has to narrow it.
 */
export class SearchTimeoutError extends AppError {
  constructor(
    message = 'The search took too long and was stopped. Use a shorter or more specific term, a narrower q_in scope, or a shorter time range.',
  ) {
    super(message, 422, 'SEARCH_TIMEOUT');
  }
}
