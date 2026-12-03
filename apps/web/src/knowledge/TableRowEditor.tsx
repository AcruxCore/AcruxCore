import { Fragment, useEffect, useRef, useState } from 'react';
import { ApiError, TABLE_PAGE_SIZE, useEditTableRow, useTableRows } from '@/api';
import type { KnowledgeDocument, RowChange, SqlColumn } from '@/api';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { Button, IconButton, Input, PageSpinner, PencilIcon, TrashIcon, useToast } from '@/ui';
import { formatCell } from './knowledge-format';

export interface TableRowEditorProps {
  kbId: string;
  /** The table's document; its `id` addresses the rows routes. */
  table: KnowledgeDocument;
  /** Shows add, edit and delete; viewers get the grid only. */
  canWrite: boolean;
}

/** What the person is typing: the row being edited (or `new`) and each column's text. */
interface Draft {
  rowNumber: number | 'new';
  values: Record<string, string>;
  /** The values as loaded, so only changed columns are sent. Empty for a new row. */
  original: Record<string, string>;
  /** Columns whose loaded text may be cut, so they cannot be edited or sent. */
  locked: string[];
}

/** The rows view cuts text at this many characters; a cell this long may not be whole. */
const CUT_AT = 500;
const CUT_HINT = `Longer than ${CUT_AT} characters. Change it in the file and upload it again.`;

const RELOADED = 'Someone else changed this table; it has been reloaded.';

/**
 * A table's rows, 50 to a page, with add, inline edit and delete. Every change sends the
 * hash of the page it was made on; when another editor changed the table first, the server
 * answers 409 `TABLE_CHANGED` and the grid reloads instead of writing to a row that may have
 * moved.
 */
export function TableRowEditor({ kbId, table, canWrite }: TableRowEditorProps) {
  const toast = useToast();
  const [offset, setOffset] = useState(0);
  const rows = useTableRows(kbId, table.id, offset);
  const edit = useEditTableRow(kbId, table.id);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<number | null>(null);
  // A ref, not `edit.isPending`: two Enter presses can both fire before React re-renders with
  // the pending state, and the second save would carry the same expectedHash and get 409.
  const saving = useRef(false);
  const emptyPage = !!rows.data && rows.data.rows.length === 0 && offset > 0;

  // Deleting the only row of the last page leaves an empty page: show the one before it.
  useEffect(() => {
    if (emptyPage) setOffset((o) => Math.max(0, o - TABLE_PAGE_SIZE));
  }, [emptyPage]);

  if (rows.isLoading) return <PageSpinner />;
  if (!rows.data) return <p className="text-[12.5px] text-danger">{rows.error?.message ?? 'Could not load the rows.'}</p>;
  const page = rows.data;
  const columns = page.columns;
  const hash = page.contentHash;

  function startEdit(rowNumber: number | 'new', cells: unknown[] | null) {
    const values = Object.fromEntries(columns.map((c, i) => [c.name, cells ? formatCell(cells[i]) : '']));
    // Saving a cut cell would replace the full stored text with the cut one.
    const locked = cells ? columns.filter((_, i) => typeof cells[i] === 'string' && (cells[i] as string).length >= CUT_AT).map((c) => c.name) : [];
    setDraft({ rowNumber, values, original: cells ? values : {}, locked });
    setRowError(null);
    setNotice(null);
  }

  async function apply(change: RowChange, done: string): Promise<boolean> {
    setRowError(null);
    setNotice(null);
    try {
      await edit.mutateAsync(change);
      toast.success(done);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TABLE_CHANGED') {
        // A new row has no row number to go stale, so it is kept for another Save; an edit
        // is dropped because its row may have moved.
        if (change.op !== 'add') setDraft(null);
        setToDelete(null);
        setNotice(RELOADED);
        void rows.refetch();
      } else if (change.op === 'delete') {
        toast.error((err as Error).message);
      } else {
        setRowError((err as Error).message);
      }
      return false;
    }
  }

  async function saveDraft() {
    if (!draft || saving.current) return;
    saving.current = true;
    try {
      if (draft.rowNumber === 'new') {
        if (await apply({ op: 'add', values: draft.values, expectedHash: hash }, 'Row added at the end of the table')) setDraft(null);
        return;
      }
      const changed = Object.fromEntries(Object.entries(draft.values).filter(([k, v]) => v !== draft.original[k] && !draft.locked.includes(k)));
      if (Object.keys(changed).length === 0) {
        setDraft(null);
        return;
      }
      if (await apply({ op: 'update', rowNumber: draft.rowNumber, values: changed, expectedHash: hash }, 'Row saved')) setDraft(null);
    } finally {
      saving.current = false;
    }
  }

  const span = columns.length + (canWrite ? 2 : 1);
  const errorRow = rowError && (
    <tr className="bg-surface">
      <td colSpan={span} className="px-3 pb-2 text-[12px] text-danger">
        {rowError}
      </td>
    </tr>
  );
  const first = page.rowCount === 0 ? 0 : offset + 1;
  const last = offset + page.rows.length;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <p className="text-[12.5px] text-muted tabular-nums">
          {page.rowCount === 0 ? 'No rows' : `Rows ${first}–${last} of ${page.rowCount}`}
        </p>
        {canWrite && (
          <Button size="sm" className="ml-auto" disabled={draft?.rowNumber === 'new'} onClick={() => startEdit('new', null)}>
            Add row
          </Button>
        )}
      </div>
      {notice && (
        <p role="status" className="rounded-md border border-warn/45 bg-warn/10 px-3 py-2 text-[12.5px] text-warn">
          {notice}
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-[12.5px]">
          <thead className="bg-elevated text-left text-[12px] text-faint">
            <tr>
              <th className="w-12 px-3 py-2 text-right font-medium">#</th>
              {columns.map((c) => (
                <th key={c.name} className="whitespace-nowrap px-3 py-2 font-medium">
                  <span className="text-muted">{c.name}</span> <span className="font-mono text-[11px]">{c.type}</span>
                </th>
              ))}
              {canWrite && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody>
            {draft?.rowNumber === 'new' && (
              <>
                <EditRow label="New row" columns={columns} draft={draft} onDraft={setDraft} onSave={saveDraft} onCancel={() => setDraft(null)} pending={edit.isPending} />
                {errorRow}
              </>
            )}
            {page.rows.map((cells, i) => {
              const rowNumber = offset + i;
              const label = `Row ${rowNumber + 1}`;
              if (draft?.rowNumber === rowNumber) {
                return (
                  <Fragment key={rowNumber}>
                    <EditRow label={label} columns={columns} draft={draft} onDraft={setDraft} onSave={saveDraft} onCancel={() => setDraft(null)} pending={edit.isPending} />
                    {errorRow}
                  </Fragment>
                );
              }
              return (
                <tr key={rowNumber} aria-label={label} className="border-t border-line-soft bg-surface align-top">
                  <td className="px-3 py-2 text-right tabular-nums text-faint">{rowNumber + 1}</td>
                  {cells.map((cell, j) => (
                    <td key={columns[j]?.name ?? j} className="max-w-[320px] truncate px-3 py-2 text-ink" title={formatCell(cell)}>
                      {cell === null ? <span className="text-faint">empty</span> : formatCell(cell)}
                    </td>
                  ))}
                  {canWrite && (
                    <td className="whitespace-nowrap px-2 py-1 text-right">
                      <IconButton aria-label={`Edit row ${rowNumber + 1}`} onClick={() => startEdit(rowNumber, cells)}>
                        <PencilIcon />
                      </IconButton>
                      <IconButton aria-label={`Delete row ${rowNumber + 1}`} tone="danger" onClick={() => setToDelete(rowNumber)}>
                        <TrashIcon />
                      </IconButton>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {page.rowCount > TABLE_PAGE_SIZE && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - TABLE_PAGE_SIZE))}>
            Previous
          </Button>
          <Button size="sm" variant="ghost" disabled={!page.truncated} onClick={() => setOffset(offset + TABLE_PAGE_SIZE)}>
            Next
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(o) => !o && setToDelete(null)}
        title={`Delete row ${(toDelete ?? 0) + 1}?`}
        description="The row is removed from the table, and agents stop seeing it. This cannot be undone."
        confirmLabel="Delete row"
        pending={edit.isPending}
        onConfirm={async () => {
          if (toDelete === null) return;
          if (await apply({ op: 'delete', rowNumber: toDelete, expectedHash: hash }, 'Row deleted')) setToDelete(null);
        }}
      />
    </div>
  );
}

interface EditRowProps {
  label: string;
  columns: SqlColumn[];
  draft: Draft;
  onDraft: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
  pending: boolean;
}

/** A row turned into inputs, one per column. An empty input stores an empty cell. */
function EditRow({ label, columns, draft, onDraft, onSave, onCancel, pending }: EditRowProps) {
  return (
    <tr aria-label={label} className="border-t border-line-soft bg-elevated align-top">
      <td className="px-3 py-2 text-right tabular-nums text-faint">{draft.rowNumber === 'new' ? 'new' : draft.rowNumber + 1}</td>
      {columns.map((c) => {
        const locked = draft.locked.includes(c.name);
        return (
          <td key={c.name} className="px-1.5 py-1.5">
            <Input
              aria-label={c.name}
              value={draft.values[c.name] ?? ''}
              readOnly={locked}
              className="min-w-[96px] py-1 text-[12.5px] read-only:opacity-60"
              onChange={(e) => onDraft({ ...draft, values: { ...draft.values, [c.name]: e.target.value } })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onSave();
                if (e.key === 'Escape') onCancel();
              }}
            />
            {locked && <p className="mt-1 max-w-[220px] text-[11.5px] text-faint">{CUT_HINT}</p>}
          </td>
        );
      })}
      <td className="whitespace-nowrap px-2 py-1.5 text-right">
        <Button size="sm" variant="primary" disabled={pending} onClick={onSave}>
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </td>
    </tr>
  );
}
