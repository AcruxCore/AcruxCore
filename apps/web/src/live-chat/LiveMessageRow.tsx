import type { LiveMessage } from '@/api/agents';
import { cn } from '@/lib/cn';

/**
 * One live chat row in a conversation thread. A visitor message sits on the visitor's side like
 * the user's message of an agent turn; a teammate's message sits on the agent's side, outlined
 * in the accent and named, so it never reads as the agent; an event (joined, left, timed out)
 * is a centred line.
 *
 * @param message - The stored row.
 */
export function LiveMessageRow({ message }: { message: LiveMessage }) {
  const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (message.kind === 'event') {
    return (
      <p className="text-center text-[12px] text-faint" data-testid="live-event">
        {message.content} · {time}
      </p>
    );
  }
  const visitor = message.kind === 'visitor';
  return (
    <div className={cn('flex max-w-[80%] flex-col gap-1', visitor ? 'self-end items-end' : 'self-start')} data-testid={`live-${message.kind}`}>
      <span className="text-[11.5px] text-faint">
        {visitor ? 'Visitor' : `${message.name ?? 'Teammate'} · team`} · {time}
      </span>
      <div
        className={cn(
          'whitespace-pre-wrap rounded-lg px-3 py-2 text-[13.5px] text-ink',
          visitor ? 'bg-elevated' : 'border border-accent/45 bg-accent/10',
        )}
      >
        {message.content}
      </div>
    </div>
  );
}
