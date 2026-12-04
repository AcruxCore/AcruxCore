/**
 * API error codes that a free-plan limit or lock causes. Each one is answered with the same
 * way forward, the unlock button.
 */
export const FREE_PLAN_ERROR_CODES: ReadonlySet<string> = new Set([
  'FREE_PLAN_LIMIT',
  'FREE_PLAN_LOCKED',
  'FREE_PLAN_ANSWER_LIMIT',
  'FREE_MODEL_NOT_ALLOWED',
  'FREE_MODELS_PAUSED',
  'FREE_MODELS_UNAVAILABLE',
]);

/**
 * @param code - An API error code, or undefined.
 * @returns True when a free-plan limit or lock caused the error, so the unlock button belongs with it.
 */
export function isFreePlanError(code: string | undefined): boolean {
  return code !== undefined && FREE_PLAN_ERROR_CODES.has(code);
}

/** The pause banner's words, verbatim from the spec. */
export const FREE_MODELS_PAUSED_TEXT = 'Free models are paused for a short time; connecting your own key works now.';
