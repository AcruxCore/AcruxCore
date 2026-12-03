import type { Request, Response, NextFunction } from 'express';
import { ForbiddenError, ValidationError } from '../../shared/errors';
import { EmbedService } from './embed.service';
import { SaveEmbedSchema } from './embed.types';

/** HTTP handlers for an agent's website-widget settings. */
export class EmbedController {
  constructor(private readonly service = new EmbedService()) {}

  /** `GET /agents/:id/embed`. */
  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.get(req.teamId!, req.params.id));
    } catch (err) {
      next(err);
    }
  };

  /** `PUT /agents/:id/embed`. Needs an acting user, who becomes the key's creator. */
  save = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = SaveEmbedSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      if (!req.user?.id) throw new ForbiddenError('Saving the widget needs a signed-in user or a personal API key.');
      res.json(await this.service.save(req.teamId!, req.user.id, req.teamRole, req.params.id, parsed.data));
    } catch (err) {
      next(err);
    }
  };
}
