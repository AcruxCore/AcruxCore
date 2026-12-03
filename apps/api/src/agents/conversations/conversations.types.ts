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
}

/**
 * @param c - A stored conversation.
 * @returns The API shape; `source` is derived from whether a widget visitor started it.
 */
export function toConversationDto(c: AgentConversation): ConversationDto {
  return {
    id: c.id,
    agentId: c.agentId,
    title: c.title,
    source: c.visitorHash ? 'website' : 'app',
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}
