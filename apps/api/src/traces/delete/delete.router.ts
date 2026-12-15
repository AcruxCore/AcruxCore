import { Router, IRouter } from 'express';
import { TraceDeleteRepository } from './delete.repository';
import { TraceDeleteService } from './delete.service';
import { TraceDeleteController } from './delete.controller';
import { requireAnyAuth, requireRole } from '../../shared/middleware';

const controller = new TraceDeleteController(new TraceDeleteService(new TraceDeleteRepository()));
const editors = requireRole('owner', 'admin', 'editor');

/**
 * Trace deletion. Owner/admin/editor, or a personal API key of one (a team-scoped key
 * has no user and is refused by `requireRole`). Mounted inside `tracesRouter`, which
 * precedes the `/traces/:id` query router; only DELETE and POST are handled here, so
 * the GET `/:id` handlers are unaffected.
 */
export const deleteRouter: IRouter = Router();

deleteRouter.post('/delete', requireAnyAuth, editors, controller.deleteMany);
deleteRouter.delete('/:id', requireAnyAuth, editors, controller.deleteOne);
