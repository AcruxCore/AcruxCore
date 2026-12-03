/** Bytes per unit, as DuckDB reads them: `KB`/`MB`/`GB`/`TB` are powers of 1000, `KiB`… of 1024. */
const UNIT_BYTES: Record<string, number> = {
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
};

/**
 * Reads a size such as `256MB`, `1.5GB` or `512MiB`, the form `SQL_MEMORY_LIMIT` and DuckDB's
 * `memory_limit` share.
 *
 * @param text - A number and a unit (B, KB, MB, GB, TB, KiB, MiB, GiB, TiB; case ignored).
 * @returns The size in bytes.
 * @throws {Error} When the text is not such a size: a misconfigured deployment should fail
 *   loudly rather than run queries with no memory ceiling.
 */
export function parseMemorySize(text: string): number {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]+)\s*$/i.exec(text);
  const unit = match ? UNIT_BYTES[match[2].toLowerCase()] : undefined;
  if (!match || unit === undefined) {
    throw new Error(`SQL_MEMORY_LIMIT must be a size such as 256MB or 1GiB, got "${text}".`);
  }
  return Math.floor(Number(match[1]) * unit);
}
