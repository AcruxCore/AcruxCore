import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useKbSearch } from '@/api';
import type { GatewayModel, KnowledgeBase, QuerySettings } from '@/api';
import { chunkStrategyLabel } from '@/knowledge/knowledge-format';
import { SearchResults } from '@/knowledge/SearchResults';
import { Badge, Button, Input } from '@/ui';
import { previewToolName } from '../agent-format';
import type { CardErrors, KbChoice } from '../agent-format';
import { QuerySettingsFields } from './QuerySettingsFields';

export interface KnowledgeCardProps {
  choice: KbChoice;
  /** The attached base; undefined while the list loads, when it failed, or after the base was deleted. */
  base: KnowledgeBase | undefined;
  /** Why `base` is undefined: the list is still loading, it failed to load, or it has no such base. */
  baseState: 'loading' | 'failed' | 'ready';
  /** The base's name as the agent last saved it, for when `base` is undefined. */
  fallbackName: string;
  /** The tool name the API gave a saved attachment; a new card shows a preview. */
  toolName?: string;
  /** The team's decision models. */
  models: GatewayModel[];
  /** The team's rerank models. */
  rerankModels: GatewayModel[];
  errors?: CardErrors;
  onChange: (next: KbChoice) => void;
  onDetach: () => void;
  /** Editors and above change settings, run the Test box and detach. */
  canWrite: boolean;
  /** On the free plan the reranker and decision model are locked. */
  locked?: boolean;
}

/**
 * One knowledge base attached to the agent: what it is (kind, embedding model, chunking
 * method, the tool name the model calls), a link to manage its data, and for a documents
 * base how this agent searches it, with a Test box that runs that search unsaved.
 */
export function KnowledgeCard({
  choice,
  base,
  baseState,
  fallbackName,
  toolName,
  models,
  rerankModels,
  errors,
  onChange,
  onDetach,
  canWrite,
  locked = false,
}: KnowledgeCardProps) {
  const name = base?.name ?? fallbackName;
  // Without the base, its kind is unknown: show no kind-specific settings rather than guess.
  const kind = base ? (base.kind ?? 'documents') : null;
  const shownToolName = toolName ?? (base && kind ? previewToolName(base.name, kind) : null);
  const settings: QuerySettings = {
    topK: choice.topK,
    rerankModelId: choice.rerankModelId,
    deciderModelId: choice.deciderModelId,
    deciderThreshold: choice.deciderThreshold,
  };

  return (
    <section aria-label={`Knowledge base ${name}`} className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[14px] font-medium text-ink">{name}</h3>
            {kind && <Badge tone="muted">{kind === 'tables' ? 'Tables' : 'Documents'}</Badge>}
          </div>
          {base ? (
            <p className="mt-1 text-[12px] text-faint">
              {kind === 'tables'
                ? `${base.documentCount} ${base.documentCount === 1 ? 'table' : 'tables'}, queried with SQL`
                : `${base.embeddingModel} · ${chunkStrategyLabel(base.chunkStrategy)} · ${base.documentCount} ${base.documentCount === 1 ? 'document' : 'documents'}`}
            </p>
          ) : baseState === 'failed' ? (
            <p className="mt-1 text-[12px] text-danger">
              Could not load this knowledge base, so its search settings are hidden. Reload the page to try again.
            </p>
          ) : baseState === 'ready' ? (
            <p className="mt-1 text-[12px] text-warn">This knowledge base no longer exists. Detach it and save.</p>
          ) : (
            <p className="mt-1 text-[12px] text-faint">Loading the base…</p>
          )}
          {shownToolName && (
            <p className="mt-1 text-[12px] text-muted">
              The model calls it as <span className="font-mono text-ink">{shownToolName}</span>
            </p>
          )}
        </div>
        <div className="flex flex-none items-center gap-1">
          <Link to={`/knowledge/${choice.knowledgeBaseId}`} className="px-2 py-1 text-[12.5px] text-accent hover:underline">
            Open base
          </Link>
          {canWrite && (
            <Button type="button" size="sm" variant="ghost" onClick={onDetach}>
              Detach
            </Button>
          )}
        </div>
      </header>

      {kind === 'documents' && (
        <>
          <QuerySettingsFields
            idPrefix={`kb-${choice.knowledgeBaseId}`}
            value={settings}
            onChange={(next) => onChange({ ...choice, ...next })}
            models={models}
            rerankModels={rerankModels}
            errors={errors}
            locked={locked}
          />
          {canWrite && <TestBox kbId={choice.knowledgeBaseId} settings={settings} />}
        </>
      )}
    </section>
  );
}

/**
 * Runs the search with the card's current, possibly unsaved, settings. Lives inside the
 * agent form, so Enter runs the test instead of saving the agent.
 */
function TestBox({ kbId, settings }: { kbId: string; settings: QuerySettings }) {
  const search = useKbSearch(kbId);
  const [query, setQuery] = useState('');
  const run = () => {
    if (query.trim()) search.mutate({ query: query.trim(), ...settings });
  };

  return (
    <div className="flex flex-col gap-3 border-t border-line-soft pt-4">
      <div className="flex gap-2">
        <Input
          aria-label="Test question"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              run();
            }
          }}
          placeholder="A question a user might ask"
        />
        <Button type="button" disabled={search.isPending || !query.trim()} onClick={run}>
          {search.isPending ? 'Testing…' : 'Test'}
        </Button>
      </div>
      {search.isError && <p className="text-[12.5px] text-danger">{search.error.message}</p>}
      {search.data && <SearchResults result={search.data} />}
    </div>
  );
}
