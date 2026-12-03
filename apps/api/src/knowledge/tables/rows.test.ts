import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import request from 'supertest';
import { addUserToTeam, authHeaders, authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { craftXlsx } from './__fixtures__/craft-xlsx';
import { shutdownSqlPool } from './index';
import { acquireSqlSlot } from './sql-slots';
import { TablesService } from './tables.service';

const app = createApp();
let fake: FakeProvider;
beforeAll(async () => {
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake.close();
  await shutdownSqlPool();
  await prisma.$disconnect();
});

type Authed = Awaited<ReturnType<typeof authedAgent>>;
const CSV = 'id,name,amount,placed_on\n1,Alice,19.5,2024-01-02\n2,Bob,5.25,2024-01-03\n3,Cara,40,2024-02-01\n';

async function tableWith(a: Authed, csv = CSV, filename = 'sales.csv') {
  const kb = await a.agent.post('/api/v1/knowledge-bases').send({ kind: 'tables', name: `Sales ${Math.random()}` }).expect(201);
  const up = await a.agent
    .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
    .attach('files', Buffer.from(csv, 'utf8'), { filename, contentType: 'text/csv' })
    .expect(201);
  const doc = up.body.data[0];
  return { kbId: kb.body.id as string, doc, base: `/api/v1/knowledge-bases/${kb.body.id}/documents/${doc.id}` };
}

/** The table's current hash as a client sees it: from the rows view. */
const hashOf = async (a: Authed, base: string) => (await a.agent.get(`${base}/rows?limit=1`).expect(200)).body.contentHash as string;

describe('table row editing', () => {
  it('pages a large table in file order, and an edit lands on the row the page showed', async () => {
    const a = await authedAgent(app);
    // Ids are shuffled, so a page out of file order cannot pass by sorting.
    const idAt = (i: number) => (i * 7919) % 5000;
    const csv = `id,label\n${Array.from({ length: 5000 }, (_, i) => `${idAt(i)},r${i}`).join('\n')}\n`;
    const { base } = await tableWith(a, csv, 'big.csv');

    const page = await a.agent.get(`${base}/rows?limit=50&offset=4000`).expect(200);
    expect(page.body.rows).toEqual(Array.from({ length: 50 }, (_, k) => [idAt(4000 + k), `r${4000 + k}`]));

    await a.agent.patch(`${base}/rows/4010`).send({ values: { label: 'edited' }, expectedHash: page.body.contentHash }).expect(200);
    const after = await a.agent.get(`${base}/rows?limit=50&offset=4000`).expect(200);
    expect(after.body.rows[10]).toEqual([idAt(4010), 'edited']);
    expect(after.body.rows[9]).toEqual([idAt(4009), 'r4009']);
  });

  it('keeps a column that happens to share the hidden position column’s name', async () => {
    const a = await authedAgent(app);
    const { base } = await tableWith(a, '__ACX_POS,x\n5,a\n6,b\n', 'pos.csv');
    const rows = await a.agent.get(`${base}/rows`).expect(200);
    expect(rows.body.columns.map((c: { name: string }) => c.name)).toEqual(['__ACX_POS', 'x']);
    expect(rows.body.rows).toEqual([[5, 'a'], [6, 'b']]);
  });

  it('adds, updates and deletes rows and the table, rows view and SQL follow', async () => {
    const a = await authedAgent(app);
    const { kbId, doc, base } = await tableWith(a);

    const added = await a.agent.post(`${base}/rows`).send({ values: { id: 4, name: 'Dev, "D"\nline', amount: '7.5' }, expectedHash: await hashOf(a, base) }).expect(201);
    expect(added.body).toMatchObject({ id: doc.id, rowCount: 4, tableName: 'sales' });
    const afterAdd = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(afterAdd.indexedHash).toBe(afterAdd.contentHash);
    expect(afterAdd.contentHash).not.toBe(doc.contentHash);
    expect(afterAdd.sizeBytes).toBe(Buffer.byteLength(afterAdd.text));
    expect(afterAdd.rowCount).toBe(4);

    let rows = await a.agent.get(`${base}/rows`).expect(200);
    expect(rows.body.rows[3]).toEqual([4, 'Dev, "D"\nline', 7.5, null]);

    await a.agent.patch(`${base}/rows/1`).send({ values: { amount: 99 }, expectedHash: await hashOf(a, base) }).expect(200);
    await a.agent.delete(`${base}/rows/0?expectedHash=${await hashOf(a, base)}`).expect(200);
    rows = await a.agent.get(`${base}/rows`).expect(200);
    expect(rows.body.rows).toEqual([
      [2, 'Bob', 99, '2024-01-03'],
      [3, 'Cara', 40, '2024-02-01'],
      [4, 'Dev, "D"\nline', 7.5, null],
    ]);
    const q = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT count(*), sum(amount) FROM sales' }).expect(200);
    expect(q.body.rows).toEqual([[3, 146.5]]);

    const described = await new TablesService().describeForTool(a.teamId, kbId);
    expect(described).toContain('[4,"Dev, \\"D\\"\\nline",7.5,null]');
    const stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(stored.sampleRows).toEqual([
      [2, 'Bob', 99, '2024-01-03'],
      [3, 'Cara', 40, '2024-02-01'],
      [4, 'Dev, "D"\nline', 7.5, null],
    ]);
  });

  it('refuses a stale expectedHash with 409 and changes nothing', async () => {
    const a = await authedAgent(app);
    const { doc, base } = await tableWith(a);
    const stale = await hashOf(a, base);
    await a.agent.post(`${base}/rows`).send({ values: { id: 9 }, expectedHash: stale }).expect(201);
    const res = await a.agent.patch(`${base}/rows/0`).send({ values: { name: 'Zed' }, expectedHash: stale }).expect(409);
    expect(res.body.error.code).toBe('TABLE_CHANGED');
    const del = await a.agent.delete(`${base}/rows/0?expectedHash=${stale}`).expect(409);
    expect(del.body.error.code).toBe('TABLE_CHANGED');
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } })).rowCount).toBe(4);
    const rows = await a.agent.get(`${base}/rows`).expect(200);
    expect(rows.body.rows[0][1]).toBe('Alice');
  });

  it('answers 400 ROW_INVALID for a bad type, an unknown column or no values, and 404 for a missing row', async () => {
    const a = await authedAgent(app);
    const { doc, base } = await tableWith(a);
    const hash = await hashOf(a, base);
    const bad = await a.agent.post(`${base}/rows`).send({ values: { id: 'abc' }, expectedHash: hash }).expect(400);
    expect(bad.body.error.code).toBe('ROW_INVALID');
    expect(bad.body.error.message).toContain('id');
    const notNumber = await a.agent.patch(`${base}/rows/0`).send({ values: { id: '1.2.3' }, expectedHash: hash }).expect(400);
    expect(notNumber.body.error.code).toBe('ROW_INVALID');
    const unknown = await a.agent.post(`${base}/rows`).send({ values: { nope: 1 }, expectedHash: hash }).expect(400);
    expect(unknown.body.error.code).toBe('ROW_INVALID');
    const nested = await a.agent.post(`${base}/rows`).send({ values: { name: { a: 1 } }, expectedHash: hash }).expect(400);
    expect(nested.body.error.code).toBe('ROW_INVALID');
    const empty = await a.agent.post(`${base}/rows`).send({ values: {}, expectedHash: hash }).expect(400);
    expect(empty.body.error.code).toBe('ROW_INVALID');
    await a.agent.patch(`${base}/rows/3`).send({ values: { name: 'x' }, expectedHash: hash }).expect(404);
    await a.agent.delete(`${base}/rows/3?expectedHash=${hash}`).expect(404);
    await a.agent.patch(`${base}/rows/-1`).send({ values: { name: 'x' }, expectedHash: hash }).expect(400);
    expect(await hashOf(a, base)).toBe(hash);
  });

  it('widens a whole-number column to DOUBLE when a row gets a decimal, and still refuses text', async () => {
    const a = await authedAgent(app);
    const { kbId, doc, base } = await tableWith(a, 'id,item,price\n1,Pen,10\n2,Book,15\n3,Cup,7\n', 'prices.csv');
    const typeOf = (cols: Array<{ name: string; type: string }>, name: string) => cols.find((c) => c.name === name)?.type;
    expect(typeOf(doc.columns, 'price')).toBe('BIGINT');

    const added = await a.agent
      .post(`${base}/rows`)
      .send({ values: { id: 4, item: 'Mug', price: '44.50' }, expectedHash: await hashOf(a, base) })
      .expect(201);
    expect(typeOf(added.body.columns, 'price')).toBe('DOUBLE');
    expect(typeOf(added.body.columns, 'id')).toBe('BIGINT');
    const stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(typeOf(stored.columns as Array<{ name: string; type: string }>, 'price')).toBe('DOUBLE');
    expect(stored.contentHash).toBe(added.body.contentHash);

    const sum = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT price FROM prices WHERE id = 4' }).expect(200);
    expect(sum.body.rows).toEqual([[44.5]]);
    expect(sum.body.columns).toEqual([{ name: 'price', type: 'DOUBLE' }]);
    const rows = await a.agent.get(`${base}/rows`).expect(200);
    expect(rows.body.rows.map((r: unknown[]) => r[2])).toEqual([10, 15, 7, 44.5]);

    // An edit widens too, and text is still refused in a numeric column.
    await a.agent.patch(`${base}/rows/0`).send({ values: { id: '1.25' }, expectedHash: await hashOf(a, base) }).expect(200);
    const abc = await a.agent.patch(`${base}/rows/1`).send({ values: { price: 'abc' }, expectedHash: await hashOf(a, base) }).expect(400);
    expect(abc.body.error.code).toBe('ROW_INVALID');
    expect(abc.body.error.message).toContain('price');
    const ids = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT id FROM prices ORDER BY id' }).expect(200);
    expect(ids.body.rows).toEqual([[1.25], [2], [3], [4]]);
  });

  it('keeps a whole-number column BIGINT for a whole number in exponent form, and widens for 1e-3 (issue #890)', async () => {
    const a = await authedAgent(app);
    const { kbId, doc, base } = await tableWith(a, 'id,item,price\n1,Pen,10\n2,Book,15\n', 'prices.csv');
    const priceType = async () =>
      ((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } })).columns as Array<{ name: string; type: string }>).find((c) => c.name === 'price')!.type;

    await a.agent.post(`${base}/rows`).send({ values: { id: 3, item: 'Cup', price: '1e3' }, expectedHash: await hashOf(a, base) }).expect(201);
    expect(await priceType()).toBe('BIGINT');
    await a.agent.patch(`${base}/rows/0`).send({ values: { price: '1.5E+3' }, expectedHash: await hashOf(a, base) }).expect(200);
    expect(await priceType()).toBe('BIGINT');
    let stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(stored.text).toBe('id,item,price\n1,Pen,1500\n2,Book,15\n3,Cup,1000\n');

    await a.agent.patch(`${base}/rows/1`).send({ values: { price: '1e-3' }, expectedHash: await hashOf(a, base) }).expect(200);
    expect(await priceType()).toBe('DOUBLE');
    const q = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT price FROM prices ORDER BY id' }).expect(200);
    expect(q.body.rows).toEqual([[1500], [0.001], [1000]]);

    // A whole number too large for BIGINT still widens the column rather than being refused.
    await a.agent.patch(`${base}/rows/2`).send({ values: { id: '1e30' }, expectedHash: await hashOf(a, base) }).expect(200);
    const ids = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT typeof(id), max(id) FROM prices GROUP BY 1' }).expect(200);
    expect(ids.body.rows).toEqual([['DOUBLE', 1e30]]);
    stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(stored.contentHash).toBe(createHash('sha256').update(stored.text).digest('hex'));
  });

  it('refuses a decimal in a whole-number column whose values DOUBLE could not keep exactly', async () => {
    const a = await authedAgent(app);
    const { base } = await tableWith(a, 'id,big\n1,9007199254740993\n2,5\n', 'big.csv');
    const hash = await hashOf(a, base);
    const res = await a.agent.patch(`${base}/rows/1`).send({ values: { big: '1.5' }, expectedHash: hash }).expect(400);
    expect(res.body.error.code).toBe('ROW_INVALID');
    expect(res.body.error.message).toContain('big');
    expect(await hashOf(a, base)).toBe(hash);
  });

  it('a rows view queued behind a widening edit reads the new CSV with the new column types (issue #890)', async () => {
    const a = await authedAgent(app);
    const before = 'id,item,price\n1,Pen,10\n2,Book,15\n3,Cup,7\n';
    const { doc, base } = await tableWith(a, before, 'prices.csv');
    expect(doc.columns.find((c: { name: string }) => c.name === 'price').type).toBe('BIGINT');

    process.env.SQL_MAX_CONCURRENCY = '1';
    let release: (() => void) | undefined;
    try {
      // Hold the only slot, as a running row edit would, so the rows request has to wait.
      release = await acquireSqlSlot('slot-holder', 1000);
      const pending = a.agent.get(`${base}/rows`).then((r) => r);
      await new Promise((r) => setTimeout(r, 400));

      // What a widening row edit stores while the rows request waits: DOUBLE columns and the new CSV.
      const after = `${before}4,Mug,44.5\n`;
      await prisma.knowledgeDocument.update({
        where: { id: doc.id },
        data: {
          text: after,
          contentHash: createHash('sha256').update(after).digest('hex'),
          rowCount: 4,
          columns: doc.columns.map((c: { name: string; type: string }) => (c.name === 'price' ? { ...c, type: 'DOUBLE' } : c)),
        },
      });
      release();
      release = undefined;

      const res = await pending;
      expect(res.status).toBe(200);
      expect(res.body.rows.map((r: unknown[]) => r[2])).toEqual([10, 15, 7, 44.5]);
      expect(res.body.columns.find((c: { name: string }) => c.name === 'price').type).toBe('DOUBLE');
      expect(res.body.contentHash).toBe(createHash('sha256').update(after).digest('hex'));
    } finally {
      release?.();
      delete process.env.SQL_MAX_CONCURRENCY;
    }
  });

  it('serialises concurrent edits: exactly one of two same-hash writes wins', async () => {
    const a = await authedAgent(app);
    const { doc, base } = await tableWith(a);
    const hash = await hashOf(a, base);
    const [r1, r2] = await Promise.all([
      a.agent.post(`${base}/rows`).send({ values: { id: 10 }, expectedHash: hash }),
      a.agent.post(`${base}/rows`).send({ values: { id: 11 }, expectedHash: hash }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } })).rowCount).toBe(4);
  });

  it('exposes the content hash on the document and the rows view, and each edit returns the next one', async () => {
    const a = await authedAgent(app);
    const { doc, base } = await tableWith(a);
    expect(doc.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const rows = await a.agent.get(`${base}/rows`).expect(200);
    expect(rows.body.contentHash).toBe(doc.contentHash);
    const listed = await a.agent.get(`/api/v1/knowledge-bases/${doc.knowledgeBaseId}/documents`).expect(200);
    expect(listed.body.data[0].contentHash).toBe(doc.contentHash);
    const added = await a.agent.post(`${base}/rows`).send({ values: { id: 7 }, expectedHash: doc.contentHash }).expect(201);
    expect(added.body.contentHash).not.toBe(doc.contentHash);
    await a.agent.post(`${base}/rows`).send({ values: { id: 8 }, expectedHash: added.body.contentHash }).expect(201);
  });

  it('keeps a user column named like the internal position column, in any case', async () => {
    const a = await authedAgent(app);
    const { base, doc } = await tableWith(a, 'id,__POS,__pos\n1,5,a\n2,6,b\n', 'weird.csv');
    const r = await a.agent.patch(`${base}/rows/0`).send({ values: { id: 9 }, expectedHash: doc.contentHash }).expect(200);
    await a.agent.post(`${base}/rows`).send({ values: { id: 3, __POS: 7 }, expectedHash: r.body.contentHash }).expect(201);
    const rows = await a.agent.get(`${base}/rows`).expect(200);
    expect(rows.body.rows).toEqual([
      [9, 5, 'a'],
      [2, 6, 'b'],
      [3, 7, null],
    ]);
  });

  it('accepts only plain digits as a row number', async () => {
    const a = await authedAgent(app);
    const { doc, base } = await tableWith(a);
    for (const bad of ['1e0', '0x1', '%201', '1.0', '-0', '+1']) {
      await a.agent.patch(`${base}/rows/${bad}`).send({ values: { name: 'x' }, expectedHash: doc.contentHash }).expect(400);
      await a.agent.delete(`${base}/rows/${bad}?expectedHash=${doc.contentHash}`).expect(400);
    }
    expect((await a.agent.get(`${base}/rows`).expect(200)).body.contentHash).toBe(doc.contentHash);
  });

  it('refuses a viewer with 403 and a documents base with KB_KIND_MISMATCH', async () => {
    const a = await authedAgent(app);
    const { doc, base } = await tableWith(a);
    const viewer = await addUserToTeam(app, a.teamId, 'viewer');
    await request(app).post(`${base}/rows`).set(authHeaders(viewer)).send({ values: { id: 1 }, expectedHash: doc.contentHash }).expect(403);
    await request(app).patch(`${base}/rows/0`).set(authHeaders(viewer)).send({ values: { id: 1 }, expectedHash: doc.contentHash }).expect(403);
    await request(app).delete(`${base}/rows/0?expectedHash=${doc.contentHash}`).set(authHeaders(viewer)).expect(403);
    expect((await a.agent.get(`${base}/rows`).expect(200)).body.contentHash).toBe(doc.contentHash);

    const models = await registerFakeModels(a.agent, fake);
    const docsId = (await a.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201)).body.id;
    const plainDoc = await a.agent
      .post(`/api/v1/knowledge-bases/${docsId}/documents`)
      .send({ filename: 'n.txt', text: 'hello world' })
      .expect(201);
    const res = await a.agent
      .post(`/api/v1/knowledge-bases/${docsId}/documents/${plainDoc.body.data[0].id}/rows`)
      .send({ values: { id: 1 }, expectedHash: plainDoc.body.data[0].contentHash })
      .expect(400);
    expect(res.body.error.code).toBe('KB_KIND_MISMATCH');
  });

  it('refuses another team', async () => {
    const a = await authedAgent(app);
    const b = await authedAgent(app);
    const { doc, base } = await tableWith(a);
    const hash = await hashOf(a, base);
    await b.agent.post(`${base}/rows`).send({ values: { id: 1 }, expectedHash: hash }).expect(404);
    await b.agent.patch(`${base}/rows/0`).send({ values: { id: 1 }, expectedHash: hash }).expect(404);
    await b.agent.delete(`${base}/rows/0?expectedHash=${hash}`).expect(404);
    expect(await hashOf(a, base)).toBe(hash);
  });

  it('keeps the base limits and table names consistent under concurrent uploads', async () => {
    const a = await authedAgent(app);
    const kb = await a.agent.post('/api/v1/knowledge-bases').send({ kind: 'tables', name: `Race ${Math.random()}` }).expect(201);
    const send = (n: number) =>
      a.agent
        .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
        .attach('files', Buffer.from('id\n1\n'), { filename: 'same.csv', contentType: 'text/csv' });
    const results = await Promise.all([1, 2, 3, 4].map(send));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const docs = await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: kb.body.id } });
    expect(docs.map((d) => d.tableName).sort()).toEqual(['same', 'same_2', 'same_3', 'same_4']);
    // Twenty files is the ceiling even when the last ones race. Room for all twenty to be read
    // at once and to wait for a SQL slot: this checks the base's lock, not the upload limit or
    // the team's share of the queue.
    process.env.SQL_MAX_QUEUE = '40';
    process.env.UPLOAD_MAX_IN_FLIGHT = '20';
    let more: Awaited<ReturnType<typeof send>>[];
    try {
      more = await Promise.all(Array.from({ length: 20 }, (_, i) => send(i)));
    } finally {
      delete process.env.SQL_MAX_QUEUE;
      delete process.env.UPLOAD_MAX_IN_FLIGHT;
    }
    expect(more.filter((r) => r.status === 201)).toHaveLength(16);
    expect(more.filter((r) => r.status === 400 && r.body.error.code === 'KB_TABLES_LIMIT')).toHaveLength(4);
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kb.body.id } })).toBe(20);
  });
});

describe('xlsx upload into a tables base', () => {
  it('stores one table per non-empty sheet named <file>_<sheet>', async () => {
    const a = await authedAgent(app);
    const wb = new ExcelJS.Workbook();
    const s1 = wb.addWorksheet('Orders');
    s1.addRows([['id', 'amount', 'placed_on'], [1, 10.5, new Date(Date.UTC(2024, 0, 2))], [2, 20, new Date(Date.UTC(2024, 0, 3))]]);
    wb.addWorksheet('Blank');
    const s2 = wb.addWorksheet('Customers');
    s2.addRows([['id', 'name'], [1, 'Alice, A.']]);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const kb = await a.agent.post('/api/v1/knowledge-bases').send({ kind: 'tables', name: `Book ${Math.random()}` }).expect(201);
    const up = await a.agent
      .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
      .attach('files', buffer, { filename: 'Sales Book.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      .expect(201);
    expect(up.body.data).toHaveLength(2);
    const [orders, customers] = up.body.data;
    expect(orders).toMatchObject({ tableName: 'sales_book_orders', rowCount: 2, status: 'ready' });
    expect(orders.columns.map((c: { name: string; type: string }) => `${c.name} ${c.type}`)).toEqual(['id BIGINT', 'amount DOUBLE', 'placed_on DATE']);
    expect(customers).toMatchObject({ tableName: 'sales_book_customers', rowCount: 1 });
    const q = await a.agent.post(`/api/v1/knowledge-bases/${kb.body.id}/query`).send({ sql: 'SELECT name FROM sales_book_customers' }).expect(200);
    expect(q.body.rows).toEqual([['Alice, A.']]);
    const rows = await a.agent.get(`/api/v1/knowledge-bases/${kb.body.id}/documents/${orders.id}/rows`).expect(200);
    expect(rows.body.rows[0]).toEqual([1, 10.5, '2024-01-02']);
  });

  it('counts each sheet as a file against the 20-file limit and rejects a corrupt workbook', async () => {
    const a = await authedAgent(app);
    const wb = new ExcelJS.Workbook();
    for (let i = 0; i < 21; i++) wb.addWorksheet(`S${i}`).addRows([['a'], [i]]);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const kb = await a.agent.post('/api/v1/knowledge-bases').send({ kind: 'tables', name: `Many ${Math.random()}` }).expect(201);
    const res = await a.agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).attach('files', buffer, { filename: 'many.xlsx' }).expect(400);
    expect(res.body.error.code).toBe('KB_TABLES_LIMIT');
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kb.body.id } })).toBe(0);
    const bad = await a.agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).attach('files', Buffer.from('junk'), { filename: 'bad.xlsx' }).expect(400);
    expect(bad.body.error.code).toBe('CSV_UNREADABLE');
  });

  it('refuses a sheet over 10 MB as CSV with KB_TABLES_LIMIT', async () => {
    const a = await authedAgent(app);
    const rows = [['label']];
    const filler = 'x'.repeat(200);
    for (let i = 0; i < 60_000; i++) rows.push([`${filler}${i}`]);
    const kb = await a.agent.post('/api/v1/knowledge-bases').send({ kind: 'tables', name: `Huge ${Math.random()}` }).expect(201);
    const res = await a.agent
      .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
      .attach('files', await craftXlsx(rows), { filename: 'huge.xlsx' })
      .expect(400);
    expect(res.body.error.code).toBe('KB_TABLES_LIMIT');
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kb.body.id } })).toBe(0);
  }, 60_000);
});
