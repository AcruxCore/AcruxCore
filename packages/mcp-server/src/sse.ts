/**
 * Reads Server-Sent Events frames off a byte stream and yields each frame's parsed data.
 *
 * Comment lines (the API's `: ping` heartbeat) are skipped, and a frame's `data:` lines
 * are joined and parsed as JSON. A last frame cut off mid-way (a proxy dropped the
 * connection) is dropped rather than thrown as a JSON error: the caller sees the stream
 * end without its final event and can say so.
 *
 * @param body - The response body.
 * @returns Each complete frame's parsed data, in order.
 * @throws {SyntaxError} When a complete frame's data is not JSON.
 */
export async function* readSseEvents<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (frame: string): T | undefined => {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    return data ? (JSON.parse(data) as T) : undefined;
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    // Normalised on the whole buffer: a CRLF can be split between two reads.
    buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) !== -1) {
      const event = parse(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
      if (event !== undefined) yield event;
    }
  }

  let tail: T | undefined;
  try {
    tail = parse(buffer.trim());
  } catch {
    tail = undefined;
  }
  if (tail !== undefined) yield tail;
}
