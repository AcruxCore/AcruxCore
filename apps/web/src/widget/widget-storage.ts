/** What the widget remembers per embed in this browser. */
export interface WidgetState {
  visitor: string;
  conversationId: string | null;
}

const memory = new Map<string, WidgetState>();

/** @returns A new visitor token: 32 random bytes as 64 hex characters. */
function newVisitor(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Reads this embed's state, creating a visitor token the first time.
 *
 * Kept in `localStorage`, so a visitor keeps their conversation across pages and reloads.
 * Where storage is blocked (some private modes, sandboxed frames), the state lives in memory
 * for the page's lifetime instead.
 *
 * @param publicId - The embed's public id.
 * @returns The stored state.
 */
export function loadState(publicId: string): WidgetState {
  const key = `acrux-widget:${publicId}`;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as Partial<WidgetState>) : null;
    if (parsed && typeof parsed.visitor === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(parsed.visitor)) {
      return { visitor: parsed.visitor, conversationId: typeof parsed.conversationId === 'string' ? parsed.conversationId : null };
    }
    const fresh = { visitor: newVisitor(), conversationId: null };
    window.localStorage.setItem(key, JSON.stringify(fresh));
    return fresh;
  } catch {
    const existing = memory.get(key);
    if (existing) return existing;
    const fresh = { visitor: newVisitor(), conversationId: null };
    memory.set(key, fresh);
    return fresh;
  }
}

/**
 * @param publicId - The embed's public id.
 * @param state - The state to keep.
 */
export function saveState(publicId: string, state: WidgetState): void {
  const key = `acrux-widget:${publicId}`;
  memory.set(key, state);
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Storage blocked: the in-memory copy above is used for the rest of the page's life.
  }
}
