import { isIP } from 'node:net';
import { AppError, ConflictError } from '../shared/errors';
import { loadFreePlanConfig } from '../free-plan/free-plan.config';
import { ensureManagedModelsForTeam } from '../free-plan/ensure-managed-models';
import { remainingAllowance } from '../free-plan/content-allowance';
import { ALLOWED_INDEXING_CALLER } from '../free-plan/indexing-caller';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { CreateKnowledgeBaseSchema } from '../knowledge/knowledge.types';
import { WebsiteService } from '../knowledge/website/website.service';
import { MAX_SITEMAP_PAGES } from '../knowledge/website/website.types';
import { PromptsService } from '../prompts/prompts.service';
import { PromptsRepository } from '../prompts/prompts.repository';
import { VersionsService } from '../prompts/versions/versions.service';
import { AgentsService } from '../agents/agents.service';
import { CreateAgentSchema } from '../agents/agents.types';
import { EmbedService } from '../agents/embed/embed.service';
import { SaveEmbedSchema } from '../agents/embed/embed.types';
import { siteHost } from './site-host';
import { defaultSystemPrompt } from './default-system-prompt';
import { WebsiteSetupRepository } from './website-setup.repository';
import type { WebsiteSetupDto, WebsiteSetupResult } from './website-setup.types';

/** How often the new sitemap is read again, in hours: weekly, the refresh the free plan allows. */
const WEEKLY_REFRESH_HOURS = 168;

/** Longest host kept in a name, so `<host> assistant-NN` stays inside the 100-character limits. */
const MAX_HOST_IN_NAME = 80;

/** Most `-N` suffixes tried before the names count as taken. */
const MAX_NAME_SUFFIX = 1000;

/** Most attempts when another request takes a picked name while the setup runs. */
const MAX_NAME_ATTEMPTS = 5;

/** The conflicts that mean a picked name was taken after it was picked. */
const NAME_TAKEN_CODES: ReadonlySet<string> = new Set(['KB_NAME_TAKEN', 'PROMPT_NAME_TAKEN', 'AGENT_NAME_TAKEN']);

/** Who is setting up: the team, the acting user and the user's role in the team. */
export interface SetupActor {
  teamId: string;
  userId: string;
  /**
   * Passed to the widget save, which lets only an owner or admin create the widget's key. The
   * route admits owners and admins only, so the save does not refuse on role.
   */
  role: string | undefined;
}

/**
 * "Add an assistant to your website" in one request (spec section 6): a website knowledge base
 * with the sitemap, a prompt with the default system prompt, an agent on the chat model with the
 * base attached, and the widget turned on for the site's domain. Each part is made by the
 * service that owns it, so it is an ordinary row the team edits later in the normal screens.
 */
export class WebsiteSetupService {
  constructor(
    private readonly repo = new WebsiteSetupRepository(),
    private readonly knowledge = new KnowledgeService(),
    private readonly website = new WebsiteService(),
    private readonly prompts = new PromptsService(new PromptsRepository()),
    private readonly versions = new VersionsService(),
    private readonly agents = new AgentsService(),
    private readonly embed = new EmbedService(),
  ) {}

  /**
   * Builds the website assistant. All or nothing: when a step fails, everything already made is
   * deleted, newest first, and the step's error is thrown.
   *
   * The models: the team's managed (free) model of each kind when the server provides free models,
   * else the team's oldest chat and embedding model. The sitemap reads at most what is left of the
   * free page allowance (at least 1, so the stored limit stays valid; the crawl itself still adds
   * no page past the allowance), or {@link MAX_SITEMAP_PAGES} when no allowance applies, and is
   * refreshed weekly. Names are `<host> website` for the base and `<host> assistant` for the
   * prompt and the agent, with `-2`, `-3`… on all three when any is taken. When another request
   * takes a picked name before this setup creates it, the attempt is undone and the names are
   * picked again, up to {@link MAX_NAME_ATTEMPTS} attempts.
   *
   * @param actor - The team, the acting user and their role.
   * @param dto - The validated site and sitemap URLs.
   * @returns The new agent's, base's and prompt's ids, and the saved widget settings.
   * @throws {ValidationError} 400 `VALIDATION_ERROR` when the site's host is not a plain host name;
   *   nothing is created.
   * @throws {AppError} 400 `NO_CHAT_MODEL` or `NO_EMBEDDING_MODEL` when the team has no model of
   *   that kind; nothing is created.
   * @throws {ConflictError} 409 `WEBSITE_SETUP_NAME_TAKEN` when every suffix up to
   *   {@link MAX_NAME_SUFFIX} is taken; 409 `KB_NAME_TAKEN`, `PROMPT_NAME_TAKEN` or
   *   `AGENT_NAME_TAKEN` when a picked name was taken during each of the attempts.
   * @throws Any error of the step that failed, after the earlier steps were undone: for example
   *   400 `EMBEDDING_PROBE_FAILED` from the base, or 400 `VALIDATION_ERROR` from the widget when
   *   the site's host is not a valid domain (a label that starts with a hyphen).
   */
  async setup(actor: SetupActor, dto: WebsiteSetupDto): Promise<WebsiteSetupResult> {
    const { teamId } = actor;
    const host = siteHost(dto.siteUrl);
    await ensureManagedModelsForTeam(teamId);
    const freeModels = loadFreePlanConfig() !== null;
    const chat = await this.repo.findModel(teamId, 'chat', freeModels);
    if (!chat) throw new AppError('Add a chat model first, or connect a provider key.', 400, 'NO_CHAT_MODEL');
    const embedding = await this.repo.findModel(teamId, 'embedding', freeModels);
    if (!embedding) throw new AppError('Add an embedding model first, or connect a provider key.', 400, 'NO_EMBEDDING_MODEL');

    const remaining = await remainingAllowance(teamId, 'websitePages', { onFreeModel: embedding.managed });
    const maxPages = Math.max(1, Math.min(remaining ?? MAX_SITEMAP_PAGES, MAX_SITEMAP_PAGES));

    // The names are free when picked, but another request can take one before this setup
    // creates it; the attempt is then undone and the names picked again.
    for (let attempt = 1; ; attempt++) {
      const names = await this.pickNames(teamId, host);
      try {
        return await this.build(actor, dto, host, names, { chatId: chat.id, embeddingId: embedding.id, maxPages });
      } catch (err) {
        const nameTaken = err instanceof ConflictError && NAME_TAKEN_CODES.has(err.code);
        if (!nameTaken || attempt >= MAX_NAME_ATTEMPTS) throw err;
      }
    }
  }

  /** One all-or-nothing attempt of {@link setup} under the given names; undoes its steps on any failure. */
  private async build(
    actor: SetupActor,
    dto: WebsiteSetupDto,
    host: string,
    names: { base: string; assistant: string },
    picked: { chatId: string; embeddingId: string; maxPages: number },
  ): Promise<WebsiteSetupResult> {
    const { teamId, userId } = actor;
    const { maxPages } = picked;
    const undo: Array<{ what: string; run: () => Promise<void> }> = [];
    try {
      const kb = await this.knowledge.create(
        teamId,
        userId,
        CreateKnowledgeBaseSchema.parse({
          name: names.base,
          description: `The pages of the ${host} website. Search it to answer any question about ${host}.`,
          embeddingModelId: picked.embeddingId,
        }),
        // The route admits only a verified dashboard session, which may index on free-embedding.
        ALLOWED_INDEXING_CALLER,
      );
      undo.push({ what: `knowledge base ${kb.id}`, run: () => this.knowledge.remove(teamId, userId, kb.id) });

      await this.website.put(teamId, userId, kb.id, { urls: [dto.sitemapUrl], maxPages, refreshHours: WEEKLY_REFRESH_HOURS }, ALLOWED_INDEXING_CALLER);
      undo.push({ what: `sitemap of ${kb.id}`, run: () => this.website.remove(teamId, userId, kb.id) });

      const prompt = await this.prompts.create(userId, teamId, { name: names.assistant });
      undo.push({ what: `prompt ${prompt.id}`, run: () => this.prompts.delete(prompt.id, teamId, userId) });
      // The first version also points `production` and `staging` at itself.
      await this.versions.commitVersion(prompt.id, teamId, userId, { messages: [{ role: 'system', content: defaultSystemPrompt(host) }] });

      const agent = await this.agents.create(
        teamId,
        userId,
        CreateAgentSchema.parse({ name: names.assistant, promptId: prompt.id, modelId: picked.chatId, knowledgeBases: [{ knowledgeBaseId: kb.id }] }),
      );
      undo.push({ what: `agent ${agent.id}`, run: () => this.agents.remove(teamId, userId, agent.id) });

      // Parsed like the embed tab's body, so each domain is normalized the same way; a host that is
      // not a valid domain (an underscore, an IPv6 literal) fails here and the setup is undone.
      const embedInput = SaveEmbedSchema.parse({ enabled: true, allowedDomains: widgetDomains(host) });
      const embed = await this.embed.save(teamId, userId, actor.role, agent.id, embedInput);
      return { agentId: agent.id, knowledgeBaseId: kb.id, promptId: prompt.id, embed };
    } catch (err) {
      for (const step of undo.reverse()) {
        try {
          await step.run();
        } catch (undoErr) {
          // The original error is what the caller needs; a failed undo is logged so the row can be found.
          console.error(`[website-setup] could not delete ${step.what} after a failed setup`, undoErr);
        }
      }
      throw err;
    }
  }

  /** The lowest `-N` (none for 1) at which the base, prompt and agent names are all free. */
  private async pickNames(teamId: string, host: string): Promise<{ base: string; assistant: string }> {
    const shortHost = host.slice(0, MAX_HOST_IN_NAME);
    for (let n = 1; n <= MAX_NAME_SUFFIX; n++) {
      const suffix = n === 1 ? '' : `-${n}`;
      const names = { base: `${shortHost} website${suffix}`, assistant: `${shortHost} assistant${suffix}` };
      if (await this.repo.namesFree(teamId, names.base, names.assistant)) return names;
    }
    throw new ConflictError('WEBSITE_SETUP_NAME_TAKEN', `Every name for a ${shortHost} assistant is taken. Delete or rename an old one first.`);
  }
}

/**
 * The widget's allowed domains for a site: the host and its `www.` form, or the bare form when
 * the host already starts with `www.`. An IP address gets no second form.
 *
 * @param host - The site's lowercased host.
 * @returns One or two domains, the site's own host first.
 */
export function widgetDomains(host: string): string[] {
  if (isIP(host)) return [host];
  return [host, host.startsWith('www.') ? host.slice(4) : `www.${host}`];
}
