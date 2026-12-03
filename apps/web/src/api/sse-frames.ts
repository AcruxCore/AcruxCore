/** One Server-Sent Events frame: its event name and its parsed JSON data. */
export interface SseFrame {
  event: string;
  data: unknown;
}

/**
 * An incremental Server-Sent Events parser. Feed it text chunks as they arrive from a
 * stream reader; it returns every frame completed so far and keeps a partial frame for
 * the next chunk. Comment lines (`: ping` heartbeats) and frames without data are
 * dropped. A frame's `data:` lines are joined, then parsed as JSON.
 */
export class SseFrameParser {
  private buffer = '';

  /**
   * @param chunk - The next piece of the response body, decoded to text.
   * @returns The frames this chunk completed, in order.
   * @throws {SyntaxError} A frame whose data is not valid JSON.
   */
  push(chunk: string): SseFrame[] {
    this.buffer += chunk.replace(/\r\n/g, '\n');
    const frames: SseFrame[] = [];
    let end = this.buffer.indexOf('\n\n');
    while (end !== -1) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const frame = parseFrame(raw);
      if (frame) frames.push(frame);
      end = this.buffer.indexOf('\n\n');
    }
    return frames;
  }
}

function parseFrame(raw: string): SseFrame | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of raw.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  if (data.length === 0) return null;
  return { event, data: JSON.parse(data.join('\n')) };
}
