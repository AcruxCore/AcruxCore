import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, notifyApiError, streamAgentRun, useAgent, useAgentConversation, useAgentConversations, useDeleteConversation } from '@/api';
import type { LiveMessage } from '@/api';
import { LockNotice } from '@/plan/LockNotice';
import { isFreePlanError } from '@/plan/free-plan-errors';
import { useAuth } from '@/auth/AuthContext';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { cn } from '@/lib/cn';
import { timeAgo } from '@/lib/format';
import { LiveMessageRow } from '@/live-chat/LiveMessageRow';
import { mergeThread } from '@/live-chat/thread-items';
import { Button, Empty, IconButton, PageSpinner, Textarea, TrashIcon, useToast } from '@/ui';
import { applyRunEvent, parseVariables, turnFromRun } from './agent-format';
import type { ChatTurn } from './agent-format';
import { ChatAnswer } from './ChatAnswer';
import { RunSteps } from './RunSteps';

/** One entry of the transcript: an agent turn, or a live chat row between turns. */
type TranscriptItem = { kind: 'turn'; turn: ChatTurn } | { kind: 'live'; message: LiveMessage };

/**
 * `/agents/:id/chat`: talk to an agent. Each message is one run, streamed so the steps
 * show up as they happen; the conversation keeps the history for the next message. A website
 * conversation that went to the team also shows its live chat rows (visitor and teammate
 * messages, joined and ended lines) between the runs, by time.
 */
export function AgentChatPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const { canWrite } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const cid = searchParams.get('conversation');
  const agent = useAgent(id);
  const conversations = useAgentConversations(id);
  const conversation = useAgentConversation(id, cid);
  const removeConversation = useDeleteConversation(id);

  const [live, setLive] = useState<ChatTurn | null>(null);
  const [message, setMessage] = useState('');
  const [showVariables, setShowVariables] = useState(false);
  const [variables, setVariables] = useState('');
  const [variablesError, setVariablesError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const running = live?.status === 'running';
  // The run being streamed, and the conversation it belongs to (null until run.started names a
  // new one). The stream is cancelled when the page goes away or shows another conversation:
  // a stream left reading would keep setting state and, on run.started, navigate the user back
  // to this chat from wherever they went.
  const stream = useRef<{ ctrl: AbortController; cid: string | null } | null>(null);

  useEffect(() => () => stream.current?.ctrl.abort(), [id]);

  // Back/forward can change the conversation mid-run (the sidebar is disabled, history is not).
  useEffect(() => {
    if (stream.current && stream.current.cid !== cid) {
      stream.current.ctrl.abort();
      stream.current = null;
      setLive(null);
    }
  }, [cid]);

  const searchTools = useMemo(
    () => new Map((agent.data?.knowledgeBases ?? []).map((k) => [k.toolName, k.name])),
    [agent.data?.knowledgeBases],
  );

  // The stored runs and live chat rows by time, with the streaming run swapped in (or added) so
  // its steps show as they stream.
  const items = useMemo<TranscriptItem[]>(() => {
    const stored = cid ? conversation.data : undefined;
    const merged: TranscriptItem[] = mergeThread(stored?.runs ?? [], stored?.liveMessages ?? []).map((i) =>
      i.kind === 'run' ? { kind: 'turn', turn: turnFromRun(i.run) } : { kind: 'live', message: i.message },
    );
    if (!live) return merged;
    let found = false;
    const swapped = merged.map((i): TranscriptItem => {
      if (i.kind !== 'turn' || !live.runId || i.turn.runId !== live.runId) return i;
      found = true;
      return { kind: 'turn', turn: live };
    });
    return found ? swapped : [...swapped, { kind: 'turn', turn: live }];
  }, [cid, conversation.data, live]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [items]);

  function openConversation(next: string | null) {
    stream.current?.ctrl.abort();
    stream.current = null;
    setLive(null);
    setSearchParams(next ? { conversation: next } : {});
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = message.trim();
    if (!text || running) return;
    const vars = parseVariables(variables);
    if (!vars.ok) {
      setVariablesError(vars.error);
      setShowVariables(true);
      return;
    }
    setVariablesError(null);
    setMessage('');
    let turn: ChatTurn = { runId: null, message: text, steps: [], output: null, traceId: null, status: 'running', error: null };
    setLive(turn);
    const mine = { ctrl: new AbortController(), cid };
    stream.current = mine;
    try {
      await streamAgentRun(
        id,
        { message: text, variables: vars.value, ...(cid ? { conversationId: cid } : { newConversation: true }) },
        (event) => {
          if (mine.ctrl.signal.aborted) return;
          turn = applyRunEvent(turn, event);
          setLive(turn);
          if (event.type === 'run.started' && event.conversationId && !cid) {
            mine.cid = event.conversationId;
            setSearchParams({ conversation: event.conversationId }, { replace: true });
          }
        },
        mine.ctrl.signal,
      );
      if (mine.ctrl.signal.aborted) return;
      if (turn.status === 'running') {
        // The stream ended without a final event: the connection dropped. The run still
        // finishes on the server, and the refetch below picks it up.
        turn = { ...turn, status: 'failed', error: { code: 'STREAM_ENDED', message: 'Lost the connection. Reload to see how the run ended.' } };
        setLive(turn);
      }
    } catch (err) {
      // Cancelled on purpose (the user left or switched conversation): nothing to show.
      if (mine.ctrl.signal.aborted) return;
      const error = err instanceof ApiError ? { code: err.code, message: err.message } : { code: 'NETWORK', message: (err as Error).message };
      turn = { ...turn, status: 'failed', error };
      setLive(turn);
    } finally {
      // A run that failed inside the stream (its final event) is reported like a failed request,
      // so the free models' pause banner hears about it too.
      if (turn.error && turn.status === 'failed') notifyApiError(new ApiError(0, turn.error.code, turn.error.message));
      if (stream.current === mine) stream.current = null;
      void qc.invalidateQueries({ queryKey: ['agents'] });
    }
  }

  if (agent.isLoading) return <PageSpinner />;
  if (agent.isError || !agent.data) {
    return <Empty title="Agent not found" description="It may have been deleted." action={<Link to="/agents">Back to agents</Link>} />;
  }
  const a = agent.data;

  return (
    <div className="flex h-[calc(100vh-7rem)] min-h-[480px] flex-col gap-4">
      <header className="flex items-center gap-4">
        <div className="min-w-0">
          <Link to={`/agents/${a.id}`} className="text-[12.5px] text-faint hover:text-ink">
            ← {a.name}
          </Link>
          <h1 className="mt-1 text-[20px] font-semibold tracking-tight">Chat</h1>
        </div>
        {canWrite && (
          <Button size="sm" className="ml-auto" disabled={running} onClick={() => openConversation(null)}>
            New conversation
          </Button>
        )}
      </header>

      {a.warnings.length > 0 && (
        <div className="rounded-lg border border-warn/45 bg-warn/10 px-4 py-2.5 text-[13px] text-warn">
          {a.warnings.join(' ')}{' '}
          <Link to={`/agents/${a.id}`} className="underline">
            Fix it in settings
          </Link>
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-4">
        <aside className="hidden w-60 flex-none flex-col gap-1 overflow-y-auto md:flex" data-testid="conversation-list">
          {(conversations.data ?? []).length === 0 && <p className="px-2 text-[12.5px] text-faint">No conversations yet.</p>}
          {(conversations.data ?? []).map((c) => (
            <div
              key={c.id}
              className={cn('group flex items-center gap-1 rounded-md px-2 py-1.5', c.id === cid ? 'bg-elevated' : 'hover:bg-elevated/60')}
            >
              <button
                type="button"
                disabled={running}
                onClick={() => openConversation(c.id)}
                className="min-w-0 flex-1 text-left disabled:cursor-not-allowed"
              >
                <p className="truncate text-[13px] text-ink">{c.title || 'Untitled'}</p>
                <p className="text-[11.5px] text-faint">
                  {c.source === 'website' && <span className="mr-1.5 font-medium text-accent">{c.hasLiveChat ? 'Website · Team' : 'Website'}</span>}
                  {timeAgo(c.updatedAt)}
                </p>
              </button>
              {canWrite && (
                <IconButton aria-label={`Delete ${c.title || 'conversation'}`} tone="danger" disabled={running} onClick={() => setToDelete(c.id)}>
                  <TrashIcon />
                </IconButton>
              )}
            </div>
          ))}
        </aside>

        <section className="flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-surface">
          <div className="flex-1 overflow-y-auto px-4 py-4" data-testid="chat-transcript">
            {cid && conversation.isLoading ? (
              <PageSpinner />
            ) : items.length === 0 ? (
              <p className="mt-10 text-center text-[13px] text-faint">Ask {a.name} something.</p>
            ) : (
              <div className="flex flex-col gap-5">
                {items.map((item, i) =>
                  item.kind === 'turn' ? (
                    <Turn key={item.turn.runId ?? `live-${i}`} turn={item.turn} searchTools={searchTools} />
                  ) : (
                    <LiveMessageRow key={item.message.id} message={item.message} />
                  ),
                )}
              </div>
            )}
            <div ref={endRef} />
          </div>

          {canWrite ? (
            <form onSubmit={send} className="flex flex-col gap-2 border-t border-line-soft p-3">
              {showVariables && (
                <div className="flex flex-col gap-1">
                  <Textarea
                    rows={2}
                    value={variables}
                    onChange={(e) => setVariables(e.target.value)}
                    placeholder='Prompt variables as JSON, e.g. {"tone": "friendly"}'
                    aria-label="Prompt variables"
                    className="font-mono text-[12.5px]"
                  />
                  {variablesError && <p className="text-[12px] text-danger">{variablesError}</p>}
                </div>
              )}
              <div className="flex items-end gap-2">
                <Textarea
                  rows={2}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    // Not the Enter that confirms an IME composition; Safari reports it as keyCode 229.
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder="Message"
                  aria-label="Message"
                  className="flex-1"
                />
                <div className="flex flex-col gap-1.5">
                  <Button type="submit" variant="primary" disabled={running || !message.trim()}>
                    {running ? 'Running…' : 'Send'}
                  </Button>
                  <button type="button" className="text-[11.5px] text-faint hover:text-ink" onClick={() => setShowVariables((s) => !s)}>
                    {showVariables ? 'Hide variables' : 'Variables'}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <p className="border-t border-line-soft p-3 text-[12.5px] text-muted">Chatting runs the agent, which needs an editor role or higher.</p>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Delete this conversation?"
        description="Its messages are gone for good. The runs stay in the agent's history."
        confirmLabel="Delete conversation"
        pending={removeConversation.isPending}
        onConfirm={async () => {
          if (!toDelete) return;
          try {
            await removeConversation.mutateAsync(toDelete);
            if (toDelete === cid) openConversation(null);
            setToDelete(null);
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </div>
  );
}

function Turn({ turn, searchTools }: { turn: ChatTurn; searchTools: Map<string, string> }) {
  const running = turn.status === 'running';
  return (
    <div className="flex flex-col gap-2" data-testid="chat-turn">
      <div className="max-w-[80%] self-end whitespace-pre-wrap rounded-lg bg-elevated px-3 py-2 text-[13.5px] text-ink">{turn.message}</div>
      <div className="flex max-w-[90%] flex-col gap-2">
        <RunSteps steps={turn.steps} searchTools={searchTools} defaultOpen={running} running={running} />
        {turn.output && <ChatAnswer text={turn.output} />}
        {turn.status === 'max_steps' && <p className="text-[12.5px] text-warn">Stopped at the step limit before a final answer.</p>}
        {turn.error && isFreePlanError(turn.error.code) && <LockNotice reason={turn.error.message} />}
        {turn.error && !isFreePlanError(turn.error.code) && (
          <p className="rounded-md border border-danger/40 bg-danger-bg px-3 py-2 text-[12.5px] text-danger" data-testid="chat-error">
            {turn.error.message} <span className="font-mono text-[11.5px] opacity-80">({turn.error.code})</span>
          </p>
        )}
        {turn.traceId && !running && (
          <Link to={`/traces/${turn.traceId}`} className="text-[12px] text-accent hover:underline">
            View trace →
          </Link>
        )}
      </div>
    </div>
  );
}
