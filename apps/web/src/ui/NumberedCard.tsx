import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface NumberedCardProps {
  n: number;
  title: string;
  /** A finished part shows a tick instead of its number. */
  done?: boolean;
  /** A part the user cannot reach yet is dimmed. */
  muted?: boolean;
  children?: ReactNode;
  /** For tests: `data-testid` on the card. */
  testId?: string;
}

/**
 * One numbered part of a guided screen (unlock, website setup), in the look of the
 * getting-started steps: a number in a circle, a title, then the part's content.
 */
export function NumberedCard({ n, title, done = false, muted = false, children, testId }: NumberedCardProps) {
  return (
    <li
      className={cn('flex min-w-0 gap-3 rounded-xl border border-line bg-surface px-4 py-3.5', muted && 'opacity-60')}
      data-testid={testId}
    >
      <span
        className={cn(
          'mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-full border text-[12px] font-semibold',
          done ? 'border-accent bg-accent text-accent-ink' : 'border-line text-muted',
        )}
        aria-label={done ? 'Done' : `Step ${n}`}
      >
        {done ? (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12 5 5L20 7" />
          </svg>
        ) : (
          n
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 text-[13px] text-muted">
        <h2 className="text-[14px] font-medium text-ink">{title}</h2>
        {children}
      </div>
    </li>
  );
}
