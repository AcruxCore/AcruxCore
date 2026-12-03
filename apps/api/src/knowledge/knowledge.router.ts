import { Router } from 'express';
import { requireAnyAuth, requireRole, validateUuidParam } from '../shared/middleware';
import { gatewayAuth } from '../gateway/keys/gateway-auth.middleware';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeController } from './knowledge.controller';
import { TablesService } from './tables/tables.service';

const controller = new KnowledgeController(new KnowledgeService(), new TablesService());
const editors = requireRole('owner', 'admin', 'editor');

/** Knowledge-base management routes (phase 6). Mounted under `/api/v1`. */
export const knowledgeRouter = Router();

knowledgeRouter.get('/knowledge-bases', requireAnyAuth, controller.list);
knowledgeRouter.post('/knowledge-bases', requireAnyAuth, editors, controller.create);
knowledgeRouter.get('/knowledge-bases/:id', requireAnyAuth, validateUuidParam('id'), controller.get);
knowledgeRouter.patch('/knowledge-bases/:id', requireAnyAuth, validateUuidParam('id'), editors, controller.update);
knowledgeRouter.delete('/knowledge-bases/:id', requireAnyAuth, validateUuidParam('id'), editors, controller.remove);
// Spends money (one embedding per query), so it takes the gateway's own auth: a virtual
// key's allow-lists and limits apply, and a session needs editor or above.
knowledgeRouter.post('/knowledge-bases/:id/search', validateUuidParam('id'), gatewayAuth, controller.search);
// Reads only: the SQL sandbox allows one SELECT and cannot change data, so no editor role.
knowledgeRouter.post('/knowledge-bases/:id/query', requireAnyAuth, validateUuidParam('id'), controller.query);
