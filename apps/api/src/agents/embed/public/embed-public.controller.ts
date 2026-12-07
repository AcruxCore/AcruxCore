import type { Request, Response, NextFunction } from 'express';
import { AppError, ValidationError } from '../../../shared/errors';
import { SseWriter } from '../../runs/sse';
import type { PublicEmbed } from '../embed.repository';
import { clientIp, limitKeyForIp } from './client-ip';
import { EmbedPublicService, type WidgetStreamHandle } from './embed-public.service';
import { VISITOR_HEADER, VisitorTokenSchema, WidgetFeedbackSchema, WidgetMessageSchema } from './embed-public.types';
import { checkVisitorLimit, LIVE_MESSAGES_PER_HOUR } from './visitor-rate-limiter';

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
   *
   * A message continuing a conversation in `waiting` or `human` mode starts no run: it counts
   * against the fixed live chat limit, is stored, and the stream holds one `message.stored { id }`.
   * If the chat returned to the agent meanwhile, nothing is stored and the message gets a run.
   */
  message = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let sse: SseWriter | undefined;
    try {
      const embed = res.locals.embed as PublicEmbed;
      const token = visitorToken(req);
      const parsed = WidgetMessageSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      const ipKey = limitKeyForIp(clientIp(req));
      const { conversationId } = parsed.data;
      const mode = conversationId ? await this.service.liveMode(embed, token, conversationId) : null;
      if (conversationId && mode !== null && mode !== 'agent') {
        refuseOverLimit(res, checkVisitorLimit(`${embed.id}:live:${ipKey}`, LIVE_MESSAGES_PER_HOUR));
        const stored = await this.service.liveMessage(embed, conversationId, parsed.data.message);
        if (stored) {
          const writer = new SseWriter(res);
          writer.send('message.stored', stored);
          writer.end();
          return;
        }
        // The chat went back to the agent since the mode was read: answer with a run as usual.
      }
      refuseOverLimit(res, checkVisitorLimit(`${embed.id}:${ipKey}`, embed.messagesPerHour));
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

  /** `GET /embed/:publicId/conversations/:cid`: the visitor's own conversation and its live chat mode. */
  conversation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const embed = res.locals.embed as PublicEmbed;
      res.json(await this.service.conversation(embed, visitorToken(req), req.params.cid));
    } catch (err) {
      next(err);
    }
  };

  /**
   * `GET /embed/:publicId/conversations/:cid/events`: the visitor's live chat stream. A refusal
   * (unknown conversation, another visitor's, too many streams) is a JSON error; after that it is
   * Server-Sent Events until the mode returns to `agent` or the client leaves.
   */
  events = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let handle: WidgetStreamHandle | undefined;
    let gone = false;
    res.on('close', () => {
      gone = true;
      handle?.close();
    });
    try {
      const embed = res.locals.embed as PublicEmbed;
      const token = visitorToken(req);
      const writer = new SseWriter(res, undefined, () => handle?.heartbeat());
      handle = await this.service.openEvents(embed, token, req.params.cid, limitKeyForIp(clientIp(req)), {
        emit: (e) => writer.send(e.type, stripType(e)),
        end: () => writer.end(),
      });
      // The client left while the stream was opening: the close listener ran before `handle` existed.
      if (gone) handle.close();
    } catch (err) {
      next(err);
    }
  };
}

/** Throws the visitor-facing 429, with `Retry-After`, for a refused rate limit check. */
function refuseOverLimit(res: Response, limit: ReturnType<typeof checkVisitorLimit>): void {
  if (limit.ok) return;
  res.setHeader('Retry-After', String(limit.retryAfterSec));
  throw new AppError('Too many messages. Please wait a while and try again.', 429, 'EMBED_RATE_LIMITED');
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
