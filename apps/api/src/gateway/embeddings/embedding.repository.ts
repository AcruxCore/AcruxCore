import prisma from '../../shared/db/client';
import type { GatewayModel, ProviderConnection } from '@prisma/client';

/** A registered model together with the connection it calls. */
export type ModelWithCredential = GatewayModel & { credential: ProviderConnection };

/**
 * Reads what an embeddings call needs. The only file in `gateway/embeddings/` that
 * queries the database.
 */
export class EmbeddingRepository {
  /**
   * @param teamId - Isolation boundary.
   * @param modelId - `GatewayModel.id`.
   * @returns The model and its connection, or null when the id names no model in this team.
   */
  async findModel(teamId: string, modelId: string): Promise<ModelWithCredential | null> {
    return prisma.gatewayModel.findFirst({ where: { id: modelId, teamId }, include: { credential: true } });
  }
}
