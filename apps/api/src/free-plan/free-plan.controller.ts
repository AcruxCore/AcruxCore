import type { Request, Response, NextFunction } from 'express';
import { firstIssueMessage, ValidationError } from '../shared/errors';
import type { FreePlanService } from './free-plan.service';
import type { MoveAssistantsService } from './move-assistants.service';
import { MoveAssistantsSchema, TestChatModelSchema, TestEmbeddingModelSchema } from './free-plan.types';

/** HTTP boundary for the team's plan. */
export class FreePlanController {
  constructor(
    private readonly service: FreePlanService,
    private readonly mover: MoveAssistantsService,
  ) {}

  /** GET /api/v1/plan — the active team's plan, the server's limits and the team's usage. */
  status = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json(await this.service.status(req.teamId!));
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/plan/move-assistants — `{ connectionId, upstreamModel, embeddingModel? }` → the
   * new models and the agents and bases moved to them.
   */
  moveAssistants = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = MoveAssistantsSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.status(200).json(await this.mover.move(req.teamId!, req.user!.id, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/plan/test-embedding-model — `{ connectionId, upstreamModel }` → 200 with
   * `{ ok: true, dimensions }` or `{ ok: false, error }`; a failed call is an answer, not an error.
   */
  testEmbeddingModel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = TestEmbeddingModelSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.status(200).json(await this.mover.testEmbedding(req.teamId!, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/plan/test-chat-model — `{ connectionId, upstreamModel }` → 200 with
   * `{ ok: true, latencyMs }` or `{ ok: false, error }`; a failed call is an answer, not an error.
   */
  testChatModel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = TestChatModelSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.status(200).json(await this.mover.testChat(req.teamId!, parsed.data));
    } catch (err) {
      next(err);
    }
  };
}
