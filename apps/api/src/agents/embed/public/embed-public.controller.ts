import type { Request, Response, NextFunction } from 'express';
import { AppError, ValidationError } from '../../../shared/errors';
import { SseWriter } from '../../runs/sse';
import type { PublicEmbed } from '../embed.repository';
import { clientIp, limitKeyForIp } from './client-ip';
import { EmbedPublicService } from './embed-public.service';
import { VISITOR_HEADER, VisitorTokenSchema, WidgetFeedbackSchema, WidgetMessageSchema } from './embed-public.types';
import { checkVisitorLimit } from './visitor-rate-limiter';

/** HTTP handlers for the public widget routes. Each runs after `embedCors`. */
export class EmbedPublicController {
  constructor(private readonly service = new EmbedPublicService()) {}

  /** `GET /embed/:publicId/config`: what the widget draws before the first message. */
  config = (_req: Request, res: Response): void => {
    const embed = res.locals.embed as PublicEmbed;
    res.json({ title: embed.title || embed.agent.name, greeting: embed.greeting, color: embed.color });
  };

  /**
   * `POST /embed/:publicId/messages`. A refusal before the run starts (bad input, the limit,
   * an unknown conversation, a revoked key) is a JSON error with its status; after that the
   * answer is Server-Sent Events.
   */
  message = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let sse: SseWriter | undefined;
    try {
      const embed = res.locals.embed as PublicEmbed;
      const token = visitorToken(req);
      const parsed = WidgetMessageSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      const limit = checkVisitorLimit(`${embed.id}:${limitKeyForIp(clientIp(req))}`, embed.messagesPerHour);
      if (!limit.ok) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        throw new AppError('Too many messages. Please wait a while and try again.', 429, 'EMBED_RATE_LIMITED');
      }
      const writer = new SseWriter(res);
      sse = writer;
      await this.service.reply(embed, token, parsed.data, (e) => writer.send(e.type, stripType(e)));
      writer.end();
    } catch (err) {
      if (sse?.started) {
        sse.end();
        return;
      }
      next(err);
    }
  };

  /**
   * `POST /embed/:publicId/feedback`: the visitor's thumb and optional comment on one answer.
   * Not counted against the message limit: it writes at most one row per answer.
   */
  feedback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const embed = res.locals.embed as PublicEmbed;
      const token = visitorToken(req);
      const parsed = WidgetFeedbackSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.feedback(embed, token, parsed.data));
    } catch (err) {
      next(err);
    }
  };

  /** `GET /embed/:publicId/conversations/:cid`: the visitor's own conversation. */
  conversation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const embed = res.locals.embed as PublicEmbed;
      res.json({ messages: await this.service.conversation(embed, visitorToken(req), req.params.cid) });
    } catch (err) {
      next(err);
    }
  };
}

function visitorToken(req: Request): string {
  const parsed = VisitorTokenSchema.safeParse(req.get(VISITOR_HEADER) ?? '');
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

function stripType<T extends { type: string }>(e: T): Omit<T, 'type'> {
  const { type: _type, ...rest } = e;
  return rest;
}
