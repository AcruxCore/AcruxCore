import { Router, type IRouter } from 'express';
import { requireAuth, requireRole } from '../shared/middleware';
import { FreePlanRepository } from './free-plan.repository';
import { FreePlanService } from './free-plan.service';
import { FreePlanController } from './free-plan.controller';
import { MoveAssistantsService } from './move-assistants.service';

const repo = new FreePlanRepository();
const controller = new FreePlanController(new FreePlanService(repo), new MoveAssistantsService(repo));

/**
 * The team's plan, for signed-in dashboard users only (a session):
 * - `GET /api/v1/plan`, any role: the plan describes the team, and every member sees the usage
 *   card and the lock messages built from it.
 * - `POST /api/v1/plan/move-assistants`, owner or admin: it creates a model, which only they may.
 * - `POST /api/v1/plan/test-embedding-model` and `POST /api/v1/plan/test-chat-model`, owner or
 *   admin: they call the provider with the team's key.
 */
export const freePlanRouter: IRouter = Router();

freePlanRouter.get('/plan', requireAuth, controller.status);
freePlanRouter.post('/plan/move-assistants', requireAuth, requireRole('owner', 'admin'), controller.moveAssistants);
freePlanRouter.post('/plan/test-embedding-model', requireAuth, requireRole('owner', 'admin'), controller.testEmbeddingModel);
freePlanRouter.post('/plan/test-chat-model', requireAuth, requireRole('owner', 'admin'), controller.testChatModel);
