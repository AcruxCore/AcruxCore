import { Prisma } from '@prisma/client';
import { mapProviderError } from '../../gateway/completions/gateway.service';
import { ProviderError } from '../../gateway/providers/adapter';
import { AppError, ProviderFailedError, ProviderTimeoutError } from '../errors';
import { isReportableError } from './is-reportable-error';

/**
 * Which errors reaching Express become a Sentry event. Pure decision function, so it is
 * tested directly: Sentry itself is off outside production.
 */
describe('isReportableError', () => {
  it('reports an unknown error with no status (a real crash)', () => {
    expect(isReportableError(new SyntaxError('Unexpected token'))).toBe(true);
  });

  it('reports a 5xx AppError of our own', () => {
    expect(isReportableError(new AppError('boom', 500, 'INTERNAL_ERROR'))).toBe(true);
  });

  it('does not report a 4xx', () => {
    expect(isReportableError(new AppError('nope', 409, 'CONFLICT'))).toBe(false);
  });

  it('does not report a malformed-value Prisma error (P2023)', () => {
    const err = new Prisma.PrismaClientKnownRequestError('bad uuid', { code: 'P2023', clientVersion: 'x' });
    expect(isReportableError(err)).toBe(false);
  });

  // Sentry event API-H on 2026-12-07: a team's base_url (httpbin.org) answered 200 with
  // no completion. The caller got the right 503; Sentry filed it as an unhandled crash.
  it('does not report a provider failure the upstream answered with', () => {
    const answered = new ProviderError('OpenAI request failed: the upstream answered 200 with no completion', 502);
    expect(isReportableError(mapProviderError(answered, true))).toBe(false);
    const fiveHundred = new ProviderError('OpenAI request failed with status 500', 500, undefined, true);
    expect(isReportableError(mapProviderError(fiveHundred, true))).toBe(false);
  });

  it('does not report a timeout the provider answered with itself (its own 504)', () => {
    expect(isReportableError(new ProviderTimeoutError(undefined, true))).toBe(false);
  });

  // These can mean the gateway itself cannot reach the internet, so they stay visible.
  it('still reports a network failure and the gateway running out its own clock', () => {
    const network = new ProviderError('OpenAI network error: ECONNREFUSED', 502, 'network_error', true);
    expect(isReportableError(mapProviderError(network, true))).toBe(true);
    expect(isReportableError(new ProviderTimeoutError())).toBe(true);
  });

  it('still reports a ProviderFailedError built without saying who failed', () => {
    expect(isReportableError(new ProviderFailedError('Upstream provider error.'))).toBe(true);
  });
});
