import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { COMPARISONS } from './comparisons';
import {
  HOME_COMPARISON_ROWS,
  HOME_COMPETITORS,
  type HomeComparisonCell,
  type HomeCompetitorSlug,
  type Verdict,
} from './home-comparison';
import { btnSecondary, cssToStyle, Ic } from './marketing-chrome';

/** Badge colours per answer. "No" is neutral, so it never reads as an error on the page. */
const VERDICT_STYLE: Record<Verdict, string> = {
  Yes: 'color:var(--ok);background:color-mix(in oklch, var(--ok) 13%, transparent);border-color:color-mix(in oklch, var(--ok) 34%, transparent);',
  Partial:
    'color:var(--warn);background:color-mix(in oklch, var(--warn) 13%, transparent);border-color:color-mix(in oklch, var(--warn) 34%, transparent);',
  No: 'color:var(--ink);background:var(--elevated);border-color:var(--line);',
};

/** The mark inside each badge, so the answer does not rest on colour alone. */
const VERDICT_ICON: Record<Verdict, ReactNode> = {
  Yes: <path d="m20 6-11 11-5-5" />,
  Partial: <path d="M5 12h14" />,
  No: <path d="M18 6 6 18M6 6l12 12" />,
};

/**
 * One answer cell: a Yes, Partial or No badge, then the fact behind it.
 *
 * @param props.cell - The answer and its note.
 * @returns The cell's content, without the `<td>` around it.
 */
function CellBody({ cell }: { cell: HomeComparisonCell }): ReactNode {
  return (
    <>
      <span
        style={cssToStyle(
          `display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px 0 7px;border-radius:999px;border:1px solid;font-size:13px;font-weight:650;${VERDICT_STYLE[cell.verdict]}`,
        )}
      >
        <span aria-hidden="true" style={cssToStyle('display:inline-flex;')}>
          <Ic size={13} sw={2.6}>
            {VERDICT_ICON[cell.verdict]}
          </Ic>
        </span>
        {cell.verdict}
      </span>
      {cell.note ? (
        <span style={cssToStyle('display:block;margin-top:7px;font-size:13.5px;line-height:1.45;color:var(--muted);')}>
          {cell.note}
        </span>
      ) : null}
    </>
  );
}

/**
 * The home page comparison of AcruxCore with Langfuse, MLflow, Opik and Phoenix.
 *
 * On a laptop all four tools sit beside AcruxCore. A phone is too narrow for
 * five columns, and a table that scrolls sideways hides the tools it compares
 * with, so below 760px the reader picks one tool and the table shows that
 * column next to AcruxCore's. Every column is in the HTML either way, so the
 * prerendered page gives a crawler the whole table.
 *
 * @returns The rendered section.
 */
export function HomeComparison(): ReactNode {
  const [picked, setPicked] = useState<HomeCompetitorSlug>('langfuse');
  const cell = 'padding:15px 16px;text-align:left;vertical-align:top;border-top:1px solid var(--line-soft);';
  const acruxTint = 'background:color-mix(in oklch, var(--accent) 8%, var(--surface));';

  return (
    <section id="compare" style={cssToStyle('padding:clamp(48px,7vw,88px) 0;border-top:1px solid var(--line-soft);')}>
      <div style={cssToStyle('max-width:760px;margin-bottom:clamp(24px,3.5vw,36px);')}>
        <h2
          style={cssToStyle(
            'font-size:clamp(26px,3.4vw,40px);line-height:1.1;letter-spacing:-.02em;font-weight:700;margin:0 0 14px;text-wrap:balance;',
          )}
        >
          How AcruxCore compares with Langfuse, MLflow, Opik and Phoenix.
        </h2>
        <p style={cssToStyle('font-size:16.5px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;')}>
          These six rows are a summary. The compare page has the full text of each row, links to its sources, and
          covers three more tools.
        </p>
      </div>

      <div
        className="acx-cmp-picker"
        role="group"
        aria-label="Tool to compare with AcruxCore"
        style={cssToStyle('flex-wrap:wrap;gap:8px;margin-bottom:14px;')}
      >
        {HOME_COMPETITORS.map((slug) => (
          <button
            key={slug}
            type="button"
            aria-pressed={picked === slug}
            onClick={() => setPicked(slug)}
            style={cssToStyle(
              `min-height:44px;padding:0 16px;border-radius:8px;font-family:inherit;font-size:14.5px;font-weight:600;cursor:pointer;border:1px solid ${
                picked === slug ? 'var(--accent)' : 'var(--line)'
              };background:${picked === slug ? 'color-mix(in oklch, var(--accent) 12%, var(--surface))' : 'var(--surface)'};color:var(--ink);`,
            )}
          >
            {COMPARISONS[slug].name}
          </button>
        ))}
      </div>

      <div
        className="acx-cmp-wrap"
        style={cssToStyle('overflow-x:auto;border:1px solid var(--line);border-radius:12px;background:var(--surface);')}
      >
        <table
          className="acx-cmp-table"
          style={cssToStyle('width:100%;min-width:900px;border-collapse:collapse;font-size:14.5px;line-height:1.45;')}
        >
          <thead>
            <tr style={cssToStyle('background:var(--elevated);')}>
              <th scope="col" style={cssToStyle('padding:14px 16px;text-align:left;width:22%;font-size:13.5px;font-weight:600;color:var(--muted);')}>
                What you get
              </th>
              <th scope="col" style={cssToStyle(`padding:14px 16px;text-align:left;width:18%;font-size:15px;font-weight:700;${acruxTint}`)}>
                AcruxCore
              </th>
              {HOME_COMPETITORS.map((slug) => (
                <th
                  key={slug}
                  scope="col"
                  className="acx-cmp-col"
                  data-picked={picked === slug}
                  style={cssToStyle('padding:14px 16px;text-align:left;width:15%;font-size:15px;font-weight:700;')}
                >
                  {COMPARISONS[slug].name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {HOME_COMPARISON_ROWS.map((row) => (
              <tr key={row.key}>
                <th scope="row" style={cssToStyle(cell + 'font-weight:650;')}>
                  {row.label}
                </th>
                <td style={cssToStyle(cell + acruxTint)}>
                  <CellBody cell={row.acruxCore} />
                </td>
                {HOME_COMPETITORS.map((slug) => (
                  <td key={slug} className="acx-cmp-col" data-picked={picked === slug} style={cssToStyle(cell)}>
                    <CellBody cell={row.competitors[slug]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div
        style={cssToStyle(
          'margin-top:20px;display:flex;flex-wrap:wrap;gap:16px 40px;align-items:center;justify-content:space-between;',
        )}
      >
        <p style={cssToStyle('margin:0;font-size:15px;line-height:1.6;color:var(--muted);max-width:70ch;text-wrap:pretty;')}>
          Where the others are ahead: MLflow’s gateway adds content guardrails, Opik’s optimizer has more algorithms,
          Langfuse has an organization layer above projects, and each of these tools has a larger community.
        </p>
        <Link to="/compare" className="acx-hover-border" style={cssToStyle(btnSecondary())}>
          Read all seven comparisons
        </Link>
      </div>
    </section>
  );
}
