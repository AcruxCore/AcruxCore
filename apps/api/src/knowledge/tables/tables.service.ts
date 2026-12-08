import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { assertSpreadsheetBytesAllowed, assertWithinAllowance } from '../../free-plan/content-allowance';
import { KnowledgeRepository } from '../knowledge.repository';
import { assertTablesBase } from '../knowledge-kind';
import type { KnowledgeBaseWithStats } from '../knowledge.types';
import { extensionOf } from '../ingest/extract-text';
import { stripNul } from '../ingest/strip-nul';
import { MAX_DOCUMENT_BYTES, toDocumentDto, type IncomingDocument, type KnowledgeDocumentDto } from '../documents/documents.types';
import type { InspectResult } from './sql-ipc';
import { applyRowEdit, inspectCsv, runSandboxedSql, SqlError, tableNameFromFilename, xlsxToCsvs, type RowEdit, type SandboxTable, type SqlColumn, type SqlResult } from './index';
import { MAX_TABLES_DESCRIPTION_CHARS, MAX_TABLE_FILES, MAX_TABLES_TOTAL_BYTES } from './tables.types';
import { positionColumnName } from './position-column';

/** A file or sheet read and waiting to be stored. */
type UploadedTable = {
  /** What the document list shows. */
  label: string;
  /** What the table name is made from (a `.csv`-suffixed name; the last extension is dropped). */
  nameSource: string;
  text: string;
  sizeBytes: number;
};

/** The refusal for an upload that would take a base past 20 files or 50 MB. */
function limitError(have: number, adding: number, totalBytes: number): AppError {
  return new AppError(
    `A tables base holds at most ${MAX_TABLE_FILES} files and ${MAX_TABLES_TOTAL_BYTES / (1024 * 1024)} MB in total. It has ${have} file(s); this upload would make it ${have + adding} file(s) and ${(totalBytes / (1024 * 1024)).toFixed(1)} MB.`,
    400,
    'KB_TABLES_LIMIT',
  );
}

/** Cuts `text` to at most `max` characters, at the end of the last whole line when it has one. */
function cutAtLine(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastBreak = cut.lastIndexOf('\n');
  return lastBreak > 0 ? cut.slice(0, lastBreak) : cut;
}

/** What the stored `columns` JSON holds. */
function storedColumns(value: unknown): SqlColumn[] {
  return value as SqlColumn[]; // written by `addTableFiles` (inspectCsv's output) and `editRow` (the edit's columns)
}

/**
 * Tables knowledge bases: CSV upload, the paged row view, SQL over all of a base's tables,
 * and the description an agent's `query_<name>` tool shows the model. Every SQL run goes
 * through the sandbox in `./index`.
 */
export class TablesService {
  constructor(private readonly repo = new KnowledgeRepository()) {}

  /**
   * Reads every CSV and every non-empty Excel sheet with DuckDB and stores them all as `ready`
   * tables, or none of them. A sheet becomes one table named from `<file>_<sheet>` and counts
   * as one file against the base's limits. No ingest job is queued: a table has no chunks.
   *
   * The reading happens first, outside the base's lock. Then, under the per-base lock, the
   * 20-file and 50 MB limits are checked against what is stored and the table names are
   * picked, so concurrent uploads to one base cannot both fit or claim one name.
   *
   * @param teamId - Isolation boundary.
   * @param userId - Uploader, or null for an API-key caller.
   * @param kb - The target base, already loaded for this team.
   * @param files - Uploaded files, at least one.
   * @returns The stored documents, in input order (a workbook's sheets in sheet order).
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for pasted text or a documents base.
   * @throws {ValidationError} A file that is not `.csv` or `.xlsx`.
   * @throws {AppError} 400 `KB_TABLES_LIMIT` when the base would hold over 20 files or 50 MB,
   *   or one sheet is over 10 MB as CSV.
   * @throws {AppError} 403 `FREE_PLAN_LIMIT` when a free-plan team would pass its table count or total size.
   * @throws {SqlError} 400 `CSV_UNREADABLE` for a file DuckDB or the Excel reader cannot read;
   *   503 `SQL_BUSY`.
   */
  async addTableFiles(teamId: string, userId: string | null, kb: KnowledgeBaseWithStats, files: IncomingDocument[]): Promise<KnowledgeDocumentDto[]> {
    assertTablesBase(kb);
    for (const f of files) {
      if (f.buffer === undefined) {
        throw new AppError(
          `"${kb.name}" is a tables base. Pasted text applies to documents bases only; upload a .csv or .xlsx file.`,
          400,
          'KB_KIND_MISMATCH',
        );
      }
      const ext = extensionOf(f.filename);
      if (ext !== '.csv' && ext !== '.xlsx') {
        throw new ValidationError(`"${f.filename}" is not supported in a tables base. Upload .csv or .xlsx files.`);
      }
    }

    // Cheap refusals first, before any file is read: this is a hint (the lock below decides),
    // but it spares converting and inspecting an upload that cannot fit.
    const stored = await this.repo.listDocuments(kb.id);
    const storedBytes = stored.reduce((n, d) => n + d.sizeBytes, 0);
    if (stored.length + files.length > MAX_TABLE_FILES || storedBytes + files.reduce((n, f) => n + f.sizeBytes, 0) > MAX_TABLES_TOTAL_BYTES) {
      throw limitError(stored.length, files.length, storedBytes + files.reduce((n, f) => n + f.sizeBytes, 0));
    }

    const items: UploadedTable[] = [];
    for (const f of files) {
      if (extensionOf(f.filename) === '.csv') {
        items.push({ label: f.filename, nameSource: f.filename, text: stripNul(f.buffer!.toString('utf8')), sizeBytes: f.sizeBytes });
        continue;
      }
      const sheets = await xlsxToCsvs(teamId, f.buffer!, MAX_TABLE_FILES - stored.length - items.length + 1);
      if (sheets.length === 0) throw new SqlError('CSV_UNREADABLE', `"${f.filename}" has no sheet with data.`);
      const stem = f.filename.replace(/\.[^.]*$/, '');
      for (const s of sheets) {
        items.push({ label: `${f.filename} (${s.sheet})`, nameSource: `${stem}_${s.sheet}.csv`, text: s.csv, sizeBytes: Buffer.byteLength(s.csv) });
      }
      const itemBytes = items.reduce((n, i) => n + i.sizeBytes, 0);
      if (stored.length + items.length > MAX_TABLE_FILES || storedBytes + itemBytes > MAX_TABLES_TOTAL_BYTES) {
        throw limitError(stored.length, items.length, storedBytes + itemBytes);
      }
    }
    for (const item of items) {
      if (item.sizeBytes > MAX_DOCUMENT_BYTES) {
        throw new AppError(`"${item.label}" is larger than 10 MB as CSV.`, 400, 'KB_TABLES_LIMIT');
      }
    }
    const inspected: InspectResult[] = [];
    for (const item of items) inspected.push(await inspectCsv(teamId, item.text));

    const created = await this.repo.withTablesBaseLock(kb.id, async (scope) => {
      const existing = await scope.listDocuments();
      const bytes = existing.reduce((n, d) => n + d.sizeBytes, 0) + items.reduce((n, i) => n + i.sizeBytes, 0);
      if (existing.length + items.length > MAX_TABLE_FILES || bytes > MAX_TABLES_TOTAL_BYTES) {
        throw limitError(existing.length, items.length, bytes);
      }
      await assertWithinAllowance(teamId, 'spreadsheetFiles', items.length, kb.id);
      await assertSpreadsheetBytesAllowed(teamId, items.reduce((n, i) => n + i.sizeBytes, 0));
      const taken = new Set(existing.map((d) => d.tableName).filter((n): n is string => n !== null));
      const startedAt = Date.now();
      const prepared: Prisma.KnowledgeDocumentUncheckedCreateInput[] = items.map((item, i) => {
        const tableName = tableNameFromFilename(item.nameSource, taken);
        taken.add(tableName);
        const contentHash = createHash('sha256').update(item.text).digest('hex');
        return {
          teamId,
          knowledgeBaseId: kb.id,
          filename: item.label,
          mimeType: 'text/csv',
          sizeBytes: item.sizeBytes,
          text: item.text,
          contentHash,
          status: 'ready',
          indexedHash: contentHash,
          tableName,
          columns: inspected[i].columns as unknown as Prisma.InputJsonValue,
          rowCount: inspected[i].rowCount,
          sampleRows: inspected[i].sampleRows as Prisma.InputJsonValue,
          createdBy: userId,
          // Stamp each file so upload order survives (the tool lists tables in it).
          createdAt: new Date(startedAt + i),
        };
      });
      return scope.createDocuments(prepared);
    });
    return created.map(toDocumentDto);
  }

  /**
   * Adds, changes or removes one row of a table. The CSV is rewritten in a sandboxed runner
   * (see {@link applyRowEdit}) and `text`, `contentHash`, `indexedHash`, `sizeBytes`,
   * `rowCount`, `sampleRows` and `columns` (a whole-number column sent a decimal is widened to
   * DOUBLE) are stored in one update that only succeeds while the table
   * still has the `contentHash` the caller saw. The rewrite runs before the base's lock; the
   * size check and the conditional update run under it, so two writers cannot both win.
   *
   * @param teamId - Isolation boundary.
   * @param kbId - Base id.
   * @param docId - The table's document id.
   * @param expectedHash - The `contentHash` the caller last saw.
   * @param edit - The change; `rowNumber` is 0-based. NUL characters are dropped from string values.
   * @returns The updated document.
   * @throws {NotFoundError} The base or table is not this team's, or `rowNumber` is past the last row.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a documents base; 400 `KB_TABLES_LIMIT`
   *   when the edited table would pass 10 MB or the base 50 MB.
   * @throws {ConflictError} 409 `TABLE_CHANGED` when `expectedHash` is not the current hash.
   * @throws {SqlError} 400 `ROW_INVALID` for an unknown column or a value the column cannot
   *   hold; runner errors such as 503 `SQL_BUSY`.
   */
  async editRow(teamId: string, kbId: string, docId: string, expectedHash: string, edit: RowEdit): Promise<KnowledgeDocumentDto> {
    assertTablesBase(await this.loadBase(teamId, kbId));
    const changed = () => new ConflictError('TABLE_CHANGED', 'The table changed since you loaded it. Reload it and try again.');
    // The sandbox job runs before the lock, so a queued writer holds no DB connection while it
    // waits. Correctness does not depend on the order: the final update only succeeds while the
    // table still has `expectedHash`, so of two edits from one hash exactly one is stored.
    // The CSV text is read only once the job holds a runner slot (a queued edit holds none),
    // and only while the table still has `expectedHash`.
    const doc = await this.repo.findDocumentMeta(teamId, docId);
    if (!doc || doc.knowledgeBaseId !== kbId || doc.tableName === null) throw new NotFoundError('Document not found.');
    if (doc.contentHash !== expectedHash) throw changed();
    if (edit.op !== 'add' && edit.rowNumber! >= (doc.rowCount ?? 0)) throw new NotFoundError(`Row ${edit.rowNumber} not found.`);
    // Postgres cannot store NUL in the table's text or sample rows.
    if (edit.values) {
      edit = { ...edit, values: Object.fromEntries(Object.entries(edit.values).map(([k, v]) => [k, typeof v === 'string' ? stripNul(v) : v])) };
    }

    const edited = await applyRowEdit(
      teamId,
      async () => {
        const current = await this.repo.findTableText(teamId, docId, expectedHash);
        if (!current) throw changed();
        return current.text;
      },
      storedColumns(doc.columns),
      edit,
    );
    const sizeBytes = Buffer.byteLength(edited.csv);
    const contentHash = createHash('sha256').update(edited.csv).digest('hex');
    const row = await this.repo.withTablesBaseLock(kbId, async (scope) => {
      const others = (await scope.listDocuments()).filter((d) => d.id !== docId).reduce((n, d) => n + d.sizeBytes, 0);
      if (sizeBytes > MAX_DOCUMENT_BYTES || others + sizeBytes > MAX_TABLES_TOTAL_BYTES) {
        throw new AppError('This change would make the table larger than 10 MB, or the base larger than 50 MB.', 400, 'KB_TABLES_LIMIT');
      }
      const updated = await scope.updateTableIfHash(docId, expectedHash, {
        text: edited.csv,
        contentHash,
        indexedHash: contentHash,
        sizeBytes,
        rowCount: edited.rowCount,
        sampleRows: edited.sampleRows as Prisma.InputJsonValue,
        columns: edited.columns as unknown as Prisma.InputJsonValue,
      });
      if (!updated) throw changed();
      return updated;
    });
    return toDocumentDto(row);
  }

  /**
   * One page of a table's rows, read through the sandboxed runner.
   *
   * @param teamId - Isolation boundary.
   * @param kbId - Base id.
   * @param docId - The table's document id.
   * @param limit - Rows per page, 1 to 200.
   * @param offset - Rows to skip.
   * @returns Columns, the page's rows, the table's total `rowCount`, `truncated` (more rows follow)
   *   and the table's `contentHash`, which a row edit sends back as `expectedHash`.
   * @throws {NotFoundError} The base or document is not this team's, or the document is in another base.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a documents base.
   * @throws {SqlError} From the runner, e.g. 503 `SQL_BUSY`.
   */
  async rows(teamId: string, kbId: string, docId: string, limit: number, offset: number): Promise<SqlResult & { contentHash: string }> {
    const kb = await this.loadBase(teamId, kbId);
    assertTablesBase(kb);
    const doc = await this.repo.findDocumentMeta(teamId, docId);
    if (!doc || doc.knowledgeBaseId !== kbId || doc.tableName === null) throw new NotFoundError('Document not found.');
    const name = doc.tableName;
    // Numbered in file order the same way the row editor numbers rows, then sorted by that
    // number, so row `offset + i` of a page is the row an edit of that number changes. A row
    // edit never renames a column, so the names read here are the ones the text will have.
    const pos = `"${positionColumnName(storedColumns(doc.columns).map((c) => c.name))}"`;
    const sql = `SELECT * EXCLUDE (${pos}) FROM (SELECT row_number() OVER () - 1 AS ${pos}, * FROM "${name}") ORDER BY ${pos}`;
    // The text is read once a slot is held, in one read with its hash and column types: an edit
    // that widened a column while this request waited is read with the widened type (an older
    // BIGINT would round its 44.5 to 45), and the hash returned is the one of the text shown.
    let contentHash = doc.contentHash;
    const load = async (): Promise<SandboxTable[]> => {
      const current = await this.repo.findTableText(teamId, docId);
      if (!current) throw new NotFoundError('Document not found.');
      contentHash = current.contentHash;
      return [{ name, columns: storedColumns(current.columns), csv: current.text }];
    };
    const page = await runSandboxedSql(teamId, load, sql, { maxRows: limit, offset });
    return { ...page, contentHash };
  }

  /**
   * Runs the caller's SQL over all of a base's tables: the API route and an agent's
   * `query_<name>` tool. The base is checked first; its tables' CSV text is read only once the
   * query holds a SQL slot, so a request waiting in the queue holds none of it.
   *
   * @param teamId - Isolation boundary.
   * @param kbId - Base id.
   * @param sql - One `SELECT` / `WITH … SELECT` statement.
   * @returns Up to 200 rows; see {@link SqlResult}.
   * @throws {NotFoundError} The base is not this team's.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a documents base.
   * @throws {SqlError} `SQL_NOT_SELECT`, `SQL_ERROR`, `SQL_TOO_LARGE`, `SQL_TIMEOUT` or
   *   `SQL_BUSY` (the wait queue is full, or no slot freed up in time).
   */
  async query(teamId: string, kbId: string, sql: string): Promise<SqlResult> {
    assertTablesBase(await this.loadBase(teamId, kbId));
    return runSandboxedSql(teamId, async () => (await this.repo.listTableDocuments(kbId)).map((d) => this.toTable(d)), sql);
  }

  /**
   * The text an agent's `query_<name>` tool shows the model: one block per table with its
   * row count, columns and types, and up to three sample rows as compact JSON arrays. The
   * sample rows are the ones stored at upload and refreshed on every row edit, so this runs
   * no SQL; a table stored before they existed shows none. Over 8 000 characters the sample
   * rows go first, then the text is cut at the last whole line. It reads the tables' metadata
   * only, never their CSV text: it runs at the start of every agent run, with no SQL slot held.
   *
   * @param teamId - Isolation boundary.
   * @param kbId - Base id.
   * @returns The description; empty when the base has no tables yet.
   * @throws {NotFoundError} The base is not this team's.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a documents base.
   */
  async describeForTool(teamId: string, kbId: string): Promise<string> {
    assertTablesBase(await this.loadBase(teamId, kbId));
    const blocks: Array<{ head: string; samples: string }> = [];
    for (const doc of await this.repo.listTableMeta(kbId)) {
      const columns = storedColumns(doc.columns);
      const sample = Array.isArray(doc.sampleRows) ? (doc.sampleRows as unknown[][]) : [];
      blocks.push({
        head: `Table ${doc.tableName} (${doc.rowCount} rows)\nColumns: ${columns.map((c) => `${c.name} ${c.type}`).join(', ')}`,
        samples: ['Sample rows:', ...sample.map((r) => JSON.stringify(r))].join('\n'),
      });
    }
    const full = blocks.map((b) => `${b.head}\n${b.samples}`).join('\n\n');
    if (full.length <= MAX_TABLES_DESCRIPTION_CHARS) return full;
    return cutAtLine(blocks.map((b) => b.head).join('\n\n'), MAX_TABLES_DESCRIPTION_CHARS);
  }

  private async loadBase(teamId: string, kbId: string): Promise<KnowledgeBaseWithStats> {
    const kb = await this.repo.findById(teamId, kbId);
    if (!kb) throw new NotFoundError('Knowledge base not found.');
    return kb;
  }

  private toTable(doc: { tableName: string | null; text: string; columns: unknown }): SandboxTable {
    return { name: doc.tableName!, csv: doc.text, columns: storedColumns(doc.columns) };
  }
}
