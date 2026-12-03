import type { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../shared/errors';
import { AgentsService } from './agents.service';
import { CreateAgentSchema, UpdateAgentSchema } from './agents.types';

/** HTTP handlers for agent definitions. */
export class AgentsController {
  constructor(private readonly service: AgentsService) {}

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = CreateAgentSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.status(201).json(await this.service.create(req.teamId!, req.user?.id ?? null, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.list(req.teamId!));
    } catch (err) {
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.get(req.teamId!, req.params.id));
    } catch (err) {
      next(err);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = UpdateAgentSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.update(req.teamId!, req.user?.id ?? null, req.params.id, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.remove(req.teamId!, req.user?.id ?? null, req.params.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };
}
