import { ConnectionsRepository } from './connections.repository';
import { encryptSecret } from './crypto';
import { resolveConnectionSecret } from './connection-secret';
import { connectionHeaders } from './connection-headers';
import { ModelListCache, modelListCache } from './model-list-cache';
import { listProviderModels } from '../providers/list-models';
import { getAdapter, ProviderError } from '../providers/adapter';
import type { ProviderCredentials } from '../providers/types';
import { getRerankAdapter } from '../rerank/rerank-adapters';
import { keyCheckKind, probeKeyEndpoint } from './key-check';
import { redactSecret } from './redact-secret';
import { failedKeyCheck } from './key-check-outcome';
import { raceDeadline } from '../completions/deadline';
import {
  ConnectionModelsResult,
  ConnectionVerifyResult,
  CreateConnectionDto,
  UpdateConnectionDto,
  ProviderConnectionDto,
} from './connections.types';
import { ProviderConnection } from '../../shared/db/schema';
import { audit } from '../../shared/audit';
import prisma from '../../shared/db/client';
import { ConflictError, ManagedReadOnlyError, NotFoundError, ValidationError } from '../../shared/errors';
import { Prisma, type GatewayModelKind } from '@prisma/client';

/** Longest a save waits for the provider to answer the key check. */
const VERIFY_TIMEOUT_MS = 10_000;

/** The note when the key could not be tested: the connection has no model to call yet. */
const NO_MODEL_TO_TEST = 'Add a model on this key, then test it again.';

/** A result for each outcome of the key check (see {@link ConnectionVerifyResult}). */
const PASSED: ConnectionVerifyResult = { verified: true, error: null, note: null };
const NOT_TESTED_YET: ConnectionVerifyResult = { verified: false, error: null, note: NO_MODEL_TO_TEST };

/** The one input each model kind is tested with: the smallest call the provider bills. */
const KEY_CHECK_TEXT = 'ping';

/**
 * Business logic for provider connections: encrypts secrets on write, masks them
 * on read, enforces team isolation, and emits audit events for create/delete.
 */
export class ConnectionsService {
  constructor(private readonly repo: ConnectionsRepository) {}

  /**
   * Encrypts the provider key, stores the connection, and emits
   * `provider_connection_created`.
   *
   * @param teamId - The team the connection belongs to.
   * @param actorId - The user creating it (written to createdBy + audit).
   * @param dto - Validated create payload (provider, label, apiKey, config).
   * @returns The masked connection (no plaintext key, no ciphertext). The key is tested
   *   before returning: `verifiedAt` is set when it passed, else null with `verifyError`.
   *   A failed test never fails the save.
   */
  async create(
    teamId: string,
    actorId: string,
    dto: CreateConnectionDto,
  ): Promise<ProviderConnectionDto> {
    const row = await this.repo.create({
      teamId,
      provider: dto.provider,
      label: dto.label,
      secretCiphertext: encryptSecret(dto.apiKey),
      keyLastFour: dto.apiKey.slice(-4),
      config: dto.config as Prisma.InputJsonValue,
      createdBy: actorId,
    });

    await audit(prisma, {
      teamId,
      actorId,
      event: 'provider_connection_created',
      metadata: { connectionId: row.id, provider: row.provider, label: row.label },
    });

    return this.verifyAfterSave(row);
  }

  /**
   * Lists the team's connections, masked.
   *
   * @param teamId - The current team's UUID.
   */
  async list(teamId: string): Promise<ProviderConnectionDto[]> {
    const rows = await this.repo.listByTeam(teamId);
    return rows.map((row) => this.toDto(row));
  }

  /**
   * Fetches one masked connection scoped to the team.
   *
   * @param id - Connection UUID.
   * @param teamId - Isolation boundary.
   * @throws {NotFoundError} If the connection does not exist or is in another team.
   */
  async get(id: string, teamId: string): Promise<ProviderConnectionDto> {
    const row = await this.repo.findByIdForTeam(id, teamId);
    if (!row) throw new NotFoundError('Provider connection not found.');
    return this.toDto(row);
  }

  /**
   * Lists the models this credential can call, read live from its provider.
   *
   * Feeds the upstream-model dropdown in the New model dialog. A successful list is
   * cached for an hour per connection version (see {@link ModelListCache}). A provider failure (bad
   * key, blocked base URL, timeout) comes back as `ok: false` with a message rather
   * than an error status, the same as the model Test call: the dialog shows the reason
   * and lets the user type the id, so a failure here never blocks creating a model.
   *
   * @param id - Connection UUID.
   * @param teamId - Isolation boundary.
   * @returns `{ ok: true, models }`, or `{ ok: false, error }` when the provider could not be read.
   * @throws {NotFoundError} If the connection does not exist or is in another team.
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY on the free plan's managed connection.
   */
  async listModels(id: string, teamId: string): Promise<ConnectionModelsResult> {
    const row = await this.repo.findByIdForTeam(id, teamId);
    if (!row) throw new NotFoundError('Provider connection not found.');
    // It would call OpenRouter with the platform key outside the gateway, and the managed
    // models are fixed, so no dialog needs the list.
    if (row.managed) throw new ManagedReadOnlyError();

    const cacheKey = ModelListCache.key(row.id, row.updatedAt);
    const cached = modelListCache.get(cacheKey);
    if (cached) return { ok: true, models: cached };

    const config = (row.config ?? {}) as Record<string, unknown>;
    const baseUrl = typeof config['base_url'] === 'string' ? (config['base_url'] as string) : undefined;
    let secret: string | undefined;
    try {
      secret = resolveConnectionSecret(row);
      const models = await listProviderModels(row.provider, {
        apiKey: secret,
        baseUrl,
        headers: connectionHeaders(row.config, row.id),
      });
      modelListCache.set(cacheKey, models);
      return { ok: true, models };
    } catch (err) {
      // A host may echo the Authorization header in its refusal; the key never reaches the caller.
      if (err instanceof ProviderError && err.providerCode === 'SSRF_BLOCKED') {
        return { ok: false, error: redactSecret(`${err.message}. Check this credential's base URL — it must be a public address.`, secret) };
      }
      if (err instanceof ProviderError || (err instanceof Error && err.name === 'TimeoutError')) {
        return { ok: false, error: redactSecret(err.message, secret) };
      }
      // Anything else (a decrypt failure, a socket error) is reported, not thrown: the
      // dialog's fallback is the same, and the message is the useful part.
      return { ok: false, error: redactSecret(err instanceof Error ? err.message : 'Could not read the model list.', secret) };
    }
  }

  /**
   * Updates label/config and/or rotates the key (re-encrypting and refreshing
   * `keyLastFour` when a new `apiKey` is supplied), and emits
   * `provider_connection_updated` — `metadata.rotatedKey` distinguishes a key
   * rotation from a label/config-only update rather than using a second enum value.
   *
   * @param id - Connection UUID.
   * @param teamId - Isolation boundary (verified before mutating).
   * @param actorId - The user performing the update (for audit).
   * @param dto - Validated partial update.
   * @returns The updated masked connection. A new `apiKey` resets `verifiedAt` and is tested
   *   again, with the result in `verifiedAt` / `verifyError`; the save stands either way.
   * @throws {NotFoundError} If the connection does not exist or is in another team.
   * @throws {ValidationError} If `config.headers` is set on a provider other than
   *   `openai_compatible` (issue #790).
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY on the free plan's managed connection.
   */
  async update(
    id: string,
    teamId: string,
    actorId: string,
    dto: UpdateConnectionDto,
  ): Promise<ProviderConnectionDto> {
    const existing = await this.repo.findByIdForTeam(id, teamId);
    if (!existing) throw new NotFoundError('Provider connection not found.');
    if (existing.managed) throw new ManagedReadOnlyError();
    const settingHeaders = dto.config?.['headers'] !== undefined && dto.config['headers'] !== null;
    if (settingHeaders && existing.provider !== 'openai_compatible') {
      throw new ValidationError('config.headers is supported only on openai_compatible connections.');
    }

    const patch: {
      label?: string;
      secretCiphertext?: Buffer;
      keyLastFour?: string;
      config?: Prisma.InputJsonValue;
      verifiedAt?: Date | null;
    } = {};
    if (dto.label !== undefined) patch.label = dto.label;
    // Merged into the stored config, never substituted for it. A PATCH that named
    // only an unrelated key used to replace the whole object, so editing (say) an
    // `organization` silently dropped the `base_url` an `openai_compatible`
    // connection requires — and every model on that credential then failed with a
    // non-retriable MISSING_BASE_URL that pointed nowhere near the edit.
    //
    // JSON Merge Patch (RFC 7396) rather than a plain spread: a key sent as `null`
    // is removed. A plain merge has no way to express a removal at all, which would
    // strand a connection pointing at a host that no longer exists.
    if (dto.config !== undefined) {
      const current =
        existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
          ? (existing.config as Record<string, unknown>)
          : {};
      const merged: Record<string, unknown> = { ...current };
      for (const [key, value] of Object.entries(dto.config)) {
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      patch.config = merged as Prisma.InputJsonValue;
    }
    const rotatedKey = dto.apiKey !== undefined;
    if (rotatedKey) {
      patch.secretCiphertext = encryptSecret(dto.apiKey!);
      patch.keyLastFour = dto.apiKey!.slice(-4);
      // A new key is untested until it passes, so it cannot keep the old key's unlock.
      patch.verifiedAt = null;
    }

    const row = await this.repo.update(id, patch);

    await audit(prisma, {
      teamId,
      actorId,
      event: 'provider_connection_updated',
      metadata: { connectionId: id, rotatedKey },
    });

    return rotatedKey ? this.verifyAfterSave(row) : this.toDto(row);
  }

  /**
   * Tests the saved key against its provider and records the pass. A passing key sets
   * `verifiedAt`, which is what lets a team leave the free plan. A failing test leaves
   * `verifiedAt` as it was: a provider outage must not take back an unlock a good key already earned.
   *
   * @param id - Connection UUID.
   * @param teamId - Isolation boundary.
   * @returns The check's outcome: passed, failed with the provider's reason, or not tested yet
   *   with a `note` (no model to call); see {@link ConnectionVerifyResult}.
   * @throws {NotFoundError} If the connection does not exist or is in another team.
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY on the free plan's managed connection.
   */
  async verify(id: string, teamId: string): Promise<ConnectionVerifyResult> {
    const row = await this.repo.findByIdForTeam(id, teamId);
    if (!row) throw new NotFoundError('Provider connection not found.');
    if (row.managed) throw new ManagedReadOnlyError();
    const result = await this.checkKey(row);
    if (result.verified) await this.repo.markVerified(row.id);
    return result;
  }

  /**
   * Runs the key check for a just-saved row and returns its DTO with the outcome.
   * Never throws for a failed check.
   */
  private async verifyAfterSave(row: ProviderConnection): Promise<ProviderConnectionDto> {
    const result = await this.checkKey(row);
    if (!result.verified) return this.toDto(row, result.error, result.note);
    return this.toDto(await this.repo.markVerified(row.id));
  }

  /**
   * Proves the row's key works, the way {@link keyCheckKind} says is trustworthy for its host.
   * A model list counts as proof only where the provider refuses a bad key; on any other host
   * it can be public, so one call on a registered model is the proof and the list is never a
   * fallback there. The model is the connection's first chat or decision model (one output token),
   * else its first embedding model (one input), else its first rerank model (one document). With
   * no model the result is "not tested yet", not a failure. In every mode (key endpoint, list,
   * model call) an answer with any status but 401 or 403, a timeout or a network error is an
   * unfinished test, not a failure, since only those two statuses are about the key
   * ({@link failedKeyCheck}). A failure's reason never contains the key. A list that answers 404 or 405 (a host
   * with no such route) falls through to that call too. Bypasses the list cache, so a re-test
   * really calls the provider. Bounded by {@link VERIFY_TIMEOUT_MS}. Never throws.
   */
  private async checkKey(row: ProviderConnection): Promise<ConnectionVerifyResult> {
    const deadline = AbortSignal.timeout(VERIFY_TIMEOUT_MS);
    let secret: string | undefined;
    try {
      const config = (row.config ?? {}) as Record<string, unknown>;
      const baseUrl = typeof config['base_url'] === 'string' ? (config['base_url'] as string) : undefined;
      secret = resolveConnectionSecret(row);
      const creds = {
        apiKey: secret,
        baseUrl,
        headers: connectionHeaders(row.config, row.id),
      };
      const kind = keyCheckKind(row.provider, baseUrl);
      if (kind === 'key-endpoint') {
        await raceDeadline(probeKeyEndpoint(baseUrl!, creds), deadline);
        return PASSED;
      }
      const callFirstModel = async (): Promise<ConnectionVerifyResult> => {
        const model = await this.repo.findFirstTestableModel(row.id);
        if (!model) return NOT_TESTED_YET;
        await raceDeadline(this.callModel(row.provider, model, creds, deadline), deadline);
        return PASSED;
      };
      const listHasModels = async (): Promise<boolean> =>
        (await raceDeadline(listProviderModels(row.provider, creds), deadline)).length > 0;

      if (kind === 'list') {
        try {
          if (await listHasModels()) return PASSED;
        } catch (err) {
          if (!(err instanceof ProviderError && (err.status === 404 || err.status === 405))) throw err;
        }
        return await callFirstModel();
      }
      // No list fallback here: such a host's list may be public and would pass any key. Once a
      // model exists, POST /verify or the first successful gateway call verifies the key.
      return await callFirstModel();
    } catch (err) {
      // Only a 401 or 403 (from the key endpoint, the list or the model call) rejects the key;
      // anything else that says nothing about it leaves the test unfinished. No reason holds the key.
      return failedKeyCheck(err, secret);
    }
  }

  /**
   * The smallest billed call on one model, by its kind: a chat or decision model answers one
   * token (`max_tokens: 1`, which every chat adapter sends in the provider's own field), an
   * embedding model embeds one word, a rerank model ranks one document.
   *
   * @throws {ProviderError} The provider refused the call (a bad key among other reasons).
   * @throws {Error} The connection's provider has no API for the model's kind.
   */
  private async callModel(
    provider: ProviderConnection['provider'],
    model: { kind: GatewayModelKind; upstreamModel: string },
    creds: ProviderCredentials,
    deadline: AbortSignal,
  ): Promise<void> {
    if (model.kind === 'embedding') {
      const adapter = getAdapter(provider);
      if (!adapter.embed) throw new Error(`${provider} has no embeddings API.`);
      await adapter.embed({ model: model.upstreamModel, input: [KEY_CHECK_TEXT] }, creds, deadline);
      return;
    }
    if (model.kind === 'rerank') {
      const adapter = getRerankAdapter(provider);
      if (!adapter) throw new Error(`${provider} cannot rerank.`);
      await adapter.rerank({ model: model.upstreamModel, query: KEY_CHECK_TEXT, documents: [KEY_CHECK_TEXT], topN: 1 }, creds, deadline);
      return;
    }
    await getAdapter(provider).chatCompletion(
      { model: model.upstreamModel, messages: [{ role: 'user', content: KEY_CHECK_TEXT }], max_tokens: 1 },
      creds,
      deadline,
    );
  }

  /**
   * Deletes a connection (hard delete) and emits `provider_connection_deleted`.
   *
   * @param id - Connection UUID.
   * @param teamId - Isolation boundary (verified before deleting).
   * @param actorId - The user performing the delete (for audit).
   * @throws {NotFoundError} If the connection does not exist or is in another team.
   * @throws {ConflictError} 409 CREDENTIAL_IN_USE if a registered model still binds this credential
   *   (the FK is `onDelete: Restrict`).
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY on the free plan's managed connection.
   */
  async delete(id: string, teamId: string, actorId: string): Promise<void> {
    const existing = await this.repo.findByIdForTeam(id, teamId);
    if (!existing) throw new NotFoundError('Provider connection not found.');
    if (existing.managed) throw new ManagedReadOnlyError();

    try {
      await this.repo.delete(id);
    } catch (err) {
      // Prisma throws P2003 (FK constraint) when a gateway_models row still references it.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
        throw new ConflictError(
          'CREDENTIAL_IN_USE',
          'This credential is used by one or more registered models. Delete or reassign them first.',
        );
      }
      throw err;
    }

    await audit(prisma, {
      teamId,
      actorId,
      event: 'provider_connection_deleted',
      metadata: { connectionId: id, provider: existing.provider },
    });
  }

  /**
   * Maps a DB row to the masked DTO — strips `secretCiphertext`, exposes only
   * `keyLastFour` (always `free` on the managed row, which stores no key).
   *
   * @param row - The Prisma `ProviderConnection` row.
   * @param verifyError - The failed check's reason; only the call that ran the check passes one.
   * @param verifyNote - Why the check could not run yet; only the call that ran the check passes one.
   */
  private toDto(row: ProviderConnection, verifyError: string | null = null, verifyNote: string | null = null): ProviderConnectionDto {
    return {
      id: row.id,
      provider: row.provider,
      label: row.label,
      keyLastFour: row.keyLastFour,
      managed: row.managed,
      verifiedAt: row.verifiedAt,
      verifyError,
      verifyNote,
      config: row.config as Record<string, unknown>,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
