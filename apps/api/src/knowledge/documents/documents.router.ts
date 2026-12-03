import { Router } from 'express';
import { requireAnyAuth, requireRole, validateUuidParam } from '../../shared/middleware';
import { DocumentsService } from './documents.service';
import { DocumentsController } from './documents.controller';
import { TablesService } from '../tables/tables.service';
import { uploadFiles } from './upload-files';
import { releasesUploadPlace, uploadGate } from './upload-gate';

const controller = new DocumentsController(new DocumentsService(), new TablesService());
const editors = requireRole('owner', 'admin', 'editor');

/** Document routes inside a knowledge base. Mounted under `/api/v1`. */
export const documentsRouter = Router();

documentsRouter.get('/knowledge-bases/:id/documents', requireAnyAuth, validateUuidParam('id'), controller.list);
documentsRouter.post('/knowledge-bases/:id/documents', requireAnyAuth, validateUuidParam('id'), editors, uploadGate, uploadFiles, releasesUploadPlace(controller.add));
documentsRouter.delete(
  '/knowledge-bases/:id/documents/:docId',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  editors,
  controller.remove,
);
documentsRouter.post(
  '/knowledge-bases/:id/documents/:docId/reprocess',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  editors,
  controller.reprocess,
);

documentsRouter.get(
  '/knowledge-bases/:id/documents/:docId',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  controller.get,
);
documentsRouter.patch(
  '/knowledge-bases/:id/documents/:docId',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  editors,
  controller.update,
);
documentsRouter.get(
  '/knowledge-bases/:id/documents/:docId/rows',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  controller.rows,
);
documentsRouter.post(
  '/knowledge-bases/:id/documents/:docId/rows',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  editors,
  controller.addRow,
);
documentsRouter.patch(
  '/knowledge-bases/:id/documents/:docId/rows/:rowNumber',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  editors,
  controller.updateRow,
);
documentsRouter.delete(
  '/knowledge-bases/:id/documents/:docId/rows/:rowNumber',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  editors,
  controller.deleteRow,
);
documentsRouter.get(
  '/knowledge-bases/:id/documents/:docId/chunks',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  controller.listChunks,
);
documentsRouter.patch(
  '/knowledge-bases/:id/documents/:docId/chunks/:chunkId',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  validateUuidParam('chunkId'),
  editors,
  controller.updateChunk,
);
documentsRouter.delete(
  '/knowledge-bases/:id/documents/:docId/chunks/:chunkId',
  requireAnyAuth,
  validateUuidParam('id'),
  validateUuidParam('docId'),
  validateUuidParam('chunkId'),
  editors,
  controller.removeChunk,
);
