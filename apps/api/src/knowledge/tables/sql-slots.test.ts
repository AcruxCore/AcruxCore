import { SqlError } from './sql-errors';
import { acquireSqlSlot, maxPerTeam, maxQueuePerTeam } from './sql-slots';

/** One `acquireSqlSlot` call whose outcome the test can read without awaiting it. */
type Pending = { label: string; state: 'waiting' | 'granted' | 'refused'; release: () => void; error?: unknown };

/** Order in which waiting callers were granted a slot. */
let grants: string[] = [];

function take(teamId: string, label: string, waitMs = 5_000): Pending {
  const p: Pending = { label, state: 'waiting', release: () => undefined };
  acquireSqlSlot(teamId, waitMs).then(
    (release) => {
      p.state = 'granted';
      p.release = release;
      grants.push(label);
    },
    (err: unknown) => {
      p.state = 'refused';
      p.error = err;
    },
  );
  return p;
}

/** Lets every already-settled promise run its callbacks. */
const settle = () => new Promise((r) => setImmediate(r));

const held: Pending[] = [];
function track(...ps: Pending[]): Pending[] {
  held.push(...ps);
  return ps;
}

beforeEach(() => {
  grants = [];
});
afterEach(async () => {
  // Free every slot this test took, so the next one starts with an empty pool.
  for (let i = 0; i < 10 && held.some((p) => p.state !== 'refused'); i++) {
    const granted = held.filter((p) => p.state === 'granted');
    for (const p of granted) {
      p.release();
      held.splice(held.indexOf(p), 1);
    }
    await settle();
  }
  held.length = 0;
  delete process.env.SQL_MAX_CONCURRENCY;
  delete process.env.SQL_MAX_QUEUE;
  delete process.env.SQL_MAX_PER_TEAM;
});

describe('SQL slots: per-team fairness', () => {
  it('a team that wants every slot leaves room for another team, which gets one at once', async () => {
    // The scenario of issue #886: four slots, team A asks for all four.
    const [a1, a2, a3, a4] = track(take('A', 'a1'), take('A', 'a2'), take('A', 'a3'), take('A', 'a4'));
    await settle();
    expect([a1.state, a2.state]).toEqual(['granted', 'granted']);
    expect([a3.state, a4.state]).toEqual(['waiting', 'waiting']);

    const [b1] = track(take('B', 'b1', 100));
    await settle();
    expect(b1.state).toBe('granted');
  });

  it('a freed slot skips the oldest waiter when its team is at its share, and that waiter keeps its place', async () => {
    process.env.SQL_MAX_CONCURRENCY = '2'; // share: 1 slot per team
    const [a1] = track(take('A', 'a1'));
    const [a2] = track(take('A', 'a2')); // waits although a slot is free: A is at its share
    await settle();
    expect(a1.state).toBe('granted');
    expect(a2.state).toBe('waiting');

    const [b1] = track(take('B', 'b1'));
    const [b2, c1] = track(take('B', 'b2'), take('C', 'c1'));
    await settle();
    expect(b1.state).toBe('granted');
    expect([a2.state, b2.state, c1.state]).toEqual(['waiting', 'waiting', 'waiting']);
    grants = [];

    // B's slot frees: a2 is oldest but A is still at its share, so b2 (B is now below it) goes next.
    b1.release();
    await settle();
    expect(grants).toEqual(['b2']);

    // A's slot frees: a2, skipped before, is still ahead of c1.
    a1.release();
    await settle();
    expect(grants).toEqual(['b2', 'a2']);
    expect(c1.state).toBe('waiting');
  });

  it('a team past its waiting share is refused at once while another team can still queue', async () => {
    process.env.SQL_MAX_CONCURRENCY = '1';
    process.env.SQL_MAX_QUEUE = '4'; // each team may have 2 waiting
    track(take('A', 'a1'));
    const [a2, a3] = track(take('A', 'a2'), take('A', 'a3'));
    await settle();
    expect([a2.state, a3.state]).toEqual(['waiting', 'waiting']);

    const [a4] = track(take('A', 'a4'));
    await settle();
    expect(a4.state).toBe('refused');
    expect(a4.error).toBeInstanceOf(SqlError);
    expect((a4.error as SqlError).code).toBe('SQL_BUSY');

    const [b1] = track(take('B', 'b1'));
    await settle();
    expect(b1.state).toBe('waiting');
  });

  it('keeps the global queue bound across teams', async () => {
    process.env.SQL_MAX_CONCURRENCY = '1';
    process.env.SQL_MAX_QUEUE = '2'; // each team may have 1 waiting
    track(take('A', 'a1'));
    const [b1, c1] = track(take('B', 'b1'), take('C', 'c1'));
    const [d1] = track(take('D', 'd1'));
    await settle();
    expect([b1.state, c1.state]).toEqual(['waiting', 'waiting']);
    expect(d1.state).toBe('refused');
  });
});

describe('SQL slot limits', () => {
  it.each([
    [undefined, undefined, 2],
    ['1', undefined, 1],
    ['3', undefined, 1],
    ['8', undefined, 4],
    ['4', '3', 3],
    ['4', '9', 4],
    ['4', '0', 2],
    ['4', 'abc', 2],
  ])('SQL_MAX_CONCURRENCY=%s SQL_MAX_PER_TEAM=%s → %d slots per team', (concurrency, perTeam, expected) => {
    if (concurrency !== undefined) process.env.SQL_MAX_CONCURRENCY = concurrency;
    if (perTeam !== undefined) process.env.SQL_MAX_PER_TEAM = perTeam;
    expect(maxPerTeam()).toBe(expected);
  });

  it.each([
    [undefined, 100],
    ['4', 2],
    ['3', 2],
    ['1', 1],
    ['0', 0],
  ])('SQL_MAX_QUEUE=%s → %d waiting per team', (queue, expected) => {
    if (queue !== undefined) process.env.SQL_MAX_QUEUE = queue;
    expect(maxQueuePerTeam()).toBe(expected);
  });
});
