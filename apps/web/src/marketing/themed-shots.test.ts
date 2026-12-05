import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FEATURE_LIST } from './features';
import { AGENT_BUILDER_SHOT, HERO_SHOT } from './home-shots';

/** Width and height from a PNG's IHDR chunk, which starts at byte 16. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(join(__dirname, '../../public', file));
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * A screenshot with a dark twin is shown as two `<img>` elements in one box, so
 * the two files must be the same size, and both must match the declared
 * dimensions the browser reserves the box from.
 */
describe('screenshots that follow the theme', () => {
  const themed = [
    ...FEATURE_LIST.map((feature) => [`${feature.slug} page`, feature.shot] as const),
    ...FEATURE_LIST.flatMap((feature) =>
      feature.sections.flatMap((section) =>
        section.shot ? [[`${feature.slug} section "${section.title}"`, section.shot] as const] : [],
      ),
    ),
    ['home hero', HERO_SHOT] as const,
    ['home agent builder', AGENT_BUILDER_SHOT] as const,
  ];

  it.each(themed)('%s has a light and a dark file of the declared size', (_name, shot) => {
    expect(shot.darkSrc).toBeDefined();
    expect(pngSize(shot.src)).toEqual({ width: shot.width, height: shot.height });
    expect(pngSize(shot.darkSrc as string)).toEqual({ width: shot.width, height: shot.height });
  });

});
