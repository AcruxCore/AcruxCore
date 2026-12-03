import { describe, expect, it } from 'vitest';
import { parseSse } from './widget-api';

describe('parseSse', () => {
  it('parses whole events and skips heartbeat comments', () => {
    const { events, carry } = parseSse('event: reply.started\ndata: {"conversationId":"c1"}\n\n: ping\n\n', '');
    expect(events).toEqual([{ event: 'reply.started', data: { conversationId: 'c1' } }]);
    expect(carry).toBe('');
  });

  it('keeps a partial event until the rest arrives', () => {
    const first = parseSse('event: reply.completed\ndata: {"answer":"Hel', '');
    expect(first.events).toEqual([]);
    const second = parseSse('lo","conversationId":"c1"}\n\n', first.carry);
    expect(second.events).toEqual([{ event: 'reply.completed', data: { answer: 'Hello', conversationId: 'c1' } }]);
  });

  it('accepts CRLF line endings', () => {
    const { events } = parseSse('event: reply.working\r\ndata: {"step":1}\r\n\r\n', '');
    expect(events).toEqual([{ event: 'reply.working', data: { step: 1 } }]);
  });
});
