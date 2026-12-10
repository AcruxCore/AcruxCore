import { z } from 'zod';
import { pageParam } from '../../shared/validation';
import { PromptVersion } from '@prisma/client';
import type { ResolvedToolDefinition } from '../../tools/resolver';
import { hasTemplateSyntax } from './nunjucks.utils';

// ── DB row type (Prisma inferred) ─────────────────────────────────────────────

/** Full row returned from the prompt_versions table. */
export type PromptVersionRow = PromptVersion;

// ── Request body schemas ──────────────────────────────────────────────────────

/**
 * Anthropic's prompt-cache marker on a message (issue #552). `ephemeral` is the only type
 * Anthropic defines. The gateway sends it on to Anthropic models and drops it for the rest.
 */
export const CacheControlSchema = z.object(
  { type: z.literal('ephemeral', { errorMap: () => ({ message: "cache_control.type must be 'ephemeral'" }) }) },
  { invalid_type_error: "cache_control must be an object like { type: 'ephemeral' }" },
);

/**
 * One part of a stored message that has several parts (issue #573). Both the text and an
 * image's `url` are nunjucks templates, so `{{ receipt_url }}` fills the image from a variable.
 * The URL is checked when the call is made, after rendering, not when the version is committed.
 */
export const StoredPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1, 'text part must not be empty') }),
  z.object({
    type: z.literal('image_url'),
    image_url: z.object({
      url: z.string().min(1, 'image_url.url must not be empty'),
      detail: z.enum(['auto', 'low', 'high']).optional(),
    }),
  }),
]);

/** One part of a stored message's `content` list. */
export type StoredPart = z.infer<typeof StoredPartSchema>;

/**
 * Zod refinement shared by every schema that takes stored messages (commit, import): an image
 * part may only sit in a `user` message, because that is the only role a provider accepts it in.
 * Anthropic and Gemini drop an image from a system message without an error.
 *
 * @param m - A parsed message.
 * @param ctx - The Zod refinement context; an issue is added on `content` when the rule is broken.
 */
export function refineImageInUserMessage(m: { role: string; content: string | StoredPart[] }, ctx: z.RefinementCtx): void {
  if (m.role !== 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `An image can only be in a user message, not in a ${m.role} message.`,
      path: ['content'],
    });
  }
}

/**
 * A single chat message. `content` is a nunjucks template string, or a list of text and image
 * parts. Only a `user` message may hold an image part, because that is all a provider accepts.
 */
export const MessageSchema = z
  .object({
    role: z.enum(['system', 'user', 'assistant'], {
      errorMap: () => ({ message: "role must be 'system', 'user', or 'assistant'" }),
    }),
    content: z.union([
      z.string().min(1, 'content must not be empty'),
      z.array(StoredPartSchema).min(1, 'content parts must not be empty'),
    ]),
    /** Cache the prompt up to and including this message, on Anthropic models. */
    cache_control: CacheControlSchema.optional(),
  })
  .superRefine(refineImageInUserMessage);

/** A stored prompt message: a template string, optionally marked for prompt caching. */
export type StoredMessage = z.infer<typeof MessageSchema>;

/** Validated request body for POST /prompts/:id/versions */
export const CreateVersionBodySchema = z.object({
  messages: z
    .array(MessageSchema)
    .min(1, 'messages must be a non-empty array'),
  /** Issue #12: bind a default gateway model by publicName; omitted = unbound. */
  model: z.string().min(1).optional(),
});

/** TypeScript type derived from the Zod schema. */
export type CreateVersionDto = z.infer<typeof CreateVersionBodySchema>;

// ── Draft preview ─────────────────────────────────────────────────────────────

/**
 * Most templates with a tag one preview request may render. Each one gets its own
 * sandbox time budget, and the route is open to every member, viewers included, so
 * without a ceiling a 1 MB body of runaway loops would hold the API's CPU for minutes.
 * Plain text costs no sandbox run and is not counted. A real prompt sits far below this.
 */
export const MAX_PREVIEW_TEMPLATES = 100;

/**
 * One part of a draft message. Looser than {@link StoredPartSchema}: a draft is still
 * being typed, so an empty text part or image link renders as empty instead of failing.
 */
const PreviewPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('image_url'),
    image_url: z.object({ url: z.string(), detail: z.enum(['auto', 'low', 'high']).optional() }),
  }),
]);

/**
 * A draft message for the Preview. Unlike {@link MessageSchema} it allows empty content and
 * an image in any role, because the Preview shows a half-written draft as it stands; the
 * commit route still enforces both rules.
 */
const PreviewMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant'], {
    errorMap: () => ({ message: "role must be 'system', 'user', or 'assistant'" }),
  }),
  content: z.union([z.string(), z.array(PreviewPartSchema)]),
  cache_control: CacheControlSchema.optional(),
});

/** Validated request body for POST /prompts/:id/preview. */
export const PreviewDraftBodySchema = z
  .object({
    messages: z.array(PreviewMessageSchema).min(1, 'messages must be a non-empty array'),
    variables: z.record(z.unknown()).default({}),
  })
  .superRefine((body, ctx) => {
    const tagged = body.messages
      .flatMap((m) =>
        typeof m.content === 'string'
          ? [m.content]
          : m.content.map((p) => (p.type === 'text' ? p.text : p.image_url.url)),
      )
      .filter(hasTemplateSyntax).length;
    if (tagged > MAX_PREVIEW_TEMPLATES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `A preview can render at most ${MAX_PREVIEW_TEMPLATES} templates; this draft has ${tagged}.`,
        path: ['messages'],
      });
    }
  });

/** TypeScript type derived from {@link PreviewDraftBodySchema}. */
export type PreviewDraftDto = z.infer<typeof PreviewDraftBodySchema>;

// ── Pagination query schema ───────────────────────────────────────────────────

/** Validated query params for GET /prompts/:id/versions */
export const ListVersionsQuerySchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListVersionsQueryDto = z.infer<typeof ListVersionsQuerySchema>;

// ── Service input type ────────────────────────────────────────────────────────

/**
 * Input passed from VersionsService into VersionsRepository.createNext(). No
 * version number: the repository assigns it under a lock (#742).
 */
export interface CreateVersionInput {
  promptId: string;
  messages: StoredMessage[];
  variables: string[];
  createdBy: string;
  /** Resolved GatewayModel id for the default model, or null if unbound (#12). */
  modelId?: string | null;
}

/**
 * A version that passed every check a commit makes (prompt access, template
 * syntax, default model), ready to insert. Produced by
 * `VersionsService.prepareVersion` so a caller can run the checks before it
 * takes a lock and do only the insert while holding it.
 */
export interface PreparedVersion {
  promptId: string;
  messages: StoredMessage[];
  variables: string[];
  /** Resolved GatewayModel id, or null when no default model is bound. */
  modelId: string | null;
  /** The default model's public name, as the caller sent it, or null. */
  model: string | null;
}

// ── Response types ────────────────────────────────────────────────────────────

/** Shape of a version in list responses (messages omitted for payload size). */
export interface VersionListItem {
  id: string;
  versionNumber: number;
  variables: string[];
  createdBy: string;
  createdAt: string;
  /** Bound default model's current publicName, or null if unbound/deleted (#12). */
  model: string | null;
}

/** Shape of a version in single-fetch and commit responses. */
export interface VersionDetail {
  id: string;
  promptId: string;
  versionNumber: number;
  messages: Array<{ role: string; content: string | StoredPart[]; cache_control?: { type: 'ephemeral' } }>;
  variables: string[];
  /** Bound default model's current publicName, or null if unbound/deleted (#12). */
  model: string | null;
  createdBy: string;
  createdAt: string;
}

/** Response for GET /prompt-versions/:versionId — enough to prefill the Playground. */
export interface VersionByIdResponse {
  promptId: string;
  promptName: string;
  versionNumber: number;
  messages: Array<{ role: string; content: string | StoredPart[] }>;
  variables: string[];
  /** OpenAI-shaped tool definitions attached to this version (FAQ Q4). */
  tools: ResolvedToolDefinition[];
  /** Bound default model's current publicName, or null if unbound/deleted (#12). */
  model: string | null;
}
