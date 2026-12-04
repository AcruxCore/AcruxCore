/**
 * Top-level fields every request on the platform key carries. `data_collection: 'deny'` asks
 * OpenRouter to route only to providers that neither store nor train on prompts, in the request
 * itself, so it does not depend on an account setting someone could change.
 */
export const MANAGED_REQUEST_FIELDS: Readonly<Record<string, unknown>> = Object.freeze({
  provider: Object.freeze({ data_collection: 'deny' }),
});

/**
 * @param credential - The connection a call goes out on.
 * @returns {@link MANAGED_REQUEST_FIELDS} for the free plan's managed connection, else undefined
 *   (a team's own connection sends no extra field).
 */
export function managedRequestFields(credential: { managed: boolean }): Readonly<Record<string, unknown>> | undefined {
  return credential.managed ? MANAGED_REQUEST_FIELDS : undefined;
}
