// Concrete files, not barrels: the runner calls `capture` from apps/worker (agent eval cells),
// whose dependency graph must stay Express-free.
import { NotFoundError, ValidationError } from '../../shared/errors';
import { appLink } from '../../email/email.service';
import { notify } from '../../notifications/notify';
import { MembersRepository } from '../../teams/members/members.repository';
import { emailAppearsIn, findTypedPhone, normalizeEmail, normalizePhone, splitContact } from './lead-contact';
import { AgentsRepository } from '../agents.repository';
import { decodeLeadCursor, encodeLeadCursor } from './lead-cursor';
import { LeadsRepository } from './leads.repository';
import {
  LEAD_TOOL_NAME,
  MAX_LEAD_NAME_CHARS,
  MAX_LEAD_TEXT_CHARS,
  MAX_LEADS_PER_SCOPE,
  toLeadDto,
  type LeadCallContext,
  type LeadCallResult,
  type LeadDto,
  type LeadRow,
  type LeadSettings,
  type ListLeadsQuery,
  type UpdateLeadDto,
} from './leads.types';

/** What the model is told after a lead is saved. */
const SAVED_MESSAGE = 'Tell the visitor the team will get back to them.';

/** A string argument, trimmed and cut to `max` characters; null when absent or blank. */
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t === '' ? null : Array.from(t).slice(0, max).join('');
}

type ContactCheck = { ok: true; value: string } | { ok: false; error: string };

/** A valid address that the visitor typed, or the error that names what to ask for. */
function checkEmail(raw: string, visitorMessages: string[]): ContactCheck {
  const email = normalizeEmail(raw);
  if (!email) return { ok: false, error: `"${raw}" is not a valid email address. Ask the visitor to check it.` };
  if (!emailAppearsIn(email, visitorMessages)) {
    return { ok: false, error: 'That email address does not appear in the visitor\'s messages. Ask the visitor for their email address.' };
  }
  return { ok: true, value: email };
}

/** The number as the visitor typed it, or the error that names what to ask for. */
function checkPhone(raw: string, visitorMessages: string[]): ContactCheck {
  const phone = normalizePhone(raw);
  if (!phone) return { ok: false, error: `"${raw}" is not a valid phone number. Ask the visitor to check it.` };
  const typed = findTypedPhone(phone, visitorMessages);
  if (!typed) {
    return { ok: false, error: 'That phone number does not appear in the visitor\'s messages. Ask the visitor for their phone number.' };
  }
  return { ok: true, value: typed };
}

/**
 * Leads saved by an agent's built-in `capture_lead` tool (phase-6 FAQ Q21): the checks a
 * tool call must pass, the save and its alert, and the Leads tab's reads and writes.
 */
export class LeadsService {
  constructor(
    private readonly repo = new LeadsRepository(),
    private readonly members = new MembersRepository(),
    private readonly agents = new AgentsRepository(),
  ) {}

  /**
   * Handles one `capture_lead` call. Never throws for a bad call: the failure goes back to
   * the model as an error naming what to ask the visitor for, so it can ask again.
   *
   * With `either`, the address and number are read out of `contact` (and `email` or `phone`,
   * if the model sent them anyway). Checks, in order: the contact the settings require is
   * present, it is a valid email or
   * phone number, it appears in one of the visitor's own messages, every required custom
   * field is present. Then text is cut to length and unknown parameters are dropped. An
   * `eval` run stops there and reports success without saving or alerting.
   *
   * @param ctx - Where the call happened, and the visitor's messages.
   * @param settings - The agent's lead settings, as read when the run started.
   * @param args - The model's arguments.
   * @returns The result for the model and the span.
   * @throws Only for a database failure, which the runner hands to the model as an error.
   */
  async capture(ctx: LeadCallContext, settings: LeadSettings, args: Record<string, unknown>): Promise<LeadCallResult> {
    let rawEmail = settings.contact !== 'phone' ? text(args['email'], 400) : null;
    let rawPhone = settings.contact !== 'email' ? text(args['phone'], 100) : null;
    const param = settings.contact === 'either' ? 'contact' : settings.contact;
    const want = settings.contact === 'either' ? 'email address or phone number' : settings.contact === 'email' ? 'email address' : 'phone number';
    const askAgain = `Ask the visitor for their ${want}, then call ${LEAD_TOOL_NAME} again with it in ${param}.`;
    // "Email or phone" offers one required `contact` (issue #959): a small model left an optional
    // `phone` out even after being told to add it. `email` and `phone`, if sent anyway, still count.
    const contact = settings.contact === 'either' ? text(args['contact'], 500) : null;
    if (contact) {
      const split = splitContact(contact);
      if (!split.email && !split.phone) return { ok: false, error: `"${contact}" is not an ${want}. ${askAgain}` };
      rawEmail ??= split.email;
      rawPhone ??= split.phone;
    }
    if (!rawEmail && !rawPhone) return { ok: false, error: `No ${want} was given. ${askAgain}` };

    const emailCheck = rawEmail ? checkEmail(rawEmail, ctx.visitorMessages) : null;
    const phoneCheck = rawPhone ? checkPhone(rawPhone, ctx.visitorMessages) : null;
    const email = emailCheck?.ok ? emailCheck.value : null;
    const phone = phoneCheck?.ok ? phoneCheck.value : null;
    // With `either`, one checked contact is enough: a placeholder such as "N/A" in the other
    // parameter is dropped. Otherwise every given contact must pass.
    const failed = [emailCheck, phoneCheck].find((c): c is { ok: false; error: string } => c !== null && !c.ok);
    if (failed && (settings.contact !== 'either' || (!email && !phone))) return { ok: false, error: failed.error };

    const details: Record<string, string> = {};
    for (const f of settings.fields) {
      const v = Object.hasOwn(args, f.key) ? text(args[f.key], MAX_LEAD_TEXT_CHARS) : null;
      if (v) details[f.key] = v;
      else if (f.required) return { ok: false, error: `Ask the visitor for ${f.label} before saving.` };
    }
    const topic = text(args['topic'], MAX_LEAD_TEXT_CHARS);
    if (!topic) return { ok: false, error: 'topic is required: one sentence on what the visitor needs.' };

    const values = {
      email,
      phone,
      name: text(args['name'], MAX_LEAD_NAME_CHARS),
      topic,
      handoff: args['handoff'] === true,
      details,
    };
    if (ctx.source === 'eval') {
      return { ok: true, leadId: null, created: false, dryRun: true, result: { saved: true, message: SAVED_MESSAGE } };
    }

    const outcome = await this.repo.save({
      ...values,
      teamId: ctx.teamId,
      agentId: ctx.agentId,
      conversationId: ctx.conversationId,
      runId: ctx.runId,
      traceId: ctx.traceId,
    });
    if (outcome.kind === 'agent_gone') {
      return { ok: false, error: 'This agent was deleted, so nothing was saved. Tell the visitor the chat is no longer available.' };
    }
    if (outcome.kind === 'limit') {
      return {
        ok: false,
        error: `This conversation already has ${MAX_LEADS_PER_SCOPE} sets of contact details saved. Tell the visitor the team already has their details.`,
      };
    }
    if (outcome.kind === 'created') await this.alert(ctx, settings, outcome.lead);
    return {
      ok: true,
      leadId: outcome.lead.id,
      created: outcome.kind === 'created',
      dryRun: false,
      result: { saved: true, message: SAVED_MESSAGE },
    };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @param query - Validated status filter, cursor and page size.
   * @returns A page of leads, newest first, the next page's cursor (null on the last page)
   *   and how many leads are still `new`.
   * @throws {NotFoundError} The agent is absent, deleted or another team's.
   * @throws {ValidationError} The cursor is not one this endpoint issued.
   */
  async list(teamId: string, agentId: string, query: ListLeadsQuery): Promise<{ data: LeadDto[]; nextCursor: string | null; newCount: number }> {
    await this.assertAgent(teamId, agentId);
    const after = query.cursor === undefined ? undefined : decodeLeadCursor(query.cursor);
    if (after === null) throw new ValidationError('cursor is not valid. Pass the nextCursor of a previous page.');
    const page = await this.repo.list(teamId, agentId, { status: query.status, after, limit: query.limit });
    return {
      data: page.leads.map(toLeadDto),
      nextCursor: page.next ? encodeLeadCursor(page.next) : null,
      newCount: await this.repo.countNew(teamId, agentId),
    };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent the lead must belong to.
   * @param leadId - The lead to change.
   * @param dto - The new status.
   * @returns The lead as it now stands.
   * @throws {NotFoundError} The agent is not this team's, or the lead not this agent's.
   */
  async update(teamId: string, agentId: string, leadId: string, dto: UpdateLeadDto): Promise<LeadDto> {
    await this.assertAgent(teamId, agentId);
    const row = await this.repo.updateStatus(teamId, agentId, leadId, dto.status);
    if (!row) throw new NotFoundError('Lead not found.');
    return toLeadDto(row);
  }

  /**
   * Deletes the lead row for good. The conversation it came from, and the run's trace, keep
   * what the visitor typed; deleting a visitor's details completely also takes deleting the
   * conversation.
   *
   * @param teamId - Isolation boundary.
   * @param agentId - The agent the lead must belong to.
   * @param leadId - The lead to delete.
   * @throws {NotFoundError} The agent is not this team's, or the lead not this agent's.
   */
  async remove(teamId: string, agentId: string, leadId: string): Promise<void> {
    await this.assertAgent(teamId, agentId);
    if (!(await this.repo.delete(teamId, agentId, leadId))) throw new NotFoundError('Lead not found.');
  }

  private async assertAgent(teamId: string, id: string): Promise<void> {
    if (!(await this.agents.findById(teamId, id))) throw new NotFoundError('Agent not found.');
  }

  /** The team's name for the alert's subject; 'your team' when it cannot be read, so the alert still goes. */
  private async teamName(teamId: string): Promise<string> {
    try {
      return (await this.members.findTeamName(teamId)) ?? 'your team';
    } catch (err) {
      console.error(`[leads] could not read the name of team ${teamId} for a lead alert`, err);
      return 'your team';
    }
  }

  /**
   * Emails the team's owners, admins and editors. Never throws: the lead is already saved, so
   * a failure here must not reach the model as a failed save (a retry would update the lead
   * and send no alert at all).
   */
  private async alert(ctx: LeadCallContext, settings: LeadSettings, lead: LeadRow): Promise<void> {
    try {
      const details = (lead.details ?? {}) as Record<string, string>;
      // Own keys only: a field keyed `constructor` must not read Object.prototype's.
      const filled = settings.fields.filter((f) => Object.hasOwn(details, f.key) && typeof details[f.key] === 'string');
      await notify({
        teamId: ctx.teamId,
        category: 'agent_leads',
        audience: { roles: ['owner', 'admin', 'editor'] },
        dedupeKey: `agent-lead:${lead.id}`,
        payload: {
          type: 'agent_lead',
          props: {
            teamName: await this.teamName(ctx.teamId),
            agentName: ctx.agentName,
            email: lead.email,
            phone: lead.phone,
            name: lead.name,
            topic: lead.topic,
            handoff: lead.handoff,
            details: filled.map((f) => ({ label: f.label, value: details[f.key]! })),
            leadsUrl: appLink(`/agents/${ctx.agentId}?tab=leads`),
          },
        },
      });
    } catch (err) {
      console.error(`[leads] failed to alert the team about lead ${lead.id}`, err);
    }
  }
}
