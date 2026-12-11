import { describe, expect, it } from 'vitest';
import type { ParamRow } from './param-schema';
import { argumentsFromTestValues, urlArgumentHint } from './test-request';

const row = (name: string, type: ParamRow['type'], required = false): ParamRow => ({
  name,
  type,
  description: '',
  required,
});

describe('argumentsFromTestValues', () => {
  it('sends a string as typed', () => {
    expect(argumentsFromTestValues([row('order', 'string', true)], { order: '1042' })).toEqual({
      ok: true,
      args: { order: '1042' },
    });
  });

  it('turns number, integer and boolean fields into their JSON types', () => {
    const rows = [row('lat', 'number'), row('days', 'integer'), row('metric', 'boolean')];
    expect(argumentsFromTestValues(rows, { lat: '51.5', days: '3', metric: 'false' })).toEqual({
      ok: true,
      args: { lat: 51.5, days: 3, metric: false },
    });
  });

  it('leaves out an optional field left empty', () => {
    expect(argumentsFromTestValues([row('units', 'string')], { units: '' })).toEqual({ ok: true, args: {} });
  });

  it('refuses an empty required field, naming it', () => {
    expect(argumentsFromTestValues([row('order', 'string', true)], {})).toEqual({
      ok: false,
      message: 'Fill in "order": the tool requires it.',
    });
  });

  it('refuses a number field that is not a number', () => {
    expect(argumentsFromTestValues([row('days', 'integer')], { days: 'three' })).toEqual({
      ok: false,
      message: '"days" must be a whole number.',
    });
    expect(argumentsFromTestValues([row('lat', 'number')], { lat: 'north' })).toEqual({
      ok: false,
      message: '"lat" must be a number.',
    });
  });
});

describe('urlArgumentHint', () => {
  it('shows the first named parameter in the example', () => {
    expect(urlArgumentHint([row('', 'string'), row('order', 'string')])).toBe(
      'Put a parameter in the address as {{arg.NAME}}, e.g. https://api.example.com/v1/{{arg.order}}. Secrets are not allowed in the URL: send them in a header.',
    );
  });

  it('falls back to a generic name when there are no parameters yet', () => {
    expect(urlArgumentHint([])).toContain('{{arg.id}}');
  });
});
