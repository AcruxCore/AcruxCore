import type { IncomingHttpHeaders } from 'node:http';
import { fromNodeHeaders } from 'better-auth/node';
import { getSessionFromHeaders } from '../auth';
import { AuthRepository } from '../../auth/auth.repository';
import { AuthService } from '../../auth/auth.service';
import type { UserDto } from '../../auth/auth.types';

const authService = new AuthService(new AuthRepository());

/** Who a session cookie belongs to right now, and the team it acts in. */
export type SessionTeam = { user: UserDto; teamId: string; emailVerified: boolean };

/**
 * Resolves a request's session cookie to its user and active team, reading the database each
 * time. {@link requireAuth} runs it once per request; a long-lived stream runs it again later to
 * learn whether the person signed out or was removed from the team since it connected.
 *
 * @param headers - The request's headers; only the session cookie is read.
 * @returns The user and team, or `null` when there is no valid session (none sent, signed out,
 *   expired).
 * @throws {NotFoundError} If the session is valid but no team can be resolved for it.
 */
export async function sessionTeam(headers: IncomingHttpHeaders): Promise<SessionTeam | null> {
  const identity = await getSessionFromHeaders(fromNodeHeaders(headers));
  if (!identity) return null;
  const { user, teamId } = await authService.resolveActiveTeam(identity);
  return { user, teamId, emailVerified: identity.emailVerified };
}
