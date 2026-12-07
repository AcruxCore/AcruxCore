import { cn } from '@/lib/cn';
import { Field, Input } from '@/ui';
import { LIVE_CHAT_WAIT_MAX, LIVE_CHAT_WAIT_MIN, liveChatWaitError } from './wait-limit';

/** Props of {@link LiveChatSection}; the editor form owns the values and saves them with the agent. */
export interface LiveChatSectionProps {
  /** Whether the agent may hand a website chat to the team. */
  enabled: boolean;
  onEnabledChange: (next: boolean) => void;
  /** The wait limit as typed, so a half-typed number is not forced back while editing. */
  waitSeconds: string;
  onWaitSecondsChange: (next: string) => void;
  /** The form's current Collect leads switch: missed visitors can only leave details with it on. */
  leadCapture: boolean;
}

/**
 * The builder's Live chat with your team card: the switch, the wait limit (30-600 seconds, with
 * an inline message for a value the API would refuse) and,
 * while live chat is on and Collect leads is off, a warning that a visitor nobody answers has
 * no way to leave contact details. Saved with the rest of the agent form.
 */
export function LiveChatSection({ enabled, onEnabledChange, waitSeconds, onWaitSecondsChange, leadCapture }: LiveChatSectionProps) {
  return (
    <section className="flex flex-col gap-3" data-testid="live-chat-settings">
      <div className="flex items-start gap-4">
        <div className="min-w-0">
          <h2 id="live-chat-title" className="text-[15px] font-semibold">
            Live chat with your team
          </h2>
          <p className="mt-0.5 text-[12.5px] text-muted">
            When a visitor asks for a person, the agent puts the chat in your team's queue.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-labelledby="live-chat-title"
          onClick={() => onEnabledChange(!enabled)}
          data-testid="live-chat-enabled"
          className={cn('relative ml-auto h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40', enabled ? 'bg-accent' : 'bg-line')}
        >
          <span className={cn('absolute top-0.5 h-5 w-5 rounded-full bg-surface transition-all', enabled ? 'left-[22px]' : 'left-0.5')} />
        </button>
      </div>

      {enabled && (
        <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
          <Field
            label="Wait limit (seconds)"
            htmlFor="live-chat-wait"
            error={liveChatWaitError(waitSeconds) ?? undefined}
            hint={`How long a visitor waits for a teammate before the agent carries on, ${LIVE_CHAT_WAIT_MIN}–${LIVE_CHAT_WAIT_MAX}.`}
            className="max-w-xs"
          >
            <Input
              id="live-chat-wait"
              type="number"
              // No min/max: the browser's own bubble would block the save before the inline
              // message below could say what is wrong.
              value={waitSeconds}
              onChange={(e) => onWaitSecondsChange(e.target.value)}
            />
          </Field>
          {!leadCapture && (
            <p className="rounded-lg border border-warn/45 bg-warn/10 px-3 py-2 text-[12.5px] text-warn" data-testid="live-chat-lead-warning">
              Visitors who miss your team can't leave their contact details.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
