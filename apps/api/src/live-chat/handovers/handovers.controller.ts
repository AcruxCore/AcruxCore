import type { Request, Response, NextFunction } from 'express';
import { AppError, ValidationError } from '../../shared/errors';
import { HandoversService } from './handovers.service';
import { ChatMessageSchema, ListChatsQuerySchema, toChatMessageDto, toHandoverDto } from './handovers.types';

/** HTTP handlers for the Live chat page: the lists, and taking, answering, returning and closing a chat. */
export class HandoversController {
  constructor(private readonly service = new HandoversService()) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = ListChatsQuerySchema.safeParse(req.query);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.list(req.teamId!, req.user!.id, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  take = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(toHandoverDto(await this.service.take(req.teamId!, req.user!.id, req.params.handoverId)));
    } catch (err) {
      // The global handler drops `details`; the dashboard shows who has the chat.
      if (err instanceof AppError && err.code === 'HANDOVER_ALREADY_TAKEN') {
        res.status(409).json({ error: { code: err.code, message: err.message, takenBy: err.details?.['takenBy'] } });
        return;
      }
      next(err);
    }
  };

  returnToQueue = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(toHandoverDto(await this.service.returnToQueue(req.teamId!, req.user!.id, req.params.handoverId)));
    } catch (err) {
      next(err);
    }
  };

  close = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(toHandoverDto(await this.service.close(req.teamId!, req.user!.id, req.params.handoverId)));
    } catch (err) {
      next(err);
    }
  };

  postMessage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = ChatMessageSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      const message = await this.service.postMessage(req.teamId!, req.user!.id, req.params.handoverId, parsed.data.content);
      res.status(201).json(toChatMessageDto(message));
    } catch (err) {
      next(err);
    }
  };
}
