import { z } from 'zod';
import type { GatewayModelKind } from '@prisma/client';
import { GATEWAY_MODEL_KINDS } from './model-kind';

/** A model's kind: what it is for. Each model picker and save check accepts only its own kind. */
const kindSchema = z.enum(GATEWAY_MODEL_KINDS, {
  errorMap: (issue, ctx) => ({
    message:
      issue.code === 'invalid_type' && ctx.data === undefined
        ? `kind is required: one of ${GATEWAY_MODEL_KINDS.join(', ')}.`
        : `kind must be one of: ${GATEWAY_MODEL_KINDS.join(', ')}.`,
  }),
});

/** Non-negative USD-per-1M price with up to 4 decimals; null clears pricing. */
const priceSchema = z.number().nonnegative().nullable();

/**
 * Body for POST /gateway/models. `kind` is required. `fallbackModelIds` is an ordered list of other
 * registered models tried on failure; each must belong to the same team and
 * differ from the model being created. A price omitted is stored as null, for every
 * upstream model (see the service).
 */
export const CreateModelSchema = z.object({
  publicName: z.string().min(1, 'Public name is required.').max(200),
  upstreamModel: z.string().min(1, 'Upstream model is required.').max(200),
  credentialId: z.string().uuid('credentialId must be a UUID.'),
  inputPricePerM: priceSchema.optional(),
  outputPricePerM: priceSchema.optional(),
  /** USD per 1M cached prompt tokens. Omitted or null = the provider's default cache rate. */
  cachedInputPricePerM: priceSchema.optional(),
  /**
   * USD per 1,000 searches, for a rerank model its provider bills per search (Cohere's
   * rerank-v3.5 and v4.0). Ignored by every other kind.
   */
  searchPricePerK: priceSchema.optional(),
  /**
   * What the model is for. Required: the server never guesses it, because a wrong kind hides
   * the model from the picker that needs it.
   */
  kind: kindSchema,
  fallbackModelIds: z.array(z.string().uuid()).default([]),
});

/** Validated create payload. */
export type CreateModelDto = z.infer<typeof CreateModelSchema>;

/**
 * Body for PATCH /gateway/models/:id. Every field optional. `publicName` stays
 * unique per team. Passing `fallbackModelIds` replaces the whole ordered set;
 * omitting it leaves the existing chain untouched.
 */
export const UpdateModelSchema = z.object({
  publicName: z.string().min(1).max(200).optional(),
  upstreamModel: z.string().min(1).max(200).optional(),
  credentialId: z.string().uuid().optional(),
  inputPricePerM: priceSchema.optional(),
  outputPricePerM: priceSchema.optional(),
  cachedInputPricePerM: priceSchema.optional(),
  searchPricePerK: priceSchema.optional(),
  /** A new kind is refused (409 `MODEL_KIND_IN_USE`) while the model is used as its old kind. */
  kind: kindSchema.optional(),
  fallbackModelIds: z.array(z.string().uuid()).optional(),
});

/** Validated update payload. */
export type UpdateModelDto = z.infer<typeof UpdateModelSchema>;

/** Query for GET /gateway/models: `kind` keeps only models of that kind. */
export const ListModelsQuerySchema = z.object({ kind: kindSchema.optional() });

/** Validated list query. */
export type ListModelsQuery = z.infer<typeof ListModelsQuerySchema>;

/**
 * Read shape returned by every endpoint. Prices are plain numbers (or null);
 * `provider` and `credentialLabel` are denormalized from the bound credential
 * for display. `fallbacks` are in call order.
 */
export interface GatewayModelDto {
  id: string;
  publicName: string;
  upstreamModel: string;
  credentialId: string;
  credentialLabel: string;
  provider: string;
  inputPricePerM: number | null;
  outputPricePerM: number | null;
  /** USD per 1M cached prompt tokens; null means the provider's default cache rate applies. */
  cachedInputPricePerM: number | null;
  /** USD per 1,000 searches for a per-search rerank model; null when unset. */
  searchPricePerK: number | null;
  /** What the model is for: `chat`, `embedding`, `decision` or `rerank`. */
  kind: GatewayModelKind;
  /** True on a free-plan model we provide: read-only to the team, never a fallback. */
  managed: boolean;
  fallbacks: { id: string; publicName: string }[];
  createdAt: Date;
  updatedAt: Date;
}

/** Result of POST /gateway/models/:id/test — a diagnostic ping, never throws to the client. */
export interface ModelTestResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
}
