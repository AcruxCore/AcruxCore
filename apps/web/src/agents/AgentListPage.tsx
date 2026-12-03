import { Link, useNavigate } from 'react-router-dom';
import { useAgents } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Empty, PageSpinner } from '@/ui';

/** The team's agents: a prompt, its tools and knowledge bases, run in a loop by AcruxCore. */
export function AgentListPage() {
  const { canWrite } = useAuth();
  const navigate = useNavigate();
  const { data, isLoading, isError } = useAgents();
  const agents = data ?? [];
  const newButton = canWrite ? (
    <Button variant="primary" className="whitespace-nowrap" onClick={() => navigate('/agents/new')}>
      New agent
    </Button>
  ) : undefined;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-center gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight">Agents</h1>
          <p className="mt-1 text-[13px] text-muted">
            A prompt plus its tools and knowledge bases. AcruxCore runs the loop, so you call one endpoint.
          </p>
        </div>
        {newButton && <div className="ml-auto flex-none">{newButton}</div>}
      </header>

      {isLoading ? (
        <PageSpinner />
      ) : isError ? (
        <Empty title="Couldn't load agents" description="Please try again." />
      ) : agents.length === 0 ? (
        <Empty title="No agents yet" description="Pick a prompt, attach knowledge bases, then chat with it here or call it from your code." action={newButton} />
      ) : (
        <ul className="overflow-hidden rounded-xl border border-line">
          {agents.map((a) => (
            <li key={a.id} className="border-b border-line-soft bg-surface last:border-b-0">
              <Link to={`/agents/${a.id}`} className="flex items-start gap-4 px-4 py-3.5 transition-colors hover:bg-elevated">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium text-ink">{a.name}</p>
                  {a.description && <p className="mt-0.5 truncate text-[12.5px] text-muted">{a.description}</p>}
                  <p className="mt-0.5 truncate text-[12px] text-faint">
                    {a.promptName}@{a.promptAlias} · {a.model ?? "prompt's model"} · {a.knowledgeBases.length}{' '}
                    {a.knowledgeBases.length === 1 ? 'knowledge base' : 'knowledge bases'} · {a.tools.length}{' '}
                    {a.tools.length === 1 ? 'tool' : 'tools'} · updated {timeAgo(a.updatedAt)}
                  </p>
                </div>
                {a.warnings.length > 0 && (
                  <Badge tone="warn" className="mt-0.5 flex-none">
                    Can't run
                  </Badge>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
