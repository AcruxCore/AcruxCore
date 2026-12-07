import { Router } from 'express';
import { requireAuth, requireRole, validateUuidParam } from '../../shared/middleware';
import { HandoversController } from './handovers.controller';

const controller = new HandoversController();
const editors = requireRole('owner', 'admin', 'editor');

/**
 * Live chat list and actions. Session only, like the rest of the Live chat page: a chat is
 * answered by a person, not an API key. Any member may read; owners, admins and editors may act.
 * Mounted under `/api/v1`.
 */
export const handoversRouter = Router();

handoversRouter.get('/live-chat/chats', requireAuth, controller.list);
handoversRouter.post('/live-chat/chats/:handoverId/take', requireAuth, validateUuidParam('handoverId'), editors, controller.take);
handoversRouter.post('/live-chat/chats/:handoverId/return', requireAuth, validateUuidParam('handoverId'), editors, controller.returnToQueue);
handoversRouter.post('/live-chat/chats/:handoverId/close', requireAuth, validateUuidParam('handoverId'), editors, controller.close);
handoversRouter.post('/live-chat/chats/:handoverId/messages', requireAuth, validateUuidParam('handoverId'), editors, controller.postMessage);
