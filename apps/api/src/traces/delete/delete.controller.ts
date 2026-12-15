import { Request, Response, NextFunction } from 'express';
import { TraceDeleteService } from './delete.service';
import { DeleteTracesSchema } from './delete.types';
import { ValidationError } from '../../shared/errors';

/** HTTP handlers for trace deletion. `requireRole` upstream guarantees `req.user` and `req.teamId`. */
export class TraceDeleteController {
  constructor(private readonly service: TraceDeleteService) {}

  /** DELETE /api/v1/traces/:id → 204, or 404 when the caller's team has no such trace. */
  deleteOne = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.deleteOne(req.teamId!, req.user!.id, req.params.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/traces/delete → `{ deleted }`. */
  deleteMany = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = DeleteTracesSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      const deleted = await this.service.deleteMany(req.teamId!, req.user!.id, parsed.data);
      res.status(200).json({ deleted });
    } catch (err) {
      next(err);
    }
  };
}
