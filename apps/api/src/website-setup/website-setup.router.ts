import { Router, type IRouter } from 'express';
import { requireAnyAuth, requireRole } from '../shared/middleware';
import { WebsiteSetupController } from './website-setup.controller';
import { WebsiteSetupService } from './website-setup.service';

const controller = new WebsiteSetupController(new WebsiteSetupService());

/**
 * `POST /api/v1/website-setup/discover` and `POST /api/v1/website-setup`. Owners and admins only:
 * the setup turns on the widget, whose key only an owner or admin may create, so an editor is
 * refused here, before anything is created, rather than at the last step. Discovery has the same
 * bar, since it only serves the setup screen.
 *
 * `requireAnyAuth` rather than `requireAuth`, so an API-key caller gets a 403 that names the
 * reason instead of a 401 that reads as a bad key; the controller then refuses every caller that
 * is not a verified dashboard session.
 */
export const websiteSetupRouter: IRouter = Router();

websiteSetupRouter.post('/website-setup/discover', requireAnyAuth, requireRole('owner', 'admin'), controller.discover);
websiteSetupRouter.post('/website-setup', requireAnyAuth, requireRole('owner', 'admin'), controller.setup);
