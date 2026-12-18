import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { Prisma } from '@prisma/client';

// Plain `pg` for the gateway's per-call queries. Prisma's query engine costs ~1 ms of CPU per
// query, more than the query itself; on the hot path that capped a process near 450 calls/s.
// Everything else keeps Prisma. Repositories only, like the Prisma client (cross-cutting FAQ Q172).

const connectionString =
  process.env.NODE_ENV === 'test' ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL (or TEST_DATABASE_URL in test env) must be set.');
}

/**
 * The plain `pg` pool for the gateway hot path. Its connections come on top of Prisma's own
 * pool, so a process holds up to `max` more Postgres connections than before.
 */
export const sqlPool = new Pool({ connectionString, max: 10 });

/**
 * Closes the pool's connections. For test teardown and shutdown; idempotent.
 *
 * @returns Once every connection is closed.
 */
export async function closeSqlPool(): Promise<void> {
  if (!sqlPool.ended) await sqlPool.end();
}

/** A pool or a checked-out client inside a transaction. */
export type SqlClient = Pool | PoolClient;

type DmmfModel = (typeof Prisma.dmmf.datamodel.models)[number];
const MODELS = new Map<string, DmmfModel>(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));

function modelOf(name: Prisma.ModelName): DmmfModel {
  const m = MODELS.get(name);
  if (!m) throw new Error(`unknown model ${name}`);
  return m;
}

/** The table name of a Prisma model. */
export function tableOf(name: Prisma.ModelName): string {
  const m = modelOf(name);
  return m.dbName ?? m.name;
}

/**
 * Turns a database row (snake_case columns, from `pg` or `row_to_json`) into the object
 * Prisma would have returned: field names, `Decimal`s and `Date`s.
 *
 * @param name - The Prisma model the row belongs to.
 * @param row - The raw row.
 * @returns The row in Prisma's shape.
 */
export function fromRow<T>(name: Prisma.ModelName, row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const f of modelOf(name).fields) {
    if (f.kind === 'object') continue;
    const v = row[f.dbName ?? f.name];
    if (v === null || v === undefined) {
      out[f.name] = v === undefined ? undefined : null;
      continue;
    }
    if (f.type === 'Decimal') out[f.name] = new Prisma.Decimal(String(v));
    else if (f.type === 'DateTime') out[f.name] = v instanceof Date ? v : new Date(String(v));
    else if (f.type === 'BigInt') out[f.name] = BigInt(String(v));
    // row_to_json renders bytea as '\\x…' hex text; `pg` itself already gives a Buffer.
    else if (f.type === 'Bytes') out[f.name] = Buffer.isBuffer(v) ? v : Buffer.from(String(v).slice(2), 'hex');
    else out[f.name] = v;
  }
  return out as T;
}

/**
 * `INSERT … RETURNING *` from an object keyed by Prisma field names.
 *
 * @param client - Pool or transaction client.
 * @param name - The Prisma model.
 * @param data - Field values; `undefined` means "use the column default".
 * @returns The inserted row in Prisma's shape.
 */
export async function insertRow<T>(
  client: SqlClient,
  name: Prisma.ModelName,
  data: Record<string, unknown>,
): Promise<T> {
  const cols: string[] = [];
  const vals: unknown[] = [];
  for (const f of modelOf(name).fields) {
    if (f.kind === 'object') continue;
    let v = data[f.name];
    if (v === undefined) {
      const d = f.default as { name?: string } | undefined;
      if (d && typeof d === 'object' && d.name === 'uuid') v = randomUUID();
      else if (f.isUpdatedAt) v = new Date();
      else continue;
    }
    cols.push(`"${f.dbName ?? f.name}"`);
    vals.push(f.type === 'Json' && v !== null ? JSON.stringify(v) : v instanceof Prisma.Decimal ? v.toString() : v);
  }
  const params = vals.map((_, i) => `$${String(i + 1)}`).join(', ');
  const { rows } = await client.query(
    `INSERT INTO "${tableOf(name)}" (${cols.join(', ')}) VALUES (${params}) RETURNING *`,
    vals,
  );
  return fromRow<T>(name, rows[0] as Record<string, unknown>);
}

/**
 * Runs `fn` in one `pg` transaction, rolling back on any error.
 *
 * @param fn - The work; gets the transaction's client.
 * @returns What `fn` returns.
 * @throws Whatever `fn` throws, after the rollback.
 */
export async function inSqlTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await sqlPool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}
