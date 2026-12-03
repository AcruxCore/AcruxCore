import { Router } from 'express';
import { requireAnyAuth, validateUuidParam } from '../../shared/middleware';
import { gatewayAuth } from '../../gateway/keys/gateway-auth.middleware';
import { RunsController } from './runs.controller';

const controller = new RunsController();

/** Agent run routes (phase 6). Mounted under `/api/v1`. */
export const agentRunsRouter = Router();

// Spends money, so it takes the gateway's own auth: a virtual key's allow-lists, limits
// and budgets apply to every model and embedding call the run makes.
agentRunsRouter.post('/agents/:agentRef/runs', gatewayAuth, controller.start);
agentRunsRouter.get('/agents/:id/runs', requireAnyAuth, validateUuidParam('id'), controller.list);
agentRunsRouter.get('/agents/:id/runs/:runId', requireAnyAuth, validateUuidParam('id'), validateUuidParam('runId'), controller.get);
