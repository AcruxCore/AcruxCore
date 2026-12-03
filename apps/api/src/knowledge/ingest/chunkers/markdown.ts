import { countTokens, splitText, type SplitOptions, type TextChunk } from '../text-splitter';
import { parseHeadingLine } from './heading-line';

interface Section {
  /** Heading titles from the top level down to this section; empty before the first heading. */
  path: string[];
  lines: string[];
}

const FENCE = /^ {0,3}(```|~~~)/;

/** Splits at ATX headings, ignoring `#` lines inside fenced code blocks. */
function sections(text: string): Section[] {
  const out: Section[] = [{ path: [], lines: [] }];
  const stack: Array<{ level: number; title: string }> = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1]!;
      else if (fence === fenceMatch[1]) fence = null;
    }
    const heading = fence === null && !fenceMatch ? parseHeadingLine(line) : null;
    if (!heading) {
      out[out.length - 1]!.lines.push(line);
      continue;
    }
    const level = heading.level;
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    stack.push({ level, title: heading.title });
    out.push({ path: stack.map((h) => h.title), lines: [] });
  }
  return out;
}

/**
 * Splits Markdown into one chunk per heading section. Each chunk's first line is the
 * heading path joined with ` > `, so a chunk read alone still says where it came from. A
 * section longer than `chunkSize` is split with {@link splitText}, and every piece repeats
 * the path. Text before the first heading is its own section with no path line. A heading
 * with no text under it yields no chunk of its own; its children carry its title in their path.
 *
 * @param text - The document's Markdown.
 * @param opts - `chunkSize` > 0, `0 ≤ chunkOverlap < chunkSize`.
 * @returns Chunks in document order; empty for blank text.
 */
export function chunkMarkdown(text: string, opts: SplitOptions): TextChunk[] {
  const out: TextChunk[] = [];
  for (const section of sections(text)) {
    const body = section.lines.join('\n').trim();
    if (body === '') continue;
    const head = section.path.join(' > ');
    const whole = head ? `${head}\n${body}` : body;
    const wholeTokens = countTokens(whole);
    if (wholeTokens <= opts.chunkSize) {
      out.push({ content: whole, tokenCount: wholeTokens });
      continue;
    }
    // Leave room for the path line, but never shrink a piece below half a chunk.
    const room = head ? Math.max(Math.floor(opts.chunkSize / 2), opts.chunkSize - countTokens(`${head}\n`)) : opts.chunkSize;
    const pieces = splitText(body, { chunkSize: room, chunkOverlap: Math.min(opts.chunkOverlap, room - 1) });
    for (const piece of pieces) {
      const content = head ? `${head}\n${piece.content}` : piece.content;
      out.push({ content, tokenCount: countTokens(content) });
    }
  }
  return out;
}
