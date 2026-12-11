import { randomUUID } from 'node:crypto';
import type { ToolCall } from './types';

/** DeepSeek writes the bar as U+FF5C (`｜`); the ASCII bar is accepted too. */
const BAR = '[|｜]';
const INVOKE = new RegExp(`<${BAR}DSML${BAR}invoke\\s+name="([^"]+)"\\s*>([\\s\\S]*?)</${BAR}DSML${BAR}invoke>`, 'g');
const PARAMETER = new RegExp(
  `<${BAR}DSML${BAR}parameter\\s+name="([^"]+)"(?:\\s+string="(true|false)")?\\s*>([\\s\\S]*?)</${BAR}DSML${BAR}parameter>`,
  'g',
);
const WRAPPER = new RegExp(`</?${BAR}DSML${BAR}function_calls\\s*>`, 'g');
const MARKER = new RegExp(`<${BAR}DSML${BAR}invoke\\s`);

/**
 * Turns DeepSeek's native DSML tool-call markup, written into a reply's text, into
 * OpenAI-shape tool calls (issue #929).
 *
 * Some OpenRouter upstreams for DeepSeek V4 return the model's own syntax in
 * `message.content` with no `tool_calls`:
 * `<｜DSML｜invoke name="search"><｜DSML｜parameter name="query" string="true">…</｜DSML｜parameter></｜DSML｜invoke>`,
 * sometimes inside `<｜DSML｜function_calls>`. Left as text, it is shown to the user as the
 * answer and the tool never runs.
 *
 * A parameter marked `string="true"` is its raw text; `string="false"` is a JSON value, kept
 * as raw text when it does not parse.
 *
 * @param content - The reply's text.
 * @param offered - Names of the tools the request offered. A call to any other name is not
 *   made up into a call: the whole reply is then left as it was.
 * @returns The calls, and the text left once the markup is removed (trimmed; empty when the
 *   reply was only markup). Null when the text holds no invoke markup or names a tool that was
 *   not offered.
 */
export function parseDsmlToolCalls(content: string, offered: ReadonlySet<string>): { content: string; toolCalls: ToolCall[] } | null {
  if (!MARKER.test(content)) return null;
  const toolCalls: ToolCall[] = [];
  for (const [, name, body] of content.matchAll(INVOKE)) {
    if (!offered.has(name!)) return null;
    const args: Record<string, unknown> = {};
    for (const [, key, isString, raw] of body!.matchAll(PARAMETER)) {
      args[key!] = isString === 'false' ? parseJson(raw!) : raw;
    }
    toolCalls.push({ id: `call_dsml_${randomUUID().replace(/-/g, '').slice(0, 24)}`, type: 'function', function: { name: name!, arguments: JSON.stringify(args) } });
  }
  if (toolCalls.length === 0) return null;
  return { content: content.replace(INVOKE, '').replace(WRAPPER, '').trim(), toolCalls };
}

/** A JSON value, or the text itself when it is not valid JSON. */
function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
