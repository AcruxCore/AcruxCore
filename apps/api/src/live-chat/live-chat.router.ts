import { Router } from 'express';
import { requireAuth } from '../shared/middleware';
import { DashboardStreamController } from './events/dashboard-stream.controller';
import { handoversRouter } from './handovers/handovers.router';
import { presenceRouter } from './presence/presence.router';

const stream = new DashboardStreamController();

/** All live human handover routes (dashboard side). Mounted under `/api/v1`. */
export const liveChatRouter = Router();

liveChatRouter.use(presenceRouter);
liveChatRouter.use(handoversRouter);
// Session only: a dashboard tab holds it open; an API key has no tab.
liveChatRouter.get('/live-chat/events', requireAuth, stream.stream);
