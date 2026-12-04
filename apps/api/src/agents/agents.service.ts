import prisma from '../shared/db/client';
import { audit } from '../shared/audit';
import { AppError, ConflictError, NotFoundError } from '../shared/errors';
import { DecisionService } from '../gateway/decisions/decision.service';
import { RerankService } from '../gateway/rerank/rerank.service';
import { assertModelKind } from '../gateway/models/model-kind';
import { KnowledgeRepository } from '../knowledge/knowledge.repository';
import { AgentsRepository } from './agents.repository';
import { resolveAgentTools, type AgentBoundTool } from './agent-tools';
import { baseToolName } from './kb-tool-name';
import type { AgentDto, AgentWithRelations, CreateAgentDto, KnowledgeBaseRef, UpdateAgentDto } from './agents.types';
import { LEAD_TOOL_NAME, parseLeadSettings } from './leads/leads.types';

/**
 * Agent definitions: a prompt alias, an optional model override, a step limit and up to
 * five knowledge bases. Tools are never stored here; they are read from the prompt's own
 * bindings every time, so a binding change reaches the agent at once.
 */
export class AgentsService {
  constructor(
    private readonly repo = new AgentsRepository(),
    private readonly kbRepo = new KnowledgeRepository(),
    private readonly decisions = new DecisionService(),
    private readonly reranker = new RerankService(),
  ) {}

  /**
   * @param teamId - Isolation boundary.
   * @param userId - Acting user, or null.
   * @param dto - Validated body.
   * @returns The new agent.
   * @throws {NotFoundError} The prompt, its alias, the model or a knowledge base is not this team's.
   * @throws {ConflictError} 409 `AGENT_NAME_TAKEN`, or 409 `AGENT_TOOL_NAME_CLASH`.
   * @throws {AppError} 400 `MODEL_KIND_MISMATCH` (the model is not a chat model, a rerank model not
   *   a rerank model, or a decider model not a decision model; checked before the probes), 400
   *   `KB_KIND_MISMATCH` (search settings on a tables base), 400 `RERANK_PROBE_FAILED` (the rerank
   *   model failed its one-document call), 400 `DECISIONS_UNSUPPORTED` (the decider model failed
   *   its probe).
   */
  async create(teamId: string, userId: string | null, dto: CreateAgentDto): Promise<AgentDto> {
    if (await this.repo.findActiveByName(teamId, dto.name)) {
      throw nameTaken(dto.name);
    }
    await this.assertRefs(teamId, dto, true);
    await this.assertQuerySettings(teamId, dto.knowledgeBases, new Map());
    const { knowledgeBases, leadSettings, ...rest } = dto;
    const fields = leadSettings ? { ...rest, leadSettings } : rest;
    const row = await this.repo.create({ ...fields, teamId, createdBy: userId }, knowledgeBases);
    if (!row) throw nameTaken(dto.name);
    if (userId) void audit(prisma, { teamId, actorId: userId, event: 'agent_created', metadata: { agentId: row.id, name: row.name } });
    return this.toDto(teamId, row);
  }

  /** @returns `{ data }` with every active agent, newest first. */
  async list(teamId: string): Promise<{ data: AgentDto[] }> {
    const rows = await this.repo.list(teamId);
    return { data: await Promise.all(rows.map((r) => this.toDto(teamId, r))) };
  }

  /**
   * @throws {NotFoundError} Absent, deleted or another team's.
   */
  async get(teamId: string, id: string): Promise<AgentDto> {
    return this.toDto(teamId, await this.load(teamId, id));
  }

  /**
   * @throws {NotFoundError} As for create, or the agent is not this team's.
   * @throws {ConflictError} As for create.
   * @throws {AppError} As for create; a rerank or decider model is probed only when it is new for
   *   that base, and the agent's model kind is checked only when `modelId` is sent.
   */
  async update(teamId: string, userId: string | null, id: string, dto: UpdateAgentDto): Promise<AgentDto> {
    const current = await this.load(teamId, id);
    if (dto.name !== undefined && dto.name !== current.name && (await this.repo.findActiveByName(teamId, dto.name))) {
      throw nameTaken(dto.name);
    }
    const merged = {
      promptId: dto.promptId ?? current.promptId,
      promptAlias: dto.promptAlias ?? current.promptAlias,
      modelId: dto.modelId !== undefined ? dto.modelId : current.modelId,
      knowledgeBases:
        dto.knowledgeBases ?? current.knowledgeBases.map(toRef),
      leadCapture: dto.leadCapture ?? current.leadCapture,
    };
    await this.assertRefs(teamId, merged, dto.modelId !== undefined);
    if (dto.knowledgeBases) {
      const before = new Map(current.knowledgeBases.map((k) => [k.knowledgeBaseId, { deciderModelId: k.deciderModelId, rerankModelId: k.rerankModelId }]));
      await this.assertQuerySettings(teamId, dto.knowledgeBases, before);
    }
    const { knowledgeBases, ...fields } = dto;
    if (!(await this.repo.update(id, fields, knowledgeBases))) throw nameTaken(dto.name ?? current.name);
    if (userId) void audit(prisma, { teamId, actorId: userId, event: 'agent_updated', metadata: { agentId: id, fields: Object.keys(dto) } });
    return this.get(teamId, id);
  }

  /**
   * @throws {NotFoundError} Absent, deleted or another team's.
   */
  async remove(teamId: string, userId: string | null, id: string): Promise<void> {
    const current = await this.load(teamId, id);
    await this.repo.softDelete(id);
    if (userId) void audit(prisma, { teamId, actorId: userId, event: 'agent_deleted', metadata: { agentId: id, name: current.name } });
  }

  /**
   * @throws {NotFoundError} Absent, deleted or another team's.
   */
  async load(teamId: string, id: string): Promise<AgentWithRelations> {
    const row = await this.repo.findById(teamId, id);
    if (!row) throw new NotFoundError('Agent not found.');
    return row;
  }

  /**
   * Checks every referenced row belongs to the team, and that no two tools share a name.
   *
   * @param checkModelKind - Also require the model to be a chat model. Off for an update that
   *   does not send `modelId`, so a rename never fails on a model saved before kinds existed.
   */
  private async assertRefs(
    teamId: string,
    ref: { promptId: string; promptAlias: string; modelId: string | null; knowledgeBases: KnowledgeBaseRef[]; leadCapture: boolean },
    checkModelKind: boolean,
  ): Promise<void> {
    if (!(await this.repo.findPrompt(teamId, ref.promptId))) throw new NotFoundError('Prompt not found.');
    if (!(await this.repo.aliasExists(ref.promptId, ref.promptAlias))) {
      throw new NotFoundError(`The prompt has no alias "${ref.promptAlias}". Commit a version or promote one to that alias first.`);
    }
    if (ref.modelId) {
      const model = await this.repo.findModel(teamId, ref.modelId);
      if (!model) throw new NotFoundError('Model not found.');
      if (checkModelKind) assertModelKind(model, 'chat', "an agent's model");
    }

    const ids = ref.knowledgeBases.map((k) => k.knowledgeBaseId);
    const kbs = await this.kbRepo.findManyByIds(teamId, ids);
    if (kbs.length !== new Set(ids).size) throw new NotFoundError('Knowledge base not found.');

    let bound: AgentBoundTool[] = [];
    try {
      bound = await resolveAgentTools(teamId, ref.promptId, ref.promptAlias);
    } catch {
      // A binding that no longer resolves is reported as a warning on read, not a save error.
    }
    assertNoToolNameClash(
      ids.map((id) => kbs.find((k) => k.id === id)!),
      bound.map((t) => t.function.name),
    );
    if (ref.leadCapture) assertNoLeadToolClash(bound.map((t) => t.function.name));
  }

  /**
   * Checks each attachment's query settings: the rerank and decider models are the team's and of
   * kind `rerank` and `decision`, a tables base carries neither, and a rerank or decider model that
   * is new for its base answers a one-document call. Run after {@link assertRefs}, so every base exists.
   *
   * @param before - Each base's rerank and decider model ids as currently saved (empty on create).
   */
  private async assertQuerySettings(
    teamId: string,
    refs: KnowledgeBaseRef[],
    before: Map<string, { deciderModelId: string | null; rerankModelId: string | null }>,
  ): Promise<void> {
    for (const r of refs) {
      if (r.rerankModelId) {
        const reranker = await this.repo.findModel(teamId, r.rerankModelId);
        if (!reranker) throw new NotFoundError('Rerank model not found.');
        assertModelKind(reranker, 'rerank', 'a rerank model');
      }
      if (r.deciderModelId) {
        const decider = await this.repo.findModel(teamId, r.deciderModelId);
        if (!decider) throw new NotFoundError('Decision model not found.');
        assertModelKind(decider, 'decision', 'a decision model');
      }
    }
    const kinds = new Map((await this.kbRepo.findManyByIds(teamId, refs.map((r) => r.knowledgeBaseId))).map((k) => [k.id, k]));
    for (const r of refs) {
      if (kinds.get(r.knowledgeBaseId)!.kind === 'tables' && (r.rerankModelId !== null || r.deciderModelId !== null)) {
        throw new AppError(
          `"${kinds.get(r.knowledgeBaseId)!.name}" is a tables base; rerank and decider settings apply to documents bases only.`,
          400,
          'KB_KIND_MISMATCH',
        );
      }
    }
    for (const r of refs) {
      const saved = before.get(r.knowledgeBaseId);
      if (r.rerankModelId && saved?.rerankModelId !== r.rerankModelId) {
        await this.reranker.probe(teamId, r.rerankModelId);
      }
      if (r.deciderModelId && saved?.deciderModelId !== r.deciderModelId) {
        await this.decisions.probe(teamId, r.deciderModelId);
      }
    }
  }

  private async toDto(teamId: string, row: AgentWithRelations): Promise<AgentDto> {
    const warnings: string[] = [];
    let tools: AgentBoundTool[] = [];
    try {
      tools = await resolveAgentTools(teamId, row.promptId, row.promptAlias);
    } catch (err) {
      warnings.push(`A tool bound to this prompt no longer resolves: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const t of tools) {
      if (t.executorType === 'client') {
        warnings.push(
          `${t.function.name} runs in your own code, so this agent cannot call it on the server. Remove it from the prompt, or give it an HTTP executor.`,
        );
      }
    }
    // A binding added after lead capture was turned on passes the save check, then every run
    // refuses with 409, so say so where the agent is edited.
    if (row.leadCapture && tools.some((t) => t.function.name === LEAD_TOOL_NAME)) {
      warnings.push(
        `A tool bound to this prompt is named ${LEAD_TOOL_NAME}, the name of the lead capture tool, so every run of this agent fails. Rename that tool or turn Collect leads off.`,
      );
    }
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      promptId: row.promptId,
      promptName: row.prompt.name,
      promptAlias: row.promptAlias,
      modelId: row.modelId,
      model: row.model?.publicName ?? null,
      maxSteps: row.maxSteps,
      knowledgeBases: row.knowledgeBases
        .filter((k) => k.knowledgeBase.deletedAt === null)
        .map((k) => ({ id: k.knowledgeBase.id, name: k.knowledgeBase.name, toolName: baseToolName(k.knowledgeBase.name, k.knowledgeBase.kind),
          topK: k.topK,
          rerankModelId: k.rerankModelId,
          rerankModel: k.rerankModel?.publicName ?? null,
          deciderModelId: k.deciderModelId,
          deciderModel: k.deciderModel?.publicName ?? null,
          deciderThreshold: k.deciderThreshold,
        })),
      tools: tools.map((t) => ({ name: t.function.name, executorType: t.executorType, versionNumber: t.versionNumber })),
      leadCapture: row.leadCapture,
      leadSettings: parseLeadSettings(row.leadSettings),
      warnings,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/** An attachment row as the settings the agent was saved with. */
function toRef(k: AgentWithRelations['knowledgeBases'][number]): KnowledgeBaseRef {
  return {
    knowledgeBaseId: k.knowledgeBaseId,
    topK: k.topK,
    rerankModelId: k.rerankModelId,
    deciderModelId: k.deciderModelId,
    deciderThreshold: k.deciderThreshold,
  };
}

/**
 * Refuses an agent whose knowledge-base tools would share a name with each other or with
 * a tool the prompt binds: the model could not tell them apart.
 *
 * @param bases - Attached knowledge bases; a tables base is `query_<name>`, a documents base `search_<name>`.
 * @param boundToolNames - Function names of the prompt's bound tools.
 * @throws {ConflictError} 409 `AGENT_TOOL_NAME_CLASH` naming the shared tool name.
 */
export function assertNoToolNameClash(bases: Array<{ name: string; kind: 'documents' | 'tables' }>, boundToolNames: string[]): void {
  const seen = new Map<string, string>();
  for (const { name, kind } of bases) {
    const tool = baseToolName(name, kind);
    const prior = seen.get(tool);
    if (prior !== undefined) {
      throw new ConflictError(
        'AGENT_TOOL_NAME_CLASH',
        `Knowledge bases "${prior}" and "${name}" would both be offered to the model as ${tool}. Rename one of them.`,
      );
    }
    if (boundToolNames.includes(tool)) {
      throw new ConflictError(
        'AGENT_TOOL_NAME_CLASH',
        `Knowledge base "${name}" would be offered to the model as ${tool}, which is already the name of a tool bound to the prompt. Rename the knowledge base or the tool.`,
      );
    }
    seen.set(tool, name);
  }
}

/**
 * Refuses lead capture while the prompt binds its own tool named `capture_lead`: the model
 * would be offered two tools with one name. Knowledge-base tool names (`search_`/`query_`)
 * can never be that name.
 *
 * @param boundToolNames - Function names of the prompt's bound tools.
 * @throws {ConflictError} 409 `AGENT_TOOL_NAME_CLASH`.
 */
export function assertNoLeadToolClash(boundToolNames: string[]): void {
  if (boundToolNames.includes(LEAD_TOOL_NAME)) {
    throw new ConflictError(
      'AGENT_TOOL_NAME_CLASH',
      `Lead capture adds a tool named ${LEAD_TOOL_NAME}, which is already the name of a tool bound to the prompt. Rename that tool or turn lead capture off.`,
    );
  }
}

/** The 409 for a name another active agent of the team already has. */
function nameTaken(name: string): ConflictError {
  return new ConflictError('AGENT_NAME_TAKEN', `An agent named "${name}" already exists.`);
}
