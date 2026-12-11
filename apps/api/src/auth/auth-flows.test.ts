import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { Application } from 'express';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { resetAuthTables } from '../test-utils';
import { resetAuth, resetAuthConfig } from '../shared/auth';
import { resetEmailConfig, resetTransport, getMemoryTransport } from '../email';
import { getEmailQueue } from '../email/email.queue';
import { mintResetLink } from './reset-link';

const PASSWORD = 'flow-password-not-a-real-one';
const NEW_PASSWORD = 'flow-new-password-not-real';

/**
 * Rebuilds the app with the current environment.
 *
 * Both the auth and email configs memoize on first read, and `createApp` captures
 * the Better Auth instance when it mounts the handler — so a test that changes an
 * env var must drop all three caches or it silently asserts against the previous
 * configuration.
 */
function rebuildApp(): Application {
  resetAuthConfig();
  resetEmailConfig();
  resetTransport();
  resetAuth();
  return createApp();
}

async function clean(): Promise<void> {
  // Purge the queue BEFORE truncating: a leftover job points at an `email_log`
  // row this delete is about to remove, and settling it later fails inside
  // `markSent`.
  await getEmailQueue().obliterate({ force: true });
  await resetAuthTables();
  getMemoryTransport().reset();
}

const ORIGINAL_ENV = { ...process.env };

beforeEach(clean);

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

afterAll(() => {
  // Restore the environment only. Deliberately NO cleanup work here: the global
  // teardown in `test-utils/jest-teardown.ts` registers its `afterAll` first and
  // therefore runs first, closing Redis and Prisma — so anything here that
  // touched the queue would silently reopen the connection it had just closed
  // and leave Jest with a live handle it can never exit on. `beforeEach` already
  // leaves the database clean for the next suite.
  //
  // Config caches need no reset: each test file gets a fresh module registry, so
  // the next suite re-reads these restored values from scratch.
  process.env = { ...ORIGINAL_ENV };
});

describe('email verification gate (AUTH_REQUIRE_EMAIL_VERIFICATION=true)', () => {
  it('withholds the session at signup and enqueues a verification email', async () => {
    process.env.AUTH_REQUIRE_EMAIL_VERIFICATION = 'true';
    const app = rebuildApp();
    const email = `gate-${randomUUID()}@example.com`;

    const res = await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Gated' });

    // No session cookie: an unverified address must not be a way in, or the gate
    // would be trivially skippable.
    const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
    expect(cookies.some((c) => c.includes('session_token'))).toBe(false);

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.emailVerified).toBe(false);

    const log = await prisma.emailLog.findFirst({ where: { toEmail: email } });
    expect(log?.type).toBe('verify_email');
  });

  it('refuses sign-in until the address is verified', async () => {
    process.env.AUTH_REQUIRE_EMAIL_VERIFICATION = 'true';
    const app = rebuildApp();
    const email = `gate2-${randomUUID()}@example.com`;

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Gated' });

    await request(app)
      .post('/api/v1/auth/sign-in/email')
      .send({ email, password: PASSWORD })
      .expect(403);
  });

  it('the verification email links to our own domain, never a vendor', async () => {
    // The whole reason for leaving Supabase Auth: its links pointed at
    // <project>.supabase.co.
    process.env.AUTH_REQUIRE_EMAIL_VERIFICATION = 'true';
    process.env.APP_URL = 'https://acruxcore.example';
    const app = rebuildApp();
    const email = `link-${randomUUID()}@example.com`;

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Linked' });

    // Drain the queue through the real processor so the rendered body exists.
    const queue = getEmailQueue();
    const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs.length).toBeGreaterThan(0);

    const { processEmail } = await import('../email/email.processor');
    for (const job of jobs) await processEmail(job.data);

    const sent = getMemoryTransport().sent();
    const verify = sent.find((m) => m.to === email);
    expect(verify).toBeDefined();
    expect(verify!.html).toContain('https://acruxcore.example');
    expect(verify!.html).not.toContain('supabase');
  });
});

describe('EMAIL_TRANSPORT=none (self-host, no mail)', () => {
  it('creates accounts already verified and signs them in immediately', async () => {
    process.env.EMAIL_TRANSPORT = 'none';
    delete process.env.AUTH_REQUIRE_EMAIL_VERIFICATION;
    const app = rebuildApp();
    const email = `none-${randomUUID()}@example.com`;

    const res = await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'No Mail' })
      .expect(200);

    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((c) => c.includes('session_token'))).toBe(true);

    const cookie = cookies.find((c) => c.includes('session_token'))!.split(';')[0];
    await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);

    // Recorded as verified, not left false forever: no mail can ever arrive on
    // this deployment, so an operator who later configures SMTP and turns
    // verification on must not find every existing account locked out.
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.emailVerified).toBe(true);
  });

  it('writes no email_log row at all, rather than a failed one', async () => {
    // A self-hoster can do nothing about a `failed` row, so the send is skipped
    // before it is recorded.
    process.env.EMAIL_TRANSPORT = 'none';
    const app = rebuildApp();
    const email = `none2-${randomUUID()}@example.com`;

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'No Mail' });

    expect(await prisma.emailLog.count()).toBe(0);
  });
});

describe('blocked email domains (AUTH_BLOCKED_EMAIL_DOMAINS)', () => {
  // Scripted sign-ups came from a disposable-inbox domain and from example.com,
  // which can never receive mail. The suite's own fixtures use example.com, so the
  // list is empty under test unless a test names it, as these do.
  it('refuses a sign-up from a listed domain or its subdomain, in any case, and creates nothing', async () => {
    process.env.AUTH_BLOCKED_EMAIL_DOMAINS = 'euploading.com, example.com';
    const app = rebuildApp();

    for (const email of [
      `pt-${randomUUID()}@euploading.com`,
      `pt-${randomUUID()}@mail.euploading.com`,
      `PT-${randomUUID()}@EUPLOADING.COM`,
      `pt-${randomUUID()}@example.com`,
    ]) {
      const res = await request(app)
        .post('/api/v1/auth/sign-up/email')
        .send({ email, password: PASSWORD, name: 'Blocked' });
      expect({ email, status: res.status }).toEqual({ email, status: 400 });
      expect(res.body.code).toBe('EMAIL_DOMAIN_NOT_ALLOWED');
      expect(res.body.message).toMatch(/use a different email/i);
    }
    expect(await prisma.user.count()).toBe(0);
  });

  it('still accepts a domain that only ends with a listed one', async () => {
    process.env.AUTH_BLOCKED_EMAIL_DOMAINS = 'example.com';
    process.env.EMAIL_TRANSPORT = 'none';
    const app = rebuildApp();

    // `notexample.com` is somebody else's domain, not a subdomain of example.com.
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email: `ok-${randomUUID()}@notexample.com`, password: PASSWORD, name: 'Fine' })
      .expect(200);
  });
});

describe('disposable email domains (the bundled list, on in production)', () => {
  it('refuses a sign-up from a throwaway inbox or its subdomain, and creates nothing', async () => {
    // Production turns this on with no setting; the suite opts in, as for the rate limiter.
    process.env.AUTH_BLOCK_DISPOSABLE_IN_TEST = 'true';
    const app = rebuildApp();

    for (const email of [
      `bot-${randomUUID()}@mailinator.com`,
      `bot-${randomUUID()}@yopmail.com`,
      `bot-${randomUUID()}@euploading.com`,
      `bot-${randomUUID()}@in.mailinator.com`,
    ]) {
      const res = await request(app)
        .post('/api/v1/auth/sign-up/email')
        .send({ email, password: PASSWORD, name: 'Bot' });
      // Its own code and message, so the person learns why the address was refused.
      // euploading.com is on the manual list too; the disposable answer wins.
      expect({ email, status: res.status, body: res.body }).toEqual({
        email,
        status: 400,
        body: {
          code: 'DISPOSABLE_EMAIL_NOT_ALLOWED',
          message:
            "Temporary or disposable email addresses can't be used. Sign up with a work or personal email.",
        },
      });
    }
    expect(await prisma.user.count()).toBe(0);
  });

  it('keeps the general answer for a manually blocked domain that is not disposable', async () => {
    // example.com is reserved, not a throwaway inbox, so "temporary" would be wrong.
    process.env.AUTH_BLOCK_DISPOSABLE_IN_TEST = 'true';
    process.env.AUTH_BLOCKED_EMAIL_DOMAINS = 'example.com';
    const app = rebuildApp();

    const res = await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email: `pt-${randomUUID()}@example.com`, password: PASSWORD, name: 'Blocked' });
    expect({ status: res.status, code: res.body.code }).toEqual({
      status: 400,
      code: 'EMAIL_DOMAIN_NOT_ALLOWED',
    });
  });

  it('accepts an ordinary address while the list is on', async () => {
    process.env.AUTH_BLOCK_DISPOSABLE_IN_TEST = 'true';
    process.env.EMAIL_TRANSPORT = 'none';
    const app = rebuildApp();

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email: `real-${randomUUID()}@gmail.com`, password: PASSWORD, name: 'Real' })
      .expect(200);
  });
});

describe('Cloudflare Turnstile (TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY)', () => {
  // Cloudflare's published test keys, checked against the real siteverify endpoint:
  // https://developers.cloudflare.com/turnstile/troubleshooting/testing/
  const TEST_SITE_KEY = '1x00000000000000000000AA';
  const ALWAYS_PASSES = '1x0000000000000000000000000000000AA';
  const ALWAYS_FAILS = '2x0000000000000000000000000000000AA';
  /** What a page rendered with a test site key hands back as its token. */
  const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

  function withTurnstile(secret: string): Application {
    process.env.TURNSTILE_SITE_KEY = TEST_SITE_KEY;
    process.env.TURNSTILE_SECRET_KEY = secret;
    process.env.EMAIL_TRANSPORT = 'none';
    return rebuildApp();
  }

  it('refuses a sign-up or a reset request that carries no token, and creates nothing', async () => {
    const app = withTurnstile(ALWAYS_PASSES);
    const email = `bot-${randomUUID()}@acme.io`;

    const signUp = await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Bot' });
    expect(signUp.status).toBe(400);
    // The plugin answers without a Content-Type, so the body arrives as text.
    expect(JSON.parse(signUp.text).code).toBe('MISSING_RESPONSE');
    expect(await prisma.user.count()).toBe(0);

    const reset = await request(app).post('/api/v1/auth/request-password-reset').send({ email });
    expect(reset.status).toBe(400);
    expect(JSON.parse(reset.text).code).toBe('MISSING_RESPONSE');
  });

  it('refuses a sign-up whose token Cloudflare rejects', async () => {
    const app = withTurnstile(ALWAYS_FAILS);

    const res = await request(app)
      .post('/api/v1/auth/sign-up/email')
      .set('x-captcha-response', DUMMY_TOKEN)
      .send({ email: `bot-${randomUUID()}@acme.io`, password: PASSWORD, name: 'Bot' });

    expect(res.status).toBe(403);
    expect(JSON.parse(res.text).code).toBe('VERIFICATION_FAILED');
    expect(await prisma.user.count()).toBe(0);
  });

  it('creates the account when Cloudflare accepts the token, and leaves sign-in ungated', async () => {
    const app = withTurnstile(ALWAYS_PASSES);
    const email = `human-${randomUUID()}@acme.io`;

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .set('x-captcha-response', DUMMY_TOKEN)
      .send({ email, password: PASSWORD, name: 'Human' })
      .expect(200);
    expect(await prisma.user.count({ where: { email } })).toBe(1);

    // Sign-in is rate-limited instead, and SDK tests and scripts sign in with no
    // browser to solve a challenge.
    const signIn = await request(app)
      .post('/api/v1/auth/sign-in/email')
      .send({ email, password: PASSWORD })
      .expect(200);
    expect(String(signIn.headers['set-cookie'])).toContain('session_token');
  });

  it('publishes the site key only when both keys are set', async () => {
    let app = withTurnstile(ALWAYS_PASSES);
    let res = await request(app).get('/api/v1/auth/capabilities').expect(200);
    expect(res.body.turnstile_site_key).toBe(TEST_SITE_KEY);

    // A site key alone would render a challenge nobody checks; report it off.
    delete process.env.TURNSTILE_SECRET_KEY;
    app = rebuildApp();
    res = await request(app).get('/api/v1/auth/capabilities').expect(200);
    expect(res.body.turnstile_site_key).toBeNull();
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email: `plain-${randomUUID()}@acme.io`, password: PASSWORD, name: 'Plain' })
      .expect(200);
  });
});

describe('GET /auth/capabilities', () => {
  it('reports Google as unavailable when it is not configured', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    const app = rebuildApp();

    const res = await request(app).get('/api/v1/auth/capabilities').expect(200);

    // The signup page renders no Google button on this answer. Before this
    // endpoint existed it rendered one unconditionally, so every install without
    // Google credentials offered a button that failed when pressed.
    expect(res.body.google).toBe(false);
  });

  it('reports Google as available once both credentials are present', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
    const app = rebuildApp();

    const res = await request(app).get('/api/v1/auth/capabilities').expect(200);

    expect(res.body.google).toBe(true);
  });

  it('reports Google as unavailable when only half the pair is set', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
    delete process.env.GOOGLE_CLIENT_SECRET;
    const app = rebuildApp();

    const res = await request(app).get('/api/v1/auth/capabilities').expect(200);

    expect(res.body.google).toBe(false);
  });

  it('mirrors the verification requirement, which follows the mail transport', async () => {
    process.env.EMAIL_TRANSPORT = 'none';
    delete process.env.AUTH_REQUIRE_EMAIL_VERIFICATION;
    const withoutMail = await request(rebuildApp())
      .get('/api/v1/auth/capabilities')
      .expect(200);
    expect(withoutMail.body.email_verification_required).toBe(false);

    process.env.EMAIL_TRANSPORT = 'memory';
    const withMail = await request(rebuildApp()).get('/api/v1/auth/capabilities').expect(200);
    expect(withMail.body.email_verification_required).toBe(true);
  });

  it('answers without a session, since it is read before anyone can sign in', async () => {
    // No Cookie header, and no Origin either: this is a plain GET a browser makes
    // on first paint of the login page.
    await request(rebuildApp()).get('/api/v1/auth/capabilities').expect(200);
  });
});

describe('password reset', () => {
  it('completes end to end: request, follow the link, sign in with the new password', async () => {
    const app = rebuildApp();
    const email = `reset-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Resetter' })
      .expect(200);

    // `mintResetLink` intercepts the same URL an email would have carried.
    const url = await mintResetLink(email);
    expect(url).toBeTruthy();

    const token = new URL(url!).pathname.split('/').pop()!;
    await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ newPassword: NEW_PASSWORD, token })
      .expect(200);

    await request(app)
      .post('/api/v1/auth/sign-in/email')
      .send({ email, password: NEW_PASSWORD })
      .expect(200);
    await request(app)
      .post('/api/v1/auth/sign-in/email')
      .send({ email, password: PASSWORD })
      .expect(401);
  });

  it('a captured link is not also emailed', async () => {
    // Otherwise the operator-escape path would mail a live credential to an
    // address that may be unreachable, which is the situation it exists to avoid.
    const app = rebuildApp();
    const email = `reset2-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Resetter' })
      .expect(200);

    await mintResetLink(email);
    expect(await prisma.emailLog.count({ where: { type: 'password_reset' } })).toBe(0);
  });

  it('the reset link is single-use', async () => {
    const app = rebuildApp();
    const email = `reset3-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Resetter' })
      .expect(200);

    const url = await mintResetLink(email);
    const token = new URL(url!).pathname.split('/').pop()!;
    await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ newPassword: NEW_PASSWORD, token })
      .expect(200);
    await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ newPassword: 'another-password-entirely', token })
      .expect(400);
  });

  it('returns null for an address with no account', async () => {
    const app = rebuildApp();
    expect(await mintResetLink(`ghost-${randomUUID()}@example.com`)).toBeNull();
  });

  it('answers identically whether or not the address exists', async () => {
    // Enumeration safety: the reply must not reveal which addresses are
    // registered. Supabase enforced this for us; now we do.
    const app = rebuildApp();
    const known = `known-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email: known, password: PASSWORD, name: 'Known' })
      .expect(200);

    const a = await request(app)
      .post('/api/v1/auth/request-password-reset')
      .send({ email: known, redirectTo: '/reset-password' });
    const b = await request(app)
      .post('/api/v1/auth/request-password-reset')
      .send({ email: `ghost-${randomUUID()}@example.com`, redirectTo: '/reset-password' });

    expect(a.status).toBe(b.status);
    expect(a.body).toEqual(b.body);
  });
});

describe('login rate limiting', () => {
  it('throttles repeated sign-in attempts', async () => {
    // Supabase Auth gave us brute-force protection for free. The limiter is off
    // in tests (100 suites share one IP), so this case opts in explicitly rather
    // than trusting an unexercised code path.
    process.env.AUTH_RATE_LIMIT_IN_TEST = 'true';
    const app = rebuildApp();
    const email = `rl-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Limited' })
      .expect(200);

    let sawThrottle = false;
    for (let i = 0; i < 40; i++) {
      const res = await request(app)
        .post('/api/v1/auth/sign-in/email')
        .send({ email, password: 'wrong-password-entirely' });
      if (res.status === 429) {
        sawThrottle = true;
        break;
      }
    }
    expect(sawThrottle).toBe(true);
  }, 30_000);

  // Production puts two or three hops in front of the API (Cloudflare, a host
  // reverse proxy, the web container's nginx), and each appends to
  // X-Forwarded-For. Without trusted proxies configured, Better Auth reads a
  // chain that long as unresolvable and buckets *every* caller together — so
  // the built-in "3 sign-ins per 10 seconds" rule becomes a limit on the whole
  // deployment that any stranger can hold at the cap.
  it('gives each client its own bucket behind a multi-hop proxy chain', async () => {
    process.env.AUTH_RATE_LIMIT_IN_TEST = 'true';
    const app = rebuildApp();

    // Distinct public addresses per run, so a counter left in Redis by an
    // earlier run cannot decide this test.
    const octet = () => 1 + Math.floor(Math.random() * 250);
    const attacker = `203.0.113.${octet()}`;
    const bystander = `198.51.100.${octet()}`;
    const chain = (client: string) => `${client}, 172.18.0.4, 10.1.2.3`;

    const email = `rl-chain-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .set('X-Forwarded-For', chain(attacker))
      .send({ email, password: PASSWORD, name: 'Chained' })
      .expect(200);

    let attackerThrottled = false;
    for (let i = 0; i < 40; i++) {
      const res = await request(app)
        .post('/api/v1/auth/sign-in/email')
        .set('X-Forwarded-For', chain(attacker))
        .send({ email, password: 'wrong-password-entirely' });
      if (res.status === 429) {
        attackerThrottled = true;
        break;
      }
    }
    expect(attackerThrottled).toBe(true);

    // The real user, one hop further out on the same proxies, is unaffected.
    const bystanderRes = await request(app)
      .post('/api/v1/auth/sign-in/email')
      .set('X-Forwarded-For', chain(bystander))
      .send({ email, password: PASSWORD });
    expect(bystanderRes.status).toBe(200);
  }, 30_000);

  // Cloudflare-Connecting-IP is just a request header: any client that reaches
  // the API without passing through Cloudflare can send one, and a new value per
  // request would be a new rate-limit bucket per request. The default therefore
  // keys on the address the ingress appended to X-Forwarded-For, and a
  // client-sent CF-Connecting-IP must not move a request into another bucket.
  it('ignores a client-sent CF-Connecting-IP under the default config', async () => {
    process.env.AUTH_RATE_LIMIT_IN_TEST = 'true';
    delete process.env.AUTH_IP_HEADERS;
    delete process.env.AUTH_TRUSTED_PROXIES;
    const app = rebuildApp();

    const octet = () => 1 + Math.floor(Math.random() * 250);
    // The one real peer, as the shipped nginx appends it.
    const peer = `203.0.113.${octet()}`;
    const email = `rl-cf-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .set('X-Forwarded-For', `198.51.100.${octet()}`)
      .send({ email, password: PASSWORD, name: 'Rotating' })
      .expect(200);

    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post('/api/v1/auth/sign-in/email')
        .set('X-Forwarded-For', `${peer}, 172.18.0.4`)
        .set('CF-Connecting-IP', `192.0.2.${i + 1}`)
        .send({ email, password: 'wrong-password-entirely' });
      statuses.push(res.status);
    }
    // Better Auth allows 3 sign-ins per 10 s per client, so the 4th is refused.
    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses.slice(3)).toEqual(Array(7).fill(429));
  }, 30_000);

  it('records the client address on the session, not the proxy in front of it', async () => {
    const app = rebuildApp();
    const client = `203.0.113.${1 + Math.floor(Math.random() * 250)}`;
    const email = `ip-${randomUUID()}@example.com`;

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .set('X-Forwarded-For', `${client}, 172.18.0.4, 10.1.2.3`)
      .send({ email, password: PASSWORD, name: 'Forwarded' })
      .expect(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const session = await prisma.authSession.findFirstOrThrow({ where: { userId: user.id } });
    expect(session.ipAddress).toBe(client);
  });
});

/**
 * Signs an HS256 JWT by hand, the way anyone holding a secret could.
 *
 * Built from `node:crypto` rather than Better Auth's own signer on purpose: the
 * point of the test below is what a stranger with nothing but the source can do.
 */
function signJwt(payload: Record<string, unknown>, secret: string): string {
  const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

describe('signing secret when BETTER_AUTH_SECRET is unset outside production', () => {
  // Better Auth's /verify-email accepts a self-authenticating JWT, and for a
  // `change-email-verification` token with no current session it signs the
  // named user in. Any secret printed in the public repository would let anyone
  // mint that token, so the fallback must be a value nobody else can know.
  it('rejects a verify-email token signed with the formerly committed constant', async () => {
    delete process.env.BETTER_AUTH_SECRET;
    const app = rebuildApp();

    const email = `victim-${randomUUID()}@example.com`;
    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Victim' })
      .expect(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const sessionsBefore = await prisma.authSession.count({ where: { userId: user.id } });

    const now = Math.floor(Date.now() / 1000);
    const token = signJwt(
      {
        email,
        updateTo: email,
        requestType: 'change-email-verification',
        iat: now,
        exp: now + 3600,
      },
      'dev-only-insecure-better-auth-secret-do-not-deploy',
    );
    const res = await request(app).get(`/api/v1/auth/verify-email?token=${token}`);

    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cookies.some((c) => c.includes('session_token=') && !/session_token=;/.test(c))).toBe(
      false,
    );
    expect(res.status).toBe(401);
    expect(await prisma.authSession.count({ where: { userId: user.id } })).toBe(sessionsBefore);
  });
});

describe('signup consent fields', () => {
  it('persists the real name and an explicit marketing opt-in', async () => {
    const app = rebuildApp();
    const email = `consent-${randomUUID()}@example.com`;

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Ada Lovelace', marketingConsent: true });

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.displayName).toBe('Ada Lovelace');
    expect(user.marketingConsent).toBe(true);
  });

  it('defaults marketing consent to false when omitted', async () => {
    const app = rebuildApp();
    const email = `noconsent-${randomUUID()}@example.com`;

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'No Consent' });

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.marketingConsent).toBe(false);
  });

  it('stamps termsAcceptedAt on every new signup, close to now', async () => {
    const app = rebuildApp();
    const email = `terms-${randomUUID()}@example.com`;
    const before = Date.now();

    await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Terms Agreed' });

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.termsAcceptedAt).not.toBeNull();
    expect(user.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(user.termsAcceptedAt!.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('rejects a client attempt to set termsAcceptedAt directly', async () => {
    const app = rebuildApp();
    const email = `spoof-${randomUUID()}@example.com`;
    const spoofed = new Date('2020-01-01').toISOString();

    // Attempting to send an `input: false` field is rejected (status 400)
    const res = await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Spoofer', termsAcceptedAt: spoofed });

    expect(res.status).toBe(400);

    // Sign up without the spoofed field to verify the server-side behavior
    const goodRes = await request(app)
      .post('/api/v1/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Spoofer' });

    expect(goodRes.status).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    // The hook always overwrites with `new Date()` — a client-supplied value
    // for an `input: false` field is dropped before the hook even runs.
    expect(user.termsAcceptedAt!.getFullYear()).not.toBe(2020);
  });
});
