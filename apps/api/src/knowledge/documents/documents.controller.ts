import type { z } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { firstIssueMessage, ValidationError } from '../../shared/errors';
import { DocumentsService } from './documents.service';
import { indexingCallerOf } from '../../free-plan/indexing-caller';
import { TablesService } from '../tables/tables.service';
import { DeleteRowQuerySchema, RowEditSchema, RowNumberSchema, RowsQuerySchema } from '../tables/tables.types';
import { PasteDocumentSchema, TEXT_TOO_LARGE, UpdateChunkSchema, UpdateDocumentSchema, type IncomingDocument } from './documents.types';

/** HTTP handlers for documents inside a knowledge base. */
export class DocumentsController {
  constructor(
    private readonly service: DocumentsService,
    private readonly tables: TablesService,
  ) {}

  /** Multipart `files` (after `uploadFiles`) or JSON `{ filename, text }`. */
  add = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      let incoming: IncomingDocument[];
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length > 0) {
        incoming = files.map((f) => ({ filename: f.originalname, buffer: f.buffer, sizeBytes: f.size }));
      } else {
        const parsed = PasteDocumentSchema.safeParse(req.body);
        if (!parsed.success) {
          const urlIssue = parsed.error.issues.find((i) => i.path[0] === 'sourceUrl');
          if (parsed.error.issues.some((i) => i.message === TEXT_TOO_LARGE)) throw new ValidationError(TEXT_TOO_LARGE);
          throw new ValidationError(
            urlIssue ? `sourceUrl: ${urlIssue.message}` : 'Send files as multipart field "files", or JSON { filename, text } or { sourceUrl, text }.',
          );
        }
        const { filename, text, sourceUrl } = parsed.data;
        if (sourceUrl !== undefined) {
          const { document, created } = await this.service.push(req.teamId!, req.user?.id ?? null, req.params.id, { sourceUrl, text, filename }, await indexingCallerOf(req));
          res.status(created ? 201 : 200).json({ data: [document] });
          return;
        }
        incoming = [{ filename: filename!, text, sizeBytes: Buffer.byteLength(text) }];
      }
      const data = await this.service.add(req.teamId!, req.user?.id ?? null, req.params.id, incoming, await indexingCallerOf(req));
      res.status(201).json({ data });
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.list(req.teamId!, req.params.id));
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.remove(req.teamId!, req.params.id, req.params.docId);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  reprocess = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.reprocess(req.teamId!, req.params.id, req.params.docId, await indexingCallerOf(req)));
    } catch (err) {
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.get(req.teamId!, req.params.id, req.params.docId));
    } catch (err) {
      next(err);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = UpdateDocumentSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.json(await this.service.update(req.teamId!, req.user?.id ?? null, req.params.id, req.params.docId, parsed.data, await indexingCallerOf(req)));
    } catch (err) {
      next(err);
    }
  };

  listChunks = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.listChunks(req.teamId!, req.params.id, req.params.docId));
    } catch (err) {
      next(err);
    }
  };

  updateChunk = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = UpdateChunkSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      const { id, docId, chunkId } = req.params;
      res.json(await this.service.updateChunk(req.teamId!, req.user?.id ?? null, id, docId, chunkId, parsed.data.content, await indexingCallerOf(req)));
    } catch (err) {
      next(err);
    }
  };

  removeChunk = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id, docId, chunkId } = req.params;
      await this.service.removeChunk(req.teamId!, req.user?.id ?? null, id, docId, chunkId);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  /** `GET …/documents/:docId/rows?limit&offset`: one page of a tables base's table. */
  rows = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = RowsQuerySchema.safeParse(req.query);
      if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
      res.json(await this.tables.rows(req.teamId!, req.params.id, req.params.docId, parsed.data.limit, parsed.data.offset));
    } catch (err) {
      next(err);
    }
  };

  /** `POST …/documents/:docId/rows`: adds a row; 201 with the updated table document. */
  addRow = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseOrThrow(RowEditSchema, req.body);
      res.status(201).json(await this.tables.editRow(req.teamId!, req.params.id, req.params.docId, body.expectedHash, { op: 'add', values: body.values }));
    } catch (err) {
      next(err);
    }
  };

  /** `PATCH …/documents/:docId/rows/:rowNumber`: changes the named columns of one row. */
  updateRow = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rowNumber = parseOrThrow(RowNumberSchema, req.params.rowNumber);
      const body = parseOrThrow(RowEditSchema, req.body);
      res.json(await this.tables.editRow(req.teamId!, req.params.id, req.params.docId, body.expectedHash, { op: 'update', rowNumber, values: body.values }));
    } catch (err) {
      next(err);
    }
  };

  /** `DELETE …/documents/:docId/rows/:rowNumber?expectedHash=`: removes one row. */
  deleteRow = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rowNumber = parseOrThrow(RowNumberSchema, req.params.rowNumber);
      const query = parseOrThrow(DeleteRowQuerySchema, req.query);
      res.json(await this.tables.editRow(req.teamId!, req.params.id, req.params.docId, query.expectedHash, { op: 'delete', rowNumber }));
    } catch (err) {
      next(err);
    }
  };
}

/** Parses with a Zod schema, or throws the first issue as a 400. */
function parseOrThrow<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ValidationError(firstIssueMessage(parsed.error.issues));
  return parsed.data;
}
