import { Router } from 'express';
import { requireAnyAuth, requireRole, validateUuidParam } from '../../shared/middleware';
import { WebsiteController } from './website.controller';

const controller = new WebsiteController();
const editors = requireRole('owner', 'admin', 'editor');

/** A documents base's sitemap. Mounted under `/api/v1`. */
export const websiteRouter = Router();

websiteRouter.get('/knowledge-bases/:id/sitemap', requireAnyAuth, validateUuidParam('id'), controller.get);
websiteRouter.put('/knowledge-bases/:id/sitemap', requireAnyAuth, validateUuidParam('id'), editors, controller.put);
websiteRouter.delete('/knowledge-bases/:id/sitemap', requireAnyAuth, validateUuidParam('id'), editors, controller.remove);
websiteRouter.post('/knowledge-bases/:id/sitemap/crawl', requireAnyAuth, validateUuidParam('id'), editors, controller.crawl);
