/**
 * Redraw the picture of the MCP server's tool list that the MCP page and the
 * home page show.
 *
 *   node apps/web/scripts/mcp-tools-image.mjs
 *
 * The dashboard has no page that lists these tools, so this picture is drawn,
 * not captured. Everything in it is read from the server's source in
 * `packages/mcp-server`: the toolsets and their order, each tool's name, whether
 * the tool only reads (`readOnlyHint`), and the package version. Re-run it after
 * a tool is added, renamed or moved, commit both PNGs, and update the count in
 * the `alt` of the MCP shot in `src/marketing/features.tsx`, which
 * `mcp-toolsets.test.ts` holds to the same source.
 *
 * Produces, at 1280x800:
 *   apps/web/public/img/features/mcp-tools.png        light theme
 *   apps/web/public/img/features/mcp-tools-dark.png   dark theme
 *
 * The colours are the marketing site's own tokens (`MARKETING_CSS`), so the
 * picture matches the page around it in either theme.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '../../../packages/mcp-server');
const OUT = resolve(HERE, '../public/img/features');

/** The source file of a toolset, where its name differs from the toolset's. */
const FILE_OF = { tools: 'catalog' };

/** Which toolsets share a column, left to right. Four columns keep each name on one line. */
const COLUMNS = [['prompts', 'gateway'], ['knowledge', 'tools'], ['agents', 'traces'], ['evaluations']];

const toolsets = [...readFileSync(resolve(SERVER, 'src/config.ts'), 'utf8').match(/ALL_TOOLSETS = \[([^\]]+)\]/)[1].matchAll(/'([a-z]+)'/g)].map(
  (m) => m[1],
);
const version = JSON.parse(readFileSync(resolve(SERVER, 'package.json'), 'utf8')).version;

/**
 * The tools one toolset file registers, in source order.
 *
 * @param {string} toolset - A name from `ALL_TOOLSETS`.
 * @returns {{ name: string, readOnly: boolean }[]}
 */
function toolsOf(toolset) {
  const source = readFileSync(resolve(SERVER, `src/toolsets/${FILE_OF[toolset] ?? toolset}.ts`), 'utf8');
  const names = [...source.matchAll(/^\s+name: '([a-z_]+)',$/gm)];
  const hints = [...source.matchAll(/^\s+readOnlyHint: (true|false),$/gm)];
  if (names.length === 0 || names.length !== hints.length) {
    throw new Error(`${toolset}: found ${names.length} tool names and ${hints.length} readOnlyHint lines`);
  }
  return names.map((m, i) => ({ name: m[1], readOnly: hints[i][1] === 'true' }));
}

const groups = Object.fromEntries(toolsets.map((toolset) => [toolset, toolsOf(toolset)]));
const placed = COLUMNS.flat();
const unplaced = toolsets.filter((toolset) => !placed.includes(toolset));
if (unplaced.length > 0) throw new Error(`No column for the toolset(s) ${unplaced.join(', ')}. Add them to COLUMNS.`);

const all = Object.values(groups).flat();
const writes = all.filter((tool) => !tool.readOnly).length;

const group = (toolset) => `
  <section>
    <h2><span>${toolset}</span><span class="n">${groups[toolset].length}</span></h2>
    <ul>${groups[toolset].map((tool) => `<li class="${tool.readOnly ? 'r' : 'w'}"><i></i>${tool.name}</li>`).join('')}</ul>
  </section>`;

const MONO = "ui-monospace,'SF Mono',SFMono-Regular,'JetBrains Mono',Menlo,Consolas,monospace";

/** The whole picture as one HTML page, in one theme. */
const html = (theme) => `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><style>
:root{--surface:#12161b;--elevated:#171c23;--line:#232a34;--ink:#e6eaf0;--muted:#8b94a3;--faint:#7d848e;--accent:#b6f400;}
:root[data-theme='light']{--surface:#ffffff;--elevated:#f0f2f5;--line:#dfe3e9;--ink:#10141a;--muted:#5a6472;--faint:#686f7b;--accent:#4c7b00;}
*{box-sizing:border-box;margin:0;padding:0;}
body{width:1280px;height:800px;background:var(--surface);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;padding:40px 48px 0;}
header{display:flex;align-items:baseline;gap:14px;padding-bottom:22px;border-bottom:1px solid var(--line);}
header b{font-family:${MONO};font-size:22px;font-weight:600;letter-spacing:-.01em;}
header .v{font-family:${MONO};font-size:13px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 10px;background:var(--elevated);}
header .c{margin-left:auto;font-size:16px;color:var(--muted);}
main{display:grid;grid-template-columns:repeat(${COLUMNS.length},1fr);gap:0 40px;padding-top:26px;}
section{margin-bottom:26px;}
h2{display:flex;justify-content:space-between;align-items:baseline;font-size:14px;font-weight:650;color:var(--muted);padding-bottom:8px;margin-bottom:8px;border-bottom:1px solid var(--line);}
h2 .n{font-weight:500;color:var(--faint);font-variant-numeric:tabular-nums;}
ul{list-style:none;}
li{display:flex;align-items:center;gap:11px;height:30px;font-family:${MONO};font-size:14.5px;white-space:nowrap;}
li i,footer i{flex:none;width:8px;height:8px;border-radius:50%;border:1.5px solid var(--faint);}
li.w i,footer i.w{background:var(--accent);border-color:var(--accent);}
footer{position:absolute;left:48px;right:48px;bottom:30px;display:flex;gap:32px;font-size:14px;color:var(--muted);padding-top:16px;border-top:1px solid var(--line);}
footer span{display:inline-flex;align-items:center;gap:9px;}
footer code{font-family:${MONO};font-size:13px;color:var(--ink);}
</style></head><body>
<header><b>@acruxcoreai/mcp-server</b><span class="v">${version}</span><span class="c">${all.length} tools in ${toolsets.length} toolsets</span></header>
<main>${COLUMNS.map((column) => `<div>${column.map(group).join('')}</div>`).join('')}</main>
<footer><span><i></i>${all.length - writes} tools only read</span><span><i class="w"></i>${writes} tools write data or start a call, and <code>--read-only</code> leaves them out</span></footer>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
for (const theme of ['light', 'dark']) {
  await page.setContent(html(theme));
  // A longer tool list must not run under the legend or off the page without anyone noticing.
  const fit = await page.evaluate(() => ({
    list: document.querySelector('main').getBoundingClientRect().bottom,
    legend: document.querySelector('footer').getBoundingClientRect().top,
    width: document.documentElement.scrollWidth,
  }));
  if (fit.list > fit.legend || fit.width > 1280) {
    throw new Error(`The tool list no longer fits 1280x800 (list ends at ${fit.list}, legend starts at ${fit.legend}, width ${fit.width}).`);
  }
  const file = resolve(OUT, `mcp-tools${theme === 'dark' ? '-dark' : ''}.png`);
  await page.screenshot({ path: file });
  console.log(`${file}  ${all.length} tools, ${writes} that write or start a call`);
}
await browser.close();
