import { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../errors';
import { holdsOnlyStorableText } from '../validation';

/**
 * How {@link rejectUnstorableText} treats one route's request.
 *
 * - `skip: true` leaves the request alone entirely.
 * - `nulStrippedKeys` names the top-level body fields the route strips NUL from
 *   itself: NUL is accepted there, half an emoji still is not, and every other
 *   field is checked as usual.
 */
interface RouteRule {
  path: RegExp;
  skip?: true;
  nulStrippedKeys?: readonly string[];
}

/**
 * Routes the global check treats differently. Each one is narrow on purpose: a
 * route not listed here gets the full check.
 *
 * - Gateway completions, prompt render and draft preview turn their input into
 *   output and store none of it. A NUL in a prompt variable (text copied out of a
 *   PDF often has one) is the caller's business, and refusing it would turn a call
 *   that works into a 400.
 * - The website widget's routes check their own input, after `embedCors` has set
 *   the CORS header. Refusing here, before that header, makes the browser hide the
 *   400 from the widget, which can then only report a network error. Its router
 *   runs {@link checkStorableText} after `embedCors` instead.
 * - Document text and table row edits strip NUL (`knowledge/ingest/strip-nul.ts`),
 *   because text copied out of a PDF or a CSV export often holds one and the user
 *   expects the rest of it kept.
 */
const ROUTE_RULES: readonly RouteRule[] = [
  { path: /^\/api\/v1\/gateway\/chat\/completions\/?$/, skip: true },
  { path: /^\/api\/v1\/prompts\/[^/]+\/[^/]+\/render\/?$/, skip: true },
  { path: /^\/api\/v1\/prompts\/[^/]+\/preview\/?$/, skip: true },
  { path: /^\/api\/v1\/embed\//, skip: true },
  { path: /^\/api\/v1\/knowledge-bases\/[^/]+\/documents(?:\/[^/]+)?\/?$/, nulStrippedKeys: ['text'] },
  { path: /^\/api\/v1\/knowledge-bases\/[^/]+\/documents\/[^/]+\/rows(?:\/[^/]+)?\/?$/, nulStrippedKeys: ['values'] },
];

/** What the caller is told. Names the characters, since neither is visible on screen. */
const MESSAGE =
  'The request holds characters that cannot be stored: a NUL character (\\u0000) or half of an emoji (a lone surrogate).';

/** A parsed JSON body; not a Buffer, which walking would visit byte by byte. */
function isJsonBody(body: unknown): boolean {
  return Array.isArray(body) || (body !== null && typeof body === 'object' && !Buffer.isBuffer(body));
}

/**
 * Whether a JSON body is storable, given the fields its route strips NUL from.
 *
 * @param body - A parsed JSON body.
 * @param nulStrippedKeys - Top-level fields where NUL is accepted.
 * @returns False when any string in it is not storable.
 */
function bodyIsStorable(body: unknown, nulStrippedKeys: readonly string[]): boolean {
  if (Array.isArray(body)) return holdsOnlyStorableText(body);
  const fields = body as Record<string, unknown>;
  const rest = Object.fromEntries(Object.entries(fields).filter(([key]) => !nulStrippedKeys.includes(key)));
  const stripped = nulStrippedKeys.map((key) => fields[key]);
  return holdsOnlyStorableText(rest) && holdsOnlyStorableText(stripped, { allowNul: true });
}

/**
 * The check itself, with no route rules: the query string and any JSON body must
 * hold only text Postgres can store. For a router that runs it after its own
 * middleware, as the website widget's does after `embedCors`.
 *
 * @param req - `req.body` already parsed.
 * @param _res - Unused.
 * @param next - Called with no argument, or with the error.
 * @throws {ValidationError} Passed to `next`, never thrown, when the query or the
 *   body holds unstorable text.
 */
export function checkStorableText(req: Request, _res: Response, next: NextFunction): void {
  const body: unknown = req.body;
  if (!holdsOnlyStorableText(req.query) || (isJsonBody(body) && !holdsOnlyStorableText(body))) {
    next(new ValidationError(MESSAGE));
    return;
  }
  next();
}

/**
 * Refuses, with a 400, any query string or JSON body holding text Postgres cannot
 * store: the NUL character or a lone UTF-16 surrogate.
 *
 * Postgres rejects either one in any `text` or `jsonb` value and fails the whole
 * statement, so one in a search box or a JSON field reached the database and came
 * back as a 500 — on every route, since none of the schemas checked for it. One
 * check in front of every router covers all of them, including routes added later;
 * {@link ROUTE_RULES} lists the routes it treats differently, and why.
 *
 * Only a parsed JSON body is walked. An upload arrives as a Buffer or a stream.
 *
 * @param req - Mounted after `express.json()`, so `req.body` is already parsed.
 * @param res - Passed on to {@link checkStorableText}.
 * @param next - Called with no argument, or with the error.
 * @throws {ValidationError} Passed to `next`, never thrown, when the query or the
 *   body holds unstorable text.
 */
export function rejectUnstorableText(req: Request, res: Response, next: NextFunction): void {
  const rule = ROUTE_RULES.find((r) => r.path.test(req.path));
  if (rule?.skip) {
    next();
    return;
  }
  if (!rule?.nulStrippedKeys) {
    checkStorableText(req, res, next);
    return;
  }
  const body: unknown = req.body;
  if (!holdsOnlyStorableText(req.query) || (isJsonBody(body) && !bodyIsStorable(body, rule.nulStrippedKeys))) {
    next(new ValidationError(MESSAGE));
    return;
  }
  next();
}
