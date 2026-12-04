import prisma from '../shared/db/client';
import { Sentry } from '../shared/monitoring/instrument';
import { createApp } from '../../app';
import { authedAgent } from '../test-utils';
import { getEmailQueue } from '../email/email.queue';
import { alertPlatformKeyOutOfCredit } from './platform-key-alert';

const app = createApp();

/** The messages Sentry would have sent. `beforeSend` drops each one, so nothing leaves the process. */
const captured: string[] = [];

beforeAll(() => {
  Sentry.init({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    defaultIntegrations: false,
    beforeSend(event) {
      captured.push(event.message ?? '');
      return null;
    },
  });
});
afterAll(async () => {
  await Sentry.close(1000);
  await getEmailQueue().obliterate({ force: true });
  await prisma.$disconnect();
});

describe('platform key out of credit: Sentry', () => {
  it('captures at most one message per UTC hour in this process', async () => {
    const { teamId } = await authedAgent(app);

    for (const at of ['2030-01-01T10:05:00Z', '2030-01-01T10:50:00Z', '2030-01-01T11:01:00Z']) {
      await alertPlatformKeyOutOfCredit(teamId, new Date(at));
    }
    await Sentry.flush(1000);

    // Two hours, so two messages: every 402 in the same hour after the first adds none.
    expect(captured).toHaveLength(2);
    expect(captured[0]).toContain('Platform OpenRouter key is out of credit');
  });
});
