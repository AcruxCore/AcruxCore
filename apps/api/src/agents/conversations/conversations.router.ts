import { Router } from 'express';
import { requireAnyAuth, requireRole, validateUuidParam } from '../../shared/middleware';
import { ConversationsController } from './conversations.controller';

const controller = new ConversationsController();

/** Agent conversation routes (phase 6). Mounted under `/api/v1`. */
export const agentConversationsRouter = Router();

agentConversationsRouter.get('/agents/:id/conversations', requireAnyAuth, validateUuidParam('id'), controller.list);
agentConversationsRouter.get(
  '/agents/:id/conversations/:cid',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('cid'),
  controller.get,
);
agentConversationsRouter.delete(
  '/agents/:id/conversations/:cid',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('cid'),
  requireRole('owner', 'admin', 'editor'),
  controller.remove,
);
