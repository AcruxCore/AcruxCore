import { useState } from 'react';
import { useKnowledgeBases, useModels } from '@/api';
import type { AgentKnowledgeBase, KnowledgeBase } from '@/api';
import { Button, PageSpinner } from '@/ui';
import { MAX_AGENT_KNOWLEDGE_BASES, newKbChoice } from '../agent-format';
import type { CardErrors, KbChoice } from '../agent-format';
import { AttachKnowledgeDialog } from './AttachKnowledgeDialog';
import { KnowledgeCard } from './KnowledgeCard';
import { usePlan } from '@/plan/usePlan';

export interface KnowledgeSectionProps {
  /** The attachments being edited, in order. */
  value: KbChoice[];
  onChange: (next: KbChoice[]) => void;
  /** The attachments as last saved (empty for a new agent), for tool names and fallbacks. */
  saved: AgentKnowledgeBase[];
  /** Save errors by knowledge base id. */
  errors: Record<string, CardErrors>;
  canWrite: boolean;
}

/** The builder's Knowledge section: one card per attached base, and a way to attach more. */
export function KnowledgeSection({ value, onChange, saved, errors, canWrite }: KnowledgeSectionProps) {
  const bases = useKnowledgeBases();
  const models = useModels('decision');
  const rerankModels = useModels('rerank');
  const { plan } = usePlan();
  const [attachOpen, setAttachOpen] = useState(false);
  // A base created from the builder is attached before the list refetches it.
  const [created, setCreated] = useState<KnowledgeBase[]>([]);
  const all = [...(bases.data ?? []), ...created.filter((c) => !(bases.data ?? []).some((b) => b.id === c.id))];
  const full = value.length >= MAX_AGENT_KNOWLEDGE_BASES;

  function attach(kb: KnowledgeBase) {
    if (!(bases.data ?? []).some((b) => b.id === kb.id)) setCreated((cur) => [...cur, kb]);
    if (value.some((c) => c.knowledgeBaseId === kb.id) || full) return;
    onChange([...value, newKbChoice(kb.id)]);
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-end gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold">Knowledge</h2>
          <p className="mt-0.5 text-[12.5px] text-muted">
            Each base becomes a tool the agent can call, up to {MAX_AGENT_KNOWLEDGE_BASES} bases. The search settings on a card apply to this agent only.
          </p>
        </div>
        {canWrite && (
          <Button type="button" size="sm" className="ml-auto flex-none" disabled={full} onClick={() => setAttachOpen(true)}>
            Attach knowledge base
          </Button>
        )}
      </div>

      {bases.isLoading ? (
        <PageSpinner />
      ) : value.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-[12.5px] text-faint">
          No knowledge attached. The agent answers from its prompt alone.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {value.map((choice) => {
            const savedRef = saved.find((s) => s.id === choice.knowledgeBaseId);
            return (
              <KnowledgeCard
                key={choice.knowledgeBaseId}
                choice={choice}
                base={all.find((b) => b.id === choice.knowledgeBaseId)}
                baseState={bases.isError ? 'failed' : bases.isLoading ? 'loading' : 'ready'}
                fallbackName={savedRef?.name ?? 'Knowledge base'}
                toolName={savedRef?.toolName}
                models={models.data ?? []}
                rerankModels={rerankModels.data ?? []}
                errors={errors[choice.knowledgeBaseId]}
                canWrite={canWrite}
                locked={plan?.plan === 'free'}
                onChange={(next) => onChange(value.map((c) => (c.knowledgeBaseId === next.knowledgeBaseId ? next : c)))}
                onDetach={() => onChange(value.filter((c) => c.knowledgeBaseId !== choice.knowledgeBaseId))}
              />
            );
          })}
        </div>
      )}

      <AttachKnowledgeDialog
        open={attachOpen}
        onOpenChange={setAttachOpen}
        bases={all}
        attachedIds={value.map((c) => c.knowledgeBaseId)}
        onAttach={attach}
      />
    </section>
  );
}
