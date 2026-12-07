import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDeleteDocument, useDeleteKnowledgeBase, useKbSearch, useKnowledgeBase, useKnowledgeDocuments, useReprocessDocument } from '@/api';
import type { KnowledgeBase, KnowledgeDocument } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Empty, IconButton, Input, PageSpinner, TrashIcon, useToast } from '@/ui';
import { KnowledgeBaseDialog } from './KnowledgeBaseDialog';
import { canReprocess, chunkStrategyLabel, documentCountLine, documentStatusView, formatBytes, hasSearchableDocuments } from './knowledge-format';
import { SearchResults } from './SearchResults';
import { TablesPanel } from './TablesPanel';
import { UploadArea } from './UploadArea';
import { NeedsTextHelp, WebsitePanel } from './WebsitePanel';

/**
 * @param base - A knowledge base.
 * @returns The line under its name: the model and chunking for documents, the table count for tables.
 */
function settingsLine(base: KnowledgeBase): string {
  if (base.kind === 'tables') return `Tables queried with SQL · ${base.documentCount} ${base.documentCount === 1 ? 'table' : 'tables'}`;
  const overlap = base.chunkStrategy === 'semantic' ? '' : `, ${base.chunkOverlap} overlap`;
  return `${base.embeddingModel} · ${base.dimensions} dimensions · ${chunkStrategyLabel(base.chunkStrategy)}, chunks of up to ${base.chunkSize} tokens${overlap}`;
}

/** One knowledge base: documents with an upload area and a search test box, or a tables base's tables. */
export function KnowledgeDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { canWrite } = useAuth();
  const kb = useKnowledgeBase(id);
  const docs = useKnowledgeDocuments(id);
  const countLine = docs.data ? documentCountLine(docs.data) : null;
  const removeBase = useDeleteKnowledgeBase();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  if (kb.isLoading) return <PageSpinner />;
  if (kb.isError || !kb.data) {
    return <Empty title="Knowledge base not found" description="It may have been deleted." action={<Link to="/knowledge">Back to knowledge</Link>} />;
  }
  const base = kb.data;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex items-start gap-4">
        <div className="min-w-0">
          <Link to="/knowledge" className="text-[12.5px] text-faint hover:text-ink">
            ← Knowledge
          </Link>
          <h1 className="mt-1 text-[22px] font-semibold tracking-tight">{base.name}</h1>
          {base.description && <p className="mt-1 text-[13px] text-muted">{base.description}</p>}
          <p className="mt-1 text-[12px] text-faint">{settingsLine(base)}</p>
        </div>
        {canWrite && (
          <div className="ml-auto flex flex-none gap-2">
            <Button size="sm" onClick={() => setEditOpen(true)}>
              Edit
            </Button>
            <Button size="sm" variant="danger" onClick={() => setDeleteOpen(true)}>
              Delete
            </Button>
          </div>
        )}
      </header>

      {base.kind === 'tables' ? (
        <TablesPanel kbId={id} canWrite={canWrite} />
      ) : (
        <>
          {canWrite && <UploadArea kbId={id} kind="documents" />}
          <WebsitePanel kbId={id} canWrite={canWrite} />

          <section className="flex flex-col gap-2">
            <div className="flex items-baseline gap-3">
              <h2 className="text-[15px] font-semibold">Documents</h2>
              {countLine && <span className="text-[12.5px] text-muted">{countLine}</span>}
            </div>
            {docs.isLoading ? (
              <PageSpinner />
            ) : (docs.data ?? []).length === 0 ? (
              <Empty title="No documents yet" description="Add a file, paste text, or add your website's sitemap to get started." />
            ) : (
              <DocumentsTable kbId={id} docs={docs.data ?? []} canWrite={canWrite} />
            )}
            {canWrite && <NeedsTextHelp kbId={id} docs={docs.data ?? []} />}
          </section>

          {canWrite && <SearchBox kbId={id} disabled={!hasSearchableDocuments(docs.data)} />}
        </>
      )}

      <KnowledgeBaseDialog open={editOpen} onOpenChange={setEditOpen} base={base} />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${base.name}?`}
        description="This deletes every document and chunk in it. Agents using it stop searching it. This cannot be undone."
        confirmLabel="Delete knowledge base"
        pending={removeBase.isPending}
        onConfirm={async () => {
          try {
            await removeBase.mutateAsync(id);
            toast.success('Knowledge base deleted');
            navigate('/knowledge');
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </div>
  );
}

function DocumentsTable({ kbId, docs, canWrite }: { kbId: string; docs: KnowledgeDocument[]; canWrite: boolean }) {
  const toast = useToast();
  const remove = useDeleteDocument(kbId);
  const reprocess = useReprocessDocument(kbId);
  const [toDelete, setToDelete] = useState<KnowledgeDocument | null>(null);

  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-[13px]">
        <thead className="bg-elevated text-left text-[12px] text-faint">
          <tr>
            <th className="px-4 py-2 font-medium">Document</th>
            <th className="px-4 py-2 font-medium">Status</th>
            <th className="px-4 py-2 text-right font-medium">Chunks</th>
            <th className="px-4 py-2 text-right font-medium">Size</th>
            <th className="px-4 py-2 font-medium">Added</th>
            {canWrite && <th className="px-4 py-2" />}
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => {
            const status = documentStatusView(d.status);
            return (
              <tr key={d.id} className="border-t border-line-soft bg-surface align-top">
                <td className="px-4 py-2.5">
                  <Link to={`/knowledge/${kbId}/documents/${d.id}`} className="font-mono text-[12.5px] text-ink hover:underline">
                    {d.filename}
                  </Link>
                  {d.sourceUrl && (
                    <a
                      href={d.sourceUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="mt-0.5 block max-w-[420px] truncate text-[12px] text-faint hover:text-ink hover:underline"
                    >
                      {d.sourceUrl}
                    </a>
                  )}
                  {d.status === 'needs_content' ? (
                    <p className="mt-1 text-[12px] text-muted">Send this page’s text through the API; see below.</p>
                  ) : (
                    d.error && <p className="mt-1 text-[12px] text-danger">{d.error}</p>
                  )}
                  {d.status === 'failed' && d.searchUsesPreviousVersion && (
                    <p className="mt-1 text-[12px] text-muted">Search still uses the previous version.</p>
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <Badge tone={status.tone} dot={d.status === 'processing' || d.status === 'pending'}>
                    {status.label}
                  </Badge>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{d.chunkCount}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted">{formatBytes(d.sizeBytes)}</td>
                <td className="px-4 py-2.5 text-muted">
                  {timeAgo(d.createdAt)}
                  {d.source === 'push' && <span className="block text-[12px] text-faint">Sent through the API</span>}
                </td>
                {canWrite && (
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    {canReprocess(d) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={reprocess.isPending}
                        onClick={() => reprocess.mutate(d.id, { onError: (err) => toast.error(err.message) })}
                      >
                        Retry
                      </Button>
                    )}
                    <IconButton aria-label={`Delete ${d.filename}`} tone="danger" onClick={() => setToDelete(d)}>
                      <TrashIcon />
                    </IconButton>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title={`Delete ${toDelete?.filename ?? 'document'}?`}
        description="Its chunks are removed too, so agents stop finding it."
        confirmLabel="Delete document"
        pending={remove.isPending}
        onConfirm={async () => {
          if (!toDelete) return;
          try {
            await remove.mutateAsync(toDelete.id);
            setToDelete(null);
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </div>
  );
}

/**
 * Runs a query against the base and shows the scored chunks, as an agent would see them.
 * Uses the server's default settings; the agent builder's Test box tries an agent's own.
 */
function SearchBox({ kbId, disabled }: { kbId: string; disabled: boolean }) {
  const search = useKbSearch(kbId);
  const [query, setQuery] = useState('');

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-[15px] font-semibold">Test a search</h2>
        <p className="mt-0.5 text-[12.5px] text-muted">See which chunks an agent would get for a question.</p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) search.mutate({ query: query.trim(), topK: 5 });
        }}
      >
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={disabled ? 'Add a document first' : 'How long do refunds take?'}
          aria-label="Search query"
          disabled={disabled}
        />
        <Button type="submit" variant="primary" disabled={disabled || search.isPending || !query.trim()}>
          {search.isPending ? 'Searching…' : 'Search'}
        </Button>
      </form>
      {search.isError && <p className="text-[12.5px] text-danger">{search.error.message}</p>}
      {search.data && <SearchResults result={search.data} />}
    </section>
  );
}
