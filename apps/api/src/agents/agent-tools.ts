import { PromptToolResolver } from '../prompts/versions/prompt-tool-resolver';
import { ToolResolver } from '../tools/resolver/tool-resolver';
import type { DetailedResolvedTool } from '../tools/resolver/tool-resolver';

const promptTools = new PromptToolResolver();
const toolResolver = new ToolResolver();

/** A tool bound to an agent's prompt alias, resolved down to the version that will run. */
export type AgentBoundTool = DetailedResolvedTool;

/**
 * The tools an agent's prompt binds through its alias (the prompt's own
 * `prompt_tool_bindings`, the only tool binding agents have), each resolved to a tool id,
 * version and executor type.
 *
 * @param teamId - Isolation boundary.
 * @param promptId - The agent's prompt.
 * @param promptAlias - The alias the agent follows.
 * @returns One entry per bound tool, in binding order.
 * @throws {ToolRefsNotFoundError} A bound tool no longer resolves.
 */
export async function resolveAgentTools(teamId: string, promptId: string, promptAlias: string): Promise<AgentBoundTool[]> {
  const { resolutions } = await promptTools.resolveForAlias(promptId, promptAlias);
  if (resolutions.length === 0) return [];
  return toolResolver.resolveRefsDetailed(
    teamId,
    resolutions.map((r) => ({ name: r.name, version: r.versionNumber })),
  );
}
