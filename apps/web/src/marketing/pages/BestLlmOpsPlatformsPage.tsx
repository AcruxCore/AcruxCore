import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { MarketingShell, ContentHeader } from '../MarketingShell';
import { cssToStyle, Eyebrow, Ic, BLOG_URL, GITHUB_URL, ExternalArrow } from '../marketing-chrome';
import { ACRUX_CORE, PLATFORMS_BY_COMMUNITY, type Comparison } from '../comparisons';
import { HANDS_ON_PLATFORM_COUNT, PLATFORM_COUNT, countWord } from '../platform-counts';
import { NeedPicker, matchingPlatforms, type PlatformSlug } from '../llmops-needs';

/**
 * `/best-open-source-llmops-platforms` — a category page answering the query
 * "which open-source LLMOps platform should I use", for the eight platforms we
 * have actually run.
 *
 * **Why this exists next to `/compare`.** The matrix is built to be checked: it
 * puts AcruxCore beside each competitor row by row and expects a reader who has
 * already shortlisted us. Someone typing "best open-source LLMOps platform" has
 * not, and a page framed as "us versus them" is the wrong shape for that
 * question — an answer engine quoting it would be quoting a vendor comparing
 * itself. This page answers the category question directly instead, orders the
 * platforms by community size rather than by anything we scored, and puts
 * AcruxCore last. The two link to each other and target different queries; the
 * matrix stays the place to check a specific fact.
 *
 * **Every claim here comes from `comparisons.tsx`,** which records the source
 * and the date each fact was checked against the competitor's own pages. The
 * `bestFor` and `limitations` sentences are restatements of rows in that file,
 * never new assertions — writing a competitor's gap from memory is how earlier
 * posts came to claim we lacked budgets and rate limits we had shipped two
 * phases before.
 *
 * @returns The rendered category page.
 */
export function BestLlmOpsPlatformsPage(): ReactNode {
  const [selected, setSelected] = useState<string[]>([]);
  const matches = matchingPlatforms(selected);
  return (
    <MarketingShell>
      <ContentHeader
        eyebrow="Comparison"
        title="8 best open-source LLMOps and observability platforms in 2027"
        lead="We compared eight open-source and source-available platforms for prompt management, LLM gateways, tracing, and evaluation. We self-hosted each one and ran the same prompt through it. This page shows how each one handles prompts, tools, teams, audit logs, and licensing."
        docTitle="Best Open-Source LLMOps Platforms in 2027 | AcruxCore"
      />

      <section
        style={cssToStyle(
          'margin:0 0 clamp(36px,5vw,56px);padding:22px 24px;border:1px solid var(--line-soft);border-left:3px solid var(--accent);border-radius:14px;',
        )}
      >
        <h2 style={cssToStyle('font-size:17px;font-weight:650;letter-spacing:-.01em;margin:0 0 10px;')}>
          The short answer
        </h2>
        <p className="acx-prose" style={cssToStyle('margin:0 0 10px;')}>
          No single platform is best. Pick the one that matches what you need most:
        </p>
        <ul className="acx-prose" style={cssToStyle('margin:0 0 14px;padding-left:20px;')}>
          {PLATFORMS_BY_COMMUNITY.map((platform) => (
            <li key={platform.slug} style={cssToStyle('margin:0 0 6px;')}>
              <strong>{platform.name}</strong>: {PICK_IF[platform.slug]}
            </li>
          ))}
          <li>
            <strong>{ACRUX_CORE.name}</strong>: {PICK_IF.acruxcore}
          </li>
        </ul>
        <p className="acx-prose" style={cssToStyle('margin:0;')}>
          A gateway sits in the request path, so it can route, cache, and cap spending before a
          call reaches the provider. An observability tool records the calls your client already
          makes. AcruxCore, MLflow, and Helicone are both. Langfuse, Phoenix, Opik, and Laminar
          observe, and Langfuse and Opik each have a gateway in beta.{' '}
          <a href="#platforms">Filter the platforms by what you need</a>.
        </p>
      </section>

      <section style={cssToStyle('margin:0 0 clamp(36px,5vw,56px);')}>
        <Eyebrow>How to choose</Eyebrow>
        <h2
          style={cssToStyle(
            'font-size:clamp(22px,2.6vw,28px);line-height:1.15;letter-spacing:-.02em;font-weight:700;margin:12px 0 16px;',
          )}
        >
          How to choose: {countWord(DECISION_POINTS.length)} questions
        </h2>
        <div className="acx-prose">
          {DECISION_POINTS.map((point) => (
            <div
              key={point.question}
              style={cssToStyle('padding:16px 0;border-bottom:1px solid var(--line-soft);')}
            >
              <h3 style={cssToStyle('font-size:15.5px;font-weight:650;margin:0 0 6px;line-height:1.4;')}>
                {point.question}
              </h3>
              <p style={cssToStyle('margin:0 0 8px;')}>{point.verdict}</p>
              <details>
                <summary style={cssToStyle('cursor:pointer;font-size:13.5px;color:var(--accent);font-weight:550;')}>
                  How each platform handles it
                </summary>
                <div style={cssToStyle('margin:10px 0 0;color:var(--muted);')}>
                  {point.intro ? <p style={cssToStyle('margin:0 0 8px;')}>{point.intro}</p> : null}
                  <ul style={cssToStyle('margin:0;padding-left:20px;')}>
                    {point.byPlatform.map(([platforms, finding]) => (
                      <li key={platforms} style={cssToStyle('margin:0 0 6px;')}>
                        <strong style={cssToStyle('color:var(--fg, inherit);')}>{platforms}:</strong> {finding}
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            </div>
          ))}
        </div>
      </section>

      <section id="platforms" style={cssToStyle('margin:0 0 clamp(36px,5vw,56px);scroll-margin-top:80px;')}>
        <Eyebrow>The platforms</Eyebrow>
        <h2
          style={cssToStyle(
            'font-size:clamp(22px,2.6vw,28px);line-height:1.15;letter-spacing:-.02em;font-weight:700;margin:12px 0 10px;',
          )}
        >
          {countWord(PLATFORM_COUNT, { capitalize: true })} LLMOps platforms compared
        </h2>
        <p className="acx-prose" style={cssToStyle('margin:0 0 20px;color:var(--muted);')}>
          Competitors are listed by community size, with AcruxCore last. The order is not a
          ranking. Each card shows the date we checked it. The comparison matrix links every claim
          to the platform&rsquo;s own documentation.
        </p>

        <NeedPicker
          platforms={PICKER_PLATFORMS}
          selected={selected}
          onToggle={(id) => {
            const on = !selected.includes(id);
            setSelected(on ? [...selected, id] : selected.filter((s) => s !== id));
            window.gtag?.('event', 'llmops_need_toggle', { need: id, on });
          }}
          onClear={() => setSelected([])}
        />

        {PLATFORMS_BY_COMMUNITY.map((platform) => (
          <Dimmable key={platform.slug} dimmed={!!matches && !matches.has(platform.slug)}>
            <PlatformCard platform={platform} />
          </Dimmable>
        ))}

        <Dimmable dimmed={!!matches && !matches.has('acruxcore')}>
          <AcruxCoreCard />
        </Dimmable>
      </section>

      <section style={cssToStyle('margin:0 0 clamp(36px,5vw,56px);')}>
        <Eyebrow>Methodology</Eyebrow>
        <h2
          style={cssToStyle(
            'font-size:clamp(22px,2.6vw,28px);line-height:1.15;letter-spacing:-.02em;font-weight:700;margin:12px 0 16px;',
          )}
        >
          How we tested the platforms
        </h2>
        <div className="acx-prose">
          <p style={cssToStyle('margin:0 0 12px;')}>
            We tested the same example prompt across all {countWord(PLATFORM_COUNT)} platforms, including AcruxCore, and
            self-hosted each where supported. The linked reviews include screenshots from these
            hands-on tests.
          </p>
          <p style={cssToStyle('margin:0 0 12px;')}>
            A feature marked as absent means we did not find it. We looked in the version we ran
            and in the sources linked from the <Link to="/compare">comparison matrix</Link>. Platforms change,
            so each finding carries the date we checked it.
          </p>
          <p style={cssToStyle('margin:0 0 12px;')}>
            AcruxCore&rsquo;s gateway added a median of 9 ms per call compared with calling OpenAI
            directly. The 95% confidence interval is &minus;15 ms to +28 ms. The{' '}
            <a href={`${BLOG_URL}/llm-gateway-overhead`} target="_blank" rel="noreferrer">
              gateway latency benchmark
            </a>{' '}
            has the full distribution, the tail latencies, and the scripts to rerun it.
          </p>
          <p style={cssToStyle('margin:0;')}>
            AcruxCore publishes this comparison. Every claim about a competitor links to that
            competitor&rsquo;s own documentation, with the date we checked it.
          </p>
        </div>
      </section>

      <section
        style={cssToStyle(
          'margin:0 0 clamp(48px,7vw,80px);padding:22px 24px;border:1px solid var(--line-soft);border-radius:14px;',
        )}
      >
        <h2 style={cssToStyle('font-size:17px;font-weight:650;letter-spacing:-.01em;margin:0 0 8px;')}>
          Where to look next
        </h2>
        <p className="acx-prose" style={cssToStyle('margin:0;')}>
          The <Link to="/compare">comparison matrix</Link> puts every platform side by side, row
          by row, with a source for each cell. The{' '}
          <a href={`${BLOG_URL}/hands-on-llm-ops-comparison`} target="_blank" rel="noreferrer">
            hands-on review of {countWord(HANDS_ON_PLATFORM_COUNT)} platforms
          </a>{' '}
          has the screenshots from each test. The <Link to="/faq">FAQ</Link> says which teams
          AcruxCore fits and which should pick something else.
        </p>
        <p className="acx-prose" style={cssToStyle('margin:12px 0 0;')}>
          If you are leaving a specific tool, our posts on{' '}
          <a href={`${BLOG_URL}/langfuse-alternatives`} target="_blank" rel="noreferrer">
            Langfuse alternatives
          </a>
          ,{' '}
          <a href={`${BLOG_URL}/langsmith-alternatives`} target="_blank" rel="noreferrer">
            LangSmith alternatives
          </a>{' '}
          and{' '}
          <a href={`${BLOG_URL}/braintrust-alternatives`} target="_blank" rel="noreferrer">
            Braintrust alternatives
          </a>{' '}
          compare the tools that replace it.
        </p>
      </section>
    </MarketingShell>
  );
}

/**
 * The distinctions that decide the answer, rather than the ones that fill a feature table.
 *
 * `verdict` is the one-line answer a reader sees first; `byPlatform` is the full,
 * platform-by-platform version, kept in the page inside a `<details>` block so it
 * is still in the prerendered HTML. Questions any buyer asks come first; the two
 * only AcruxCore answers "yes" to come last. Whether you need a gateway at all is
 * in the short answer above, not here.
 */
/**
 * One decision question. `byPlatform` groups platforms that answer it the same
 * way, one `[platforms, finding]` pair per distinct answer, so the full detail
 * reads as a short list instead of one paragraph naming all eight.
 */
export interface DecisionPoint {
  question: string;
  verdict: string;
  intro?: string;
  byPlatform: [platforms: string, finding: string][];
}

export const DECISION_POINTS: DecisionPoint[] = [
  {
    question: 'Can you update prompts without deploying code?',
    verdict:
      'Every platform except Laminar can. For if/for logic inside the prompt itself, pick AcruxCore, MLflow, or Agenta.',
    intro: 'Every platform here except Laminar has a prompt registry, so you can change a prompt without redeploying code. The registries differ in templating.',
    byPlatform: [
      ['AcruxCore, MLflow, Agenta', 'Jinja2 conditionals and loops, so a prompt can branch on its inputs.'],
      ['Langfuse, Opik, Helicone', 'Variables only. Any branching logic stays in your application code.'],
      ['Phoenix', 'Mustache, which has sections but no Jinja-style if/for syntax.'],
      ['Laminar', 'No prompt registry. Its playground had no prompt versions, aliases, or variables.'],
    ],
  },
  {
    question: 'How do you turn feedback into better prompts?',
    verdict:
      'AcruxCore runs its optimizer from the UI. Opik and MLflow have more optimizer algorithms, run from the SDK only.',
    byPlatform: [
      ['AcruxCore', 'End-user feedback and developer notes are labelled separately, and both can be added to a dataset of test cases. Experiments run those cases against different prompt versions and models. Automated rules score live traffic as it arrives. The optimizer proposes rewrites and tests them on the same cases as your production prompt. You can edit the prompt that instructs the optimizer. Promoting a rewrite creates a numbered version and moves the alias, so your app picks it up without a deployment.'],
      ['Opik, MLflow', 'Optimizers with more algorithms than AcruxCore. Both run from the SDK only and cannot be started from the UI.'],
      ['Langfuse, Phoenix, Helicone, Agenta', 'No optimizer in the product.'],
      ['Laminar', 'No stored prompt to optimize.'],
    ],
  },
  {
    question: 'What team structure and permissions do you need?',
    verdict:
      'For an organization above projects, pick Langfuse, Laminar, or Agenta. AcruxCore has one flat team with one role per member.',
    intro: 'In the self-hosted versions we tested:',
    byPlatform: [
      ['AcruxCore', 'Members, invites, and roles inside a single team, with nothing above it, and one role per member.'],
      ['Langfuse', 'An organization layer above projects.'],
      ['Laminar', 'A workspace layer above projects, with three workspace roles.'],
      ['Agenta', 'Organizations, workspaces, and projects, with six roles.'],
      ['Helicone', 'One organization tier with owner, admin, and member roles, set in its members list.'],
      ['Phoenix', 'No team, member, or invite management on our install, where login was off. Per its docs, it has three roles once authentication is on.'],
      ['MLflow', 'No team, member, or invite management on our install, where login was off. Per its docs, it has opt-in roles and Workspaces.'],
      ['Opik', 'No team, member, or invite management on our install, where login was off.'],
    ],
  },
  {
    question: 'Can you see who changed what and when, and does it cost extra?',
    verdict:
      'AcruxCore has an audit log with nothing to pay. Langfuse and Agenta have one on their Enterprise plan. We found none in the other five.',
    byPlatform: [
      ['AcruxCore', 'On by default, hosted or self-hosted, with nothing to pay and nothing to switch on. Every prompt and every tool keeps its own change history. Owners and admins also see one audit trail for the whole team. It records 39 event types across eight areas: prompts, tools, members and invites, API keys, gateway credentials and budgets, secrets, evaluations, and trace settings. You can filter it by area, by event type, or by person, including people who have left the team.'],
      ['Langfuse, Agenta', 'An audit log on the Enterprise plan, even if you self-host.'],
      ['Phoenix, Opik, Helicone, MLflow, Laminar', 'We found no activity audit option in the platform.'],
    ],
  },
  {
    question: 'What does the license include?',
    verdict:
      'Opik, Helicone, MLflow, Laminar, and AcruxCore are Apache 2.0 throughout. Langfuse and Agenta keep one folder under a paid license. Phoenix is Elastic 2.0.',
    byPlatform: [
      ['Opik, Helicone, MLflow, Laminar, AcruxCore', 'Apache 2.0, with no folder under a separate paid license.'],
      ['Langfuse, Agenta', 'An MIT-licensed core and one folder under a separate license. Both put their audit log on the Enterprise plan, even if you self-host.'],
      ['Phoenix', 'Elastic License 2.0, which is source-available rather than OSI-approved open source.'],
    ],
  },
  {
    question: 'Can you add and version the tools a model calls without deploying code?',
    verdict:
      'Only AcruxCore versions a tool and runs it in its gateway. The others either store a schema that nothing runs or have no tool catalog.',
    byPlatform: [
      ['AcruxCore', 'You define a tool once, keep every version of it, and the gateway runs it when the model calls it. The tool the model sees and the code that ran are always the same version. You can add a tool, change it, or roll it back without deploying application code.'],
      ['Langfuse', 'Saves a tool schema in its playground, but does not version it or run it.'],
      ['Laminar', 'Stores tool schemas inside playground entries.'],
      ['Agenta', 'Runs third-party actions from Composio, but you cannot add your own tool to its catalog.'],
      ['MLflow', 'Catalogs whole MCP servers rather than individual tools. In the MLflow workflow we tested, a single tool had no version history, and nothing ran the call.'],
      ['Phoenix, Opik, Helicone', 'No tool catalog.'],
    ],
  },
  {
    question: 'What can an AI assistant do with your prompts over MCP?',
    verdict:
      'To run a stored prompt from an assistant, pick AcruxCore. Langfuse, Phoenix, and Opik can create prompt versions over MCP.',
    intro: 'Every platform here has an MCP server. Through every one except Agenta’s, an assistant such as Claude Code can read traces.',
    byPlatform: [
      ['AcruxCore', 'Commits a prompt version, promotes it, runs it through AcruxCore’s gateway, and reads the resulting trace. No other MCP server here runs a stored prompt through a gateway.'],
      ['Langfuse', 'Creates prompts and points a label at a new version. It also has tools for datasets, scores, annotation queues, and dashboards.'],
      ['Phoenix', 'Creates prompts and points a tag at a new version. Its hosted server can call every endpoint of the Phoenix REST API, and has SQL analytics and GraphQL tools.'],
      ['Opik', 'Saves a prompt version.'],
      ['Helicone', 'Sends chat messages that you write through Helicone’s gateway, but cannot send a stored prompt.'],
      ['MLflow, Laminar', 'No prompt tools.'],
      ['Agenta', 'Only searches Agenta’s documentation.'],
    ],
  },
];

/**
 * One line per platform for the short answer: when to pick it. Each restates the
 * platform's `bestFor` in `comparisons.tsx`, shortened, never a new claim.
 */
const PICK_IF: Record<PlatformSlug, string> = {
  langfuse: 'the largest community here, and an organization layer above projects.',
  phoenix: 'tracing and evaluation from a notebook on one machine, with no account to create.',
  opik: 'evaluation with datasets, experiments, and online scoring rules.',
  helicone: 'a request-path gateway with per-user rate limits and alerts, or one bill for 100+ providers.',
  mlflow: 'a prompt registry, tracing, and a gateway in the MLflow you may already run for classic ML.',
  laminar: 'tracing agent runs, with SQL over spans.',
  agenta: 'evaluation with people in the loop: 11 built-in evaluator types and annotation queues.',
  acruxcore:
    'tools you version and its gateway runs, and an audit log with no paid plan. It has the smallest community and one team with no organization above it.',
};

/** Every platform, in the order the cards show them, for the picker's status line. */
const PICKER_PLATFORMS: { slug: PlatformSlug; name: string }[] = [
  ...PLATFORMS_BY_COMMUNITY.map((p) => ({ slug: p.slug, name: p.name })),
  { slug: 'acruxcore', name: ACRUX_CORE.name },
];

/**
 * Fades a card that does not match the selected needs. The card stays in the
 * page and in the accessibility tree; only its emphasis changes.
 */
function Dimmable({ dimmed, children }: { dimmed: boolean; children: ReactNode }): ReactNode {
  return <div style={cssToStyle(`opacity:${dimmed ? 0.35 : 1};transition:opacity .2s;`)}>{children}</div>;
}

/**
 * Which of the five facts a card row is, which decides its icon and colour.
 *
 * Deliberately named after the fact rather than after a sentiment — `best` and
 * `limits`, not `good` and `bad`. Every card on this page except ours belongs to a
 * competitor, and a row that renders as a verdict turns a sourced, dated fact into
 * us marking someone else down. The colour is there to let the eye find the row,
 * not to score it.
 */
type FactKind = 'best' | 'limits' | 'unique' | 'license' | 'community';

/**
 * Each fact's colour token and icon. All five come from `tokens.css`, so they
 * follow the light/dark theme; none is an emoji, which could not be recoloured and
 * would render as a different picture on every operating system.
 */
const FACT_KINDS: Record<FactKind, { color: string; icon: ReactNode }> = {
  best: {
    color: 'var(--ok)',
    icon: (
      <Ic size={13} sw={2.6}>
        <path d="M20 6 9 17l-5-5" />
      </Ic>
    ),
  },
  limits: {
    color: 'var(--warn)',
    icon: (
      <Ic size={13} sw={2.1}>
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </Ic>
    ),
  },
  unique: {
    color: 'var(--accent)',
    icon: (
      <Ic size={13} sw={1.9}>
        <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
      </Ic>
    ),
  },
  license: {
    color: 'var(--faint)',
    icon: (
      <Ic size={13} sw={1.9}>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
        <path d="M9 13h6" />
        <path d="M9 17h4" />
      </Ic>
    ),
  },
  community: {
    color: 'var(--faint)',
    icon: (
      <Ic size={13} sw={1.9}>
        <path d="M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9.5" cy="7" r="3.5" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </Ic>
    ),
  },
};

/**
 * One labelled fact inside a platform card, in its own colour with an icon in the
 * gutter, so "best for" and "limitations" can be told apart without being read.
 *
 * The icon is `aria-hidden`: the label beside it already says which fact this is,
 * and a screen reader announcing a shape as well would only repeat it.
 */
function CardFact({ label, kind, children }: { label: string; kind: FactKind; children: ReactNode }): ReactNode {
  const { color, icon } = FACT_KINDS[kind];
  return (
    <div style={cssToStyle('display:flex;align-items:flex-start;gap:10px;margin-bottom:12px;')}>
      <span
        aria-hidden="true"
        style={cssToStyle(
          `display:inline-flex;align-items:center;justify-content:center;flex:none;width:21px;height:21px;margin-top:1px;border-radius:6px;color:${color};background:color-mix(in oklch, ${color} 15%, transparent);`,
        )}
      >
        {icon}
      </span>
      <span style={cssToStyle('display:flex;flex-direction:column;gap:3px;min-width:0;')}>
        <span
          style={cssToStyle(
            `font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${color};`,
          )}
        >
          {label}
        </span>
        <span style={cssToStyle('font-size:13.5px;line-height:1.55;color:var(--muted);text-wrap:pretty;')}>
          {children}
        </span>
      </span>
    </div>
  );
}

const cardStyle =
  'padding:22px 24px;border:1px solid var(--line-soft);border-radius:14px;margin-bottom:16px;';
const cardTitleStyle =
  'font-size:19px;font-weight:700;letter-spacing:-.015em;margin:0;line-height:1.3;';

/** One competitor's card: what it is, what it is best at, and what it costs you. */
function PlatformCard({ platform }: { platform: Comparison }): ReactNode {
  return (
    <article style={cssToStyle(cardStyle)}>
      <div
        style={cssToStyle(
          'display:flex;flex-wrap:wrap;align-items:baseline;gap:10px;justify-content:space-between;margin-bottom:6px;',
        )}
      >
        <h3 style={cssToStyle(cardTitleStyle)}>{platform.name}</h3>
        <span style={cssToStyle('font-size:12.5px;color:var(--faint);')}>
          {platform.communityStars} GitHub stars · checked {platform.checkedOn}
        </span>
      </div>
      <p
        style={cssToStyle(
          'font-size:14px;line-height:1.55;color:var(--muted);margin:0 0 16px;text-wrap:pretty;',
        )}
      >
        {platform.tagline}
      </p>

      <CardFact label="Best for" kind="best">{platform.bestFor}</CardFact>
      <CardFact label="Limitations" kind="limits">{platform.limitations}</CardFact>
      <CardFact label="License" kind="license">{platform.license.value}</CardFact>
      {platform.communityNote ? <CardFact label="Community notes" kind="community">{platform.communityNote}</CardFact> : null}

      <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:16px;margin-top:14px;')}>
        <a
          href={platform.postHref}
          target="_blank"
          rel="noreferrer"
          style={cssToStyle('font-size:13px;color:var(--accent);text-decoration:none;font-weight:550;')}
        >
          Read the hands-on review
          <ExternalArrow />
        </a>
        <a
          href={platform.githubHref}
          target="_blank"
          rel="noreferrer"
          style={cssToStyle('font-size:13px;color:var(--muted);text-decoration:none;')}
        >
          View on GitHub
          <ExternalArrow />
        </a>
      </div>
    </article>
  );
}

/**
 * AcruxCore's own card, in the same shape as every other.
 *
 * Deliberately last and deliberately not restyled: on a page whose answer is
 * "it depends", a card styled differently from the other six would undo the
 * argument the page just made. The one extra fact it carries, "Unique in this
 * comparison", is the tool-catalog row, because it is the only row AcruxCore
 * wins against all six in `comparisons.tsx` (owner instruction, 2026-09-09).
 * `comparisons.test.ts` fails the moment a competitor's row stops saying so.
 * The second paragraph is the one MCP capability no other server here has: running
 * a stored, versioned prompt through the platform's own gateway. It is a narrower
 * claim than a row win, because Langfuse's and Phoenix's servers have tools ours lacks.
 */
const UNIQUE_IN_COMPARISON =
  'Tools are defined and versioned in AcruxCore, and the gateway runs them when the model calls them. Every other platform here either has no tool catalog, stores a tool schema that nothing runs, catalogs whole MCP servers instead of tools, or runs third-party actions that you cannot version. AcruxCore\'s MCP server is the only one here that runs a stored, versioned prompt through a gateway. The same server can also commit a new prompt version, promote it to an alias, and read the trace of each run.';
function AcruxCoreCard(): ReactNode {
  return (
    <article style={cssToStyle(cardStyle)}>
      <div
        style={cssToStyle(
          'display:flex;flex-wrap:wrap;align-items:baseline;gap:10px;justify-content:space-between;margin-bottom:6px;',
        )}
      >
        <h3 style={cssToStyle(cardTitleStyle)}>{ACRUX_CORE.name}</h3>
        <span style={cssToStyle('font-size:12.5px;color:var(--faint);')}>
          Public mirror launched 2026-08-03 · checked {ACRUX_CORE.checkedOn}
        </span>
      </div>
      <p
        style={cssToStyle(
          'font-size:14px;line-height:1.55;color:var(--muted);margin:0 0 16px;text-wrap:pretty;',
        )}
      >
        {ACRUX_CORE.tagline}
      </p>

      <CardFact label="Unique in this comparison" kind="unique">{UNIQUE_IN_COMPARISON}</CardFact>
      <CardFact label="Best for" kind="best">{ACRUX_CORE.bestFor}</CardFact>
      <CardFact label="Limitations" kind="limits">{ACRUX_CORE.limitations}</CardFact>
      <CardFact label="License" kind="license">{ACRUX_CORE.license.value}</CardFact>

      <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:16px;margin-top:14px;')}>
        <Link
          to="/faq"
          style={cssToStyle('font-size:13px;color:var(--accent);text-decoration:none;font-weight:550;')}
        >
          Which teams AcruxCore fits
        </Link>
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noreferrer"
          style={cssToStyle('font-size:13px;color:var(--muted);text-decoration:none;')}
        >
          View on GitHub
          <ExternalArrow />
        </a>
      </div>
    </article>
  );
}
