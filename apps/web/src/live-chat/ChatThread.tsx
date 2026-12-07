import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useAgentConversation } from '@/api/agents';
import type { AgentRun } from '@/api/agents';
import { useCloseChat, useReturnChat, useSendLiveMessage, useTakeChat } from '@/api/live-chat';
import type { ChatListItem } from '@/api/live-chat';
import { keys } from '@/api/queryClient';
import { useAuth } from '@/auth/AuthContext';
import { ChatAnswer } from '@/agents/ChatAnswer';
import { cn } from '@/lib/cn';
import { Button, PageSpinner, Textarea } from '@/ui';
import { visitorStatus } from './chat-time';
import { LiveMessageRow } from './LiveMessageRow';
import { takeErrorMessage } from './take-error';
import { mergeThread } from './thread-items';

/** Longest teammate message the API stores. */
export const LIVE_MESSAGE_MAX = 2000;

/** Why a chat in the Missed list ended, in the team's words. */
const MISSED_OUTCOMES: Record<string, string> = {
  no_one_available: 'Nobody was Available when the visitor asked.',
  timed_out: 'Nobody took the chat before the wait limit.',
};

/** Props of {@link ChatThread}. */
export interface ChatThreadProps {
  /** The chat as the list shows it; its agent and conversation load the thread. */
  chat: ChatListItem;
  /** When the visitor's window closed, if this tab saw it; else null. */
  visitorLeftAt: string | null;
  /** Clock reading for the "left N min ago" line, in ms. */
  now: number;
  /** Called with the handover this teammate just took, so the page can show it under Mine. */
  onTaken?: (handoverId: string) => void;
}

/**
 * The selected chat on the Live chat page: the whole conversation (agent turns, visitor and
 * teammate messages, events) and what the caller can do with it. **Take** for a waiting chat;
 * **Take over** for a teammate's chat whose assignee is Away; for the assignee a message box
 * (Enter sends, Shift+Enter adds a line), **Return to queue** and **Close chat**. The
 * conversation's mode and assignee decide the actions, and they act on the conversation's open or
 * taken handover (`activeHandoverId`), not on the one picked: a Missed entry can be ended while
 * the same visitor waits again in a newer handover. With none open or taken there are no
 * actions, so a chat that ended stays readable. Key it by `chat.handoverId`, so the draft and
 * errors do not follow a switch to another chat.
 */
export function ChatThread({ chat, visitorLeftAt, now, onTaken }: ChatThreadProps) {
  const { me, canWrite } = useAuth();
  const qc = useQueryClient();
  const conversation = useAgentConversation(chat.agentId, chat.conversationId);
  const take = useTakeChat();
  const giveBack = useReturnChat();
  const close = useCloseChat();
  const send = useSendLiveMessage();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const data = conversation.data;
  const items = useMemo(() => (data ? mergeThread<AgentRun>(data.runs, data.liveMessages) : []), [data]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [items.length]);

  const mode = data?.mode;
  const assignee = data?.assignee ?? null;
  const active = data?.activeHandoverId ?? null;
  const mine = !!active && mode === 'human' && !!assignee && assignee.id === me?.user.id;
  const canTake = !!active && canWrite && mode === 'waiting';
  // The list knows whether the assignee is Available; it only applies while they still hold it.
  const canTakeOver =
    !!active && canWrite && mode === 'human' && !mine && !!assignee && chat.assignee?.id === assignee.id && !chat.assigneeAvailable;
  const busy = take.isPending || giveBack.isPending || close.isPending;

  function refreshThread() {
    void qc.invalidateQueries({ queryKey: keys.agentConversation(chat.agentId, chat.conversationId) });
  }

  async function act(action: () => Promise<unknown>, after?: () => void, describe: (err: unknown) => string = (err) => (err as Error).message) {
    setError(null);
    try {
      await action();
      refreshThread();
      after?.();
    } catch (err) {
      setError(describe(err));
    }
  }

  /** Runs an action on the active handover; the buttons that call it show only when there is one. */
  function onActive(run: (handoverId: string) => Promise<unknown>, after?: (handoverId: string) => void, describe?: (err: unknown) => string) {
    if (!active) return;
    const id = active;
    void act(() => run(id), after && (() => after(id)), describe);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const content = draft.trim();
    if (!content || send.isPending || !active) return;
    setError(null);
    try {
      await send.mutateAsync({ handoverId: active, content });
      setDraft('');
      refreshThread();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border border-line bg-surface" data-testid="chat-thread">
      <header className="flex flex-wrap items-start gap-3 border-b border-line-soft px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold text-ink">{chat.agentName}</p>
          {chat.reason && <p className="mt-0.5 text-[12.5px] text-muted">{chat.reason}</p>}
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-faint">
            {mode && mode !== 'agent' && (
              <span className="inline-flex items-center gap-1.5">
                <span className={cn('h-2 w-2 rounded-full', chat.visitorOnline ? 'bg-ok' : 'bg-faint')} aria-hidden />
                {visitorStatus(chat.visitorOnline, visitorLeftAt, now)}
              </span>
            )}
            {mode === 'human' && assignee && !mine && (
              <span>
                With {assignee.name}
                {chat.assignee?.id === assignee.id && !chat.assigneeAvailable ? ' (Away)' : ''}
              </span>
            )}
            {mode === 'agent' && <span>{MISSED_OUTCOMES[chat.outcome ?? ''] ?? 'This chat has ended. The agent answers the visitor again.'}</span>}
            <Link to={`/agents/${chat.agentId}/chat?conversation=${chat.conversationId}`} className="text-accent hover:underline">
              Open conversation
            </Link>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canTake && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => onActive((id) => take.mutateAsync(id), onTaken, takeErrorMessage)}>
              {take.isPending ? 'Taking…' : 'Take'}
            </Button>
          )}
          {canTakeOver && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => onActive((id) => take.mutateAsync(id), onTaken, takeErrorMessage)}>
              {take.isPending ? 'Taking…' : 'Take over'}
            </Button>
          )}
          {mine && (
            <>
              <Button size="sm" disabled={busy} onClick={() => onActive((id) => giveBack.mutateAsync(id))}>
                Return to queue
              </Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => onActive((id) => close.mutateAsync(id))}>
                Close chat
              </Button>
            </>
          )}
        </div>
        {error && (
          <p className="w-full text-[12.5px] text-danger" role="alert">
            {error}
          </p>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {conversation.isLoading ? (
          <PageSpinner />
        ) : conversation.isError || !data ? (
          <p className="mt-10 text-center text-[13px] text-faint">Couldn't load this conversation. It may have been deleted.</p>
        ) : (
          <div className="flex flex-col gap-4">
            {items.map((item) =>
              item.kind === 'run' ? <AgentTurn key={item.run.id} run={item.run} /> : <LiveMessageRow key={item.message.id} message={item.message} />,
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>

      {mine && (
        <form onSubmit={submit} className="flex items-end gap-2 border-t border-line-soft p-3">
          <Textarea
            rows={2}
            value={draft}
            maxLength={LIVE_MESSAGE_MAX}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // The Enter that confirms an IME composition (Japanese, Chinese, Korean) must not
              // send half-composed text; Safari reports it only as keyCode 229.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="Message the visitor"
            aria-label="Message to the visitor"
            className="flex-1"
          />
          <Button type="submit" variant="primary" disabled={send.isPending || !draft.trim()}>
            {send.isPending ? 'Sending…' : 'Send'}
          </Button>
        </form>
      )}
      {canTake && <p className="border-t border-line-soft p-3 text-[12.5px] text-muted">Take the chat to answer the visitor.</p>}
    </section>
  );
}

/** One agent run: the visitor's message on their side, the agent's answer on its side. */
function AgentTurn({ run }: { run: AgentRun }) {
  return (
    <div className="flex flex-col gap-2" data-testid="chat-turn">
      {run.input.message && (
        <div className="max-w-[80%] self-end whitespace-pre-wrap rounded-lg bg-elevated px-3 py-2 text-[13.5px] text-ink">{run.input.message}</div>
      )}
      <div className="flex max-w-[90%] flex-col gap-1">
        <span className="text-[11.5px] text-faint">Agent</span>
        {run.output ? <ChatAnswer text={run.output} /> : <p className="text-[12.5px] text-faint">No answer ({run.status}).</p>}
        {run.traceId && (
          <Link to={`/traces/${run.traceId}`} className="text-[12px] text-accent hover:underline">
            View trace →
          </Link>
        )}
      </div>
    </div>
  );
}
