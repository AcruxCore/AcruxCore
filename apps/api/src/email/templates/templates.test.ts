import type { EvalRuleAlertEmailProps, TeamInviteEmailProps } from '../email.types';
import { escapeHtml, formatExpiry, htmlLayout, oneLine } from './layout';
import { teamInviteEmail } from './team-invite';
import { evalRuleAlertEmail } from './eval-rule-alert';
import { connectionBlockedEmail } from './connection-blocked';
import { freePlanLimitEmail } from './free-plan-limit';
import { platformKeyOutOfCreditEmail } from './platform-key-out-of-credit';
import { renderEmail } from './index';

const BASE: TeamInviteEmailProps = {
  teamName: 'Acme Research',
  inviterName: 'Dana Ops',
  role: 'editor',
  inviteUrl: 'https://acruxcore.com/invite/abc123',
  expiresAt: '2026-08-01T09:30:00.000Z',
};

const EVAL_RULE_BASE: Omit<EvalRuleAlertEmailProps, 'score' | 'reason'> = {
  teamName: 'Acme',
  ruleName: 'Tone check',
  rulesUrl: 'https://app.example.com/evaluations/rules',
  unsubscribeUrl: 'https://app.example.com/api/v1/email/unsubscribe?token=abc',
};

describe('layout helpers', () => {
  it('escapes every HTML-significant character', () => {
    expect(escapeHtml(`<script>"x"&'y'</script>`)).toBe(
      '&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;',
    );
  });

  it('collapses newlines and tabs for header use', () => {
    expect(oneLine('a\r\nb\tc  d ')).toBe('a b c d');
  });

  it('formats an expiry as fixed UTC', () => {
    expect(formatExpiry('2026-08-01T09:30:00.000Z')).toBe('2026-08-01 09:30 UTC');
  });

  it('rejects an unparseable expiry', () => {
    expect(() => formatExpiry('not-a-date')).toThrow(RangeError);
  });

  it('declares a UTF-8 charset in the HTML head', () => {
    const html = htmlLayout({ heading: 'Heading', bodyHtml: '<p>Body</p>' });
    expect(html).toContain('<meta charset="utf-8" />');
  });

  it('escapes a hostile ctaLabel at the sink, like ctaUrl, so callers may pass it raw', () => {
    const html = htmlLayout({
      heading: 'Heading',
      bodyHtml: '<p>Body</p>',
      ctaLabel: '<script>alert(1)</script>',
      ctaUrl: 'https://example.com',
    });

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe('teamInviteEmail', () => {
  it('renders both parts with the URL, team, inviter, and role', () => {
    const { subject, html, text } = teamInviteEmail(BASE);

    expect(subject).toBe('Dana Ops invited you to Acme Research on acruxcore');
    for (const body of [html, text]) {
      expect(body).toContain('https://acruxcore.com/invite/abc123');
      expect(body).toContain('Acme Research');
      expect(body).toContain('Dana Ops');
      expect(body).toContain('editor');
    }
    expect(html).toContain('<!doctype html>');
    expect(text).not.toContain('<');
  });

  it('escapes a hostile team name in HTML but not the subject header', () => {
    const hostile = '<script>alert(1)</script>';
    const { subject, html } = teamInviteEmail({ ...BASE, teamName: hostile });

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    // The subject is a header value, not markup: it is collapsed to one line,
    // not entity-escaped.
    expect(subject).toContain('alert(1)');
    expect(subject).not.toMatch(/[\r\n]/);
  });

  it('escapes a hostile inviter name', () => {
    const { html } = teamInviteEmail({ ...BASE, inviterName: '"><img src=x>' });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('shows the formatted expiry in both parts', () => {
    const { html, text } = teamInviteEmail(BASE);
    expect(html).toContain('2026-08-01 09:30 UTC');
    expect(text).toContain('2026-08-01 09:30 UTC');
  });

  it('escapes a hostile inviteUrl so it cannot break out of the href attribute', () => {
    const hostileUrl = 'https://acruxcore.com/invite/x" onmouseover="alert(1)';
    const { html } = teamInviteEmail({ ...BASE, inviteUrl: hostileUrl });

    // The raw quote is what would close the href attribute early and let
    // onmouseover be parsed as a second, live attribute — that sequence must
    // never appear unescaped in the output.
    expect(html).not.toContain('x" onmouseover="alert(1)');
    // The same value, correctly escaped, is harmless inert text inside the
    // href value.
    expect(html).toContain('x&quot; onmouseover=&quot;alert(1)');
  });
});

describe('evalRuleAlertEmail', () => {
  it('renders the low-score variant with the score and reason', () => {
    const { subject, html, text } = evalRuleAlertEmail({
      ...EVAL_RULE_BASE,
      score: 42,
      reason: 'Tone was dismissive.',
    });
    expect(subject).toContain('flagged a low score');
    expect(html).toContain('42/100');
    expect(html).toContain('Tone was dismissive.');
    expect(text).toContain('42/100');
  });

  it('renders the disabled variant when score is null', () => {
    const { subject, html } = evalRuleAlertEmail({
      ...EVAL_RULE_BASE,
      score: null,
      reason: "This rule was disabled automatically: its judge calls hit your team's budget cap.",
    });
    expect(subject).toContain('was disabled');
    expect(html).toContain('budget cap');
    expect(html).not.toContain('null/100');
  });

  it('escapes a hostile rule name', () => {
    const { html } = evalRuleAlertEmail({
      ...EVAL_RULE_BASE,
      ruleName: '<img src=x onerror=alert(1)>',
      score: 10,
      reason: 'ok',
    });
    expect(html).not.toContain('<img src=x');
  });
});

describe('connectionBlockedEmail', () => {
  const BLOCKED = {
    teamName: 'Acme',
    connectionName: 'Self-hosted vLLM',
    provider: 'openai_compatible',
    reason: 'openai_compatible request blocked: target address is not allowed',
    servedByFallback: true,
    connectionsUrl: 'http://localhost:5173/gateway/connections',
    unsubscribeUrl: 'http://localhost:3001/api/v1/email/unsubscribe?token=t',
  };

  it('says the calls succeeded when a fallback answered, in both bodies', () => {
    const rendered = connectionBlockedEmail(BLOCKED);
    // The whole reason this mail exists: a reader who checks the dashboard,
    // sees green and deletes it has been misled, so the text has to say that
    // the requests worked *and* that they are going somewhere else.
    expect(rendered.html).toContain('a fallback model answered instead');
    expect(rendered.html).toContain("at the fallback's prices");
    expect(rendered.text).toContain('a fallback model answered instead');
    expect(rendered.subject).toContain('Self-hosted vLLM');
  });

  it('says the requests failed when nothing answered', () => {
    const rendered = connectionBlockedEmail({ ...BLOCKED, servedByFallback: false });
    expect(rendered.html).toContain('no fallback model was able to answer');
    expect(rendered.html).not.toContain('a fallback model answered instead');
    expect(rendered.text).toContain('no fallback model was able to answer');
  });

  it('escapes a connection name that carries markup', () => {
    const rendered = connectionBlockedEmail({
      ...BLOCKED,
      connectionName: '<img src=x onerror=alert(1)>',
    });
    expect(rendered.html).not.toContain('<img src=x');
    expect(rendered.html).toContain('&lt;img src=x');
  });
});

describe('renderEmail', () => {
  it('dispatches team_invite to its template', () => {
    expect(renderEmail({ type: 'team_invite', props: BASE })).toEqual(teamInviteEmail(BASE));
  });

  it('dispatches connection_blocked to its template', () => {
    const rendered = renderEmail({
      type: 'connection_blocked',
      props: {
        teamName: 'Acme',
        connectionName: 'Self-hosted vLLM',
        provider: 'openai_compatible',
        reason: 'blocked',
        servedByFallback: false,
        connectionsUrl: 'http://localhost:5173/gateway/connections',
        unsubscribeUrl: 'http://localhost:3001/api/v1/email/unsubscribe?token=t',
      },
    });
    expect(rendered.subject).toContain('Self-hosted vLLM');
  });

  it('dispatches eval_rule_alert to its template', () => {
    const rendered = renderEmail({
      type: 'eval_rule_alert',
      props: { ...EVAL_RULE_BASE, score: 10, reason: 'ok' },
    });
    expect(rendered.subject).toContain('Tone check');
  });
});

describe('platformKeyOutOfCreditEmail', () => {
  it('says since when, what teams see and how to fix it', () => {
    const { subject, html, text } = renderEmail({ type: 'platform_key_out_of_credit', props: { since: '2026-12-04T09:30:12.000Z' } });
    expect(subject).toBe('Free models are paused: the platform OpenRouter key is out of credit');
    expect(text).toContain('failing with 402 since 2026-12-04 09:30 UTC');
    expect(text).toContain('Free models are paused for a short time');
    expect(text).toContain('top up the credit');
    expect(html).toContain('raise its credit limit');
    expect(platformKeyOutOfCreditEmail({ since: '2026-12-04T09:30:12.000Z' }).subject).toBe(subject);
  });
});

describe('freePlanLimitEmail', () => {
  const props = {
    teamName: 'Acme',
    used: 80,
    limit: 100,
    kind: 'answers' as const,
    unlockUrl: 'https://app.example.com/unlock',
    unsubscribeUrl: 'https://app.example.com/api/v1/email/unsubscribe?token=abc',
  };

  it('warns with the count while answers are left', () => {
    const { subject, html, text } = freePlanLimitEmail(props);
    expect(subject).toBe('Acme: 80 of 100 free answers used this month');
    expect(html).toContain('At 100% your website widget shows');
    expect(text).toContain('https://app.example.com/unlock');
  });

  it('uses the singular for a limit of one answer', () => {
    const { subject, html, text } = freePlanLimitEmail({ ...props, used: 1, limit: 1 });
    expect(subject).toBe('Acme: 1 of 1 free answer used this month');
    expect(html).toContain('has used 1 of 1 free answer this month.');
    expect(text).toContain('has used 1 of 1 free answer this month.');
  });

  it('says the widget is unavailable once the limit is reached', () => {
    const { html, text } = freePlanLimitEmail({ ...props, used: 100 });
    expect(html).toContain('now shows');
    expect(text).toContain('This assistant is unavailable right now.');
    expect(text).toContain('OpenRouter free models work');
  });

  it('names both steps of the way forward: connect a key, then move the assistants to it', () => {
    for (const used of [80, 100]) {
      const { html, text } = freePlanLimitEmail({ ...props, used });
      for (const body of [html, text]) {
        expect(body).toContain('To keep going, connect your own provider key.');
        expect(body).toContain('Then choose “Move my assistants to my own model” on the same screen, so your assistants answer on your key.');
      }
    }
  });

  it('renders through renderEmail and escapes a hostile team name', () => {
    const { html } = renderEmail({ type: 'free_plan_limit', props: { ...props, teamName: '<img src=x onerror=alert(1)>' } });
    expect(html).not.toContain('<img src=x');
  });
});

describe('agentLeadEmail', () => {
  const props = {
    teamName: 'Acme',
    agentName: 'Help desk',
    email: 'sara@example.com',
    phone: null,
    name: '<script>alert(1)</script>',
    topic: 'Refund\nfor order 1042',
    handoff: true,
    details: [{ label: 'Company', value: 'Tom & Co' }],
    leadsUrl: 'https://acruxcore.com/agents/a1?tab=leads',
    unsubscribeUrl: 'https://acruxcore.com/api/v1/email/unsubscribe?token=t',
  };

  it('escapes what the visitor typed, keeps the subject on one line and lists every value', () => {
    const rendered = renderEmail({ type: 'agent_lead', props });
    expect(rendered.subject).toBe('Acme: new lead from Help desk');
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;');
    expect(rendered.html).toContain('Tom &amp; Co');
    expect(rendered.html).toContain('A visitor asked to talk to a person');
    expect(rendered.text).toContain('Needs: Refund for order 1042');
    expect(rendered.text).toContain('Company: Tom & Co');
    expect(rendered.text).not.toContain('Phone:');
  });
});
