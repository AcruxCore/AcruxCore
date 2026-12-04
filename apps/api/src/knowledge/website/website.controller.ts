import type { NextFunction, Request, Response } from 'express';
import { firstIssueMessage, ValidationError } from '../../shared/errors';
import { WebsiteService } from './website.service';
import { indexingCallerOf } from '../../free-plan/indexing-caller';
import { CrawlRequestSchema, PutSitemapSchema } from './website.types';

/** HTTP handlers for a documents base's sitemap. */
export class WebsiteController {
  constructor(private readonly service = new WebsiteService()) {}

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.get(req.teamId!, req.params.id));
    } catch (err) {
      next(err);
    }
  };

  put = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PutSitemapSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.json(await this.service.put(req.teamId!, req.user?.id ?? null, req.params.id, parsed.data, await indexingCallerOf(req)));
    } catch (err) {
      next(err);
    }
  };

  crawl = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = CrawlRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.status(202).json(await this.service.crawl(req.teamId!, req.params.id, parsed.data.full ?? false, await indexingCallerOf(req)));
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
