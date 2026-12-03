/** A plain decimal number, split into sign, whole digits, fraction digits and exponent. */
const DECIMAL_PARTS = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/;

/**
 * Longest digit string returned: HUGEINT, the widest integer type, holds 39 digits, so a longer
 * whole number fits no integer column anyway and is left to the caller's other rules.
 */
const MAX_WHOLE_DIGITS = 40;

/** Exponents longer than this many digits are not expanded (the result would pass the cap). */
const MAX_EXPONENT_DIGITS = 4;

/**
 * The plain digits of a number written in decimal or exponent form when its value is whole:
 * `1e3` is `1000`, `1.5E+3` is `1500`, `-2.0e1` is `-20`. Worked out on the digits, never
 * through a float, so no value is rounded on the way.
 *
 * @param value - The text a caller sent for a cell.
 * @returns The value as an optional `-` and digits with no leading zeros (`0` for zero), or
 *   null when the text is not a plain number, its value has a fraction (`1e-3`), or it would
 *   take more than 40 digits.
 */
export function wholeNumberText(value: string): string | null {
  const m = DECIMAL_PARTS.exec(value);
  if (!m) return null;
  const [, sign, whole, fraction = '', exponentText] = m;
  if (whole === '' && fraction === '') return null;
  const digits = whole + fraction;
  if (/^0*$/.test(digits)) return '0';
  if (exponentText !== undefined && exponentText.replace(/^[+-]/, '').length > MAX_EXPONENT_DIGITS) return null;

  // value = digits x 10^shift
  const shift = Number(exponentText ?? '0') - fraction.length;
  let result: string;
  if (shift >= 0) {
    result = digits + '0'.repeat(shift);
  } else {
    if (-shift > digits.length || !/^0*$/.test(digits.slice(digits.length + shift))) return null;
    result = digits.slice(0, digits.length + shift);
  }
  result = result.replace(/^0+/, '');
  if (result.length > MAX_WHOLE_DIGITS) return null;
  return sign === '-' ? `-${result}` : result;
}
