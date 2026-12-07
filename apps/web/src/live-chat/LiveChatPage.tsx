import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAgents } from '@/api/agents';
import { useLiveChats } from '@/api/live-chat';
import type { ChatListItem, ChatView } from '@/api/live-chat';
import { cn } from '@/lib/cn';
import { timeAgo } from '@/lib/format';
import { Button, Select, Tabs } from '@/ui';
import type { TabItem } from '@/ui';
import { waitedFor } from './chat-time';
import { ChatThread } from './ChatThread';
import { useLiveChatEvents } from './useLiveChatEvents';

const VIEWS: ChatView[] = ['waiting', 'mine', 'others', 'missed'];

const EMPTY: Record<ChatView, string> = {
  waiting: 'No visitor is waiting.',
  mine: 'You have no open chats.',
  others: 'No teammate has an open chat.',
  missed: 'No missed chats in the last 30 days.',
};

function isView(v: string | null): v is ChatView {
  return VIEWS.includes(v as ChatView);
}

/**
 * `/live-chat`: the team's live chats with website visitors. Left, the lists (**Waiting**
 * oldest first, **Mine** with unread counts, **Others** with who has each, **Missed**) and an
 * agent filter; right, the chat picked in the URL's `chat` parameter. The view and filter live
 * in the URL too (`view`, `agent`), so a new chat card can link straight to a chat. The live
 * chat stream keeps every list current.
 */
export function LiveChatPage() {
  const [params, setParams] = useSearchParams();
  const agentId = params.get('agent') ?? undefined;
  const chatId = params.get('chat');
  const agents = useAgents();
  const waiting = useLiveChats('waiting', agentId);
  const mine = useLiveChats('mine', agentId);
  const waitingChats = waiting.data?.pages.flatMap((p) => p.data) ?? [];
  const mineChats = mine.data?.pages.flatMap((p) => p.data) ?? [];
  const requested = params.get('view');
  // A link with only `chat` (a new chat card after Take) opens the list that holds it.
  const view: ChatView = isView(requested) ? requested : chatId && mineChats.some((c) => c.handoverId === chatId) ? 'mine' : 'waiting';
  const current = useLiveChats(view, agentId);
  const currentChats = current.data?.pages.flatMap((p) => p.data) ?? [];

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // When each visitor's window closed, as this tab heard it; the lists only say online or not.
  const [leftAt, setLeftAt] = useState<Record<string, string | null>>({});
  useLiveChatEvents((e) => {
    if (e.type === 'visitor') setLeftAt((m) => ({ ...m, [e.conversationId]: e.online ? null : e.since }));
  });

  // The last copy of every chat seen in a list, so a chat closed here stays open to read after
  // it leaves every list.
  const seen = useRef(new Map<string, ChatListItem>());
  for (const c of [...waitingChats, ...mineChats, ...currentChats]) seen.current.set(c.handoverId, c);
  const selected = chatId ? (seen.current.get(chatId) ?? null) : null;

  function update(next: { view?: ChatView; agent?: string | null; chat?: string | null }) {
    const p = new URLSearchParams(params);
    if (next.view) p.set('view', next.view);
    if (next.agent !== undefined) {
      if (next.agent) p.set('agent', next.agent);
      else p.delete('agent');
    }
    if (next.chat !== undefined) {
      if (next.chat) p.set('chat', next.chat);
      else p.delete('chat');
    }
    setParams(p);
  }

  const unread = mineChats.reduce((n, c) => n + c.unread, 0);
  const tabs: TabItem[] = [
    { value: 'waiting', label: waitingChats.length > 0 ? `Waiting (${waitingChats.length}${waiting.hasNextPage ? '+' : ''})` : 'Waiting' },
    { value: 'mine', label: unread > 0 ? `Mine (${unread})` : 'Mine' },
    { value: 'others', label: 'Others' },
    { value: 'missed', label: 'Missed' },
  ];

  return (
    <div className="flex h-[calc(100vh-7rem)] min-h-[480px] flex-col gap-4">
      <header>
        <h1 className="text-[22px] font-semibold tracking-tight">Live chat</h1>
        <p className="mt-0.5 text-[13px] text-muted">Website visitors who asked your agents for a person. Go Available in the header to take chats.</p>
      </header>

      <div className="flex min-h-0 flex-1 gap-4">
        <aside className="flex w-80 flex-none flex-col gap-3">
          <Tabs items={tabs} value={view} onChange={(v) => update({ view: v as ChatView })} />
          <Select aria-label="Agent" value={agentId ?? ''} onChange={(e) => update({ agent: e.target.value || null })}>
            <option value="">All agents</option>
            {(agents.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
          <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto" data-testid="chat-list">
            {current.isLoading ? (
              <p className="px-2 text-[12.5px] text-faint">Loading…</p>
            ) : current.isError ? (
              <p className="px-2 text-[12.5px] text-danger">Couldn't load the chats. Please try again.</p>
            ) : currentChats.length === 0 ? (
              <p className="px-2 text-[12.5px] text-faint">{EMPTY[view]}</p>
            ) : (
              currentChats.map((c) => (
                <ChatRow key={c.handoverId} chat={c} view={view} now={now} active={c.handoverId === chatId} onOpen={() => update({ chat: c.handoverId })} />
              ))
            )}
            {current.hasNextPage && (
              <div className="flex justify-center py-2">
                <Button type="button" size="sm" disabled={current.isFetchingNextPage} onClick={() => current.fetchNextPage()}>
                  {current.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </Button>
              </div>
            )}
          </div>
        </aside>

        {selected ? (
          <ChatThread
            key={selected.handoverId}
            chat={selected}
            visitorLeftAt={leftAt[selected.conversationId] ?? null}
            now={now}
            onTaken={(handoverId) => update({ view: 'mine', chat: handoverId })}
          />
        ) : (
          <section className="flex min-w-0 flex-1 items-center justify-center rounded-xl border border-dashed border-line">
            <p className="text-[13px] text-faint">Pick a chat to see the conversation.</p>
          </section>
        )}
      </div>
    </div>
  );
}

function ChatRow({ chat: c, view, now, active, onOpen }: { chat: ChatListItem; view: ChatView; now: number; active: boolean; onOpen: () => void }) {
  const when = view === 'waiting' ? `Waiting ${waitedFor(c.requestedAt, now)}` : timeAgo(c.takenAt ?? c.requestedAt);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active ? 'true' : undefined}
      className={cn('flex flex-col gap-0.5 rounded-md px-2.5 py-2 text-left', active ? 'bg-elevated' : 'hover:bg-elevated/60')}
    >
      <span className="flex items-center gap-2">
        <span className="min-w-0 truncate text-[13px] font-medium text-ink">{c.agentName}</span>
        {c.unread > 0 && (
          <span aria-label={`${c.unread} unread`} className="rounded-full bg-accent px-1.5 py-0.5 font-mono text-[10.5px] font-semibold leading-none text-accent-ink">
            {c.unread}
          </span>
        )}
        <span className="ml-auto flex-none font-mono text-[11px] text-faint">{when}</span>
      </span>
      <span className="truncate text-[12.5px] text-muted">{c.lastVisitorMessage ?? c.reason}</span>
      {view === 'others' && c.assignee && (
        <span className="text-[11.5px] text-faint">
          {c.assignee.name}
          {c.assigneeAvailable ? '' : ' · Away'}
        </span>
      )}
      {view === 'missed' && <span className="text-[11.5px] text-faint">{c.outcome === 'timed_out' ? 'Wait limit reached' : 'Nobody was Available'}</span>}
    </button>
  );
}
