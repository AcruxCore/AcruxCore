// Concrete files, not the barrels: the gateway imports this, and the worker imports the gateway.
import { FreeModelsPausedError } from '../shared/errors/free-plan-errors';
import { Sentry } from '../shared/monitoring/instrument';
import { EmailRepository } from '../email/email.repository';
import { EmailService } from '../email/email.service';
import { loadEmailConfig } from '../email/email.config';
import { OncePerUtcHour } from './once-per-utc-hour';

const emails = new EmailService(new EmailRepository());

/** A paused key fails every free call, so the Sentry message is sent once an hour, not per call. */
const sentryHour = new OncePerUtcHour();

/**
 * Tells the operator the platform OpenRouter key is out of credit: one Sentry message per UTC
 * hour in this process, and one email to the support inbox per UTC hour.
 *
 * The hour limit lives in the email queue, not in this process: the dedupe key
 * `platform-key-402:<YYYY-MM-DDTHH>` becomes the BullMQ job id, so the API and the worker, and
 * every API instance, share it. `teamId` only owns the `email_log` row (the column is NOT NULL);
 * the recipient is the support address (`EMAIL_REPLY_TO`, default `support@acruxcore.com`).
 *
 * **Never rejects.** The alert must not delay or fail the call that triggered it, so every
 * failure is logged and swallowed; callers do not await it.
 *
 * @param teamId - The team whose call got the 402. The only team data in the Sentry message.
 * @param now - The current time; only tests pass it.
 */
export async function alertPlatformKeyOutOfCredit(teamId: string, now: Date = new Date()): Promise<void> {
  try {
    if (sentryHour.claim(now)) {
      Sentry.captureMessage(`Platform OpenRouter key is out of credit (402 on a free-plan call, team ${teamId})`, 'error');
    }
    await emails.enqueue({
      teamId,
      to: loadEmailConfig().replyTo ?? 'support@acruxcore.com',
      dedupeKey: `platform-key-402:${now.toISOString().slice(0, 13)}`,
      payload: { type: 'platform_key_out_of_credit', props: { since: now.toISOString() } },
    });
  } catch (err) {
    console.error('[free-plan] could not send the platform-key alert:', err instanceof Error ? err.message : err);
  }
}

/**
 * Turns a provider 402 on the free plan's managed connection into the pause error, and starts
 * the operator alert. A team's own connection returning 402 is left alone (returns null): that
 * is the team's own billing, and the existing error mapping tells them.
 *
 * @param credential - The connection the failed call went out on.
 * @param status - The provider's HTTP status.
 * @param teamId - The calling team, passed to the alert.
 * @returns A {@link FreeModelsPausedError} for a managed 402, else null.
 */
export function pausedErrorForManaged402(
  credential: { managed: boolean } | null | undefined,
  status: number,
  teamId: string,
): FreeModelsPausedError | null {
  if (status !== 402 || !credential?.managed) return null;
  void alertPlatformKeyOutOfCredit(teamId);
  return new FreeModelsPausedError();
}
