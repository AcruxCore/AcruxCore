import { randomUUID } from 'node:crypto';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { authedAgent, registerTestModel } from '../test-utils';

const app = createApp();

afterAll(async () => {
  await prisma.$disconnect();
});

/**
 * Inserts a knowledge base + document straight into the tables, for a test whose only
 * subject is the storage layer (the pgvector column), not the API that fills it.
 */
async function seedDocument(teamId: string, userId: string, modelId: string, dimensions: number) {
  const kb = await prisma.knowledgeBase.create({
    data: { teamId, name: `kb-${randomUUID()}`, embeddingModelId: modelId, dimensions, createdBy: userId },
  });
  const doc = await prisma.knowledgeDocument.create({
    data: {
      teamId,
      knowledgeBaseId: kb.id,
      filename: 'a.txt',
      mimeType: 'text/plain',
      sizeBytes: 3,
      text: 'abc',
      contentHash: 'x',
      createdBy: userId,
    },
  });
  return { kb, doc };
}

describe('pgvector storage for knowledge chunks', () => {
  it('stores vectors of different sizes in one column and scores cosine similarity', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const publicName = await registerTestModel(agent);
    const model = await prisma.gatewayModel.findFirstOrThrow({ where: { teamId, publicName } });

    const three = await seedDocument(teamId, userId, model.id, 3);
    const five = await seedDocument(teamId, userId, model.id, 5);

    await prisma.$executeRaw`
      INSERT INTO knowledge_chunks (team_id, knowledge_base_id, document_id, position, content, token_count, embedding)
      VALUES (${teamId}::uuid, ${three.kb.id}::uuid, ${three.doc.id}::uuid, 0, 'abc', 1, '[1,0,0]'::vector)`;
    await prisma.$executeRaw`
      INSERT INTO knowledge_chunks (team_id, knowledge_base_id, document_id, position, content, token_count, embedding)
      VALUES (${teamId}::uuid, ${five.kb.id}::uuid, ${five.doc.id}::uuid, 0, 'abc', 1, '[0,1,0,0,0]'::vector)`;

    const rows = await prisma.$queryRaw<Array<{ score: number }>>`
      SELECT 1 - (embedding <=> '[1,0,0]'::vector) AS score
      FROM knowledge_chunks WHERE knowledge_base_id = ${three.kb.id}::uuid`;
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.score)).toBeCloseTo(1, 6);

    // Deleting the document removes its chunks.
    await prisma.knowledgeDocument.delete({ where: { id: five.doc.id } });
    const left = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM knowledge_chunks WHERE knowledge_base_id = ${five.kb.id}::uuid`;
    expect(left[0]!.n).toBe(0);
  });

  it('a tables base needs no dimensions', async () => {
    const { teamId, userId } = await authedAgent(app);
    const tables = await prisma.knowledgeBase.create({
      data: { teamId, name: `kb-${randomUUID()}`, kind: 'tables', dimensions: null, createdBy: userId },
    });
    expect(tables.kind).toBe('tables');
    expect(tables.dimensions).toBeNull();
  });
});
