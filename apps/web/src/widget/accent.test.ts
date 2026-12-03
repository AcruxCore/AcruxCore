import { describe, expect, it } from 'vitest';
import { textOn } from './accent';

describe('textOn', () => {
  it('puts white text on a dark accent and dark text on a light one', () => {
    expect(textOn('#4f46e5')).toBe('#ffffff');
    expect(textOn('#fde047')).toBe('#111111');
    expect(textOn('nope')).toBe('#ffffff');
  });
});
