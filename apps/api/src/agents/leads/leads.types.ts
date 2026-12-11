import { z } from 'zod';
import type { AgentLead } from '@prisma/client';

/** The function name of the built-in lead tool. Reserved while lead capture is on. */
export const LEAD_TOOL_NAME = 'capture_lead';

/** Most custom fields one agent's leads may carry. */
export const MAX_LEAD_FIELDS = 5;

/** Most leads one conversation (or one conversation-less run) may produce. */
export const MAX_LEADS_PER_SCOPE = 3;

/** Parameter names the tool always owns, so a custom field may not take them. */
export const RESERVED_LEAD_KEYS = ['email', 'phone', 'contact', 'name', 'topic', 'handoff'] as const;

/** Longest `name` kept; longer text is cut, not refused. */
export const MAX_LEAD_NAME_CHARS = 200;

/** Longest `topic` and custom value kept; longer text is cut, not refused. */
export const MAX_LEAD_TEXT_CHARS = 500;

/** How a lead must be reachable. `either` needs at least one of the two. */
export const LEAD_CONTACTS = ['email', 'phone', 'either'] as const;
export type LeadContact = (typeof LEAD_CONTACTS)[number];

/** One custom field: what the model is asked to fill, and how the dashboard labels it. */
export const LeadFieldSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/, 'key must be lowercase letters, digits and underscores, starting with a letter (at most 40)')
    .refine((k) => !(RESERVED_LEAD_KEYS as readonly string[]).includes(k), {
      message: `key may not be one of ${RESERVED_LEAD_KEYS.join(', ')}`,
    }),
  label: z.string().trim().min(1, 'label is required').max(60),
  hint: z.string().trim().min(1, 'hint is required').max(200),
  required: z.boolean().default(false),
});
export type LeadField = z.infer<typeof LeadFieldSchema>;

/**
 * An agent's lead settings, stored as `agents.lead_settings`. They shape the `capture_lead`
 * tool's parameters, so a change applies from the next message with no prompt change.
 */
export const LeadSettingsSchema = z.object({
  contact: z.enum(LEAD_CONTACTS).default('email'),
  fields: z
    .array(LeadFieldSchema)
    .max(MAX_LEAD_FIELDS, `At most ${MAX_LEAD_FIELDS} custom fields.`)
    .default([])
    .refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, { message: 'Each field key must be unique.' }),
});
export type LeadSettings = z.infer<typeof LeadSettingsSchema>;

/** The settings an agent has before anyone saves them. */
export const DEFAULT_LEAD_SETTINGS: LeadSettings = { contact: 'email', fields: [] };

/**
 * Reads stored settings. A row written by a past schema, or by hand, falls back to the
 * default rather than failing every run of the agent.
 *
 * @param raw - The `lead_settings` JSON as stored.
 * @returns Valid settings.
 */
export function parseLeadSettings(raw: unknown): LeadSettings {
  const parsed = LeadSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_LEAD_SETTINGS;
}

/** Statuses a team moves a lead through by hand. */
export const LEAD_STATUSES = ['new', 'contacted', 'closed'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Query of `GET /agents/:id/leads`. */
export const ListLeadsQuerySchema = z.object({
  status: z.enum(LEAD_STATUSES).optional(),
  /** `nextCursor` of the previous page: opaque, see lead-cursor.ts. */
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListLeadsQuery = z.infer<typeof ListLeadsQuerySchema>;

/** Body of `PATCH /agents/:id/leads/:leadId`. */
export const UpdateLeadSchema = z.object({ status: z.enum(LEAD_STATUSES) });
export type UpdateLeadDto = z.infer<typeof UpdateLeadSchema>;

/** A lead as the API returns it. */
export interface LeadDto {
  id: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  topic: string;
  /** The visitor asked to talk to a person. */
  handoff: boolean;
  /** Custom field values keyed by field key, as saved; may hold keys of fields since removed. */
  details: Record<string, string>;
  status: LeadStatus;
  /** `website` when the conversation came from the widget, else `app`. */
  source: 'website' | 'app';
  conversationId: string | null;
  runId: string | null;
  traceId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A lead row with the conversation fields its DTO needs. */
export type LeadRow = AgentLead & { conversation: { visitorHash: string | null } | null };

/**
 * @param row - A stored lead with its conversation's visitor hash.
 * @returns The API shape. `source` follows the conversation list's rule: a visitor hash means website.
 */
export function toLeadDto(row: LeadRow): LeadDto {
  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    name: row.name,
    topic: row.topic,
    handoff: row.handoff,
    details: (row.details ?? {}) as Record<string, string>,
    status: row.status,
    source: row.conversation?.visitorHash ? 'website' : 'app',
    conversationId: row.conversationId,
    runId: row.runId,
    traceId: row.traceId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Where a `capture_lead` call happened; the runner supplies it. */
export interface LeadCallContext {
  teamId: string;
  agentId: string;
  agentName: string;
  runId: string;
  traceId: string;
  conversationId: string | null;
  /** `eval` runs check the call but save nothing and send no alert. */
  source: 'dashboard' | 'api' | 'eval' | 'widget';
  /** Every user turn the model has seen in this run: the history's and the current message. */
  visitorMessages: string[];
}

/** What the tool hands back to the model, and what the span records. */
export type LeadCallResult =
  | { ok: true; leadId: string | null; created: boolean; dryRun: boolean; result: { saved: true; message: string } }
  | { ok: false; error: string };
