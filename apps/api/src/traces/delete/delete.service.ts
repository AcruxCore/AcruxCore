import { NotFoundError } from '../../shared/errors';
import { TraceDeleteRepository } from './delete.repository';
import type { DeleteTracesBody } from './delete.types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TraceDeleteService {
  constructor(private readonly repo: TraceDeleteRepository) {}

  /** Deletes one trace by id or client id. @throws {NotFoundError} when the team has no such trace. */
  async deleteOne(teamId: string, actorId: string, id: string): Promise<void> {
    // A non-UUID can match nothing, and Postgres would reject the cast.
    const deleted = UUID_RE.test(id) ? await this.repo.deleteByIds(teamId, [id], { actorId }) : 0;
    if (deleted === 0) throw new NotFoundError('Trace not found.');
  }

  /** Deletes by id list or by end user. @returns The number of traces deleted. */
  async deleteMany(teamId: string, actorId: string, body: DeleteTracesBody): Promise<number> {
    return 'ids' in body
      ? this.repo.deleteByIds(teamId, body.ids, { actorId })
      : this.repo.deleteByUser(teamId, body.userId, { actorId });
  }
}
