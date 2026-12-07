import { z } from 'zod';
import type { AgentConversationMessage, AgentHandover } from '@prisma/client';
import { isStorableText } from '../../agents/runs/storable-text';

/** Lists on the Live chat page: the queue, your chats, teammates' chats, and chats nobody took. */
export const CHAT_VIEWS = ['waiting', 'mine', 'others', 'missed'] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];

/** Days a handover nobody took stays in the Missed list, counted from when it ended. */
export const MISSED_WINDOW_DAYS = 30;

/** Query of `GET /live-chat/chats`. */
export const ListChatsQuerySchema = z.object({
  view: z.enum(CHAT_VIEWS),
  agentId: z.string().uuid().optional(),
  /** `nextCursor` of the previous page: opaque, see chat-cursor.ts. */
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListChatsQuery = z.infer<typeof ListChatsQuerySchema>;

/** Body of `POST /live-chat/chats/:handoverId/messages`. */
export const ChatMessageSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'The message is empty.')
    .max(2000, 'The message is longer than 2000 characters.')
    // Same rule as the visitor's side: a NUL or half an emoji would fail the write.
    .refine(isStorableText, 'The message holds characters that cannot be stored.'),
});
export type ChatMessageBody = z.infer<typeof ChatMessageSchema>;

/** One chat as the Live chat page lists it. */
export interface ChatListItemDto {
  handoverId: string;
  conversationId: string;
  agentId: string;
  agentName: string;
  status: string;
  /** Set once the handover ended. */
  outcome: string | null;
  reason: string;
  /** The newest live visitor message, else the visitor's message of the conversation's newest run. */
  lastVisitorMessage: string | null;
  requestedAt: string;
  takenAt: string | null;
  /** The teammate who has it; `name` is their display name (the dashboard is for the team only). */
  assignee: { id: string; name: string } | null;
  /** Whether the assignee is Available now; false when there is none. Shows when Take over is possible. */
  assigneeAvailable: boolean;
  /** Whether the visitor has the chat window open. */
  visitorOnline: boolean;
  /** In the Mine view, visitor messages since the caller last wrote (or took the chat); 0 elsewhere. */
  unread: number;
}

/** A handover as the take, return and close routes return it. */
export interface HandoverDto {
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

/** A teammate's stored message, as `POST /live-chat/chats/:handoverId/messages` returns it. */
export interface ChatMessageDto {
  id: string;
  conversationId: string;
  kind: string;
  content: string;
  createdAt: string;
}

/**
 * @param h - A handover row.
 * @returns Its API shape, timestamps as ISO strings.
 */
export function toHandoverDto(h: AgentHandover): HandoverDto {
  return {
    id: h.id,
    conversationId: h.conversationId,
    agentId: h.agentId,
    status: h.status,
    outcome: h.outcome,
    reason: h.reason,
    requestedAt: h.requestedAt.toISOString(),
    takenAt: h.takenAt?.toISOString() ?? null,
    takenBy: h.takenBy,
    endedAt: h.endedAt?.toISOString() ?? null,
  };
}

/**
 * @param m - A stored `member` row.
 * @returns Its API shape.
 */
export function toChatMessageDto(m: AgentConversationMessage): ChatMessageDto {
  return { id: m.id, conversationId: m.conversationId, kind: m.kind, content: m.content, createdAt: m.createdAt.toISOString() };
}
