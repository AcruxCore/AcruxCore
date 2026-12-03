import { SqlError } from './sql-errors';

/** Default for `SQL_MAX_CONCURRENCY`. */
const DEFAULT_MAX_CONCURRENCY = 4;

/**
 * Default for `SQL_MAX_QUEUE`, as a multiple of the slot count. A waiting request holds no
 * table text, so the bound is set by time, not memory: 4 slots answer about 190 queries over a
 * 10 MB table (330 over a small one) inside the 10 s slot wait, so a queue of 200 is about what
 * the pool can serve before a waiter would time out anyway. At 4 per slot, a burst of 100
 * queries had 80 to 90 of them refused while the pool could have answered all of them in 3 s.
 */
const DEFAULT_QUEUE_PER_SLOT = 50;

/** What a caller is told when every slot is taken and it cannot (or can no longer) wait. */
const BUSY_MESSAGE = 'Too many table queries are running right now. Try again in a few seconds.';

/** Queries currently holding a slot, across the process. */
let active = 0;

/** Slots each team holds now; a team with none has no entry. */
const activeByTeam = new Map<string, number>();

/** A caller waiting for a slot, and how to hand it one. */
type Waiter = { teamId: string; grant: () => void };

/** Callers waiting for a slot, oldest first. */
const waiting: Waiter[] = [];

/**
 * Reads `SQL_MAX_CONCURRENCY` now, so a test (or an operator) can change it without a restart.
 *
 * @returns The configured slot count, or 4 when unset or not a positive integer.
 */
export function maxConcurrency(): number {
  const parsed = Number.parseInt(process.env.SQL_MAX_CONCURRENCY ?? '', 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : DEFAULT_MAX_CONCURRENCY;
}

/**
 * Reads `SQL_MAX_QUEUE` now: how many callers may wait for a slot at once. A caller past it is
 * refused at once, so the waiting list (and whatever its callers hold) stays bounded.
 *
 * @returns The configured bound (0 means nobody waits), or 50 x {@link maxConcurrency} when
 *   unset or not a whole number of 0 or more.
 */
export function maxQueue(): number {
  const raw = process.env.SQL_MAX_QUEUE ?? '';
  const parsed = /^\s*\d+\s*$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isInteger(parsed) ? parsed : DEFAULT_QUEUE_PER_SLOT * maxConcurrency();
}

/**
 * Reads `SQL_MAX_PER_TEAM` now: how many slots one team may hold at once, so one team cannot
 * take the whole pool from the others.
 *
 * @returns The configured share, capped at {@link maxConcurrency}; when unset or not a positive
 *   integer, half the slots rounded down, and at least 1 (2 with the default 4 slots).
 */
export function maxPerTeam(): number {
  const slots = maxConcurrency();
  const parsed = Number.parseInt(process.env.SQL_MAX_PER_TEAM ?? '', 10);
  const share = Number.isInteger(parsed) && parsed >= 1 ? parsed : Math.max(1, Math.floor(slots / 2));
  return Math.min(share, slots);
}

/**
 * How many callers of one team may wait at once: half of {@link maxQueue}, rounded up, so one
 * team cannot fill the waiting list either.
 *
 * @returns `ceil(SQL_MAX_QUEUE / 2)`, at least 1, or 0 when `SQL_MAX_QUEUE` is 0.
 */
export function maxQueuePerTeam(): number {
  const queue = maxQueue();
  return queue === 0 ? 0 : Math.max(1, Math.ceil(queue / 2));
}

/** Whether `teamId` may take one more slot under its share. */
function belowShare(teamId: string): boolean {
  return (activeByTeam.get(teamId) ?? 0) < maxPerTeam();
}

/** Counts one more slot as held by `teamId`. */
function hold(teamId: string): void {
  active++;
  activeByTeam.set(teamId, (activeByTeam.get(teamId) ?? 0) + 1);
}

/**
 * Hands free slots to waiters while the current limit allows: each one to the oldest waiter
 * whose team is below its share. A waiter passed over keeps its place in the line.
 */
function wakeWaiters(): void {
  while (active < maxConcurrency()) {
    const at = waiting.findIndex((w) => belowShare(w.teamId));
    if (at === -1) return;
    const [next] = waiting.splice(at, 1);
    hold(next.teamId);
    next.grant();
  }
}

/**
 * Waits for one of the process-wide DuckDB slots (`SQL_MAX_CONCURRENCY`, default 4). Each
 * sandboxed DuckDB may use up to `SQL_MEMORY_LIMIT` of memory and one thread, so the cap
 * bounds what tables queries can take from the API process as a whole. One team holds at most
 * `SQL_MAX_PER_TEAM` slots (see {@link maxPerTeam}): a caller whose team is at its share waits
 * even when a slot is free, and a freed slot goes to the oldest waiter whose team is below its
 * share. At most `SQL_MAX_QUEUE` callers wait, and at most half of those (rounded up) from one
 * team. Callers should load their table text only once this resolves, so a waiting caller
 * holds next to nothing.
 *
 * @param teamId - The caller's team; its share of slots and of the queue applies.
 * @param waitMs - Longest wait for a slot, in ms.
 * @returns A release function; call it exactly once (later calls do nothing).
 * @throws {SqlError} 503 `SQL_BUSY` at once when the caller would have to wait and either
 *   `SQL_MAX_QUEUE` callers or its team's share of them are already waiting; or when no slot
 *   frees up for it within `waitMs`.
 */
export async function acquireSqlSlot(teamId: string, waitMs: number): Promise<() => void> {
  // A limit raised since the last release may have freed room for someone already waiting.
  wakeWaiters();
  if (active < maxConcurrency() && belowShare(teamId)) {
    hold(teamId);
  } else {
    if (waiting.length >= maxQueue()) throw new SqlError('SQL_BUSY', BUSY_MESSAGE);
    if (waiting.filter((w) => w.teamId === teamId).length >= maxQueuePerTeam()) throw new SqlError('SQL_BUSY', BUSY_MESSAGE);
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        teamId,
        grant: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        const at = waiting.indexOf(waiter);
        if (at !== -1) waiting.splice(at, 1);
        reject(new SqlError('SQL_BUSY', BUSY_MESSAGE));
      }, waitMs);
      waiting.push(waiter);
    });
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    active--;
    const held = (activeByTeam.get(teamId) ?? 1) - 1;
    if (held > 0) activeByTeam.set(teamId, held);
    else activeByTeam.delete(teamId);
    wakeWaiters();
  };
}
