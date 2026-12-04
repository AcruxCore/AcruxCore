import type { Request, Response, NextFunction } from 'express';
import { ForbiddenError, firstIssueMessage, ValidationError } from '../shared/errors';
import { isDashboardSession } from '../free-plan/dashboard-origin';
import { discoverSitemap } from './sitemap-discovery';
import type { WebsiteSetupService } from './website-setup.service';
import { DiscoverSitemapSchema, WebsiteSetupSchema } from './website-setup.types';

/**
 * HTTP boundary of the website setup. Both routes are for a signed-in person on the setup
 * screen: an API key or virtual key is refused, and so is a session whose email is not
 * verified (where verification is off, every account counts as verified).
 */
export class WebsiteSetupController {
  constructor(private readonly service: WebsiteSetupService) {}

  /** `POST /website-setup/discover` — `{ url }` → `{ sitemapUrl, tried }`. */
  discover = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      assertVerifiedSession(req);
      const parsed = DiscoverSitemapSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.status(200).json(await discoverSitemap(parsed.data.url));
    } catch (err) {
      next(err);
    }
  };

  /** `POST /website-setup` — `{ siteUrl, sitemapUrl }` → the new agent, base, prompt and widget. */
  setup = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      assertVerifiedSession(req);
      const parsed = WebsiteSetupSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      const result = await this.service.setup({ teamId: req.teamId!, userId: req.user!.id, role: req.teamRole }, parsed.data);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  };
}

/**
 * @throws {ForbiddenError} 403 `SESSION_REQUIRED` for an API key or virtual key; 403
 *   `EMAIL_NOT_VERIFIED` for a session whose email is not verified.
 */
function assertVerifiedSession(req: Request): void {
  if (!isDashboardSession(req) || !req.user) {
    throw new ForbiddenError('SESSION_REQUIRED', 'Set up a website assistant from the dashboard, signed in.');
  }
  if (req.emailVerified !== true) {
    throw new ForbiddenError('EMAIL_NOT_VERIFIED', 'Confirm your email address first, then set up your assistant.');
  }
}
