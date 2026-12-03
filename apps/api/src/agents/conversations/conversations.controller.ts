import type { Request, Response, NextFunction } from 'express';
import { ConversationsService } from './conversations.service';

/** HTTP handlers for an agent's conversations. Reads and deletes only; runs create them. */
export class ConversationsController {
  constructor(private readonly service = new ConversationsService()) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.list(req.teamId!, req.params.id));
    } catch (err) {
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.get(req.teamId!, req.params.id, req.params.cid));
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.remove(req.teamId!, req.params.id, req.params.cid);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };
}
