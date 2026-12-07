import type { LiveMessage } from '@/api/agents';

/** One entry of a conversation as the dashboard shows it: an agent run or a live chat row. */
export type ThreadItem<R> = { kind: 'run'; at: number; run: R } | { kind: 'live'; at: number; message: LiveMessage };

/**
 * Interleaves a conversation's agent runs with its live chat rows (visitor and teammate
 * messages, events) by time. Runs are placed by when they started, rows by when they were
 * stored; on a tie the run comes first, since a handover row is written by the run that asked
 * for it.
 *
 * @param runs - The conversation's runs, oldest first.
 * @param live - Its live chat rows, oldest first.
 * @returns Both, merged oldest first; the input order is kept within each kind.
 */
export function mergeThread<R extends { startedAt: string }>(runs: R[], live: LiveMessage[]): ThreadItem<R>[] {
  const items: ThreadItem<R>[] = [
    ...runs.map((run) => ({ kind: 'run' as const, at: new Date(run.startedAt).getTime(), run })),
    ...live.map((message) => ({ kind: 'live' as const, at: new Date(message.createdAt).getTime(), message })),
  ];
  // Array.prototype.sort is stable, so equal times keep runs before rows and each kind's order.
  return items.sort((a, b) => a.at - b.at);
}
