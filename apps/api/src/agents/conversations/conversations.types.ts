import type { AgentConversation } from '@prisma/client';

/** A conversation as the API returns it. */
export interface ConversationDto {
  id: string;
  agentId: string;
  title: string;
  /** `website` for a conversation started from the embedded widget, else `app`. */
  source: 'website' | 'app';
  createdAt: string;
  updatedAt: string;
  /** Whether a live chat handover was ever requested here; drives the "Website · Team" label. */
  hasLiveChat: boolean;
}

/** One stored live chat line as the dashboard shows it, `no_one_available` events included. */
export interface LiveMessageDto {
  id: string;
  kind: 'visitor' | 'member' | 'event';
  /** For `event` rows: what happened (`member_joined`, `timed_out`, …); else null. */
  event: string | null;
  content: string;
  /** The teammate's full display name (their email when unnamed); null when the row has none. */
  name: string | null;
  createdAt: string;
}

/** A conversation read: live chat state and rows besides the runs. */
export interface ConversationLiveDto {
  mode: 'agent' | 'waiting' | 'human';
  assignee: { id: string; name: string } | null;
  /**
   * The open or taken handover, which take, return, close and messages act on; null when none.
   * A chat picked from the Missed list may have ended while its conversation has a newer one.
   */
  activeHandoverId: string | null;
  liveMessages: LiveMessageDto[];
}

/**
 * @param c - A stored conversation.
 * @param hasLiveChat - Whether any handover row exists for it.
 * @returns The API shape; `source` is derived from whether a widget visitor started it.
 */
export function toConversationDto(c: AgentConversation, hasLiveChat: boolean): ConversationDto {
  return {
    id: c.id,
    agentId: c.agentId,
    title: c.title,
    source: c.visitorHash ? 'website' : 'app',
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    hasLiveChat,
  };
}
