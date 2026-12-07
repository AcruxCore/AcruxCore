import { z } from 'zod';
import type { LeadContact } from '../agents/leads/leads.types';

/** Redis channel name for a team's dashboard stream, before the queue prefix. */
export const TEAM_CHANNEL_PREFIX = 'livechat:team:';

/** Redis channel name for one conversation's stream, before the queue prefix. */
export const CONVERSATION_CHANNEL_PREFIX = 'livechat:conv:';

/** Redis key holding a visitor's online marker, before the queue prefix. */
export const VISITOR_KEY_PREFIX = 'livechat:visitor:';

/** Seconds a visitor marker lives without a refresh (the stream refreshes every 15 s). */
export const VISITOR_ONLINE_TTL_SECONDS = 45;

/** Handover mode of a conversation as the widget and dashboard see it. */
export type LiveChatMode = 'agent' | 'waiting' | 'human';

/** Teammate shown to a visitor; only the first name is ever sent. */
export interface LiveChatMemberRef {
  firstName: string;
}

/** Event published on the Redis bus and fanned out to SSE streams. */
export type LiveChatEvent =
  | {
      type: 'chat.waiting';
      handoverId: string;
      conversationId: string;
      agent: string;
      reason: string;
      lastVisitorMessage: string | null;
      requestedAt: string;
    }
  | { type: 'chat.taken'; handoverId: string; by: string }
  | { type: 'chat.returned'; handoverId: string }
  | { type: 'chat.ended'; handoverId: string; outcome: string }
  | {
      type: 'message';
      conversationId: string;
      id: string;
      kind: string;
      content: string;
      /** For `event` rows: what happened (`member_joined`, …). */
      event?: string;
      member?: LiveChatMemberRef;
      createdAt: string;
    }
  | { type: 'mode'; conversationId?: string; mode: LiveChatMode; member?: LiveChatMemberRef }
  | { type: 'presence'; availableCount: number }
  | { type: 'visitor'; conversationId: string; online: boolean; since: string | null };

/** A teammate counts as Available only if their heartbeat arrived within this many milliseconds. */
export const PRESENCE_SEEN_WINDOW_MS = 90_000;

/** A teammate counts as Available only if they touched the dashboard within this many milliseconds. */
export const PRESENCE_IDLE_MS = 30 * 60_000;

/** Body of `POST /live-chat/presence`. */
export const SetPresenceSchema = z.object({ available: z.boolean() });

/** Body of `POST /live-chat/presence/heartbeat`; `lastInputAt` is the newest input in any open tab. */
export const HeartbeatSchema = z.object({ lastInputAt: z.string().datetime() });

/** Presence as returned after a change. */
export interface PresenceDto {
  /** Computed: switch on, seen recently and recently active. A stale switch reads false. */
  available: boolean;
  /** Teammates currently Available in the team. */
  availableCount: number;
}

/** Response of `GET /live-chat/presence`. */
export interface PresenceStateDto {
  me: { available: boolean };
  availableCount: number;
}

/**
 * What the visitor's contact is called, by lead contact method. Shared by the visitor copy and
 * the `request_human` tool result, so the two never name it differently.
 */
export const CONTACT_WORDS: Record<LeadContact, string> = {
  email: 'email',
  phone: 'phone number',
  either: 'email or phone number',
};

/**
 * The visitor-facing line for a handover nobody took: no one was Available, or the wait ran out.
 *
 * @param leadCapture - Whether the agent collects contact details; off means "try again later".
 * @param contact - The agent's lead contact method; ignored when `leadCapture` is false.
 * @returns The exact sentence the widget shows.
 */
export function noOneFreeCopy(leadCapture: boolean, contact: LeadContact): string {
  return leadCapture
    ? `Nobody from the team is free right now. Leave your ${CONTACT_WORDS[contact]} and we'll get back to you.`
    : 'Nobody from the team is free right now. Please try again later.';
}

/** Visitor-facing line when the API ends a live chat (live chat off, agent or conversation deleted). */
export const CHAT_ENDED_COPY = 'The chat with the team has ended.';

/**
 * The event line a visitor sees when a teammate takes their chat.
 * @param name - The teammate's first name, from `firstName`.
 * @returns "<Name> joined the chat".
 */
export function memberJoinedCopy(name: string): string {
  return `${name} joined the chat`;
}

/**
 * The event line a visitor sees when the teammate leaves their chat (returned or closed).
 * @param name - The teammate's first name, from `firstName`.
 * @returns "<Name> left the chat".
 */
export function memberLeftCopy(name: string): string {
  return `${name} left the chat`;
}
