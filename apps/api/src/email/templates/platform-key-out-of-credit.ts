import type { PlatformKeyOutOfCreditEmailProps, RenderedEmail } from '../email.types';
import { escapeHtml, formatExpiry, htmlLayout, textLayout } from './layout';

/**
 * Renders the operator alert for a platform OpenRouter key that is out of credit. It goes to
 * the support inbox, not to a team, so it names no team and carries no key.
 *
 * @param props - The time of the first failing call in the hour, as an ISO string.
 * @returns Subject plus both HTML and text bodies.
 */
export function platformKeyOutOfCreditEmail(props: PlatformKeyOutOfCreditEmailProps): RenderedEmail {
  const subject = 'Free models are paused: the platform OpenRouter key is out of credit';
  const since = formatExpiry(props.since);
  const lines = [
    `Free-plan calls have been failing with 402 since ${since}.`,
    'Teams see "Free models are paused for a short time; connecting your own key works now." and the website widget shows "This assistant is unavailable right now."',
    'To fix it, top up the credit on the platform key in OpenRouter, or raise its credit limit.',
  ];
  const html = htmlLayout({
    heading: 'Free models are paused',
    bodyHtml: lines.map((l) => `<p style="margin:0 0 12px;">${escapeHtml(l)}</p>`).join(''),
  });
  const text = textLayout({ heading: 'Free models are paused', bodyLines: lines });
  return { subject, html, text };
}
