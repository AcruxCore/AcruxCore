import { Prisma } from '@prisma/client';
import { ProviderFailedError, ProviderTimeoutError } from '../errors/http-errors';

/**
 * Decides whether an error reaching Express is worth a Sentry event.
 *
 * Sentry's own default reads a status off the error and assumes 500 when it finds
 * none. A Prisma `P2023` — the code Postgres raises for a value it cannot coerce,
 * which for us means a malformed uuid in a URL — carries no status field, so every
 * one of them was filed as a server error. That Sentry noise is what issue #476 was
 * actually about; answering 400 in `errorMiddleware` does not address it, because
 * this handler is registered ahead of that one and has already decided by then.
 *
 * The 500-and-up rule is re-implemented here rather than imported: Sentry's
 * `defaultShouldHandleError` lives in an internal build path and is not a public
 * export, and reaching into one would break on any patch release.
 *
 * A gateway 503 the provider answered with is not reported either: the gateway did its job,
 * the caller got a provider error, and the team sees it on its error trace. Sentry filed each
 * one as an unhandled crash (a team's base URL pointing at httpbin.org, 2026-12-07). Failures
 * to reach the provider at all, and the gateway's own clock running out, are still reported,
 * since they can mean the gateway's own network is down.
 *
 * @param err - The error Express is about to pass along.
 * @returns `true` when the error should be captured.
 */
export function isReportableError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2023') return false;
  if (err instanceof ProviderFailedError && err.upstreamFault) return false;
  if (err instanceof ProviderTimeoutError && err.upstreamReplied) return false;

  const candidate = err as
    | { status?: unknown; statusCode?: unknown; status_code?: unknown; output?: { statusCode?: unknown } }
    | null
    | undefined;
  const status =
    candidate?.status ?? candidate?.statusCode ?? candidate?.status_code ?? candidate?.output?.statusCode;
  const numeric = typeof status === 'string' ? Number(status) : status;

  // Unchanged from Sentry's default: no status at all means "we do not know", which
  // it treats as a server error, and so do we.
  return typeof numeric !== 'number' || Number.isNaN(numeric) || numeric >= 500;
}
