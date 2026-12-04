import { AppError } from './app-error';

/**
 * A call needs the free plan's managed connection, but this server's platform key
 * (`PLATFORM_OPENROUTER_API_KEY`) is unset: free models were provided once and the key was
 * removed since. 503, because the fault is the server's setup, not the caller's request.
 */
export class FreeModelsUnavailableError extends AppError {
  constructor() {
    super('Free models are not available on this server.', 503, 'FREE_MODELS_UNAVAILABLE');
  }
}

/**
 * A team tried to change, delete or build on a managed row (the free plan's connection and
 * models). They belong to the server, so the answer is the same for every role.
 */
export class ManagedReadOnlyError extends AppError {
  constructor() {
    super('This is a free model we provide; it cannot be changed.', 403, 'MANAGED_READ_ONLY');
  }
}

/**
 * A team used every answer the free plan gives it this UTC month. 429 with its own code, so the
 * dashboard can show the unlock banner and the widget its fixed line; the limit applies to the
 * provided chat model even after a team connects its own key.
 */
export class FreePlanAnswerLimitError extends AppError {
  /** @param limit - The server's answers-per-month limit, quoted in the message. */
  constructor(limit: number) {
    super(`Free plan: ${limit} ${limit === 1 ? 'answer' : 'answers'} a month, all used. Unlock with your own key.`, 429, 'FREE_PLAN_ANSWER_LIMIT');
  }
}

/**
 * A free-plan team tried to add content past a limit (pages, documents, tables or spreadsheet
 * size, or a PDF longer than the page cap). Nothing is stored. 403, because the way forward is
 * the team's own provider key, not a retry.
 */
export class FreePlanLimitError extends AppError {
  /**
   * @param used - How much the team holds, in the unit of `noun`.
   * @param limit - The server's limit, in the same unit.
   * @param noun - What is counted, in the plural: `pages`, `documents`, `tables` or `MB`. A limit of
   *   exactly 1 drops the final `s` ("1 of 1 page used"); `MB` is never changed.
   */
  constructor(used: number | string, limit: number | string, noun: string) {
    const counted = limit === 1 && noun !== 'MB' ? noun.replace(/s$/, '') : noun;
    super(`${used} of ${limit} ${counted} used on the free plan. Connect your own provider key to add more.`, 403, 'FREE_PLAN_LIMIT');
  }
}

/**
 * A free-plan team asked for something the free plan locks (daily website refresh). 403 with
 * its own code so the dashboard can show the lock line.
 */
export class FreePlanLockedError extends AppError {
  constructor() {
    super('Connect your own provider key to use this.', 403, 'FREE_PLAN_LOCKED');
  }
}

/**
 * The platform OpenRouter key answered 402: it is out of credit, so every free model fails
 * until the operator tops it up. 503 with its own code, so the dashboard can show the pause
 * banner and the widget its fixed line. Only a managed connection maps to it; a team's own
 * connection returning 402 keeps its own error.
 */
export class FreeModelsPausedError extends AppError {
  constructor() {
    super('Free models are paused for a short time; connecting your own key works now.', 503, 'FREE_MODELS_PAUSED');
  }
}
