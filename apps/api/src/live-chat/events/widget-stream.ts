/** Open widget event streams allowed per visitor token per conversation. */
export const WIDGET_STREAMS_PER_VISITOR = 3;

/** Open widget event streams allowed per client IP per embed. */
export const WIDGET_STREAMS_PER_IP = 30;

/** Open streams per `<visitor hash>:<conversation id>`. */
const byVisitor = new Map<string, number>();
/** Open streams per `<embed id>:<ip key>`. */
const byIp = new Map<string, number>();

function inc(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function dec(map: Map<string, number>, key: string): void {
  const n = (map.get(key) ?? 0) - 1;
  if (n > 0) map.set(key, n);
  else map.delete(key);
}

/**
 * Claims a slot for one widget events stream, so one abuser cannot hold an unbounded number of
 * connections. Both caps must have room; a refused claim takes nothing.
 *
 * Process-local, like the visitor message limiter: several API instances each count their own
 * streams, so the real ceiling is the cap times the instance count.
 *
 * @param visitorKey - `<visitor hash>:<conversation id>`; at most {@link WIDGET_STREAMS_PER_VISITOR}.
 * @param ipKey - `<embed id>:<ip key>`; at most {@link WIDGET_STREAMS_PER_IP}.
 * @returns An idempotent release function to call when the stream closes, or null when either
 *   cap is full.
 */
export function acquireWidgetStream(visitorKey: string, ipKey: string): (() => void) | null {
  if ((byVisitor.get(visitorKey) ?? 0) >= WIDGET_STREAMS_PER_VISITOR) return null;
  if ((byIp.get(ipKey) ?? 0) >= WIDGET_STREAMS_PER_IP) return null;
  inc(byVisitor, visitorKey);
  inc(byIp, ipKey);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    dec(byVisitor, visitorKey);
    dec(byIp, ipKey);
  };
}

/**
 * @param visitorKey - `<visitor hash>:<conversation id>`.
 * @returns How many of this visitor's streams on the conversation this process holds open.
 */
export function openWidgetStreams(visitorKey: string): number {
  return byVisitor.get(visitorKey) ?? 0;
}

/** Test hook: forgets every open stream. */
export function __resetWidgetStreams(): void {
  byVisitor.clear();
  byIp.clear();
}
