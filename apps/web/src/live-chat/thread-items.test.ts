import { describe, expect, it } from 'vitest';
import type { LiveMessage } from '@/api/agents';
import { mergeThread } from './thread-items';

const row = (id: string, createdAt: string): LiveMessage => ({ id, kind: 'visitor', event: null, content: id, name: null, createdAt });

describe('mergeThread', () => {
  it('interleaves runs and live rows by time, a run first on a tie', () => {
    const runs = [
      { id: 'r1', startedAt: '2026-12-07T10:00:00Z' },
      { id: 'r2', startedAt: '2026-12-07T10:05:00Z' },
    ];
    const live = [row('joined', '2026-12-07T10:00:00Z'), row('hello', '2026-12-07T10:02:00Z'), row('later', '2026-12-07T10:06:00Z')];
    const order = mergeThread(runs, live).map((i) => (i.kind === 'run' ? i.run.id : i.message.id));
    expect(order).toEqual(['r1', 'joined', 'hello', 'r2', 'later']);
  });
});
