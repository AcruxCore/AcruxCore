import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useKnowledgeBases } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Empty, PageSpinner } from '@/ui';
import type { KnowledgeBase } from '@/api';
import { KnowledgeBaseDialog } from './KnowledgeBaseDialog';
import { chunkStrategyLabel } from './knowledge-format';

/**
 * @param kb - A knowledge base.
 * @returns Its contents and how they are split: e.g. `4 documents · 31 chunks · Markdown headings`, or `2 tables`.
 */
function contentsLine(kb: KnowledgeBase): string {
  if (kb.kind === 'tables') return `${kb.documentCount} ${kb.documentCount === 1 ? 'table' : 'tables'}`;
  return `${kb.documentCount} ${kb.documentCount === 1 ? 'document' : 'documents'} · ${kb.chunkCount} chunks · ${chunkStrategyLabel(kb.chunkStrategy)}`;
}

/** The team's knowledge bases: documents an agent can search and tables it can query. */
export function KnowledgeListPage() {
  const { canWrite } = useAuth();
  const { data, isLoading, isError } = useKnowledgeBases();
  const [dialogOpen, setDialogOpen] = useState(false);
  const bases = data ?? [];

  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-center gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight">Knowledge</h1>
          <p className="mt-1 text-[13px] text-muted">Upload documents or tables once. Any agent you attach a base to can search or query it.</p>
        </div>
        {canWrite && (
          <Button variant="primary" className="ml-auto flex-none whitespace-nowrap" onClick={() => setDialogOpen(true)}>
            New knowledge base
          </Button>
        )}
      </header>

      {isLoading ? (
        <PageSpinner />
      ) : isError ? (
        <Empty title="Couldn't load knowledge bases" description="Please try again." />
      ) : bases.length === 0 ? (
        <Empty
          title="No knowledge bases yet"
          description="Create one, add documents (.txt, .md, .pdf, .docx) or tables (.csv, .xlsx), then attach it to an agent."
          action={
            canWrite ? (
              <Button variant="primary" onClick={() => setDialogOpen(true)}>
                New knowledge base
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="overflow-hidden rounded-xl border border-line">
          {bases.map((kb) => (
            <li key={kb.id} className="border-b border-line-soft bg-surface last:border-b-0">
              <Link to={`/knowledge/${kb.id}`} className="flex items-start gap-4 px-4 py-3.5 transition-colors hover:bg-elevated">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium text-ink">{kb.name}</p>
                  {kb.description && <p className="mt-0.5 truncate text-[12.5px] text-muted">{kb.description}</p>}
                  <p className="mt-0.5 truncate text-[12px] text-faint">
                    {contentsLine(kb)} · updated {timeAgo(kb.updatedAt)}
                  </p>
                </div>
                <div className="mt-0.5 flex flex-none gap-1.5">
                  <Badge tone="default">{kb.kind === 'tables' ? 'Tables' : 'Documents'}</Badge>
                  {kb.embeddingModel && <Badge tone="muted">{kb.embeddingModel}</Badge>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <KnowledgeBaseDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
}
