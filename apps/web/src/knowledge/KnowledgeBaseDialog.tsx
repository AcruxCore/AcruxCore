import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCreateKnowledgeBase, useModels, useUpdateKnowledgeBase } from '@/api';
import type { ChunkStrategy, CreateKnowledgeBaseInput, KnowledgeBase, KnowledgeBaseKind, UpdateKnowledgeBaseInput } from '@/api';
import { cn } from '@/lib/cn';
import { Button, Dialog, DialogFooter, Field, Input, Select, Textarea, useToast } from '@/ui';
import { noModelsOfKindHint } from '@/gateway/model-kind';
import { freeEmbeddingLabel } from '@/plan/free-embedding-label';
import { usePlan } from '@/plan/usePlan';
import { CHUNK_STRATEGY_OPTIONS } from './knowledge-format';

export interface KnowledgeBaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The base to edit; omit to create a new one. */
  base?: KnowledgeBase;
  /**
   * Called with a base this dialog created. When given, the dialog stays on the current page
   * (the agent builder attaches the base); without it, the dialog opens the new base's page.
   */
  onCreated?: (kb: KnowledgeBase) => void;
}

const KINDS: ReadonlyArray<{ value: KnowledgeBaseKind; title: string; detail: string }> = [
  { value: 'documents', title: 'Documents', detail: 'Files, text or a website, searched by meaning' },
  { value: 'tables', title: 'Tables', detail: 'Query CSV or Excel files with SQL' },
];

const DESCRIPTIONS: Record<KnowledgeBaseKind, string> = {
  documents: 'Files, pasted text and website pages you add are split into chunks and embedded, so an agent can search them.',
  tables: 'Each CSV file or Excel sheet becomes a table that an agent can query with SQL.',
};

/**
 * Creates or edits a knowledge base. The kind is chosen once, at creation. The embedding
 * model is locked once the base holds documents, because their stored vectors came from that
 * model; a new chunking method, size or overlap re-embeds every document, so the dialog says
 * so before Save.
 */
export function KnowledgeBaseDialog({ open, onOpenChange, base, onCreated }: KnowledgeBaseDialogProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const models = useModels('embedding');
  const { plan } = usePlan();
  const create = useCreateKnowledgeBase();
  const update = useUpdateKnowledgeBase(base?.id ?? '');
  const [kind, setKind] = useState<KnowledgeBaseKind>('documents');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [modelId, setModelId] = useState('');
  const [strategy, setStrategy] = useState<ChunkStrategy>('recursive');
  const [chunkSize, setChunkSize] = useState('500');
  const [chunkOverlap, setChunkOverlap] = useState('50');
  const [error, setError] = useState<string | null>(null);

  // Reset only when the dialog opens: a background refetch of the base must not wipe
  // what the user is typing.
  useEffect(() => {
    if (!open) return;
    setKind(base?.kind ?? 'documents');
    setName(base?.name ?? '');
    setDescription(base?.description ?? '');
    setModelId(base?.embeddingModelId ?? '');
    setStrategy(base?.chunkStrategy ?? 'recursive');
    setChunkSize(String(base?.chunkSize ?? 500));
    setChunkOverlap(String(base?.chunkOverlap ?? 50));
    setError(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const isDocuments = kind === 'documents';
  const semantic = strategy === 'semantic';
  const modelLocked = !!base && base.documentCount > 0;
  const pending = create.isPending || update.isPending;
  const overlap = semantic ? 0 : Number(chunkOverlap);
  // Only the chunk settings that really change are sent; each one re-embeds every document.
  const chunkChanges = base && isDocuments ? changedChunkSettings(base, strategy, Number(chunkSize), overlap) : {};
  const rechunks = !!base && base.documentCount > 0 && Object.keys(chunkChanges).length > 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // The dialog is portalled, but React still bubbles its submit through the component
    // tree: opened from the agent builder, it would otherwise also save the agent's form.
    e.stopPropagation();
    setError(null);
    const chunking = { chunkStrategy: strategy, chunkSize: Number(chunkSize), chunkOverlap: overlap };
    try {
      if (base) {
        const body: UpdateKnowledgeBaseInput = { name: name.trim(), description: description.trim(), ...chunkChanges };
        if (isDocuments && modelId !== base.embeddingModelId) body.embeddingModelId = modelId;
        const saved = await update.mutateAsync(body);
        toast.success(saved.reingesting > 0 ? `Knowledge base saved. Re-embedding ${plural(saved.reingesting, 'document')}.` : 'Knowledge base saved');
        onOpenChange(false);
        return;
      }
      const body: CreateKnowledgeBaseInput = isDocuments
        ? { kind, name: name.trim(), description: description.trim(), embeddingModelId: modelId, ...chunking }
        : { kind, name: name.trim(), description: description.trim() };
      const created = await create.mutateAsync(body);
      onOpenChange(false);
      if (onCreated) onCreated(created);
      else navigate(`/knowledge/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={base ? 'Edit knowledge base' : 'New knowledge base'} description={DESCRIPTIONS[kind]}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {!base && (
          <div role="radiogroup" aria-label="Kind" className="grid grid-cols-2 gap-2">
            {KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                role="radio"
                aria-checked={kind === k.value}
                onClick={() => setKind(k.value)}
                className={cn(
                  'rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                  kind === k.value ? 'border-accent bg-accent/5' : 'border-line bg-bg hover:bg-elevated',
                )}
              >
                <span className="block text-[13px] font-medium text-ink">{k.title}</span>
                <span className="mt-0.5 block text-[12px] text-muted">{k.detail}</span>
              </button>
            ))}
          </div>
        )}
        <Field label="Name" htmlFor="kb-name">
          <Input
            id="kb-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isDocuments ? 'Product docs' : 'Orders'}
            required
          />
        </Field>
        <Field label="Description" htmlFor="kb-description" hint="Shown to the model, so say what is inside.">
          <Textarea
            id="kb-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            placeholder={isDocuments ? 'Refund, shipping and warranty policies.' : 'Orders since 2024, one row per order.'}
          />
        </Field>
        {isDocuments && (
          <>
            <Field
              label="Embedding model"
              htmlFor="kb-model"
              hint={
                modelLocked
                  ? 'Locked: documents were embedded with this model.'
                  : models.data && models.data.length === 0
                    ? noModelsOfKindHint('embedding')
                    : 'Pick an embedding model from your gateway.'
              }
            >
              <Select id="kb-model" value={modelId} onChange={(e) => setModelId(e.target.value)} disabled={modelLocked} required>
                <option value="" disabled>
                  {models.isLoading ? 'Loading…' : 'Choose a model'}
                </option>
                {(models.data ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.managed ? freeEmbeddingLabel(m.publicName, plan) : m.publicName}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Chunking method"
              htmlFor="kb-strategy"
              hint={semantic ? 'By meaning costs one extra embedding call per sentence when you upload.' : 'How documents are split before they are embedded.'}
            >
              <Select id="kb-strategy" value={strategy} onChange={(e) => setStrategy(e.target.value as ChunkStrategy)}>
                {CHUNK_STRATEGY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Chunk size" htmlFor="kb-chunk" hint={semantic ? 'Most tokens per chunk, 100–2000.' : 'Tokens per chunk, 100–2000.'}>
                <Input id="kb-chunk" type="number" min={100} max={2000} value={chunkSize} onChange={(e) => setChunkSize(e.target.value)} />
              </Field>
              {!semantic && (
                <Field label="Overlap" htmlFor="kb-overlap" hint="Tokens shared by neighbours.">
                  <Input id="kb-overlap" type="number" min={0} max={500} value={chunkOverlap} onChange={(e) => setChunkOverlap(e.target.value)} />
                </Field>
              )}
            </div>
          </>
        )}
        {rechunks && (
          <p className="text-[12.5px] text-warn">
            {base.documentCount === 1 ? 'Saving re-embeds its one document.' : `Saving re-embeds all ${base.documentCount} documents.`} Chunks you
            edited by hand are replaced.
          </p>
        )}
        {error && <p className="text-[12.5px] text-danger">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending || !name.trim() || (isDocuments && !modelId)}>
            {pending ? 'Saving…' : base ? 'Save' : 'Create'}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/**
 * The chunk settings that differ from the base's. "By meaning" ignores overlap (the API
 * stores 0 for it), so overlap is never a change while the method is or stays semantic.
 *
 * @param base - The base as stored.
 * @param strategy - The chosen method.
 * @param size - The chosen chunk size.
 * @param overlap - The chosen overlap; 0 for "By meaning".
 * @returns Only the fields that changed, ready to send.
 */
function changedChunkSettings(base: KnowledgeBase, strategy: ChunkStrategy, size: number, overlap: number): UpdateKnowledgeBaseInput {
  const out: UpdateKnowledgeBaseInput = {};
  if (strategy !== (base.chunkStrategy ?? 'recursive')) out.chunkStrategy = strategy;
  if (size !== base.chunkSize) out.chunkSize = size;
  if (strategy !== 'semantic' && overlap !== base.chunkOverlap) out.chunkOverlap = overlap;
  return out;
}

/** e.g. `1 document`, `3 documents`. */
function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
