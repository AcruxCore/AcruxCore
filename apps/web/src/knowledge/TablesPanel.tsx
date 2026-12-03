import { useState } from 'react';
import { useDeleteDocument, useKnowledgeDocuments, useTablesQuery } from '@/api';
import type { KnowledgeDocument, SqlResult } from '@/api';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { cn } from '@/lib/cn';
import { Button, Empty, Field, IconButton, PageSpinner, Textarea, TrashIcon, useToast } from '@/ui';
import { formatBytes, formatCell } from './knowledge-format';
import { TableRowEditor } from './TableRowEditor';
import { UploadArea } from './UploadArea';

export interface TablesPanelProps {
  kbId: string;
  /** Shows upload, delete and row editing; any role can read rows and run a query. */
  canWrite: boolean;
}

/**
 * A tables base's page body: upload CSV or Excel files, list the tables they became, open
 * one to page through and edit its rows, and try a SQL query the way an agent would.
 */
export function TablesPanel({ kbId, canWrite }: TablesPanelProps) {
  const toast = useToast();
  const docs = useKnowledgeDocuments(kbId);
  const remove = useDeleteDocument(kbId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<KnowledgeDocument | null>(null);
  const tables = docs.data ?? [];
  const open = tables.find((t) => t.id === openId) ?? null;

  return (
    <>
      {canWrite && <UploadArea kbId={kbId} kind="tables" />}

      <section className="flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold">Tables</h2>
        {docs.isLoading ? (
          <PageSpinner />
        ) : tables.length === 0 ? (
          <Empty title="No tables yet" description="Upload a .csv or .xlsx file to add one." />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full text-[13px]">
              <thead className="bg-elevated text-left text-[12px] text-faint">
                <tr>
                  <th className="px-4 py-2 font-medium">Table</th>
                  <th className="px-4 py-2 text-right font-medium">Rows</th>
                  <th className="px-4 py-2 text-right font-medium">Columns</th>
                  <th className="px-4 py-2 text-right font-medium">Size</th>
                  {canWrite && <th className="px-4 py-2" />}
                </tr>
              </thead>
              <tbody>
                {tables.map((t) => (
                  <tr key={t.id} className={cn('border-t border-line-soft align-top', t.id === openId ? 'bg-elevated' : 'bg-surface')}>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        className="font-mono text-[12.5px] text-ink hover:underline"
                        aria-expanded={t.id === openId}
                        onClick={() => setOpenId(t.id === openId ? null : t.id)}
                      >
                        {t.tableName ?? t.filename}
                      </button>
                      <p className="mt-0.5 text-[12px] text-faint">{t.filename}</p>
                      {t.error && <p className="mt-1 text-[12px] text-danger">{t.error}</p>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{t.rowCount ?? 0}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{t.columns?.length ?? 0}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-muted">{formatBytes(t.sizeBytes)}</td>
                    {canWrite && (
                      <td className="px-4 py-2.5 text-right">
                        <IconButton aria-label={`Delete ${t.tableName ?? t.filename}`} tone="danger" onClick={() => setToDelete(t)}>
                          <TrashIcon />
                        </IconButton>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {open && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <h2 className="font-mono text-[15px] font-semibold">{open.tableName}</h2>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpenId(null)}>
              Close
            </Button>
          </div>
          {/* Keyed on the table, so paging and drafts start over when another table opens. */}
          <TableRowEditor key={open.id} kbId={kbId} table={open} canWrite={canWrite} />
        </section>
      )}

      <QueryBox kbId={kbId} example={tables[0]?.tableName ?? null} />

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title={`Delete ${toDelete?.tableName ?? 'table'}?`}
        description="The table and all its rows are removed, so agents can no longer query it. This cannot be undone."
        confirmLabel="Delete table"
        pending={remove.isPending}
        onConfirm={async () => {
          if (!toDelete) return;
          try {
            await remove.mutateAsync(toDelete.id);
            if (toDelete.id === openId) setOpenId(null);
            setToDelete(null);
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </>
  );
}

/** Runs one SELECT over the base's tables, as the agent's `query_` tool would. */
function QueryBox({ kbId, example }: { kbId: string; example: string | null }) {
  const run = useTablesQuery(kbId);
  const [sql, setSql] = useState('');
  const disabled = example === null;

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-[15px] font-semibold">Try a query</h2>
        <p className="mt-0.5 text-[12.5px] text-muted">One SELECT over these tables, the same way an agent runs it. At most 200 rows come back.</p>
      </div>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (sql.trim()) run.mutate(sql);
        }}
      >
        <Field label="SQL" htmlFor="kb-sql">
          <Textarea
            id="kb-sql"
            rows={3}
            className="font-mono text-[12.5px]"
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            placeholder={disabled ? 'Upload a table first' : `SELECT * FROM ${example} LIMIT 10`}
            disabled={disabled}
          />
        </Field>
        <div>
          <Button type="submit" variant="primary" disabled={disabled || run.isPending || !sql.trim()}>
            {run.isPending ? 'Running…' : 'Run query'}
          </Button>
        </div>
      </form>
      {run.isError && <p className="text-[12.5px] text-danger">{run.error.message}</p>}
      {run.data && <ResultGrid result={run.data} />}
    </section>
  );
}

function ResultGrid({ result }: { result: SqlResult }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[12.5px] text-muted tabular-nums">
        {result.truncated ? `Showing ${result.rows.length} of ${result.rowCount} rows` : result.rowCount === 1 ? '1 row' : `${result.rowCount} rows`}
      </p>
      <div className="overflow-x-auto rounded-xl border border-line" data-testid="sql-result">
        <table className="w-full text-[12.5px]">
          <thead className="bg-elevated text-left text-[12px] text-faint">
            <tr>
              {result.columns.map((c, i) => (
                <th key={`${c.name}-${i}`} className="whitespace-nowrap px-3 py-2 font-medium">
                  <span className="text-muted">{c.name}</span> <span className="font-mono text-[11px]">{c.type}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((cells, i) => (
              <tr key={i} className="border-t border-line-soft bg-surface">
                {cells.map((cell, j) => (
                  <td key={j} className="max-w-[320px] truncate px-3 py-2 text-ink" title={formatCell(cell)}>
                    {cell === null ? <span className="text-faint">empty</span> : formatCell(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
