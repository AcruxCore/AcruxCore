import { UnlockButton } from './UnlockButton';

/**
 * A free-plan lock or limit, said in full: what is limited and why (the `reason`), with the one
 * way forward next to it. Never a lock icon alone.
 *
 * @param reason - What is locked or used up, in plain words, e.g. the API's own limit message.
 */
export function LockNotice({ reason }: { reason: string }) {
  return (
    <div
      role="note"
      className="flex w-full flex-wrap items-center gap-3 rounded-lg border border-warn/45 bg-warn/10 px-3 py-2.5"
      data-testid="lock-notice"
    >
      <svg className="flex-none text-warn" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      <p className="min-w-0 flex-1 text-[12.5px] text-ink">{reason}</p>
      <UnlockButton />
    </div>
  );
}
