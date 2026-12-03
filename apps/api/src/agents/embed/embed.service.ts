import { ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { AgentsRepository } from '../agents.repository';
import { EmbedRepository, type EmbedWithKey } from './embed.repository';
import {
  DEFAULT_DAILY_BUDGET_USD,
  DEFAULT_MESSAGES_PER_HOUR,
  type EmbedSettingsDto,
  type SaveEmbedDto,
} from './embed.types';

const DEFAULT_COLOR = '#4f46e5';

/** Roles that may create the widget's key or change its daily cap, as on the key and budget routes. */
const KEY_MANAGER_ROLES: ReadonlySet<string> = new Set(['owner', 'admin']);

/** Why an editor's save was refused, by the owner/admin action it would have taken. */
const REFUSAL_MESSAGE = {
  key: "Only an owner or admin can turn on the widget's key: it has not been created yet, it was revoked, or its daily cap was deleted.",
  cap: "Only an owner or admin can change the widget's daily cap.",
} as const;

/** Reads and saves an agent's website-widget settings. */
export class EmbedService {
  constructor(
    private readonly embeds = new EmbedRepository(),
    private readonly agents = new AgentsRepository(),
  ) {}

  /**
   * @param teamId - The caller's team.
   * @param agentId - The agent.
   * @returns The settings, or the defaults (with `publicId: null`) before the first save.
   * @throws {NotFoundError} The agent is not this team's.
   */
  async get(teamId: string, agentId: string): Promise<EmbedSettingsDto> {
    await this.assertAgent(teamId, agentId);
    const row = await this.embeds.findByAgent(teamId, agentId);
    return row ? toDto(row) : defaults();
  }

  /**
   * Saves the settings. Absent fields keep their saved value, or the default before the
   * first save. The first save mints the public id, the key and the daily budget.
   *
   * @param teamId - The caller's team.
   * @param userId - The acting user, recorded as the key's and the budget's creator.
   * @param role - The acting user's team role; only `owner` and `admin` may create the key, put
   *   back a deleted cap or change the cap. An editor may change every other setting.
   * @param agentId - The agent.
   * @param input - The validated body.
   * @returns The saved settings.
   * @throws {NotFoundError} The agent is not this team's.
   * @throws {ValidationError} The widget would be on with no allowed domain.
   * @throws {ForbiddenError} A role other than owner or admin asked to create the key (first save,
   *   revoked key, deleted cap) or to change the cap; nothing is written.
   */
  async save(teamId: string, userId: string, role: string | undefined, agentId: string, input: SaveEmbedDto): Promise<EmbedSettingsDto> {
    const agent = await this.assertAgent(teamId, agentId);
    const current = await this.embeds.findByAgent(teamId, agentId);
    const base = current ? toDto(current) : defaults();
    const fields = {
      enabled: input.enabled ?? base.enabled,
      allowedDomains: input.allowedDomains ?? base.allowedDomains,
      title: input.title ?? base.title,
      greeting: input.greeting ?? base.greeting,
      color: input.color ?? base.color,
      messagesPerHour: input.messagesPerHour ?? base.messagesPerHour,
      dailyBudgetUsd: input.dailyBudgetUsd ?? base.dailyBudgetUsd,
    };
    if (fields.enabled && fields.allowedDomains.length === 0) {
      throw new ValidationError('Add at least one allowed domain before turning the widget on.');
    }
    const outcome = await this.embeds.save({
      teamId,
      agentId,
      agentName: agent.name,
      userId,
      fields,
      mayManageKey: role !== undefined && KEY_MANAGER_ROLES.has(role),
    });
    if ('refused' in outcome) throw new ForbiddenError(REFUSAL_MESSAGE[outcome.refused]);
    return toDto(outcome.saved);
  }

  private async assertAgent(teamId: string, agentId: string): Promise<{ name: string }> {
    const agent = await this.agents.findById(teamId, agentId);
    if (!agent) throw new NotFoundError('Agent not found.');
    return agent;
  }
}

function defaults(): EmbedSettingsDto {
  return {
    publicId: null,
    enabled: false,
    allowedDomains: [],
    title: '',
    greeting: '',
    color: DEFAULT_COLOR,
    messagesPerHour: DEFAULT_MESSAGES_PER_HOUR,
    dailyBudgetUsd: DEFAULT_DAILY_BUDGET_USD,
    spentTodayUsd: 0,
    keyActive: false,
  };
}

function toDto(row: EmbedWithKey): EmbedSettingsDto {
  const budget = row.budget;
  // A budget whose period has ended has not been reset yet (that happens lazily on the next
  // call), so its stored spend belongs to an earlier day.
  const current = budget && (budget.resetsAt === null || budget.resetsAt.getTime() > Date.now());
  return {
    publicId: row.publicId,
    enabled: row.enabled,
    allowedDomains: row.allowedDomains,
    title: row.title,
    greeting: row.greeting,
    color: row.color,
    messagesPerHour: row.messagesPerHour,
    dailyBudgetUsd: budget ? Number(budget.limitUsd) : DEFAULT_DAILY_BUDGET_USD,
    spentTodayUsd: current ? Number(budget.spendUsd) : 0,
    // The widget answers only with both in place: the key, and the daily cap on it.
    keyActive: !!row.virtualKey && !row.virtualKey.revokedAt && !!budget,
  };
}
