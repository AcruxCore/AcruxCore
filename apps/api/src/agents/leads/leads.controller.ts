import type { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors';
import { LeadsService } from './leads.service';
import { ListLeadsQuerySchema, UpdateLeadSchema } from './leads.types';

/** HTTP handlers for an agent's Leads tab. The `capture_lead` tool creates leads; these read, update and delete. */
export class LeadsController {
  constructor(private readonly service = new LeadsService()) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = ListLeadsQuerySchema.safeParse(req.query);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.list(req.teamId!, req.params.id, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = UpdateLeadSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.update(req.teamId!, req.params.id, req.params.leadId, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.remove(req.teamId!, req.params.id, req.params.leadId);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };
}
