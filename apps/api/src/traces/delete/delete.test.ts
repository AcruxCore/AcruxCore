import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { settleAuditWrites } from '../../shared/audit/audit.helper';
import { authedAgent } from '../../test-utils';

const app = createApp();

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE
    eval_rule_scores, eval_rules, dataset_examples, datasets, span_payloads, trace_tool_sets, trace_feedback, spans, traces,
    audit_log, api_keys, team_members, teams, users
  RESTART IDENTITY CASCADE`);
}

beforeEach(truncate);
afterAll(async () => {
  await truncate();
  await prisma.$disconnect();
});

async function seedTrace(teamId: string, userId: string | null, extra: { clientTraceId?: string } = {}) {
  const trace = await prisma.trace.create({
    data: { teamId, userId, startedAt: new Date(), clientTraceId: extra.clientTraceId },
  });
  const span = await prisma.span.create({
    data: { teamId, traceId: trace.id, spanRef: 's1', name: 'llm', startedAt: new Date() },
  });
  const toolSet = await prisma.traceToolSet.create({
    data: { teamId, traceId: trace.id, hash: 'h', tools: [] },
  });
  await prisma.spanPayload.create({ data: { spanId: span.id, teamId, toolSetId: toolSet.id } });
  await prisma.traceFeedback.create({ data: { teamId, traceId: trace.id, rating: 5 } });
  return trace;
}

async function counts(traceIds: string[]) {
  return {
    traces: await prisma.trace.count({ where: { id: { in: traceIds } } }),
    spans: await prisma.span.count({ where: { traceId: { in: traceIds } } }),
    payloads: await prisma.spanPayload.count(),
    feedback: await prisma.traceFeedback.count({ where: { traceId: { in: traceIds } } }),
    toolSets: await prisma.traceToolSet.count({ where: { traceId: { in: traceIds } } }),
  };
}

describe('DELETE /api/v1/traces/:id', () => {
  it('deletes a trace and cascades spans, span_payloads, trace_feedback, trace_tool_sets', async () => {
    const { agent, teamId } = await authedAgent(app);
    const t = await seedTrace(teamId, 'u1');
    await agent.delete(`/api/v1/traces/${t.id}`).expect(204);
    expect(await counts([t.id])).toEqual({ traces: 0, spans: 0, payloads: 0, feedback: 0, toolSets: 0 });
  });

  it('matches clientTraceId too', async () => {
    const { agent, teamId } = await authedAgent(app);
    const cid = randomUUID();
    const t = await seedTrace(teamId, null, { clientTraceId: cid });
    await agent.delete(`/api/v1/traces/${cid}`).expect(204);
    expect(await prisma.trace.count({ where: { id: t.id } })).toBe(0);
  });

  it("another team's id returns 404 and deletes nothing", async () => {
    const a = await authedAgent(app);
    const b = await authedAgent(app, { email: `other-${Date.now()}@example.com` });
    const t = await seedTrace(b.teamId, 'u1');
    await a.agent.delete(`/api/v1/traces/${t.id}`).expect(404);
    expect(await prisma.trace.count({ where: { id: t.id } })).toBe(1);
  });

  it('a non-uuid id is 404, not a server error', async () => {
    const { agent } = await authedAgent(app);
    await agent.delete('/api/v1/traces/not-a-uuid').expect(404);
  });

  it('viewer role gets 403', async () => {
    const { agent, userId, teamId } = await authedAgent(app);
    const t = await seedTrace(teamId, null);
    await prisma.teamMember.update({ where: { userId_teamId: { userId, teamId } }, data: { role: 'viewer' } });
    await agent.delete(`/api/v1/traces/${t.id}`).expect(403);
    expect(await prisma.trace.count({ where: { id: t.id } })).toBe(1);
  });

  it('401 without auth', async () => {
    await request(app).delete(`/api/v1/traces/${randomUUID()}`).expect(401);
  });

  it('a personal API key can delete', async () => {
    const { agent, teamId } = await authedAgent(app);
    const key = (await agent.post('/api/v1/api-keys').send({ name: 'k' }).expect(201)).body.key;
    const t = await seedTrace(teamId, null);
    await request(app).delete(`/api/v1/traces/${t.id}`).set('Authorization', `Bearer ${key}`).expect(204);
  });

  it('dataset example copied from the trace survives with sourceTraceId null', async () => {
    const { agent, teamId } = await authedAgent(app);
    const t = await seedTrace(teamId, null);
    const ds = await prisma.dataset.create({ data: { teamId, name: 'd' } });
    const ex = await prisma.datasetExample.create({ data: { teamId, datasetId: ds.id, sourceTraceId: t.id } });
    await agent.delete(`/api/v1/traces/${t.id}`).expect(204);
    const after = await prisma.datasetExample.findUnique({ where: { id: ex.id } });
    expect(after).not.toBeNull();
    expect(after!.sourceTraceId).toBeNull();
  });

  it('writes one audit row with the deleted count', async () => {
    const { agent, teamId } = await authedAgent(app);
    const t = await seedTrace(teamId, null);
    await agent.delete(`/api/v1/traces/${t.id}`).expect(204);
    await settleAuditWrites();
    const rows = await prisma.auditLog.findMany({ where: { teamId, event: 'trace_deleted' } });
    expect(rows).toHaveLength(1);
    expect((rows[0].metadata as { deleted: number }).deleted).toBe(1);
  });
});

describe('POST /api/v1/traces/delete', () => {
  it('{userId} deletes every trace of that user and no other', async () => {
    const { agent, teamId } = await authedAgent(app);
    const mine = [await seedTrace(teamId, 'u1'), await seedTrace(teamId, 'u1')];
    const other = await seedTrace(teamId, 'u2');
    const res = await agent.post('/api/v1/traces/delete').send({ userId: 'u1' }).expect(200);
    expect(res.body).toEqual({ deleted: 2 });
    expect(await prisma.trace.count({ where: { id: { in: mine.map((m) => m.id) } } })).toBe(0);
    expect(await prisma.trace.count({ where: { id: other.id } })).toBe(1);
  });

  it('{ids} deletes the listed traces (by id or clientTraceId)', async () => {
    const { agent, teamId } = await authedAgent(app);
    const a = await seedTrace(teamId, null);
    const cid = randomUUID();
    await seedTrace(teamId, null, { clientTraceId: cid });
    const keep = await seedTrace(teamId, null);
    const res = await agent.post('/api/v1/traces/delete').send({ ids: [a.id, cid] }).expect(200);
    expect(res.body).toEqual({ deleted: 2 });
    expect(await prisma.trace.count({ where: { id: keep.id } })).toBe(1);
  });

  it('rejects a body with both ids and userId, or neither (400)', async () => {
    const { agent } = await authedAgent(app);
    await agent.post('/api/v1/traces/delete').send({ ids: [randomUUID()], userId: 'u1' }).expect(400);
    await agent.post('/api/v1/traces/delete').send({}).expect(400);
  });

  it('rejects more than 1000 ids (400) and non-uuid ids (400)', async () => {
    const { agent } = await authedAgent(app);
    const ids = Array.from({ length: 1001 }, () => randomUUID());
    await agent.post('/api/v1/traces/delete').send({ ids }).expect(400);
    await agent.post('/api/v1/traces/delete').send({ ids: ['nope'] }).expect(400);
  });

  it("another team's id or userId deletes nothing ({deleted: 0})", async () => {
    const a = await authedAgent(app);
    const b = await authedAgent(app, { email: `other-${Date.now()}@example.com` });
    const t = await seedTrace(b.teamId, 'u1');
    expect((await a.agent.post('/api/v1/traces/delete').send({ ids: [t.id] }).expect(200)).body).toEqual({ deleted: 0 });
    expect((await a.agent.post('/api/v1/traces/delete').send({ userId: 'u1' }).expect(200)).body).toEqual({ deleted: 0 });
    expect(await prisma.trace.count({ where: { id: t.id } })).toBe(1);
  });

  it('viewer role gets 403', async () => {
    const { agent, userId, teamId } = await authedAgent(app);
    await prisma.teamMember.update({ where: { userId_teamId: { userId, teamId } }, data: { role: 'viewer' } });
    await agent.post('/api/v1/traces/delete').send({ userId: 'u1' }).expect(403);
  });

  it('writes one audit row per call with the deleted count', async () => {
    const { agent, teamId } = await authedAgent(app);
    await seedTrace(teamId, 'u1');
    await seedTrace(teamId, 'u1');
    await agent.post('/api/v1/traces/delete').send({ userId: 'u1' }).expect(200);
    await settleAuditWrites();
    const rows = await prisma.auditLog.findMany({ where: { teamId, event: 'trace_deleted' } });
    expect(rows).toHaveLength(1);
    expect((rows[0].metadata as { deleted: number }).deleted).toBe(2);
    // The erased user's id must not outlive the erasure in the audit trail.
    expect(JSON.stringify(rows[0].metadata)).not.toContain('u1');
  });

  it("{userId} also deletes online-eval scores of the user's traces and their judge traces", async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const t = await seedTrace(teamId, 'u1');
    const span = await prisma.span.findFirstOrThrow({ where: { traceId: t.id } });
    const judge = await prisma.trace.create({ data: { teamId, startedAt: new Date() } });
    const rule = await prisma.evalRule.create({ data: { teamId, name: 'r', criteria: 'c', createdBy: userId } });
    await prisma.evalRuleScore.create({
      data: { teamId, ruleId: rule.id, traceId: t.id, spanId: span.id, reason: "quotes u1's answer", judgeTraceId: judge.id },
    });
    const unrelated = await seedTrace(teamId, 'u2');
    const res = await agent.post('/api/v1/traces/delete').send({ userId: 'u1' }).expect(200);
    expect(res.body).toEqual({ deleted: 1 });
    expect(await prisma.evalRuleScore.count({ where: { teamId } })).toBe(0);
    expect(await prisma.trace.count({ where: { id: judge.id } })).toBe(0);
    expect(await prisma.trace.count({ where: { id: unrelated.id } })).toBe(1);
  });
});
