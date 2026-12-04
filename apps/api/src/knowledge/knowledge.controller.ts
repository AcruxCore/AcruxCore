import type { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../shared/errors';
import { KnowledgeService } from './knowledge.service';
import { TablesService } from './tables/tables.service';
import { QueryTablesSchema } from './tables/tables.types';
import { CreateKnowledgeBaseSchema, SearchKnowledgeBaseSchema, UpdateKnowledgeBaseSchema } from './knowledge.types';
import { freeModelCallerOf } from '../free-plan/dashboard-origin';
import { indexingCallerOf } from '../free-plan/indexing-caller';

/** HTTP handlers for knowledge-base management: validate → service → respond. */
export class KnowledgeController {
  constructor(
    private readonly service: KnowledgeService,
    private readonly tables: TablesService,
  ) {}

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = CreateKnowledgeBaseSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.status(201).json(await this.service.create(req.teamId!, req.user?.id ?? null, parsed.data, await indexingCallerOf(req)));
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.list(req.teamId!));
    } catch (err) {
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await this.service.get(req.teamId!, req.params.id));
    } catch (err) {
      next(err);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = UpdateKnowledgeBaseSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.service.update(req.teamId!, req.user?.id ?? null, req.params.id, parsed.data, await indexingCallerOf(req)));
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.remove(req.teamId!, req.user?.id ?? null, req.params.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  /**
   * Runs behind `gatewayAuth`, so `req.gateway` carries the caller's key scope: its allow-lists
   * and RPM limit apply to the embedding, rerank and decision calls. Only a verified dashboard
   * session may search a base on the free plan's managed embedding model.
   */
  search = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = SearchKnowledgeBaseSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      const { query, ...settings } = parsed.data;
      // Dashboard search may embed with free-embedding; an API-key or virtual-key search may not.
      const ctx = { ...req.gateway!, ...freeModelCallerOf(req) };
      const { hits, dropped, stages } = await this.service.search(ctx, req.params.id, query, settings);
      res.json({ data: hits, dropped, stages });
    } catch (err) {
      next(err);
    }
  };

  /** `POST /knowledge-bases/:id/query`: SQL over a tables base. Read-only, so any authenticated caller. */
  query = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = QueryTablesSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
      res.json(await this.tables.query(req.teamId!, req.params.id, parsed.data.sql));
    } catch (err) {
      next(err);
    }
  };
}
