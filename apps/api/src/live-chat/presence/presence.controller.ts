import type { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors';
import { HeartbeatSchema, SetPresenceSchema } from '../live-chat.types';
import { PresenceService } from './presence.service';

/** HTTP handlers for the "Available for chats" switch and its heartbeat. */
export class PresenceController {
  constructor(private readonly service = new PresenceService()) {}

  set = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = SetPresenceSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.setAvailable(req.teamId!, req.user!.id, parsed.data.available));
    } catch (err) {
      next(err);
    }
  };

  heartbeat = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = HeartbeatSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.heartbeat(req.teamId!, req.user!.id, new Date(parsed.data.lastInputAt)));
    } catch (err) {
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.get(req.teamId!, req.user!.id));
    } catch (err) {
      next(err);
    }
  };
}
