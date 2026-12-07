import { Router } from 'express';
import { requireAuth, requireRole } from '../../shared/middleware';
import { PresenceController } from './presence.controller';

const controller = new PresenceController();

/**
 * Presence routes for live chat. Session only: presence is a person at a dashboard tab, which an
 * API key is not. Mounted under `/api/v1` by the live chat router.
 */
export const presenceRouter = Router();

presenceRouter.post('/live-chat/presence', requireAuth, requireRole('owner', 'admin', 'editor'), controller.set);
presenceRouter.post('/live-chat/presence/heartbeat', requireAuth, controller.heartbeat);
presenceRouter.get('/live-chat/presence', requireAuth, controller.get);
