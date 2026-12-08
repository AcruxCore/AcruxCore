import { type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MarketingShell } from '../MarketingShell';
import {
  cssToStyle,
  Eyebrow,
  CtaSection,
  btnPrimary,
  btnSecondary,
  useDocumentTitle,
  DOCS,
  ExternalArrow,
} from '../marketing-chrome';
import { FREE_PLAN_PUBLIC_DEFAULTS as FREE } from '../free-plan-defaults';
import { FaqAnswer } from '../faq';
import {
  ANSWER_POINTS,
  HANDOVER_STEPS,
  LEAD_POINTS,
  LIVE_CHAT_POINTS,
  SETUP_STEPS,
  WEBSITE_SHOTS,
} from '../website-assistant';
import { HandoverSequence, PointGrid, SetupStepsGrid, ShotFrame, VideoFigure } from '../website-assistant-sections';
import { WEBSITE_ASSISTANT_VIDEO } from '../demo-video';
import { WEBSITE_ASSISTANT_FAQ } from '../website-assistant-faq';
import { HandoverDemo } from '../handover-demo';
import {
  WebsiteAssistantFooter,
  WebsiteAssistantHeader,
  WEBSITE_SIGNUP_PATH,
} from '../website-assistant-chrome';

/** `<title>` of the page; the prerender manifest uses the same string. */
export const WEBSITE_ASSISTANT_TITLE = 'AI Chatbot for Your Website: Live Chat and Leads | AcruxCore';

/** The free plan's limits, as rows of the table on this page. */
const FREE_ROWS: Array<[string, string]> = [
  ['Answers', `${FREE.answersPerMonth} a month, counted from the first day of each month (UTC)`],
  ['Website pages', `${FREE.websitePages}, all knowledge bases together`],
  ['Documents', `${FREE.documents}, and PDFs up to ${FREE.pdfPages} pages`],
  ['Spreadsheets', `${FREE.spreadsheetFiles} tables, ${FREE.spreadsheetMb} MB in total`],
  ['Website refresh', 'Weekly, or when you click'],
  ['Live chat with your team', 'Included'],
  ['Lead capture', 'Included'],
];

const H2 =
  'font-size:clamp(26px,3.4vw,40px);line-height:1.1;letter-spacing:-.02em;font-weight:700;margin:0 0 14px;text-wrap:balance;';
const LEAD = 'font-size:16.5px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;';
const SECTION = 'padding:clamp(44px,6vw,80px) 0;border-top:1px solid var(--line-soft);';

/**
 * The page for site owners: an AI chatbot for their website, built from its pages,
 * that hands a visitor to a teammate on request and collects leads when nobody is
 * free. It speaks to someone with no API key and no code, so it
 * carries no SDK samples; the agents feature page covers the same assistant for
 * developers and is linked at the end.
 *
 * @returns The rendered page.
 */
export function WebsiteAssistantPage(): ReactNode {
  useDocumentTitle(WEBSITE_ASSISTANT_TITLE);

  return (
    <MarketingShell wide header={<WebsiteAssistantHeader />} footer={<WebsiteAssistantFooter />}>
      {/* ===== HERO ===== */}
      <header
        style={cssToStyle(
          'padding:clamp(44px,7vw,84px) 0 clamp(36px,5vw,56px);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(340px,100%),1fr));gap:clamp(32px,5vw,64px);align-items:center;',
        )}
      >
        <div>
          <Eyebrow>Website assistant</Eyebrow>
          <h1
            style={cssToStyle(
              'font-size:clamp(32px,4.8vw,54px);line-height:1.04;letter-spacing:-.028em;font-weight:700;margin:0 0 20px;text-wrap:balance;',
            )}
          >
            A free AI chatbot for your website that answers visitors and hands them to your team.
          </h1>
          <p style={cssToStyle('font-size:clamp(16px,1.6vw,18px);line-height:1.62;color:var(--muted);margin:0 0 14px;max-width:50ch;text-wrap:pretty;')}>
            Give us your website’s address. AcruxCore reads your pages and builds an assistant that answers visitors’
            questions from them. When a visitor asks for a person, a teammate takes the chat from the dashboard and
            answers in the same window. When nobody is free, the assistant takes their email or phone number for your
            Leads tab.
          </p>
          <p style={cssToStyle('font-size:14.5px;color:var(--faint);margin:0 0 30px;')}>
            No API key and no credit card. {FREE.answersPerMonth} answers a month are free.
          </p>
          <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;')}>
            <Link to={WEBSITE_SIGNUP_PATH} className="acx-hover-bright" style={cssToStyle(btnPrimary())}>
              Add an assistant to my website
            </Link>
            <a
              href={DOCS.websiteAssistant}
              target="_blank"
              rel="noreferrer"
              className="acx-hover-border"
              style={cssToStyle(btnSecondary())}
            >
              Read the setup guide
              <ExternalArrow />
            </a>
          </div>
        </div>
        <HandoverDemo />
      </header>

      {/* ===== DEMO ===== */}
      {WEBSITE_ASSISTANT_VIDEO.url ? (
        <section id="demo" style={cssToStyle(SECTION)}>
          <div style={cssToStyle('max-width:700px;margin-bottom:clamp(22px,3vw,32px);')}>
            <Eyebrow>Demo</Eyebrow>
            <h2 style={cssToStyle(H2)}>{WEBSITE_ASSISTANT_VIDEO.name}</h2>
            <p style={cssToStyle(LEAD)}>
              A real handover, filmed on both sides at once: the visitor on a store’s website, and the team in the
              AcruxCore dashboard. Then nobody is Available, and the next visitor leaves an email.
            </p>
          </div>
          <div style={cssToStyle('max-width:1000px;')}>
            <VideoFigure video={WEBSITE_ASSISTANT_VIDEO} />
          </div>
        </section>
      ) : null}

      {/* ===== SETUP ===== */}
      <section id="setup" style={cssToStyle(SECTION)}>
        <div style={cssToStyle('max-width:700px;margin-bottom:clamp(26px,4vw,40px);')}>
          <Eyebrow>Setup</Eyebrow>
          <h2 style={cssToStyle(H2)}>Three steps, and no code of your own.</h2>
          <p style={cssToStyle(LEAD)}>
            The setup builds a knowledge base from your pages, instructions for the assistant, the assistant itself and
            its chat widget. When we built one for acruxcore.com, it read the site’s 19 pages in under a minute.
          </p>
        </div>
        <SetupStepsGrid steps={SETUP_STEPS} />
      </section>

      {/* ===== LIVE CHAT ===== */}
      <section id="live-chat" style={cssToStyle(SECTION)}>
        <div style={cssToStyle('max-width:720px;margin-bottom:clamp(30px,4vw,48px);')}>
          <Eyebrow>Live chat</Eyebrow>
          <h2 style={cssToStyle(H2)}>When a visitor asks for a person, your team answers in the same chat.</h2>
          <p style={cssToStyle(LEAD)}>
            Turn on Live chat with your team in the assistant’s settings. A visitor who asks for a person waits in a
            queue that every teammate sees, and whoever takes the chat talks to them live. These screens are from one
            real handover, in order.
          </p>
        </div>
        <HandoverSequence steps={HANDOVER_STEPS} />
        <div className="acx-live-split" style={cssToStyle('margin-top:clamp(40px,6vw,64px);')}>
          <div style={cssToStyle('min-width:0;')}>
            <h3 style={cssToStyle('font-size:clamp(20px,2.4vw,26px);line-height:1.2;letter-spacing:-.015em;font-weight:700;margin:0 0 12px;')}>
              Every chat on one page.
            </h3>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              The Live chat page lists chats under Waiting, Mine, Others and Missed. Hold several at once, put one back
              in the queue for a teammate, or close it so the assistant answers again.
            </p>
            <a href={DOCS.liveChat} target="_blank" rel="noreferrer" style={cssToStyle('font-size:14.5px;font-weight:600;color:var(--accent);display:inline-flex;align-items:center;gap:6px;')}>
              Read the live chat guide
              <ExternalArrow />
            </a>
          </div>
          <div style={cssToStyle('min-width:0;')}>
            <ShotFrame shot={WEBSITE_SHOTS.liveThread} />
          </div>
        </div>
        <div style={cssToStyle('margin-top:clamp(26px,4vw,40px);')}>
          <PointGrid points={LIVE_CHAT_POINTS} />
        </div>
      </section>

      {/* ===== LEADS ===== */}
      <section id="leads" style={cssToStyle(SECTION)}>
        <div style={cssToStyle('max-width:720px;margin-bottom:clamp(26px,4vw,40px);')}>
          <Eyebrow>Lead capture</Eyebrow>
          <h2 style={cssToStyle(H2)}>When nobody can take the chat, the assistant takes their details.</h2>
          <p style={cssToStyle(LEAD)}>
            Turn on Collect leads in the assistant’s settings. When a visitor wants a person and nobody from your team
            is Available, or needs help the assistant cannot give, it asks for an email address or a phone number. It
            saves the lead and tells the visitor that your team will get back to them. With live chat off, every
            visitor who wants a person is asked for their details.
          </p>
        </div>
        <div className="acx-lead-pair">
          <ShotFrame shot={WEBSITE_SHOTS.widgetLead} />
          <ShotFrame shot={WEBSITE_SHOTS.leadsTab} />
        </div>
        <PointGrid points={LEAD_POINTS} />
        <div
          style={cssToStyle(
            'margin-top:clamp(26px,4vw,40px);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:clamp(22px,4vw,44px);align-items:center;',
          )}
        >
          <ShotFrame shot={WEBSITE_SHOTS.leadSettings} />
          <div>
            <h3 style={cssToStyle('font-size:clamp(20px,2.4vw,26px);line-height:1.2;letter-spacing:-.015em;font-weight:700;margin:0 0 12px;')}>
              Your instructions decide when it asks.
            </h3>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              With no instruction about leads, the assistant collects details when a visitor asks to be contacted, or
              asks for a person your team cannot take. Add one line to its instructions to change that, for example to offer a sales call on every
              question about bulk orders.
            </p>
            <a href={DOCS.agentLeads} target="_blank" rel="noreferrer" style={cssToStyle('font-size:14.5px;font-weight:600;color:var(--accent);display:inline-flex;align-items:center;gap:6px;')}>
              Read the lead capture guide
              <ExternalArrow />
            </a>
          </div>
        </div>
      </section>

      {/* ===== ANSWERS ===== */}
      <section id="answers" style={cssToStyle(SECTION)}>
        <div style={cssToStyle('max-width:700px;margin-bottom:clamp(26px,4vw,40px);')}>
          <Eyebrow>Answers</Eyebrow>
          <h2 style={cssToStyle(H2)}>What the assistant does on your site.</h2>
        </div>
        <PointGrid points={ANSWER_POINTS} />
      </section>

      {/* ===== FREE PLAN ===== */}
      <section id="free-plan" style={cssToStyle(SECTION)}>
        <div style={cssToStyle('display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:clamp(26px,4vw,52px);align-items:start;')}>
          <div>
            <Eyebrow>Free plan</Eyebrow>
            <h2 style={cssToStyle(H2)}>Free on our models, with limits you can remove.</h2>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              The assistant runs on models we provide, so you need no API key to start. Connect an OpenRouter key,
              and one click moves your assistants and knowledge bases to it, with no limits.
            </p>
            <Link to="/pricing" style={cssToStyle('font-size:14.5px;font-weight:600;color:var(--accent);')}>
              See pricing
            </Link>
          </div>
          <table style={cssToStyle('width:100%;border-collapse:collapse;font-size:14.5px;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface);')}>
            <caption style={cssToStyle('position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);')}>
              Free plan limits
            </caption>
            <tbody>
              {FREE_ROWS.map(([label, value]) => (
                <tr key={label} style={cssToStyle('border-bottom:1px solid var(--line-soft);')}>
                  <th scope="row" style={cssToStyle('text-align:left;font-weight:600;padding:13px 16px;width:38%;vertical-align:top;')}>
                    {label}
                  </th>
                  <td style={cssToStyle('padding:13px 16px;color:var(--muted);line-height:1.5;')}>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ===== FAQ ===== */}
      <section id="faq" style={cssToStyle(SECTION)}>
        <div style={cssToStyle('max-width:640px;margin-bottom:clamp(22px,3vw,32px);')}>
          <Eyebrow>Questions</Eyebrow>
          <h2 style={cssToStyle(H2)}>What site owners ask first.</h2>
        </div>
        <div className="acx-prose" style={cssToStyle('max-width:760px;')}>
          {WEBSITE_ASSISTANT_FAQ.map((item) => (
            <div key={item.question} style={cssToStyle('padding:18px 0;border-bottom:1px solid var(--line-soft);')}>
              <h3 style={cssToStyle('font-size:16px;font-weight:650;letter-spacing:-.01em;margin:0 0 8px;')}>{item.question}</h3>
              <FaqAnswer answer={item.answer} />
            </div>
          ))}
        </div>
        <p style={cssToStyle('font-size:14.5px;line-height:1.6;color:var(--muted);margin:26px 0 0;max-width:70ch;')}>
          The assistant is an AcruxCore agent. Developers can run the same agent from their own app, give it more tools
          and read the trace of every answer.{' '}
          <Link to="/features/agents" style={cssToStyle('color:var(--accent);font-weight:600;')}>
            Agents for developers
          </Link>
        </p>
      </section>

      <CtaSection
        title="Put an assistant on your website today."
        body="No API key and no credit card. Give us your website’s address, and paste one line of code when the assistant is ready."
        primary={{ label: 'Add an assistant to my website', to: WEBSITE_SIGNUP_PATH }}
        secondary={{ label: 'Read the setup guide', href: DOCS.websiteAssistant }}
      />
    </MarketingShell>
  );
}
