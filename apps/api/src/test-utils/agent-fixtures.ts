import type request from 'supertest';

type Agent = ReturnType<typeof request.agent>;

/**
 * Creates a prompt with one committed version (which every alias then serves).
 *
 * @param agent - An authenticated supertest agent.
 * @param opts - Name, messages and an optional default model public name.
 * @returns The prompt id.
 */
export async function createPromptWithVersion(
  agent: Agent,
  opts: { name: string; messages: Array<{ role: string; content: string }>; model?: string },
): Promise<string> {
  const p = await agent.post('/api/v1/prompts').send({ name: opts.name }).expect(201);
  await agent
    .post(`/api/v1/prompts/${p.body.id}/versions`)
    .send({ messages: opts.messages, ...(opts.model ? { model: opts.model } : {}) })
    .expect(201);
  return p.body.id as string;
}

/**
 * Creates a catalog tool with one committed version.
 *
 * @param agent - An authenticated supertest agent.
 * @param opts - Name, executor (`{type:'client'}` or an http executor) and parameters schema.
 * @returns The tool id.
 */
export async function createTool(
  agent: Agent,
  opts: { name: string; executor: Record<string, unknown>; parametersSchema?: Record<string, unknown>; description?: string },
): Promise<string> {
  const t = await agent.post('/api/v1/tools').send({ name: opts.name, ...(opts.description ? { description: opts.description } : {}) }).expect(201);
  await agent
    .post(`/api/v1/tools/${t.body.id}/versions`)
    .send({
      parametersSchema: opts.parametersSchema ?? { type: 'object', properties: {} },
      executor: opts.executor,
      ...(opts.description ? { description: opts.description } : {}),
    })
    .expect(201);
  return t.body.id as string;
}

/**
 * Binds a tool to every alias of a prompt (the default binding), following the tool's
 * `production` alias.
 */
export async function bindTool(agent: Agent, promptId: string, toolId: string): Promise<void> {
  await agent.put(`/api/v1/prompts/${promptId}/tools/${toolId}`).send({ tool_alias: 'production' }).expect(200);
}
