import type { chunk_strategy } from '@prisma/client';
import { splitText, type TextChunk } from '../text-splitter';
import { chunkFixed } from './fixed';
import { chunkMarkdown } from './markdown';
import { chunkSemantic } from './semantic';

/** The settings of a knowledge base that decide how its documents are split. */
export interface ChunkSettings {
  chunkStrategy: chunk_strategy;
  chunkSize: number;
  chunkOverlap: number;
}

/**
 * Splits a document with the base's chunking method.
 *
 * @param text - The document's plain text.
 * @param kb - The base's strategy, `chunkSize` (tokens) and `chunkOverlap` (ignored by `semantic`).
 * @param embed - Embeds strings with the base's own model; only `semantic` calls it.
 * @returns Chunks in document order; empty for blank text.
 * @throws Whatever `embed` throws, for the `semantic` strategy.
 */
export async function chunkDocument(
  text: string,
  kb: ChunkSettings,
  embed: (texts: string[]) => Promise<number[][]>,
): Promise<TextChunk[]> {
  const opts = { chunkSize: kb.chunkSize, chunkOverlap: kb.chunkOverlap };
  switch (kb.chunkStrategy) {
    case 'fixed':
      return chunkFixed(text, opts);
    case 'markdown':
      return chunkMarkdown(text, opts);
    case 'semantic':
      return chunkSemantic(text, opts, embed);
    case 'recursive':
      return splitText(text, opts);
  }
}
