import { ValidationError } from '../../shared/errors';

/**
 * The 400 for an evaluation that names one of the free plan's managed models. Free models serve
 * only the dashboard, the widget and indexing (spec section 2), so a judge, an optimizer or an
 * experiment model on one would fail on every call; refusing it when the evaluation is saved
 * says so at once instead of in every result.
 *
 * @param publicName - The model's public name, as the caller sent it.
 * @returns The error to throw.
 */
export function freeModelInEvalsError(publicName: string): ValidationError {
  return new ValidationError(
    `'${publicName}' is a free model, and free models cannot grade or run evaluations. Pick a model on your own provider key.`,
  );
}
