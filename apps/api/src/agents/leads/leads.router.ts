import { Router } from 'express';
import { requireAnyAuth, requireRole, validateUuidParam } from '../../shared/middleware';
import { LeadsController } from './leads.controller';

const controller = new LeadsController();
const editors = requireRole('owner', 'admin', 'editor');

/** An agent's leads (phase 6, FAQ Q21). Mounted under `/api/v1`. */
export const agentLeadsRouter = Router();

agentLeadsRouter.get('/agents/:id/leads', requireAnyAuth, validateUuidParam('id'), controller.list);
agentLeadsRouter.patch(
  '/agents/:id/leads/:leadId',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('leadId'),
  editors,
  controller.update,
);
agentLeadsRouter.delete(
  '/agents/:id/leads/:leadId',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('leadId'),
  editors,
  controller.remove,
);
