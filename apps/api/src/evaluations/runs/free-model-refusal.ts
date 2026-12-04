import { UnrecoverableError } from 'bullmq';
import { AppError } from '../../shared/errors';

/** The code the gateway and the agent runner refuse a free-plan managed model with. */
const FREE_MODEL_NOT_ALLOWED = 'FREE_MODEL_NOT_ALLOWED';

/**
 * Turns the free plan's refusal into a job failure BullMQ does not retry. An evaluation never
 * runs on a managed model (spec section 2), so the refusal is the same on every attempt; a retry
 * only delays the run. The code leads the message because the worker stores the message as the
 * cell's (or verdict's) error, and the code is what tells a reader why.
 *
 * @param err - Whatever a cell or judge call threw.
 * @returns An `UnrecoverableError` reading `FREE_MODEL_NOT_ALLOWED: <message>`, or null when `err`
 *   is any other error.
 */
export function freeModelRefusal(err: unknown): UnrecoverableError | null {
  if (err instanceof AppError && err.code === FREE_MODEL_NOT_ALLOWED) {
    return new UnrecoverableError(`${FREE_MODEL_NOT_ALLOWED}: ${err.message}`);
  }
  return null;
}
