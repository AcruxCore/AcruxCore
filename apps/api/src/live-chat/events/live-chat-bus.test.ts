import { randomUUID } from 'crypto';
import IORedis from 'ioredis';
import { getRedisConnection } from '../../evaluations/queue/connection';
import { conversationChannel, publish, subscribe, subscribeReady, teamChannel, closeLiveChatBus } from '../index';
import { isVisitorOnline, markVisitorOnline, visitorKey } from './visitor-presence';
import type { LiveChatEvent } from '../live-chat.types';

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('live chat event bus', () => {
  afterAll(async () => {
    await closeLiveChatBus();
  });

  it('delivers a published event to every subscriber of the channel and stops after unsubscribe', async () => {
    const channel = teamChannel(randomUUID());
    const other = conversationChannel(randomUUID());
    const a: LiveChatEvent[] = [];
    const b: LiveChatEvent[] = [];
    const c: LiveChatEvent[] = [];
    const offA = subscribe(channel, (e) => a.push(e));
    const offB = subscribe(channel, (e) => b.push(e));
    const offC = subscribe(other, (e) => c.push(e));
    await wait(100); // let SUBSCRIBE reach Redis

    await publish(channel, { type: 'presence', availableCount: 2 });
    await until(() => a.length > 0 && b.length > 0);
    expect(a).toEqual([{ type: 'presence', availableCount: 2 }]);
    expect(b).toEqual(a);
    expect(c).toEqual([]);

    offA();
    await publish(channel, { type: 'presence', availableCount: 3 });
    await until(() => b.length > 1);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);

    offB();
    offC();
    await wait(100);
    // Channel fully unsubscribed: nobody receives, and publish still resolves.
    await publish(channel, { type: 'presence', availableCount: 4 });
    await wait(100);
    expect(b).toHaveLength(2);
  });

  it('delivers an event published as soon as subscribeReady resolves, on a fresh subscriber connection', async () => {
    await closeLiveChatBus(); // the next subscription opens a new connection
    const channel = conversationChannel(randomUUID());
    const got: LiveChatEvent[] = [];
    const off = await subscribeReady(channel, (e) => got.push(e));
    await publish(channel, { type: 'mode', mode: 'human' });
    await until(() => got.length > 0);
    expect(got).toEqual([{ type: 'mode', mode: 'human' }]);
    off();
  });

  it('reports a visitor online for 45 s after a mark', async () => {
    const cid = randomUUID();
    expect(await isVisitorOnline(cid)).toBe(false);
    await markVisitorOnline(cid);
    expect(await isVisitorOnline(cid)).toBe(true);
    const ttl = await getRedisConnection().ttl(visitorKey(cid));
    expect(ttl).toBeGreaterThan(40);
    expect(ttl).toBeLessThanOrEqual(45);
    await getRedisConnection().del(visitorKey(cid));
    expect(await isVisitorOnline(cid)).toBe(false);
  });

  it('keeps delivering to other subscribers when one listener throws', async () => {
    const channel = teamChannel(randomUUID());
    const got: LiveChatEvent[] = [];
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const off1 = subscribe(channel, () => {
      throw new Error('boom');
    });
    const off2 = subscribe(channel, (e) => got.push(e));
    await wait(100);
    await publish(channel, { type: 'presence', availableCount: 1 });
    await until(() => got.length > 0);
    expect(got).toHaveLength(1);
    expect(spy).toHaveBeenCalledWith('[live-chat] subscriber threw', expect.any(Error));
    spy.mockRestore();
    off1();
    off2();
  });

  it('resolves publish, markVisitorOnline and isVisitorOnline within about a second when Redis is unreachable', async () => {
    // Same options as the shared connection: no retry cap, default offline queue, so commands hang.
    const dead = new IORedis('redis://127.0.0.1:1', { maxRetriesPerRequest: null });
    dead.on('error', () => undefined);
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const cid = randomUUID();
      const t0 = Date.now();
      await publish(teamChannel(cid), { type: 'presence', availableCount: 1 }, dead);
      await markVisitorOnline(cid, dead);
      const online = await isVisitorOnline(cid, dead);
      expect(online).toBe(true);
      expect(Date.now() - t0).toBeLessThan(3500);
      const t1 = Date.now();
      await publish(teamChannel(cid), { type: 'presence', availableCount: 1 }, dead);
      expect(Date.now() - t1).toBeLessThan(1500);
    } finally {
      spy.mockRestore();
      dead.disconnect();
    }
  });
});
