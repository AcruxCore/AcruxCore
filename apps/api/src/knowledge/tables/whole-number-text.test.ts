import { wholeNumberText } from './whole-number-text';

describe('wholeNumberText', () => {
  it.each([
    ['1e3', '1000'],
    ['1.5E+3', '1500'],
    ['-2.0e1', '-20'],
    ['.5e1', '5'],
    ['1.50e1', '15'],
    ['00012e0', '12'],
    ['-0e5', '0'],
    ['44.0', '44'],
    [' 7 ', '7'],
    ['123456789012345678901234567890e10', '1234567890123456789012345678900000000000'],
  ])('%s is the whole number %s', (text, expected) => {
    expect(wholeNumberText(text)).toBe(expected);
  });

  it.each(['1e-3', '1.25e1', '44.5', 'abc', '1e', '.', '', '1e400', '1e99999999999999', '1.2.3'])('%s is not a whole number it expands', (text) => {
    expect(wholeNumberText(text)).toBeNull();
  });
});
