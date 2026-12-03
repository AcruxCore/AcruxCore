import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  useDeleteChunk,
  useDocument,
  useDocumentChunks,
  useKnowledgeBase,
  useUpdateChunk,
  useUpdateDocument,
} from '@/api';
import type { KnowledgeChunk } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { Badge, Button, Empty, Input, PageSpinner, Textarea, useToast } from '@/ui';
import { documentStatusView } from './knowledge-format';

/** One document of a documents base: rename it, edit its text and fix single chunks. */
export function DocumentPage() {
  const { id = '', docId = '' } = useParams();
  const toast = useToast();
  const { canWrite } = useAuth();
  const kb = useKnowledgeBase(id);
  const doc = useDocument(id, docId);
  const busy = doc.data?.status === 'pending' || doc.data?.status === 'processing';
  const chunks = useDocumentChunks(id, docId, busy);
  const update = useUpdateDocument(id, docId);
  const [filename, setFilename] = useState('');
  const [text, setText] = useState('');
  const loaded = doc.data;
  const wasBusy = useRef(false);

  // One last read when a re-embed finishes, so the new chunks show without a reload.
  useEffect(() => {
    if (wasBusy.current && !busy) void chunks.refetch();
    wasBusy.current = busy;
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // The server copy the fields last followed, to tell an unsaved edit from a stale value.
  const seen = useRef<{ id: string; filename: string; text: string } | null>(null);

  // Follow the server copy whenever it changes (first load, a save, a re-embed finishing), but
  // only in a field the person has not edited: any save changes updatedAt, so renaming would
  // otherwise wipe unsaved text edits, and saving the text an unsaved name.
  useEffect(() => {
    if (!loaded) return;
    const prev = seen.current;
    const fresh = !prev || prev.id !== loaded.id;
    setFilename((f) => (fresh || f === prev.filename || f.trim() === loaded.filename ? loaded.filename : f));
    setText((t) => (fresh || t === prev.text ? loaded.text : t));
    seen.current = { id: loaded.id, filename: loaded.filename, text: loaded.text };
  }, [loaded?.updatedAt, loaded?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (doc.isLoading) return <PageSpinner />;
  // A failed poll keeps the data it already has; only a page that never loaded is "not found".
  if (!loaded) {
    return <Empty title="Document not found" description="It may have been deleted." action={<Link to={`/knowledge/${id}`}>Back to the knowledge base</Link>} />;
  }

  const status = documentStatusView(loaded.status);
  const textChanged = text !== loaded.text;
  const nameChanged = filename.trim() !== loaded.filename && filename.trim() !== '';

  async function save(body: { filename?: string; text?: string }, done: string) {
    try {
      await update.mutateAsync(body);
      toast.success(done);
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <header>
        <Link to={`/knowledge/${id}`} className="text-[12.5px] text-faint hover:text-ink">
          ← {kb.data?.name ?? 'Knowledge base'}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          {canWrite ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (nameChanged) void save({ filename: filename.trim() }, 'File name saved');
              }}
            >
              <Input aria-label="File name" className="w-72 font-mono" readOnly={busy} value={filename} onChange={(e) => setFilename(e.target.value)} />
              <Button type="submit" size="sm" disabled={!nameChanged || update.isPending || busy}>
                Rename
              </Button>
            </form>
          ) : (
            <h1 className="font-mono text-[18px] font-semibold">{loaded.filename}</h1>
          )}
          <Badge tone={status.tone} dot={busy}>
            {status.label}
          </Badge>
        </div>
        {loaded.error && <p className="mt-1 text-[12.5px] text-danger">{loaded.error}</p>}
        {loaded.searchUsesPreviousVersion && (
          <p className="mt-1 text-[12.5px] text-muted">Search still uses the previous version.</p>
        )}
      </header>

      <section className="flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold">Text</h2>
        <Textarea
          aria-label="Document text"
          rows={14}
          className="font-mono text-[12.5px]"
          value={text}
          readOnly={!canWrite || busy}
          onChange={(e) => setText(e.target.value)}
        />
        {canWrite && (
          <div className="flex flex-col items-start gap-2">
            <Button variant="primary" disabled={!textChanged || busy || update.isPending} onClick={() => void save({ text }, 'Text saved. The document is being embedded again.')}>
              {update.isPending ? 'Saving…' : 'Save text'}
            </Button>
            <p className="text-[12.5px] text-muted">
              Saving splits the document again and re-embeds it. Edits made to single chunks below are replaced.
            </p>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold">Chunks</h2>
        {chunks.isLoading ? (
          <PageSpinner />
        ) : (chunks.data ?? []).length === 0 ? (
          <Empty title="No chunks" description={busy ? 'The document is still being split.' : 'This document has no chunks.'} />
        ) : (
          <ol className="flex flex-col gap-2">
            {(chunks.data ?? []).map((c) => (
              <ChunkRow key={c.id} kbId={id} docId={docId} chunk={c} canWrite={canWrite} busy={busy} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

/** One chunk with inline edit and a confirmed delete. */
function ChunkRow({ kbId, docId, chunk, canWrite, busy }: { kbId: string; docId: string; chunk: KnowledgeChunk; canWrite: boolean; busy: boolean }) {
  const toast = useToast();
  const update = useUpdateChunk(kbId, docId);
  const remove = useDeleteChunk(kbId, docId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(chunk.content);
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <li className="rounded-lg border border-line bg-surface px-3 py-2.5">
      <div className="flex items-center gap-2 text-[12px] text-faint">
        <span className="tabular-nums">#{chunk.position + 1}</span>
        <span className="tabular-nums">{chunk.tokenCount} tokens</span>
        {chunk.edited && <Badge tone="muted">edited</Badge>}
        {canWrite && !editing && (
          <span className="ml-auto flex gap-1">
            <Button size="sm" variant="ghost" aria-label="Edit chunk" disabled={busy} onClick={() => { setDraft(chunk.content); setEditing(true); }}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" aria-label="Delete chunk" disabled={busy} onClick={() => setConfirmOpen(true)}>
              Delete
            </Button>
          </span>
        )}
      </div>
      {editing ? (
        <div className="mt-2 flex flex-col gap-2">
          <Textarea aria-label="Chunk text" rows={6} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="primary"
              aria-label="Save chunk"
              disabled={update.isPending || !draft.trim() || draft === chunk.content}
              onClick={async () => {
                try {
                  await update.mutateAsync({ chunkId: chunk.id, content: draft });
                  setEditing(false);
                } catch (err) {
                  toast.error((err as Error).message);
                }
              }}
            >
              {update.isPending ? 'Saving…' : 'Save'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap text-[13px] text-ink">{chunk.content}</p>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Delete chunk #${chunk.position + 1}?`}
        description="Agents stop finding this passage. Saving the document text later brings it back."
        confirmLabel="Delete chunk"
        pending={remove.isPending}
        onConfirm={async () => {
          try {
            await remove.mutateAsync(chunk.id);
            setConfirmOpen(false);
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </li>
  );
}
