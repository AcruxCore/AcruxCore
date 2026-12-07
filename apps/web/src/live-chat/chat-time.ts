/**
 * How long a visitor has waited, as minutes and seconds ("0:42", "12:05").
 *
 * @param fromIso - When the chat started waiting.
 * @param now - Clock reading, in ms; a time before `fromIso` reads as 0:00.
 * @returns The elapsed time; hours roll into minutes.
 */
export function waitedFor(fromIso: string, now: number): string {
  const total = Math.max(0, Math.floor((now - new Date(fromIso).getTime()) / 1000));
  const s = total % 60;
  return `${Math.floor(total / 60)}:${String(s).padStart(2, '0')}`;
}

/**
 * The visitor's status line in a chat thread.
 *
 * @param online - Whether the visitor has the chat window open.
 * @param leftAt - When the visitor's window closed, if this tab saw it happen; null otherwise.
 * @param now - Clock reading, in ms.
 * @returns "Visitor online", "Visitor left N min ago", or "Visitor left" when the time is unknown.
 */
export function visitorStatus(online: boolean, leftAt: string | null, now: number): string {
  if (online) return 'Visitor online';
  if (!leftAt) return 'Visitor left';
  const min = Math.max(0, Math.floor((now - new Date(leftAt).getTime()) / 60_000));
  return min === 0 ? 'Visitor left just now' : `Visitor left ${min} min ago`;
}
