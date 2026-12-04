import { Router, IRouter } from 'express';
import { ConnectionsRepository } from './connections.repository';
import { ConnectionsService } from './connections.service';
import { ConnectionsController } from './connections.controller';
import { requireAnyAuth, requireRole } from '../../shared/middleware';

const repo = new ConnectionsRepository();
const service = new ConnectionsService(repo);
const controller = new ConnectionsController(service);

/**
 * Router for /api/v1/gateway/connections. Mutations require owner/admin; reads
 * allow any authenticated role. Mounted in app.ts.
 */
export const connectionsRouter: IRouter = Router();

connectionsRouter.post('/', requireAnyAuth, requireRole('owner', 'admin'), controller.create);
connectionsRouter.get('/', requireAnyAuth, controller.list);
connectionsRouter.get('/:id', requireAnyAuth, controller.get);
// Owner/admin only, like creating a model: it spends a call on the team's provider key,
// and only the people who can register a model need the list.
connectionsRouter.get('/:id/models', requireAnyAuth, requireRole('owner', 'admin'), controller.listModels);
// Owner/admin only for the same reason as the model list: it spends a call on the team's key.
connectionsRouter.post('/:id/verify', requireAnyAuth, requireRole('owner', 'admin'), controller.verify);
connectionsRouter.patch('/:id', requireAnyAuth, requireRole('owner', 'admin'), controller.update);
connectionsRouter.delete('/:id', requireAnyAuth, requireRole('owner', 'admin'), controller.remove);
