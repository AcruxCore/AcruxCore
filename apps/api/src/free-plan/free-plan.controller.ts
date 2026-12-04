import type { Request, Response, NextFunction } from 'express';
import { firstIssueMessage, ValidationError } from '../shared/errors';
import type { FreePlanService } from './free-plan.service';
import type { MoveAssistantsService } from './move-assistants.service';
import { MoveAssistantsSchema } from './free-plan.types';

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
   * POST /api/v1/plan/move-assistants — `{ connectionId, upstreamModel }` → the new model and
   * the agents moved to it.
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
}
