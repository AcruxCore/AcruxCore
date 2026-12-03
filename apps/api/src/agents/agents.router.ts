import { Router } from 'express';
import { requireAnyAuth, requireRole, validateUuidParam } from '../shared/middleware';
import { AgentsService } from './agents.service';
import { AgentsController } from './agents.controller';

const controller = new AgentsController(new AgentsService());
const editors = requireRole('owner', 'admin', 'editor');

/** Agent definition routes (phase 6). Mounted under `/api/v1`. */
export const agentsRouter = Router();

agentsRouter.get('/agents', requireAnyAuth, controller.list);
agentsRouter.post('/agents', requireAnyAuth, editors, controller.create);
agentsRouter.get('/agents/:id', requireAnyAuth, validateUuidParam('id'), controller.get);
agentsRouter.patch('/agents/:id', requireAnyAuth, validateUuidParam('id'), editors, controller.update);
agentsRouter.delete('/agents/:id', requireAnyAuth, validateUuidParam('id'), editors, controller.remove);
