import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, useAgent, useAliases, useAllPrompts, useCreateAgent, useDeleteAgent, useModels, useUpdateAgent } from '@/api';
import type { Agent, LeadSettings } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { Badge, Button, Empty, Field, Input, PageSpinner, Select, Tabs, Textarea, useToast } from '@/ui';
import type { TabItem } from '@/ui';
import { noModelsOfKindHint } from '@/gateway/model-kind';
import { cardErrorsFor } from './agent-format';
import type { CardErrors, KbChoice } from './agent-format';
import { AgentRunsTab } from './AgentRunsTab';
import { AgentEmbedTab } from './AgentEmbedTab';
import { KnowledgeSection } from './builder/KnowledgeSection';
import { AgentLeadsTab } from './leads/AgentLeadsTab';
import { LeadCaptureSection } from './leads/LeadCaptureSection';
import { LiveChatSection } from './live-chat/LiveChatSection';
import { LIVE_CHAT_WAIT_DEFAULT, liveChatWaitError } from './live-chat/wait-limit';

const TABS: TabItem[] = [
  { value: 'settings', label: 'Settings' },
  { value: 'runs', label: 'Runs' },
  { value: 'leads', label: 'Leads' },
  { value: 'embed', label: 'Embed on website' },
];

/**
 * `/agents/new` and `/agents/:id`: the agent builder (name, prompt, model and the knowledge
 * bases it searches or queries, lead capture, live chat), its tools, its runs, its leads and its website widget.
 */
export function AgentEditorPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { canWrite } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('tab');
  const tab = requested === 'runs' || requested === 'leads' || requested === 'embed' ? requested : 'settings';
  const agent = useAgent(id);
  const remove = useDeleteAgent();
  const [deleteOpen, setDeleteOpen] = useState(false);

  if (!id) {
    return (
      <div className="flex flex-col gap-5">
        <Link to="/agents" className="text-[12.5px] text-faint hover:text-ink">
          ← Agents
        </Link>
        <h1 className="text-[22px] font-semibold tracking-tight">New agent</h1>
        <AgentForm />
      </div>
    );
  }
  if (agent.isLoading) return <PageSpinner />;
  if (agent.isError || !agent.data) {
    return <Empty title="Agent not found" description="It may have been deleted." action={<Link to="/agents">Back to agents</Link>} />;
  }
  const a = agent.data;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-start gap-4">
        <div className="min-w-0">
          <Link to="/agents" className="text-[12.5px] text-faint hover:text-ink">
            ← Agents
          </Link>
          <h1 className="mt-1 text-[22px] font-semibold tracking-tight">{a.name}</h1>
          {a.description && <p className="mt-1 text-[13px] text-muted">{a.description}</p>}
        </div>
        <div className="ml-auto flex flex-none gap-2">
          {canWrite && (
            <Button variant="primary" size="sm" onClick={() => navigate(`/agents/${a.id}/chat`)}>
              Chat
            </Button>
          )}
          {canWrite && (
            <Button variant="danger" size="sm" onClick={() => setDeleteOpen(true)}>
              Delete
            </Button>
          )}
        </div>
      </header>

      {a.warnings.length > 0 && (
        <div className="flex flex-col gap-1 rounded-lg border border-warn/45 bg-warn/10 px-4 py-3" data-testid="agent-warnings">
          {a.warnings.map((w) => (
            <p key={w} className="text-[13px] text-warn">
              {w}
            </p>
          ))}
        </div>
      )}

      <Tabs items={TABS} value={tab} onChange={(v) => setSearchParams(v === 'settings' ? {} : { tab: v })} />

      {tab === 'runs' ? (
        <AgentRunsTab agent={a} />
      ) : tab === 'leads' ? (
        <AgentLeadsTab agent={a} />
      ) : tab === 'embed' ? (
        <AgentEmbedTab agent={a} />
      ) : (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          {/* Keyed on updatedAt: a save remounts the form with what the server stored, while a
              background refetch of an unchanged agent leaves unsaved edits alone. */}
          <AgentForm key={a.updatedAt} agent={a} />
          <ToolsPanel agent={a} />
        </div>
      )}

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${a.name}?`}
        description="Its conversations and leads go with it. Past runs stay in its history and traces."
        confirmLabel="Delete agent"
        pending={remove.isPending}
        onConfirm={async () => {
          try {
            await remove.mutateAsync(a.id);
            toast.success('Agent deleted');
            navigate('/agents');
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </div>
  );
}

/** The prompt's bound tools, read-only: tools are attached on the prompt, not the agent. */
function ToolsPanel({ agent }: { agent: Agent }) {
  return (
    <aside className="flex flex-col gap-3">
      <div>
        <h2 className="text-[15px] font-semibold">Tools</h2>
        <p className="mt-0.5 text-[12.5px] text-muted">
          These come from the prompt at <span className="font-mono">{agent.promptAlias}</span>.
        </p>
      </div>
      {agent.tools.length === 0 ? (
        <p className="text-[12.5px] text-faint">The prompt binds no tools.</p>
      ) : (
        <ul className="flex flex-col gap-1.5" data-testid="agent-tools">
          {agent.tools.map((t) => (
            <li key={t.name} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{t.name}</span>
              <span className="text-[11.5px] text-faint">v{t.versionNumber}</span>
              <Badge tone={t.executorType === 'http' ? 'muted' : 'warn'}>{t.executorType === 'http' ? 'HTTP' : 'client'}</Badge>
            </li>
          ))}
        </ul>
      )}
      {(agent.leadCapture || agent.liveChat) && (
        <ul className="flex flex-col gap-1.5">
          {agent.leadCapture && (
            <li className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">capture_lead</span>
              <Badge tone="muted">built-in</Badge>
            </li>
          )}
          {/* Offered on website conversations only, like the switch says. */}
          {agent.liveChat && (
            <li className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">request_human</span>
              <Badge tone="muted">built-in</Badge>
            </li>
          )}
        </ul>
      )}
      {agent.knowledgeBases.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {agent.knowledgeBases.map((k) => (
            <li key={k.id} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{k.toolName}</span>
              <Badge tone="muted">{k.toolName.startsWith('query_') ? 'SQL' : 'search'}</Badge>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[12px] text-faint">
        An agent runs HTTP tools itself. A client tool needs your code, so an agent with one cannot run.
      </p>
      <Link to={`/prompts/${agent.promptId}?tab=tools`} className="text-[12.5px] text-accent hover:underline">
        Edit the prompt's tools →
      </Link>
    </aside>
  );
}

function AgentForm({ agent }: { agent?: Agent }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { canWrite } = useAuth();
  const prompts = useAllPrompts();
  const models = useModels('chat');
  const create = useCreateAgent();
  const update = useUpdateAgent(agent?.id ?? '');

  const [name, setName] = useState(agent?.name ?? '');
  const [description, setDescription] = useState(agent?.description ?? '');
  const [promptId, setPromptId] = useState(agent?.promptId ?? '');
  const [promptAlias, setPromptAlias] = useState(agent?.promptAlias ?? 'production');
  const [modelId, setModelId] = useState(agent?.modelId ?? '');
  const [maxSteps, setMaxSteps] = useState(String(agent?.maxSteps ?? 8));
  const [kbs, setKbs] = useState<KbChoice[]>(
    agent?.knowledgeBases.map((k) => ({
      knowledgeBaseId: k.id,
      topK: k.topK,
      rerankModelId: k.rerankModelId,
      deciderModelId: k.deciderModelId,
      deciderThreshold: k.deciderThreshold,
    })) ?? [],
  );
  const [leadCapture, setLeadCapture] = useState(agent?.leadCapture ?? false);
  const [leadSettings, setLeadSettings] = useState<LeadSettings>(agent?.leadSettings ?? { contact: 'email', fields: [] });
  const [liveChat, setLiveChat] = useState(agent?.liveChat ?? false);
  const [liveChatWait, setLiveChatWait] = useState(String(agent?.liveChatWaitSeconds ?? LIVE_CHAT_WAIT_DEFAULT));
  const [error, setError] = useState<string | null>(null);
  const [cardErrors, setCardErrors] = useState<Record<string, CardErrors>>({});
  const aliases = useAliases(promptId);

  const aliasNames = (aliases.data ?? []).map((a) => a.alias);
  const aliasMissing = !!promptId && !aliases.isLoading && !aliasNames.includes(promptAlias);
  const pending = create.isPending || update.isPending;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setCardErrors({});
    // The field already says what is wrong; the API would only answer 400.
    if (liveChat && liveChatWaitError(liveChatWait)) {
      setError('Fix the wait limit under Live chat with your team.');
      return;
    }
    const body = {
      name: name.trim(),
      description: description.trim(),
      promptId,
      promptAlias,
      modelId: modelId || null,
      maxSteps: Number(maxSteps),
      knowledgeBases: kbs,
      leadCapture,
      // Only while the switch is on: its fields are hidden when off, so an unfinished one must
      // not block the save. The stored settings stay as they were.
      ...(leadCapture ? { leadSettings } : {}),
      liveChat,
      // Same rule: the wait limit is hidden while live chat is off.
      ...(liveChat ? { liveChatWaitSeconds: Number(liveChatWait) } : {}),
    };
    try {
      if (agent) {
        await update.mutateAsync(body);
        toast.success('Agent saved');
      } else {
        const created = await create.mutateAsync(body);
        navigate(`/agents/${created.id}`);
      }
    } catch (err) {
      const message = (err as Error).message;
      const onCards = err instanceof ApiError ? cardErrorsFor(err.code, message, kbs, agent?.knowledgeBases ?? []) : null;
      if (onCards) {
        setCardErrors(onCards);
        setError('A knowledge setting could not be saved. The reason is under the field in its card.');
      } else {
        setError(message);
      }
    }
  }

  return (
    <form onSubmit={submit} className="flex max-w-2xl flex-col gap-5">
      <fieldset disabled={!canWrite} className="flex flex-col gap-5">
        <Field label="Name" htmlFor="agent-name">
          <Input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Support bot" required />
        </Field>
        <Field label="Description" htmlFor="agent-description" hint="Optional. For your team; the model never sees it.">
          <Textarea id="agent-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Prompt" htmlFor="agent-prompt" hint="Its system message and tools drive the agent.">
            <Select
              id="agent-prompt"
              value={promptId}
              onChange={(e) => {
                setPromptId(e.target.value);
                setPromptAlias('production');
              }}
              required
            >
              <option value="" disabled>
                {prompts.isLoading ? 'Loading…' : 'Choose a prompt'}
              </option>
              {(prompts.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Alias"
            htmlFor="agent-alias"
            hint={aliasMissing ? `The prompt has no "${promptAlias}" alias yet, so runs will fail.` : 'The agent runs whichever version this alias points to.'}
          >
            <Select id="agent-alias" value={promptAlias} onChange={(e) => setPromptAlias(e.target.value)} disabled={!promptId}>
              {aliasMissing && <option value={promptAlias}>{promptAlias} (missing)</option>}
              {(aliases.data ?? []).map((a) => (
                <option key={a.id} value={a.alias}>
                  {a.alias} (v{a.versionNumber})
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Model"
            htmlFor="agent-model"
            hint={models.data && models.data.length === 0 ? noModelsOfKindHint('chat') : 'The LLM the agent runs on.'}
          >
            <Select id="agent-model" value={modelId} onChange={(e) => setModelId(e.target.value)}>
              <option value="">Prompt's default model</option>
              {(models.data ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.publicName}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Max steps" htmlFor="agent-steps" hint="Model calls per message, 1–25.">
            <Input id="agent-steps" type="number" min={1} max={25} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} />
          </Field>
        </div>

        <KnowledgeSection
          value={kbs}
          onChange={(next) => {
            setKbs(next);
            setCardErrors({});
          }}
          saved={agent?.knowledgeBases ?? []}
          errors={cardErrors}
          canWrite={canWrite}
        />

        <LeadCaptureSection
          enabled={leadCapture}
          onEnabledChange={setLeadCapture}
          settings={leadSettings}
          onSettingsChange={setLeadSettings}
          savedKeys={(agent?.leadSettings?.fields ?? []).map((f) => f.key)}
          canWrite={canWrite}
        />

        <LiveChatSection
          enabled={liveChat}
          onEnabledChange={setLiveChat}
          waitSeconds={liveChatWait}
          onWaitSecondsChange={setLiveChatWait}
          leadCapture={leadCapture}
        />
      </fieldset>

      {!agent && <p className="text-[12.5px] text-faint">Save to see the prompt's tools and any problems that would stop a run.</p>}
      {error && <p className="text-[13px] text-danger">{error}</p>}
      {canWrite && (
        <div>
          <Button type="submit" variant="primary" disabled={pending || !name.trim() || !promptId}>
            {pending ? 'Saving…' : agent ? 'Save' : 'Create agent'}
          </Button>
        </div>
      )}
    </form>
  );
}
