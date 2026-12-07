import { useLiveChats } from '@/api/live-chat';
import type { ChatListItem } from '@/api/live-chat';

/** The queue as the header, the sidebar and the new chat cards show it. */
export interface WaitingChats {
  /** The first page of waiting chats, oldest first (up to 50). */
  chats: ChatListItem[];
  /** Chats on that page. */
  count: number;
  /** True when more wait than the first page holds, so a badge reads "50+". */
  more: boolean;
}

/**
 * The chats waiting for a teammate. Shares its cache with the Live chat page's Waiting tab, and
 * the live chat stream refreshes it, so every place that shows the queue agrees.
 *
 * @returns The waiting chats; empty while loading or on error.
 */
export function useWaitingChats(): WaitingChats {
  const q = useLiveChats('waiting');
  const chats = q.data?.pages[0]?.data ?? [];
  return { chats, count: chats.length, more: !!q.hasNextPage };
}
