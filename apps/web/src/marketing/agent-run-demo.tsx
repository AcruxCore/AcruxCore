import { type ReactNode, useEffect, useRef, useState } from 'react';

/** What kind of tool a step called, which sets its badge. */
type StepKind = 'SQL' | 'Search' | 'HTTP tool';

/** One tool call of the run: shown running from `runAt`, and done from `doneAt`. */
interface DemoStep {
  kind: StepKind;
  tool: string;
  args: string;
  result: string;
  runAt: number;
  doneAt: number;
}

/** One span of the run's trace, placed by its real start and duration in milliseconds. */
interface DemoSpan {
  name: string;
  model: boolean;
  startMs: number;
  durationMs: number;
  /** The loop step from which the bar shows. */
  from: number;
}

/**
 * Everything below is copied from one real run of the Help desk agent on a local
 * stack (the agent the docs tutorial "Build a help-desk agent" sets up, on gpt-4.1)
 * and from that run's trace. Text was only cut, never reworded: the answer stops
 * after its third sentence, the search result after its first sentence about the
 * EU, the SQL result shows its one row without the column types, and the span
 * names drop their "Help desk · " prefix.
 */
const QUESTION =
  'Order 20303 has not arrived yet. When did it ship, how long does delivery to Sweden take, and what is its total in Swedish krona?';

const ANSWER =
  'Order 20303 shipped on 2026-10-05. Delivery to Sweden usually takes 2 to 4 working days. The total in Swedish krona is 1,775.29 SEK.';

const STEPS: DemoStep[] = [
  {
    kind: 'SQL',
    tool: 'query_help_desk_orders',
    args: 'SELECT shipped_on, total_eur FROM orders WHERE order_id = 20303',
    result: '1 row: shipped_on 2026-10-05, total_eur 158',
    runAt: 3,
    doneAt: 4,
  },
  {
    kind: 'Search',
    tool: 'search_help_desk_policies',
    args: '"shipping time to Sweden"',
    result: 'shipping.md: Delivery takes 2 to 4 working days in the EU',
    runAt: 5,
    doneAt: 6,
  },
  {
    kind: 'HTTP tool',
    tool: 'convert_currency',
    args: '{"to": "SEK", "from": "EUR", "amount": 158}',
    result: 'rates: SEK 1775.29',
    runAt: 7,
    doneAt: 8,
  },
];

/** The run took 6,272 ms from its first span to its last. */
const RUN_MS = 6272;

const SPANS: DemoSpan[] = [
  { name: 'step 1', model: true, startMs: 47, durationMs: 2208, from: 2 },
  { name: 'query Help desk orders', model: false, startMs: 2275, durationMs: 34, from: 3 },
  { name: 'search Help desk policies', model: false, startMs: 2316, durationMs: 1492, from: 5 },
  { name: 'convert_currency', model: false, startMs: 3816, durationMs: 356, from: 7 },
  { name: 'step 2', model: true, startMs: 4193, durationMs: 2056, from: 9 },
];

/** Step 1 shows the question, 2 the model choosing tools, 9 the model writing, 10 the answer. */
const FINAL_STEP = 10;

/** When each step starts, in milliseconds from the start of a loop. Index is the step number. */
const STEP_AT_MS = [0, 500, 1200, 2300, 3100, 3800, 4800, 5500, 6200, 6900, 8200];

/** How long the finished run stays on screen before the loop starts again. */
const HOLD_MS = 6000;

const CSS = `
.acx-ar{position:relative;width:100%;max-width:560px;margin:0 auto;border-radius:16px;background:var(--surface);border:1px solid var(--line);box-shadow:0 30px 60px -30px rgba(0,0,0,.45),0 2px 6px -2px rgba(0,0,0,.08);overflow:hidden;}
.acx-ar-top{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 16px;border-bottom:1px solid var(--line-soft);font-size:14px;font-weight:650;color:var(--ink);}
.acx-ar-model{font-size:12px;font-weight:600;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 9px;}
.acx-ar-body{display:flex;flex-direction:column;gap:8px;padding:12px 14px;background:var(--elevated);}
.acx-ar-q{align-self:flex-end;max-width:88%;padding:9px 12px;border-radius:13px;border-bottom-right-radius:4px;background:var(--accent);color:var(--accent-ink);font-size:13.5px;line-height:1.45;}
.acx-ar-step{display:grid;grid-template-columns:18px minmax(0,1fr);column-gap:10px;padding:8px 11px;border:1px solid var(--line);border-radius:10px;background:var(--surface);transition:opacity .3s,transform .3s;}
.acx-ar-step[data-state="hidden"]{opacity:0;transform:translateY(6px);}
.acx-ar-mark{width:16px;height:16px;margin-top:1px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;}
.acx-ar-step[data-state="running"] .acx-ar-mark{border:2px solid var(--line);border-top-color:var(--accent);animation:acx-ar-spin .8s linear infinite;}
.acx-ar-step[data-state="done"] .acx-ar-mark{background:var(--accent);color:var(--accent-ink);}
.acx-ar-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;font-size:12.5px;}
.acx-ar-kind{font-weight:650;color:var(--ink);}
.acx-ar-tool{font-family:var(--mono, ui-monospace, monospace);font-size:12px;color:var(--muted);}
.acx-ar-args{margin:5px 0 0;font-family:var(--mono, ui-monospace, monospace);font-size:12px;line-height:1.45;color:var(--ink);overflow-wrap:anywhere;}
.acx-ar-result{margin:4px 0 0;font-size:12.5px;line-height:1.45;color:var(--muted);transition:opacity .3s;}
.acx-ar-step[data-state="running"] .acx-ar-result{opacity:0;}
.acx-ar-a{align-self:flex-start;max-width:92%;min-height:20px;padding:9px 12px;border-radius:13px;border-bottom-left-radius:4px;background:var(--surface);border:1px solid var(--line);color:var(--ink);font-size:13.5px;line-height:1.45;transition:opacity .3s;}
.acx-ar-a[data-state="hidden"]{opacity:0;}
.acx-ar-typing{display:inline-flex;gap:4px;align-items:center;height:20px;}
.acx-ar-typing i{width:6px;height:6px;border-radius:50%;background:var(--faint);animation:acx-ar-bounce 1s infinite ease-in-out;}
.acx-ar-typing i:nth-child(2){animation-delay:.15s}.acx-ar-typing i:nth-child(3){animation-delay:.3s}
.acx-ar-trace{padding:11px 14px 13px;border-top:1px solid var(--line-soft);}
.acx-ar-trace-top{display:flex;justify-content:space-between;gap:10px;font-size:12.5px;font-weight:650;color:var(--ink);margin-bottom:8px;}
.acx-ar-trace-top span:last-child{font-weight:500;color:var(--muted);font-variant-numeric:tabular-nums;transition:opacity .3s;}
.acx-ar-span{display:grid;grid-template-columns:minmax(0,172px) minmax(0,1fr);align-items:center;gap:10px;height:17px;}
.acx-ar-span-name{font-family:var(--mono, ui-monospace, monospace);font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.acx-ar-lane{position:relative;height:7px;border-radius:4px;background:var(--line-soft);}
.acx-ar-bar{position:absolute;top:0;height:100%;min-width:3px;border-radius:4px;transform-origin:left;background:color-mix(in oklch, var(--accent) 45%, var(--line));transition:transform .45s cubic-bezier(.2,.8,.2,1);}
.acx-ar-bar[data-model="true"]{background:var(--accent);}
.acx-ar-bar[data-on="false"]{transform:scaleX(0);}
@keyframes acx-ar-spin{to{transform:rotate(360deg)}}
@keyframes acx-ar-bounce{0%,80%,100%{transform:translateY(0);opacity:.5}40%{transform:translateY(-4px);opacity:1}}
@media (max-width:480px){.acx-ar-span{grid-template-columns:minmax(0,108px) minmax(0,1fr)}.acx-ar-body{padding:12px}}
@media (prefers-reduced-motion: reduce){.acx-ar *{animation:none!important;transition:none!important}}
`;

/**
 * Plays the steps of one loop, then holds and starts again. It runs only while the
 * figure is on screen, and not at all when the visitor asks for reduced motion, in
 * which case the finished run stays still.
 *
 * @param root - The figure whose visibility gates the loop.
 * @returns The current step, from 0 (empty chat) to {@link FINAL_STEP}.
 */
function useRunStep(root: React.RefObject<HTMLElement | null>): number {
  // The prerendered HTML carries the finished run, so a reader without
  // JavaScript, and a search engine, sees every step and the answer.
  const [step, setStep] = useState(FINAL_STEP);

  useEffect(() => {
    const node = root.current;
    if (!node) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;

    let timers: number[] = [];
    const clear = (): void => {
      timers.forEach((t) => window.clearTimeout(t));
      timers = [];
    };
    const play = (): void => {
      clear();
      setStep(0);
      STEP_AT_MS.forEach((at, i) => {
        if (i > 0) timers.push(window.setTimeout(() => setStep(i), at));
      });
      timers.push(window.setTimeout(play, STEP_AT_MS[STEP_AT_MS.length - 1] + HOLD_MS));
    };

    if (typeof IntersectionObserver === 'undefined') {
      play();
      return clear;
    }
    let running = false;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !running) {
          running = true;
          play();
        } else if (!entry.isIntersecting && running) {
          running = false;
          clear();
          setStep(FINAL_STEP);
        }
      },
      { threshold: 0.35 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      clear();
    };
  }, [root]);

  return step;
}

/** Hidden before the step runs, running until its result is back, then done. */
function stepState(s: DemoStep, step: number): 'hidden' | 'running' | 'done' {
  if (step < s.runAt) return 'hidden';
  return step < s.doneAt ? 'running' : 'done';
}

/**
 * The hero's moving picture of one agent run: a customer's question, the three
 * tools the model calls for it (a SQL query over an orders spreadsheet, a search of
 * the policy documents and an HTTP tool that converts currency), the answer, and the
 * run's trace filling in one bar per span as the steps happen.
 *
 * Every row space is reserved from the start, so nothing on the page moves while it
 * plays. It is drawn in HTML rather than played from a video file, so it stays sharp,
 * follows the light and dark theme and costs no download. Screen readers get one
 * sentence describing the run instead of the moving rows.
 *
 * @returns The animated figure.
 */
export function AgentRunDemo(): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const step = useRunStep(root);
  const thinking = step === 2 || step === 9;

  return (
    <div
      ref={root}
      className="acx-ar"
      role="img"
      aria-label="An agent answers a question about order 20303. It runs a SQL query over the orders spreadsheet, a search of the policy documents and a convert_currency call, then answers with the ship date, the delivery time and the total in Swedish krona. Below, the run's trace shows a bar for each model call and tool call."
    >
      <style>{CSS}</style>
      <div aria-hidden="true">
        <div className="acx-ar-top">
          <span>Help desk</span>
          <span className="acx-ar-model">gpt-4.1</span>
        </div>
        <div className="acx-ar-body">
          <div className="acx-ar-q" style={{ opacity: step >= 1 ? 1 : 0, transition: 'opacity .3s' }}>
            {QUESTION}
          </div>
          {STEPS.map((s) => {
            const state = stepState(s, step);
            return (
              <div key={s.tool} className="acx-ar-step" data-state={state}>
                <span className="acx-ar-mark">
                  {state === 'done' ? (
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <path d="M2 5.2 4.2 7.3 8 2.8" />
                    </svg>
                  ) : null}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div className="acx-ar-head">
                    <span className="acx-ar-kind">{s.kind}</span>
                    <span className="acx-ar-tool">{s.tool}</span>
                  </div>
                  <p className="acx-ar-args">{s.args}</p>
                  <p className="acx-ar-result">{s.result}</p>
                </div>
              </div>
            );
          })}
          <div className="acx-ar-a" data-state={step >= 2 ? 'shown' : 'hidden'}>
            {step >= FINAL_STEP ? (
              ANSWER
            ) : thinking ? (
              <span className="acx-ar-typing">
                <i />
                <i />
                <i />
              </span>
            ) : null}
          </div>
        </div>
        <div className="acx-ar-trace">
          <div className="acx-ar-trace-top">
            <span>Trace</span>
            <span style={{ opacity: step >= FINAL_STEP ? 1 : 0 }}>6.3 s, $0.0072</span>
          </div>
          {SPANS.map((span) => (
            <div key={span.name} className="acx-ar-span">
              <span className="acx-ar-span-name">{span.name}</span>
              <span className="acx-ar-lane">
                <span
                  className="acx-ar-bar"
                  data-model={span.model ? 'true' : 'false'}
                  data-on={step >= span.from ? 'true' : 'false'}
                  style={{
                    left: `${(span.startMs / RUN_MS) * 100}%`,
                    width: `${(span.durationMs / RUN_MS) * 100}%`,
                  }}
                />
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
