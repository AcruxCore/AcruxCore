import { describe, expect, it } from 'vitest';
import { SseFrameParser } from './sse-frames';

describe('SseFrameParser', () => {
  it('parses whole frames and skips heartbeat comments', () => {
    const p = new SseFrameParser();
    const frames = p.push('event: run.started\ndata: {"runId":"r1"}\n\n: ping\n\nevent: step.llm\ndata: {"step":1}\n\n');
    expect(frames).toEqual([
      { event: 'run.started', data: { runId: 'r1' } },
      { event: 'step.llm', data: { step: 1 } },
    ]);
  });

  it('keeps a frame split across chunks until it is complete', () => {
    const p = new SseFrameParser();
    expect(p.push('event: run.comp')).toEqual([]);
    expect(p.push('leted\ndata: {"run":{"id"')).toEqual([]);
    expect(p.push(':"x"}}\n')).toEqual([]);
    expect(p.push('\n')).toEqual([{ event: 'run.completed', data: { run: { id: 'x' } } }]);
  });

  it('handles CRLF line endings and multi-line data', () => {
    const p = new SseFrameParser();
    expect(p.push('event: a\r\ndata: [1,\r\ndata: 2]\r\n\r\n')).toEqual([{ event: 'a', data: [1, 2] }]);
  });
});
