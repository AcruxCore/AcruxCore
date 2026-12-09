#!/usr/bin/env node
/**
 * Builds the README's platform diagram in two themes from one layout:
 * platform-overview-dark.svg and platform-overview-light.svg, next to this file.
 *
 * Edit the layout here and re-run `node docs/readme/platform-overview.mjs`;
 * never hand-edit the SVGs, or the two themes drift apart. Colors are the
 * marketing site's tokens (apps/web/src/styles), so the diagram matches the site.
 * GitHub shows an SVG in an <img>, which cannot load web fonts, so text uses the
 * system font stack and every line is kept short enough for the narrowest one.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The site's dark and light tokens. */
const THEMES = {
  dark: {
    bg: '#0b0e14',
    surface: '#12161b',
    elevated: '#171c23',
    line: '#2a323d',
    ink: '#e6eaf0',
    muted: '#8b94a3',
    accent: '#b6f400',
    accentSoft: 'rgba(182,244,0,0.08)',
  },
  light: {
    bg: '#f6f7f9',
    surface: '#ffffff',
    elevated: '#f0f2f5',
    line: '#d5dae2',
    ink: '#10141a',
    muted: '#5a6472',
    accent: '#4c7b00',
    accentSoft: 'rgba(76,123,0,0.07)',
  },
};

const W = 1200;
const H = 740;
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

/** Escapes the XML special characters in a text node. */
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A card: a rounded box with a bold title and muted lines under it.
 * `accent` draws the border in the accent color, for the two parts the eye should land on.
 */
function card({ x, y, w, h, title, lines = [], accent = false, fill = 'surface', titleSize = 16 }) {
  const out = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" class="${fill}${accent ? ' accent-stroke' : ' stroke'}"/>`,
  ];
  out.push(`<text x="${x + 16}" y="${y + 28}" class="title" font-size="${titleSize}">${esc(title)}</text>`);
  lines.forEach((line, i) => {
    out.push(`<text x="${x + 16}" y="${y + 50 + i * 19}" class="muted" font-size="13">${esc(line)}</text>`);
  });
  return out.join('\n');
}

/** A small upper-case label above a column or a band. */
const label = (x, y, text, cls = 'muted') =>
  `<text x="${x}" y="${y}" class="${cls} caps" font-size="11.5" letter-spacing="1.4">${esc(text)}</text>`;

/** An arrow along an SVG path, ending in the shared arrowhead marker. */
const arrow = (d, cls = 'wire') => `<path d="${d}" class="${cls}" marker-end="url(#head-${cls})"/>`;

function build(t) {
  const parts = [];

  // ===== Band 1: agents and website chat =====
  parts.push(label(40, 54, 'Agents and website chat', 'accent caps-strong'));
  parts.push(
    `<text x="250" y="54" class="muted" font-size="13">An agent answers from your content, on your site or from your code.</text>`,
  );

  const colY = 104;
  parts.push(label(40, 92, 'Your content'));
  parts.push(label(340, 92, 'Knowledge bases'));
  parts.push(label(640, 92, 'Agent'));
  parts.push(label(940, 92, 'Where it answers'));

  // Column 1: the three kinds of source.
  const sources = [
    { title: 'Documents', lines: ['PDF, Word, Markdown, text', 'or pasted text'] },
    { title: 'Your website', lines: ['Up to 10 sitemaps, 1000 pages,', 're-read daily or weekly'] },
    { title: 'Spreadsheets', lines: ['CSV files and Excel sheets,', 'one table each'] },
  ];
  const srcH = 84;
  const srcGap = 14;
  sources.forEach((s, i) => {
    parts.push(card({ x: 40, y: colY + i * (srcH + srcGap), w: 250, h: srcH, ...s }));
  });
  const srcBottom = colY + 3 * srcH + 2 * srcGap; // 384
  const bandH = srcBottom - colY; // 280

  // Column 2: one knowledge base, two kinds inside it.
  parts.push(`<rect x="340" y="${colY}" width="250" height="${bandH}" rx="10" class="surface stroke"/>`);
  parts.push(`<text x="356" y="${colY + 28}" class="title" font-size="16">Knowledge base</text>`);
  parts.push(card({
    x: 354, y: colY + 44, w: 222, h: 104, fill: 'elevated', titleSize: 14.5,
    title: 'Documents → search',
    lines: ['chunked and embedded,', 'optional reranker', 'and relevance cut-off'],
  }));
  parts.push(card({
    x: 354, y: colY + 160, w: 222, h: 106, fill: 'elevated', titleSize: 14.5,
    title: 'Tables → SQL',
    lines: ['the agent writes a SELECT', 'for counts, sums', 'and filters'],
  }));

  // Column 3: the agent, the part the eye should land on.
  parts.push(`<rect x="640" y="${colY}" width="250" height="${bandH}" rx="10" class="accent-soft accent-stroke"/>`);
  parts.push(`<text x="656" y="${colY + 28}" class="title" font-size="16">Agent</text>`);
  parts.push(`<text x="656" y="${colY + 48}" class="muted" font-size="13">Runs on the server</text>`);
  const agentItems = [
    'A versioned prompt',
    'A chat model',
    'Up to 5 knowledge bases',
    'HTTP tools from the catalog',
  ];
  agentItems.forEach((item, i) => {
    const y = colY + 84 + i * 30;
    parts.push(`<circle cx="662" cy="${y - 4.5}" r="3.5" class="accent-fill"/>`);
    parts.push(`<text x="676" y="${y}" class="ink" font-size="13.5">${esc(item)}</text>`);
  });
  parts.push(`<line x1="656" y1="${colY + 200}" x2="874" y2="${colY + 200}" class="rule"/>`);
  parts.push(`<text x="656" y="${colY + 226}" class="muted" font-size="13">Searches, queries and calls tools</text>`);
  parts.push(`<text x="656" y="${colY + 245}" class="muted" font-size="13">until the model has its answer</text>`);

  // Column 4: where the answers go.
  const outs = [
    { title: 'Website chat widget', lines: ['one script tag'] },
    { title: 'Live chat', lines: ['a teammate takes over'] },
    { title: 'Lead capture', lines: ['email or phone, sent to you'] },
    { title: 'Your own code', lines: ['SDK, REST API or MCP'] },
  ];
  const outH = 61;
  const outGap = (bandH - 4 * outH) / 3;
  outs.forEach((o, i) => {
    parts.push(card({ x: 940, y: colY + i * (outH + outGap), w: 220, h: outH, titleSize: 14.5, ...o }));
  });

  // Wires, band 1.
  sources.forEach((_, i) => {
    const y = colY + i * (srcH + srcGap) + srcH / 2;
    parts.push(arrow(`M290 ${y} H334`));
  });
  const midY = colY + bandH / 2;
  parts.push(arrow(`M590 ${midY} H634`));
  outs.forEach((_, i) => {
    const y = colY + i * (outH + outGap) + outH / 2;
    parts.push(arrow(`M890 ${midY} C912 ${midY} 912 ${y} 934 ${y}`));
  });

  // ===== Divider =====
  parts.push(`<line x1="40" y1="424" x2="1160" y2="424" class="rule"/>`);

  // ===== Band 2: the LLMOps platform =====
  parts.push(label(40, 462, 'LLMOps platform', 'accent caps-strong'));
  parts.push(
    `<text x="186" y="462" class="muted" font-size="13">The same layer runs under the agent and under your own app.</text>`,
  );

  const gwY = 500;
  const gwH = 76;
  parts.push(card({ x: 40, y: gwY, w: 220, h: gwH, title: 'Your app', lines: ['SDK or any OpenAI client'] }));
  parts.push(`<rect x="300" y="${gwY}" width="600" height="${gwH}" rx="10" class="accent-soft accent-stroke"/>`);
  parts.push(`<text x="600" y="${gwY + 31}" class="title" font-size="17" text-anchor="middle">AI gateway</text>`);
  parts.push(
    `<text x="600" y="${gwY + 54}" class="muted" font-size="13" text-anchor="middle">routing · fallbacks · caching · budgets · virtual keys · cost per call</text>`,
  );
  parts.push(card({ x: 940, y: gwY, w: 220, h: gwH, title: 'Model providers', lines: ['OpenAI, Anthropic, Gemini, …'] }));
  parts.push(arrow(`M260 ${gwY + gwH / 2} H294`));
  parts.push(arrow(`M900 ${gwY + gwH / 2} H934`));

  // The agent's model calls go through the same gateway.
  parts.push(arrow(`M765 ${colY + bandH} V${gwY - 6}`, 'wire-accent'));
  parts.push(`<text x="776" y="${gwY - 18}" class="muted" font-size="12">model calls</text>`);

  // The six parts around every call.
  const tiles = [
    { title: 'Prompts', lines: ['versions, aliases,', 'Jinja2-style templates'] },
    { title: 'Tool catalog', lines: ['versioned tools,', 'run by the gateway'] },
    { title: 'Tracing', lines: ['every call and', 'every agent step'] },
    { title: 'Evaluation', lines: ['datasets, scores,', 'prompt rewrites'] },
    { title: 'Audit log', lines: ['every change,', 'by person or area'] },
    { title: 'MCP server', lines: ['run it all from', 'any MCP client'] },
  ];
  const tileY = 608;
  const tileH = 90;
  const tileGap = 16;
  const tileW = (1120 - 5 * tileGap) / 6;
  tiles.forEach((tile, i) => {
    const x = 40 + i * (tileW + tileGap);
    parts.push(card({ x, y: tileY, w: tileW, h: tileH, titleSize: 15, ...tile }));
    parts.push(`<rect x="${x + 16}" y="${tileY}" width="28" height="3" rx="1.5" class="accent-fill"/>`);
  });

  const style = `
    .bg { fill: ${t.bg}; }
    .surface { fill: ${t.surface}; }
    .elevated { fill: ${t.elevated}; }
    .accent-soft { fill: ${t.accentSoft}; }
    .stroke { stroke: ${t.line}; stroke-width: 1; }
    .accent-stroke { stroke: ${t.accent}; stroke-width: 1.5; }
    .accent-fill { fill: ${t.accent}; }
    .rule { stroke: ${t.line}; stroke-width: 1; }
    .title { fill: ${t.ink}; font-weight: 650; }
    .ink { fill: ${t.ink}; }
    .muted { fill: ${t.muted}; }
    .accent { fill: ${t.accent}; }
    .caps { text-transform: uppercase; font-weight: 600; }
    .caps-strong { font-weight: 700; }
    .wire { fill: none; stroke: ${t.muted}; stroke-width: 1.4; }
    .wire-accent { fill: none; stroke: ${t.accent}; stroke-width: 1.8; stroke-dasharray: 5 4; }
    text { font-family: ${FONT}; }
  `;

  const heads = ['wire', 'wire-accent']
    .map((cls) => {
      const color = cls === 'wire' ? t.muted : t.accent;
      return `<marker id="head-${cls}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="${color}"/></marker>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="acx-title acx-desc">
<title id="acx-title">How AcruxCore fits together</title>
<desc id="acx-desc">Top: documents, a website and spreadsheets go into knowledge bases, which an agent searches and queries on the server. The agent answers in a website chat widget, hands a visitor to a teammate in live chat, captures leads, or answers your own code through the SDK, REST API or MCP. Bottom: the agent's model calls and your own app's calls go through one AI gateway to the model providers, with prompts, a tool catalog, tracing, evaluation, an audit log and an MCP server around every call.</desc>
<defs><style>${style}</style>${heads}</defs>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="16" class="bg stroke"/>
${parts.join('\n')}
</svg>
`;
}

for (const [name, theme] of Object.entries(THEMES)) {
  const file = join(HERE, `platform-overview-${name}.svg`);
  writeFileSync(file, build(theme));
  console.log(`wrote ${file}`);
}
