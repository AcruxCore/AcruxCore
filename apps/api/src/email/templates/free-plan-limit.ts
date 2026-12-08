import type { FreePlanLimitEmailProps, RenderedEmail } from '../email.types';
import { escapeHtml, htmlLayout, oneLine, textLayout } from './layout';

/**
 * Renders the free plan's limit email: the 80% warning while answers are left, and the notice
 * that the limit is reached.
 *
 * The two cases differ in what the reader must know: with answers left they need the count,
 * at the limit they need to know the widget has stopped answering and what the visitor sees.
 * Both end on the way forward, in its two steps: connect an own provider key, then move the
 * team's assistants to it ("Move my assistants to my own model" on the unlock screen), since a
 * key alone leaves them on the free model.
 *
 * @param props - Team, used and limit counts, links. `used >= limit` selects the limit-reached copy.
 * @returns Subject plus both HTML and text bodies.
 */
export function freePlanLimitEmail(props: FreePlanLimitEmailProps): RenderedEmail {
  const reached = props.used >= props.limit;
  // "1 of 1 free answer", in the singular when the limit is one.
  const count = `${props.used} of ${props.limit} free ${props.limit === 1 ? 'answer' : 'answers'}`;
  const heading = reached ? 'Your free answers are used up' : 'Your free answers are almost used up';
  const subject = oneLine(`${props.teamName}: ${count} used this month`);

  const lines = [
    `${props.teamName} has used ${count} this month.`,
    reached
      ? 'Your website widget now shows "This assistant is unavailable right now." until the month ends.'
      : 'At 100% your website widget shows "This assistant is unavailable right now."',
    'To keep going, connect your own provider key.',
    'Then choose “Move my assistants to my own model” on the same screen, so your assistants answer on your key.',
    'OpenRouter free models work, within OpenRouter\'s own daily limits.',
  ];

  const html = htmlLayout({
    heading,
    bodyHtml: [
      `<p style="margin:0 0 12px;"><strong>${escapeHtml(props.teamName)}</strong> has used ${escapeHtml(count)} this month.</p>`,
      `<p style="margin:0 0 12px;">${escapeHtml(lines[1]!)}</p>`,
      ...lines.slice(2).map((line) => `<p style="margin:0 0 12px;">${escapeHtml(line)}</p>`),
    ].join(''),
    ctaLabel: 'End limited quota',
    ctaUrl: props.unlockUrl,
    footerHtml: `You receive this because you are an owner or admin of this team. <a href="${escapeHtml(props.unsubscribeUrl)}" style="color:#6b7280;">Turn budget alerts off</a>.`,
  });

  const text = textLayout({
    heading,
    bodyLines: [...lines, 'End limited quota with your own key:'],
    ctaUrl: props.unlockUrl,
    footerLines: [
      'You receive this because you are an owner or admin of this team.',
      `Turn budget alerts off: ${props.unsubscribeUrl}`,
    ],
  });

  return { subject, html, text };
}
