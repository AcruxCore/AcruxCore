import type { ConnectionFormValues } from '@/gateway/connection-form';

/** OpenRouter's OpenAI-compatible API, which the free plan recommends for a team's own key. */
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

/**
 * The credential form's starting values for an OpenRouter key, so a newcomer only pastes the
 * key. The provider is `openai_compatible` because OpenRouter speaks the OpenAI API.
 */
export const OPENROUTER_PRESET: Partial<ConnectionFormValues> = {
  provider: 'openai_compatible',
  label: 'OpenRouter',
  baseUrl: OPENROUTER_BASE_URL,
};
