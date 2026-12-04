import type { Request } from 'express';

/**
 * Whether a request comes from a signed-in, verified dashboard user, the only HTTP caller that
 * may use the free plan's managed models (spec sections 2 and 5).
 *
 * Decided from how the request authenticated, never from a header: an API key or virtual key
 * can send any header, but only the browser holds a session cookie. A virtual key is checked
 * too, because `gatewayAuth` builds `req.gateway` from one without setting `authMethod`.
 *
 * @param req - A request that passed `requireAuth`, `requireAnyAuth` or `gatewayAuth`.
 * @returns True for a session request with no virtual key whose user has a verified email.
 */
export function isVerifiedDashboardSession(req: Request): boolean {
  return isDashboardSession(req) && req.emailVerified === true;
}

/**
 * Whether a request is a browser session with no virtual key: who may label an agent run
 * `dashboard`. Unlike {@link isVerifiedDashboardSession} it ignores email verification, because
 * the label is not a grant and must not change for a team on its own keys.
 *
 * @param req - A request that passed `requireAuth`, `requireAnyAuth` or `gatewayAuth`.
 * @returns True for a session request with no virtual key.
 */
export function isDashboardSession(req: Request): boolean {
  return req.authMethod === 'session' && !req.gateway?.virtualKeyId;
}

/**
 * The free-plan fields for a call this request starts: `freeModelOrigin: 'dashboard'` for a
 * verified dashboard session, `unverifiedEmail: true` for a session whose email is not verified
 * (refused, with a message asking to verify), nothing for an API key or virtual key.
 *
 * @param req - A request that passed `requireAuth`, `requireAnyAuth` or `gatewayAuth`.
 * @returns The fields to spread into the call's gateway context.
 */
export function freeModelCallerOf(req: Request): { freeModelOrigin?: 'dashboard'; unverifiedEmail?: true } {
  if (isVerifiedDashboardSession(req)) return { freeModelOrigin: 'dashboard' };
  return isDashboardSession(req) ? { unverifiedEmail: true } : {};
}
