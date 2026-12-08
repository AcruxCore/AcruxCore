import { type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * Who a chat line belongs to, which decides its side and colour in the widget.
 * `system` is the centred note the real widget shows when a teammate joins.
 */
type Speaker = 'visitor' | 'assistant' | 'member' | 'system';

/** One line of the scripted chat, shown from `step` onwards. */
interface DemoLine {
  step: number;
  speaker: Speaker;
  text: string;
}

/**
 * The scripted conversation. The wording of the assistant's handover reply and of
 * the "joined the chat" note is the real widget's, so the animation shows what a
 * visitor really sees.
 */
const LINES: DemoLine[] = [
  { step: 1, speaker: 'visitor', text: 'Do you ship to Canada?' },
  { step: 3, speaker: 'assistant', text: 'Yes. Orders to Canada arrive in 5 to 8 business days, and shipping is free over $150.' },
  { step: 4, speaker: 'visitor', text: 'The zipper on my pack broke. Can I talk to someone?' },
  { step: 6, speaker: 'assistant', text: 'A person from the team will join shortly. Please wait here.' },
  { step: 9, speaker: 'system', text: 'Alex joined the chat' },
  { step: 11, speaker: 'member', text: 'Hi, I’m Alex. Sorry about the zipper, the pack is under warranty. What’s your order number?' },
];

/** The step that shows the full conversation: the still frame for reduced motion and the prerender. */
const FINAL_STEP = 11;

/**
 * When each step starts, in milliseconds from the start of a loop. Index is the
 * step number. Steps 2, 5 and 10 are the typing dots before a reply; 7 brings in
 * the dashboard card and 8 presses its Take button.
 */
const STEP_AT_MS = [0, 700, 1500, 2900, 5000, 5800, 6900, 7900, 9600, 10300, 11000, 12400];

/** How long the finished conversation stays on screen before the loop starts again. */
const HOLD_MS = 5200;

/** Steps during which the widget shows typing dots, and on whose side. */
const TYPING: Record<number, 'assistant' | 'member'> = { 2: 'assistant', 5: 'assistant', 10: 'member' };

const CSS = `
.acx-hd{position:relative;width:100%;max-width:560px;margin:0 auto;}
.acx-hd-label{display:block;font-size:12.5px;font-weight:600;color:var(--faint);margin:0 0 8px 4px;}
.acx-hd-widget{position:relative;margin-left:auto;width:min(360px,100%);border-radius:16px;overflow:hidden;background:var(--surface);border:1px solid var(--line);box-shadow:0 30px 60px -30px rgba(0,0,0,.45),0 2px 6px -2px rgba(0,0,0,.08);}
.acx-hd-top{display:flex;align-items:center;gap:10px;padding:13px 16px;background:var(--accent);color:var(--accent-ink);font-size:14.5px;font-weight:650;}
.acx-hd-dot{width:8px;height:8px;border-radius:50%;background:currentColor;opacity:.7;}
.acx-hd-body{height:318px;display:flex;flex-direction:column;justify-content:flex-end;gap:9px;padding:14px;overflow:hidden;background:var(--elevated);}
.acx-hd-msg{max-width:84%;padding:9px 12px;border-radius:13px;font-size:13.5px;line-height:1.45;animation:acx-hd-in .38s cubic-bezier(.2,.8,.2,1) both;}
.acx-hd-msg.visitor{align-self:flex-end;background:var(--accent);color:var(--accent-ink);border-bottom-right-radius:4px;}
.acx-hd-msg.assistant,.acx-hd-msg.member{align-self:flex-start;background:var(--surface);color:var(--ink);border:1px solid var(--line);border-bottom-left-radius:4px;}
.acx-hd-msg.member{display:grid;grid-template-columns:24px minmax(0,1fr);column-gap:9px;}
.acx-hd-avatar{width:24px;height:24px;border-radius:50%;background:var(--accent);color:var(--accent-ink);font-size:12px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;}
.acx-hd-name{display:block;font-size:12px;font-weight:650;color:var(--muted);margin-bottom:2px;}
.acx-hd-msg.system{align-self:center;max-width:none;padding:2px 0;font-size:12.5px;color:var(--muted);background:none;}
.acx-hd-typing{display:inline-flex;gap:4px;align-items:center;height:34px;padding:0 13px;}
.acx-hd-typing i{width:6px;height:6px;border-radius:50%;background:var(--faint);animation:acx-hd-bounce 1s infinite ease-in-out;}
.acx-hd-typing i:nth-child(2){animation-delay:.15s}.acx-hd-typing i:nth-child(3){animation-delay:.3s}
.acx-hd-input{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--line-soft);background:var(--surface);}
.acx-hd-field{flex:1;height:34px;border:1px solid var(--line);border-radius:9px;padding:0 11px;display:flex;align-items:center;font-size:13px;color:var(--faint);}
.acx-hd-send{height:34px;padding:0 13px;border-radius:9px;background:var(--accent);color:var(--accent-ink);font-size:13px;font-weight:650;display:inline-flex;align-items:center;}
.acx-hd-desk{position:relative;z-index:2;width:min(270px,62%);margin-top:-22px;}
.acx-hd-panel{border-radius:13px;background:var(--surface);border:1px solid var(--line);box-shadow:0 24px 48px -24px rgba(0,0,0,.5);overflow:hidden;}
.acx-hd-panel-top{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;border-bottom:1px solid var(--line-soft);font-size:12.5px;font-weight:650;color:var(--ink);}
.acx-hd-avail{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border:1px solid var(--line);border-radius:999px;font-size:11.5px;font-weight:600;color:var(--muted);}
.acx-hd-panel-body{min-height:104px;padding:12px;display:flex;flex-direction:column;justify-content:center;}
.acx-hd-idle{font-size:12.5px;color:var(--faint);text-align:center;animation:acx-hd-in .38s both;}
.acx-hd-card{border-radius:10px;border:1px solid color-mix(in oklch, var(--accent) 55%, var(--line));padding:10px 11px;animation:acx-hd-in .38s cubic-bezier(.2,.8,.2,1) both;}
.acx-hd-card-top{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:650;color:var(--ink);}
.acx-hd-card-top span:last-child{margin-left:auto;font-size:11.5px;font-weight:500;color:var(--faint);font-variant-numeric:tabular-nums;}
.acx-hd-live{width:7px;height:7px;border-radius:50%;background:var(--accent);}
.acx-hd-card p{margin:7px 0 0;font-size:12.5px;line-height:1.45;color:var(--muted);}
.acx-hd-actions{display:flex;justify-content:flex-end;align-items:center;gap:12px;margin-top:10px;font-size:12.5px;color:var(--muted);}
.acx-hd-take{height:28px;padding:0 13px;border-radius:7px;background:var(--accent);color:var(--accent-ink);font-weight:650;display:inline-flex;align-items:center;transition:transform .15s,filter .15s;}
.acx-hd-take[data-pressed="true"]{transform:scale(.93);filter:brightness(.88);}
@keyframes acx-hd-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes acx-hd-bounce{0%,80%,100%{transform:translateY(0);opacity:.5}40%{transform:translateY(-4px);opacity:1}}
@media (max-width:600px){.acx-hd-widget{width:100%}.acx-hd-desk{width:100%;margin-top:14px}}
`;

/**
 * Plays the steps of one loop, then holds and starts again. It runs only while the
 * figure is on screen, and not at all when the visitor asks for reduced motion, in
 * which case the finished conversation stays still.
 *
 * @param root - The figure whose visibility gates the loop.
 * @returns The current step, from 0 (only the greeting) to {@link FINAL_STEP}.
 */
function useDemoStep(root: React.RefObject<HTMLElement | null>): number {
  // The prerendered HTML carries the full conversation, so a reader without
  // JavaScript, and a search engine, sees every line.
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

/**
 * The hero's moving picture of one handover: a visitor asks the assistant a
 * question on a store's website, then asks for a person; the request reaches the
 * team's dashboard as a card, a teammate presses Take, and their reply arrives in the
 * same chat window.
 *
 * It is drawn in HTML rather than played from a video file, so it stays sharp,
 * follows the light and dark theme and costs no download. Screen readers get one
 * sentence describing the exchange instead of the moving lines.
 *
 * @returns The animated figure.
 */
export function HandoverDemo(): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const step = useDemoStep(root);
  const typing = TYPING[step];

  return (
    <div
      ref={root}
      className="acx-hd"
      role="img"
      aria-label="A visitor on a store's website asks the assistant about shipping and gets an answer, then asks for a person. The request appears in the team's dashboard, a teammate named Alex takes it, and their reply arrives in the same chat window."
    >
      <style>{CSS}</style>
      <div aria-hidden="true">
        <span className="acx-hd-label" style={{ textAlign: 'right', marginRight: 4 }}>
          On your website
        </span>
        <div className="acx-hd-widget">
          <div className="acx-hd-top">
            <span className="acx-hd-dot" />
            Trailhead Gear
          </div>
          <div className="acx-hd-body">
            <div className="acx-hd-msg assistant">Hi! Ask me anything about Trailhead Gear.</div>
            {LINES.filter((line) => line.step <= step).map((line) =>
              line.speaker === 'member' ? (
                <div key={line.text} className="acx-hd-msg member">
                  <span className="acx-hd-avatar">A</span>
                  <span>
                    <span className="acx-hd-name">Alex</span>
                    {line.text}
                  </span>
                </div>
              ) : (
                <div key={line.text} className={`acx-hd-msg ${line.speaker}`}>
                  {line.text}
                </div>
              ),
            )}
            {typing ? (
              <div className="acx-hd-msg assistant acx-hd-typing">
                <i />
                <i />
                <i />
              </div>
            ) : null}
          </div>
          <div className="acx-hd-input">
            <span className="acx-hd-field">Type your question</span>
            <span className="acx-hd-send">Send</span>
          </div>
        </div>
        <div className="acx-hd-desk">
          <span className="acx-hd-label">In your dashboard</span>
          <div className="acx-hd-panel">
            <div className="acx-hd-panel-top">
              <span>Live chat</span>
              <span className="acx-hd-avail">
                <span className="acx-hd-live" />
                Available
              </span>
            </div>
            <div className="acx-hd-panel-body">
              {step < 7 ? (
                <span key="idle" className="acx-hd-idle">
                  Nobody is waiting.
                </span>
              ) : step < 9 ? (
                <div className="acx-hd-card">
                  <div className="acx-hd-card-top">
                    <span className="acx-hd-live" />
                    <span>Trailhead support</span>
                    <span>Waiting 0:0{step - 5}</span>
                  </div>
                  <p>Visitor needs help with a broken zipper on their pack.</p>
                  <div className="acx-hd-actions">
                    <span>Dismiss</span>
                    <span className="acx-hd-take" data-pressed={step === 8 ? 'true' : 'false'}>
                      Take
                    </span>
                  </div>
                </div>
              ) : (
                <span key="mine" className="acx-hd-idle">
                  Alex is chatting with the visitor.
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
