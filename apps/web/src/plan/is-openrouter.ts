import type { ProviderConnection } from '@/api';

/**
 * @param connection - A credential.
 * @returns True when it is an OpenRouter key: OpenAI-compatible and pointed at openrouter.ai.
 */
export function isOpenRouter(connection: Pick<ProviderConnection, 'provider' | 'config'>): boolean {
  if (connection.provider !== 'openai_compatible') return false;
  try {
    const host = new URL(String(connection.config.base_url ?? '')).hostname;
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}
