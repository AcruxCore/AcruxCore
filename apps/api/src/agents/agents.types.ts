import { z } from 'zod';
import type { Agent, AgentKnowledgeBase, knowledge_base_kind } from '@prisma/client';
import { QuerySettingsSchema, type QuerySettings } from '../knowledge/knowledge.types';
import { LeadSettingsSchema, type LeadSettings } from './leads/leads.types';

/** Most knowledge bases one agent may search. */
export const MAX_AGENT_KNOWLEDGE_BASES = 5;

const KnowledgeBaseRefSchema = QuerySettingsSchema.extend({
  knowledgeBaseId: z.string().uuid(),
});

/** One attached base as stored: the base and how this agent searches it. */
export type KnowledgeBaseRef = QuerySettings & { knowledgeBaseId: string };

const knowledgeBases = z
  .array(KnowledgeBaseRefSchema)
  .max(MAX_AGENT_KNOWLEDGE_BASES, `An agent can search at most ${MAX_AGENT_KNOWLEDGE_BASES} knowledge bases.`);

/** Seconds a visitor may wait for a teammate: 30 to 600, whole numbers. */
const LIVE_CHAT_WAIT = z.number().int().min(30).max(600);

/** Body of `POST /agents`. */
export const CreateAgentSchema = z.object({
  name: z.string().trim().min(1, 'name is required').max(100),
  description: z.string().max(1000).default(''),
  promptId: z.string().uuid('promptId must be a prompt id'),
  promptAlias: z.string().trim().min(1).max(100).default('production'),
  modelId: z.string().uuid().nullable().default(null),
  maxSteps: z.number().int().min(1).max(25).default(8),
  knowledgeBases: knowledgeBases.default([]),
  /** Adds the built-in `capture_lead` tool to every run (phase-6 FAQ Q21). */
  leadCapture: z.boolean().default(false),
  leadSettings: LeadSettingsSchema.optional(),
  /** Adds the built-in `request_human` tool, so a visitor can be passed to a teammate. */
  liveChat: z.boolean().default(false),
  /** Seconds a visitor waits for a teammate before the handover times out. */
  liveChatWaitSeconds: LIVE_CHAT_WAIT.default(120),
});
export type CreateAgentDto = z.infer<typeof CreateAgentSchema>;

/** Body of `PATCH /agents/:id`; `knowledgeBases`, when sent, replaces the whole list. */
export const UpdateAgentSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  promptId: z.string().uuid().optional(),
  promptAlias: z.string().trim().min(1).max(100).optional(),
  modelId: z.string().uuid().nullable().optional(),
  maxSteps: z.number().int().min(1).max(25).optional(),
  knowledgeBases: knowledgeBases.optional(),
  leadCapture: z.boolean().optional(),
  /** Replaces the whole settings object; may be saved while `leadCapture` is off. */
  leadSettings: LeadSettingsSchema.optional(),
  liveChat: z.boolean().optional(),
  liveChatWaitSeconds: LIVE_CHAT_WAIT.optional(),
});
export type UpdateAgentDto = z.infer<typeof UpdateAgentSchema>;

/** An agent row with what its DTO needs. */
export type AgentWithRelations = Agent & {
  prompt: { name: string };
  model: { publicName: string } | null;
  knowledgeBases: Array<
    AgentKnowledgeBase & {
      knowledgeBase: { id: string; name: string; description: string; kind: knowledge_base_kind; deletedAt: Date | null };
      deciderModel: { publicName: string } | null;
      rerankModel: { publicName: string } | null;
    }
  >;
};

/** An attached knowledge base as the API shows it. */
export interface AgentKnowledgeBaseDto {
  id: string;
  name: string;
  /** The function name the model calls it by. */
  toolName: string;
  topK: number;
  /** The rerank model (kind `rerank`) this agent applies to this base, or null for none. */
  rerankModelId: string | null;
  /** The rerank model's public name. */
  rerankModel: string | null;
  /** The decision model that drops irrelevant chunks, or null for none. */
  deciderModelId: string | null;
  /** The decision model's public name. */
  deciderModel: string | null;
  deciderThreshold: number;
}

/** A tool the agent's prompt binds. */
export interface AgentToolDto {
  name: string;
  executorType: 'client' | 'http';
  versionNumber: number;
}

/** An agent as the API returns it. */
export interface AgentDto {
  id: string;
  name: string;
  description: string;
  promptId: string;
  promptName: string;
  promptAlias: string;
  modelId: string | null;
  /** The override model's public name; null runs the prompt version's default model. */
  model: string | null;
  maxSteps: number;
  knowledgeBases: AgentKnowledgeBaseDto[];
  tools: AgentToolDto[];
  /** Whether runs offer the model the built-in `capture_lead` tool. */
  leadCapture: boolean;
  /** The contact method and custom fields that shape `capture_lead`. */
  leadSettings: LeadSettings;
  /** Whether runs offer the model the built-in `request_human` tool. */
  liveChat: boolean;
  /** Seconds a visitor waits for a teammate before the handover times out. */
  liveChatWaitSeconds: number;
  /** Reasons the agent cannot run as configured (a `client` tool, a tool that no longer resolves). */
  warnings: string[];
  createdAt: string;
  updatedAt: string;
}
