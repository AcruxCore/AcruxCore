import { z } from 'zod';

const EMAIL = z.string().email().max(254);

/** Characters people type inside a phone number that carry no digit. */
const PHONE_SEPARATORS = /[\s\-.() ]/g;

/** An address-shaped run of text: no spaces, brackets, quotes or list punctuation around the `@`. */
const EMAIL_TOKEN = /[^\s<>()[\]"'`,;:]+@[^\s<>()[\]"'`,;:]+/g;

/**
 * A number-shaped run of text: an optional `+`, then digits that may be split by spaces,
 * dashes, dots or brackets on one line. A letter, a comma or a line break ends it, so
 * "Order 1234 shipped to 567 Main St" holds two runs, never one joined number.
 */
const PHONE_TOKEN = /\+?\(?\d[\d \t\-.()]*\d/g;

/** Trailing digits compared when two forms of one number differ only in country or trunk prefix. */
const PHONE_MATCH_DIGITS = 9;

/**
 * @param raw - An address as the model passed it.
 * @returns The trimmed, lowercased address, or null when it is not a valid address of at
 *   most 254 characters.
 */
export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return EMAIL.safeParse(email).success ? email : null;
}

/**
 * Normalises a phone number to an optional leading `+` and its digits.
 *
 * @param raw - A number as the model passed it, with any spaces, dashes, dots or brackets.
 * @returns The normalised number, or null unless it is 7–15 digits after an optional `+`
 *   (the E.164 maximum is 15; 7 covers short local numbers).
 */
export function normalizePhone(raw: string): string | null {
  const phone = raw.trim().replace(PHONE_SEPARATORS, '');
  return /^\+?\d{7,15}$/.test(phone) ? phone : null;
}

/**
 * Whether two normalised numbers are one number written two ways, such as `03001234567`
 * and `+923001234567`. Equal digits match. Otherwise, when both have at least
 * {@link PHONE_MATCH_DIGITS} digits, their last {@link PHONE_MATCH_DIGITS} digits must be
 * equal: a country code replaces a trunk prefix, and the subscriber part stays.
 *
 * @param a - A normalised number.
 * @param b - A normalised number.
 */
export function samePhone(a: string, b: string): boolean {
  const da = a.replace(/^\+/, '');
  const db = b.replace(/^\+/, '');
  if (da === db) return true;
  if (da.length < PHONE_MATCH_DIGITS || db.length < PHONE_MATCH_DIGITS) return false;
  return da.slice(-PHONE_MATCH_DIGITS) === db.slice(-PHONE_MATCH_DIGITS);
}

/**
 * Whether the visitor typed this address themselves: it equals, case-insensitively, a
 * whole address in one of their messages. A cut-short address (`a@b.co` for `a@b.com`)
 * does not match. Stops a made-up address, and one planted by a document or tool result,
 * which reach the model as other roles.
 *
 * @param email - A normalised address.
 * @param messages - The visitor's own messages.
 */
export function emailAppearsIn(email: string, messages: string[]): boolean {
  return messages.some((m) =>
    (m.match(EMAIL_TOKEN) ?? []).some((t) => t.replace(/[.!?]+$/, '').toLowerCase() === email),
  );
}

/**
 * Finds the number as the visitor typed it: a whole number-shaped run in one of their
 * messages that is {@link samePhone} as `phone`. So "0300 123-4567" in a message matches
 * `03001234567` and `+923001234567`, while a number built from the digits of two runs, or
 * a run cut short, matches nothing.
 *
 * @param phone - A normalised number, as the model passed it.
 * @param messages - The visitor's own messages.
 * @returns The visitor's own run, normalised, which is what gets stored so the model cannot
 *   change a number's prefix; null when no run matches.
 */
export function findTypedPhone(phone: string, messages: string[]): string | null {
  const typed = messages.flatMap((m) => (m.match(PHONE_TOKEN) ?? []).map(normalizePhone)).filter((t): t is string => t !== null);
  // The visitor's exact form wins over a differently prefixed one typed elsewhere.
  return typed.find((t) => t === phone) ?? typed.find((t) => samePhone(t, phone)) ?? null;
}

/**
 * Splits the one `contact` value that an "email or phone" agent's tool takes (issue #959)
 * into the address and the number in it. A visitor who gave both may have both passed, in
 * any order and with any words around them.
 *
 * @param raw - The contact as the model passed it.
 * @returns The first address-shaped run, without trailing sentence punctuation, and the
 *   first number-shaped run outside it; each null when absent. Neither is validated here.
 */
export function splitContact(raw: string): { email: string | null; phone: string | null } {
  const email = raw.match(EMAIL_TOKEN)?.[0]?.replace(/[.!?]+$/, '') ?? null;
  const rest = raw.replace(EMAIL_TOKEN, ' ');
  const phone = rest.match(PHONE_TOKEN)?.[0] ?? null;
  return { email, phone };
}
