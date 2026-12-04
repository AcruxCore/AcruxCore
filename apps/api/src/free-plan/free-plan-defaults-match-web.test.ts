import { readFileSync } from 'fs';
import path from 'path';
import { FREE_PLAN_DEFAULTS } from './free-plan.config';

const WEB_FILE = path.resolve(__dirname, '../../../web/src/marketing/free-plan-defaults.ts');

const LIMIT_KEYS = [
  'answersPerMonth',
  'websitePages',
  'documents',
  'pdfPages',
  'spreadsheetFiles',
  'spreadsheetMb',
] as const;

/** Reads one number out of the web file's `FREE_PLAN_PUBLIC_DEFAULTS` as text. */
function webNumber(source: string, key: string): number {
  const match = new RegExp(`\\b${key}:\\s*(\\d+)`).exec(source);
  if (!match) throw new Error(`${key} is missing from ${WEB_FILE}`);
  return Number(match[1]);
}

describe('free plan numbers on the public pricing page', () => {
  it.each(LIMIT_KEYS)('%s equals the API default', (key) => {
    const source = readFileSync(WEB_FILE, 'utf8');
    expect(webNumber(source, key)).toBe(FREE_PLAN_DEFAULTS[key]);
  });
});
