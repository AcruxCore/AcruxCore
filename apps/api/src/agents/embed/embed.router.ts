import { Router } from 'express';
import { requireAnyAuth, requireRole, validateUuidParam } from '../../shared/middleware';
import { EmbedController } from './embed.controller';

const controller = new EmbedController();

/** Website-widget settings of an agent (phase 6). Mounted under `/api/v1`. */
export const agentEmbedRouter = Router();

agentEmbedRouter.get('/agents/:id/embed', requireAnyAuth, validateUuidParam('id'), controller.get);
agentEmbedRouter.put('/agents/:id/embed', requireAnyAuth, validateUuidParam('id'), requireRole('owner', 'admin', 'editor'), controller.save);
