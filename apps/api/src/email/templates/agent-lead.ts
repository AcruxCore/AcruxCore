import type { AgentLeadEmailProps, RenderedEmail } from '../email.types';
import { escapeHtml, htmlLayout, oneLine, textLayout } from './layout';

/**
 * Renders the new-lead alert sent when an agent saves a visitor's contact details.
 *
 * Every value except the URLs was typed by a website visitor or written by the model, so
 * each is escaped in HTML and folded to one line in the subject.
 *
 * @param props - Team, agent, the lead's values and links.
 * @returns Subject plus both HTML and text bodies.
 */
export function agentLeadEmail(props: AgentLeadEmailProps): RenderedEmail {
  const heading = props.handoff ? 'A visitor asked to talk to a person' : 'An agent saved a new lead';
  const subject = oneLine(`${props.teamName}: new lead from ${props.agentName}`);

  const rows: Array<[string, string]> = [];
  if (props.email) rows.push(['Email', props.email]);
  if (props.phone) rows.push(['Phone', props.phone]);
  if (props.name) rows.push(['Name', props.name]);
  rows.push(['Needs', props.topic]);
  for (const d of props.details) rows.push([d.label, d.value]);

  const html = htmlLayout({
    heading,
    bodyHtml:
      `<p style="margin:0 0 12px;"><strong>${escapeHtml(props.agentName)}</strong> saved these details:</p>` +
      `<table style="border-collapse:collapse;margin:0 0 12px;">${rows
        .map(
          ([k, v]) =>
            `<tr><td style="padding:2px 12px 2px 0;color:#6b7280;vertical-align:top;">${escapeHtml(k)}</td>` +
            `<td style="padding:2px 0;">${escapeHtml(v)}</td></tr>`,
        )
        .join('')}</table>` +
      `<p style="margin:0 0 12px;">Reply to the visitor from your own email or phone. The Leads tab shows the whole conversation.</p>`,
    ctaLabel: 'Open the Leads tab',
    ctaUrl: props.leadsUrl,
    footerHtml: `You receive lead alerts because you are an owner, admin or editor of this team. <a href="${escapeHtml(props.unsubscribeUrl)}" style="color:#6b7280;">Turn these alerts off</a>.`,
  });

  const text = textLayout({
    heading,
    bodyLines: [
      `${props.agentName} saved these details:`,
      ...rows.map(([k, v]) => `${k}: ${oneLine(v)}`),
      'Reply to the visitor from your own email or phone. The Leads tab shows the whole conversation:',
    ],
    ctaUrl: props.leadsUrl,
    footerLines: [
      'You receive lead alerts because you are an owner, admin or editor of this team.',
      `Turn these alerts off: ${props.unsubscribeUrl}`,
    ],
  });

  return { subject, html, text };
}
