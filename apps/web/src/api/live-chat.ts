import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import type { LiveChatMode } from './agents';

/** Lists on the Live chat page. */
export type ChatView = 'waiting' | 'mine' | 'others' | 'missed';

/** Teammate shown to a visitor; only the first name is ever sent. */
export interface LiveChatMemberRef {
  firstName: string;
}

/** An event on the dashboard stream (`GET /live-chat/events`), named by its SSE event name. */
export type LiveChatEvent =
  | { type: 'chat.waiting'; handoverId: string; conversationId: string; agent: string; reason: string; lastVisitorMessage: string | null; requestedAt: string }
  | { type: 'chat.taken'; handoverId: string; by: string }
  | { type: 'chat.returned'; handoverId: string }
  | { type: 'chat.ended'; handoverId: string; outcome: string }
  | { type: 'message'; conversationId: string; id: string; kind: string; content: string; event?: string; member?: LiveChatMemberRef; createdAt: string }
  | { type: 'mode'; conversationId?: string; mode: LiveChatMode; member?: LiveChatMemberRef }
  | { type: 'presence'; availableCount: number }
  | { type: 'visitor'; conversationId: string; online: boolean; since: string | null };

/** Response of `GET /live-chat/presence`. */
export interface PresenceState {
  me: { available: boolean };
  availableCount: number;
}

/** Response of the presence switch and heartbeat. */
export interface PresenceResult {
  available: boolean;
  availableCount: number;
}

/** One chat as the Live chat page lists it. */
export interface ChatListItem {
  handoverId: string;
  conversationId: string;
  agentId: string;
  agentName: string;
  status: string;
  outcome: string | null;
  reason: string;
  lastVisitorMessage: string | null;
  requestedAt: string;
  takenAt: string | null;
  assignee: { id: string; name: string } | null;
  assigneeAvailable: boolean;
  visitorOnline: boolean;
  /** In the Mine view, visitor messages since you last wrote; 0 elsewhere. */
  unread: number;
}

/** A handover as the take, return and close routes return it. */
export interface Handover {
  id: string;
  conversationId: string;
  agentId: string;
  status: string;
  outcome: string | null;
  reason: string;
  requestedAt: string;
  takenAt: string | null;
  takenBy: string | null;
  endedAt: string | null;
}

/** A teammate's stored message, as the send route returns it. */
export interface SentLiveMessage {
  id: string;
  conversationId: string;
  kind: string;
  content: string;
  createdAt: string;
}

/** Query keys of the live chat data; every key starts with `live-chat`, so one invalidation refreshes all. */
export const liveChatKeys = {
  all: ['live-chat'] as const,
  presence: ['live-chat', 'presence'] as const,
  /** Prefix of every chat list, whatever its view or agent. */
  chatLists: ['live-chat', 'chats'] as const,
  chats: (view: ChatView, agentId?: string) => ['live-chat', 'chats', view, agentId ?? null] as const,
};

/** The caller's availability switch and how many teammates are Available. */
export function usePresence() {
  return useQuery({ queryKey: liveChatKeys.presence, queryFn: () => api<PresenceState>('/live-chat/presence') });
}

/** Turn "Available for chats" on or off (editor+). The server clears a stale switch, so the answer is the truth. */
export function useSetAvailable() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (available: boolean) => api<PresenceResult>('/live-chat/presence', { method: 'POST', body: { available } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: liveChatKeys.all }),
  });
}

/** One page of `GET /live-chat/chats`. */
export interface ChatListPage {
  data: ChatListItem[];
  nextCursor: string | null;
}

/**
 * One list of the Live chat page, optionally for one agent, 50 at a time: `fetchNextPage`
 * loads the next page while `hasNextPage` is true.
 */
export function useLiveChats(view: ChatView, agentId?: string) {
  return useInfiniteQuery({
    queryKey: liveChatKeys.chats(view, agentId),
    queryFn: ({ pageParam }) =>
      api<ChatListPage>('/live-chat/chats', { query: { view, ...(agentId ? { agentId } : {}), ...(pageParam ? { cursor: pageParam } : {}) } }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

function useChatAction<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: liveChatKeys.all }) });
}

/** Take a waiting chat (editor+). Another teammate winning the race is a 409 `HANDOVER_ALREADY_TAKEN` with `takenBy`. */
export function useTakeChat() {
  return useChatAction((handoverId: string) => api<Handover>(`/live-chat/chats/${handoverId}/take`, { method: 'POST' }));
}

/** Hand a chat you hold back to the queue (editor+). */
export function useReturnChat() {
  return useChatAction((handoverId: string) => api<Handover>(`/live-chat/chats/${handoverId}/return`, { method: 'POST' }));
}

/** End a chat you hold (editor+). */
export function useCloseChat() {
  return useChatAction((handoverId: string) => api<Handover>(`/live-chat/chats/${handoverId}/close`, { method: 'POST' }));
}

/** Send a message to the visitor from a chat you hold (editor+); 1 to 2000 characters. */
export function useSendLiveMessage() {
  return useChatAction(({ handoverId, content }: { handoverId: string; content: string }) =>
    api<SentLiveMessage>(`/live-chat/chats/${handoverId}/messages`, { method: 'POST', body: { content } }),
  );
}
