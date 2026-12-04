import type { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors';
import { AgentRunner } from './agent-runner';
import { AgentRunsService } from './agent-runs.service';
import { ListRunsQuerySchema, StartRunSchema } from './agent-runs.types';
import { SseWriter } from './sse';
import { freeModelCallerOf, isDashboardSession } from '../../free-plan/dashboard-origin';

/** HTTP handlers for running an agent and reading its run history. */
export class RunsController {
  constructor(
    private readonly runner = new AgentRunner(),
    private readonly runs = new AgentRunsService(),
  ) {}

  /**
   * `POST /agents/:agentRef/runs`, behind `gatewayAuth`. Without `stream` it answers with
   * the finished run. With `stream: true` it answers with Server-Sent Events: the step
   * events as they happen, then `run.completed` or `run.failed`. A refusal before the run
   * starts is a normal JSON error either way.
   *
   * The run is a `dashboard` run when a session sends `x-acrux-source: dashboard`. The header only
   * labels a session request: from an API key or virtual key it is ignored and the run is `api`.
   * A dashboard run may use a free model only when the user's email is also verified.
   */
  start = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let sse: SseWriter | undefined;
    try {
      const parsed = StartRunSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      const { stream, ...input } = parsed.data;
      const writer = stream ? new SseWriter(res) : undefined;
      sse = writer;
      // The header only labels a session request; free models also need a verified email.
      const dashboard = isDashboardSession(req) && req.get('x-acrux-source') === 'dashboard';
      const { freeModelOrigin, unverifiedEmail } = freeModelCallerOf(req);
      const run = await this.runner.run(req.teamId!, req.params.agentRef, input, {
        source: dashboard ? 'dashboard' : 'api',
        gateway: {
          ...req.gateway!,
          ...(dashboard && freeModelOrigin ? { freeModelOrigin } : {}),
          // Only a dashboard run would go through once the email is verified, so only it is told to verify.
          ...(dashboard && unverifiedEmail ? { unverifiedEmail } : {}),
        },
        createdBy: req.user?.id ?? null,
        ...(writer ? { onEvent: (e) => writer.send(e.type, e) } : {}),
      });
      if (writer) writer.end();
      else res.json(run);
    } catch (err) {
      if (sse?.started) {
        sse.send('run.failed', { type: 'run.failed', error: { code: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : String(err) } });
        sse.end();
        return;
      }
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = ListRunsQuerySchema.safeParse(req.query);
      if (!q.success) throw new ValidationError(q.error.issues[0].message);
      res.json(await this.runs.list(req.teamId!, req.params.id, q.data.page, q.data.limit));
    } catch (err) {
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.runs.get(req.teamId!, req.params.id, req.params.runId));
    } catch (err) {
      next(err);
    }
  };
}
