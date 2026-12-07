import { Router } from 'express';
import { validateUuidParam } from '../../../shared/middleware';
import { embedCors } from './embed-cors.middleware';
import { EmbedPublicController } from './embed-public.controller';

const controller = new EmbedPublicController();

/**
 * The website widget's public routes (phase 6). No authentication: `embedCors` checks the
 * embed and the origin first. Mounted under `/api/v1`.
 */
export const embedPublicRouter = Router();

embedPublicRouter.use('/embed/:publicId', embedCors);
embedPublicRouter.get('/embed/:publicId/config', controller.config);
embedPublicRouter.post('/embed/:publicId/messages', controller.message);
embedPublicRouter.post('/embed/:publicId/feedback', controller.feedback);
embedPublicRouter.get('/embed/:publicId/conversations/:cid', validateUuidParam('cid'), controller.conversation);
embedPublicRouter.get('/embed/:publicId/conversations/:cid/events', validateUuidParam('cid'), controller.events);
