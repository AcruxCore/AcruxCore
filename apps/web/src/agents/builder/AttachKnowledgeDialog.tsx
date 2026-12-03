import { useState } from 'react';
import type { KnowledgeBase } from '@/api';
import { chunkStrategyLabel } from '@/knowledge/knowledge-format';
import { KnowledgeBaseDialog } from '@/knowledge/KnowledgeBaseDialog';
import { Badge, Button, Dialog, DialogFooter } from '@/ui';

export interface AttachKnowledgeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every base of the team; attached ones are left out of the list. */
  bases: KnowledgeBase[];
  attachedIds: string[];
  /** Called with the base to attach: one picked from the list, or one just created. */
  onAttach: (kb: KnowledgeBase) => void;
}

/**
 * Picks a base to attach to the agent, or creates one without leaving the builder: "New
 * knowledge base" opens the base dialog, and the base it creates is attached on save.
 */
export function AttachKnowledgeDialog({ open, onOpenChange, bases, attachedIds, onAttach }: AttachKnowledgeDialogProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const available = bases.filter((b) => !attachedIds.includes(b.id));

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange} title="Attach a knowledge base" description="The agent gets one tool per base: search for documents, SQL for tables.">
        {available.length === 0 ? (
          <p className="text-[12.5px] text-muted">
            {bases.length === 0 ? 'The team has no knowledge bases yet.' : 'Every knowledge base is already attached.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {available.map((kb) => (
              <li key={kb.id}>
                <button
                  type="button"
                  onClick={() => {
                    onAttach(kb);
                    onOpenChange(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-lg border border-line bg-bg px-3 py-2.5 text-left transition-colors hover:bg-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink">{kb.name}</span>
                    <span className="mt-0.5 block truncate text-[12px] text-faint">
                      {kb.kind === 'tables'
                        ? `${kb.documentCount} ${kb.documentCount === 1 ? 'table' : 'tables'}`
                        : `${kb.documentCount} ${kb.documentCount === 1 ? 'document' : 'documents'} · ${chunkStrategyLabel(kb.chunkStrategy)}`}
                    </span>
                  </span>
                  <Badge tone="muted">{kb.kind === 'tables' ? 'Tables' : 'Documents'}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => {
              onOpenChange(false);
              setCreateOpen(true);
            }}
          >
            New knowledge base
          </Button>
        </DialogFooter>
      </Dialog>
      <KnowledgeBaseDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={onAttach} />
    </>
  );
}
