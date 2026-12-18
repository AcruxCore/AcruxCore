import { closeRedisConnection } from '../evaluations/queue/connection';
import { closeEmailQueue } from '../email/email.queue';
import { closeDigestQueue } from '../notifications/digest/digest.queue';
import { closeRateLimitRedis } from '../shared/auth/rate-limit.storage';
import { settleAuditWrites } from '../shared/audit';
import { closeKbIngestQueue } from '../knowledge/ingest/ingest.queue';
import { closeKbCrawlQueue } from '../knowledge/website/crawl.queue';
import { closeLiveChatBus } from '../live-chat/events/live-chat-bus';
import prisma from '../shared/db/client';
import { closeSqlPool } from '../shared/db/sql';

/**
 * Global test teardown, wired in via `setupFilesAfterEnv`.
 *
 * Spec B put `notify()` inside ordinary business operations — removing a member,
 * finalizing a run, recording gateway spend — so a suite that never mentions
 * email now opens a BullMQ queue and its Redis socket anyway. An open socket is a
 * live handle, and Jest reports "did not exit one second after the test run has
 * completed" and then hangs forever, which reads as a broken test run even though
 * every assertion passed.
 *
 * Registering the hook here rather than in a `globalTeardown` module is
 * deliberate: `globalTeardown` runs in its own module registry, so it would see
 * fresh `null` singletons and close nothing. `setupFilesAfterEnv` shares the test
 * file's registry, which is where the live instances actually are.
 *
 * Every closer is a no-op when its singleton was never created, so a pure-logic
 * suite gains no Redis or Postgres dependency from this file. Suites that already
 * close these themselves still work, because the closers are idempotent.
 *
 * This hook runs FIRST, not last. Jest runs same-scope `afterAll` hooks in the order
 * they were registered, and `setupFilesAfterEnv` registers before the test file's own
 * body — so a root-level `afterAll` in a suite runs AFTER everything here is closed.
 * A queue or Prisma getter called from such a hook re-creates the singleton this file
 * just disposed of, leaving a live handle with no closer behind it: the suite passes,
 * then Jest prints "did not exit one second after the test run has completed" and
 * hangs until CI kills it. Drain queues in `beforeEach` (see
 * `evaluations.roles.test.ts`) or inside a nested `describe`, never at a suite's root.
 */
// Services fire `audit()` without awaiting it, so a test can end with an
// `audit_log` insert still running. The next test's `TRUNCATE … CASCADE` then
// deadlocks against it (Postgres 40P01), failing a test that did nothing wrong.
afterEach(async () => {
  await settleAuditWrites();
});

afterAll(async () => {
  await closeEmailQueue();
  await closeDigestQueue();
  await closeKbIngestQueue();
  await closeKbCrawlQueue();
  await closeLiveChatBus();
  await closeRedisConnection();
  await closeRateLimitRedis();
  await prisma.$disconnect();
  await closeSqlPool();
});
