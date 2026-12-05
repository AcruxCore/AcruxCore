import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FEATURES } from './features';

const TOOLSET_DIR = join(__dirname, '../../../../packages/mcp-server/src/toolsets');

/** The file that holds a toolset, where its name differs from the toolset's. */
const FILE_OF: Record<string, string> = { tools: 'catalog' };

/** Every tool name a toolset file registers, in source order. */
function toolsIn(file: string): string[] {
  const source = readFileSync(join(TOOLSET_DIR, `${file}.ts`), 'utf8');
  return [...source.matchAll(/^\s+name: '([a-z_]+)',$/gm)].map((m) => m[1] as string);
}

/**
 * The MCP page lists the server's tools by toolset. The list is typed by hand,
 * so this holds it to the server's source: a toolset or a tool added to
 * `packages/mcp-server` fails here until the page names it.
 */
describe('MCP page toolset table', () => {
  const table = FEATURES.mcp.sections.find((section) => section.table?.head[0] === 'Toolset')?.table;
  const rows = new Map((table?.rows ?? []).map(([toolset, tools]) => [toolset as string, (tools as string).split(', ')]));

  it('has a row for every toolset file of the server', () => {
    const files = readdirSync(TOOLSET_DIR)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !['index.ts', 'types.ts'].includes(f))
      .map((f) => f.replace(/\.ts$/, ''));
    const expected = files.map((file) => Object.keys(FILE_OF).find((toolset) => FILE_OF[toolset] === file) ?? file);
    expect([...rows.keys()].sort()).toEqual(expected.sort());
  });

  it('counts the tools in the screenshot text as the server has them', () => {
    // The picture is drawn by scripts/mcp-tools-image.mjs. A new tool changes the count, so
    // this fails until the picture is redrawn and its alt text and caption are updated.
    const all = [...rows.keys()].flatMap((toolset) => toolsIn(FILE_OF[toolset] ?? toolset));
    const { alt, caption } = FEATURES.mcp.shot;
    expect(alt).toContain(`The ${all.length} tools of the AcruxCore MCP server`);
    expect(caption).toContain(`The ${all.length} tools an assistant gets`);
    for (const [toolset, tools] of rows) {
      const label = { prompts: 'prompts', gateway: 'the gateway', tools: 'the tool catalog', knowledge: 'knowledge bases' }[toolset] ?? toolset;
      expect(alt).toContain(`${tools.length} for ${label}`);
    }
  });

  it.each([...rows.keys()])('lists the tools of the %s toolset as the server registers them', (toolset) => {
    expect(rows.get(toolset)).toEqual(toolsIn(FILE_OF[toolset] ?? toolset));
  });
});
