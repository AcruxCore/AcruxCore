// Move get_order_status from a client tool to an HTTP tool, then ask the agent.
//
// Commits a new version of the same tool with an HTTP executor that calls your order
// endpoint, points `production` at it, and runs the "Order help" agent once to show the
// agent can call the tool.
//
// Before you run it, create a secret named ORDER_API_TOKEN (Gateway -> Secrets) holding the
// token your endpoint expects. Only an owner or admin can commit a version that uses it.
//
// Env: ACRUXCORE_API_KEY, ORDER_API_URL (your endpoint's public base URL, for example
//      https://orders.example.com), ACRUXCORE_BASE_URL (optional, default
//      https://api.acruxcore.com/api/v1).
// Usage: node move_tool_to_http.mjs
import { acruxcore } from '@acruxcoreai/sdk';

const ORDER_API_URL = process.env.ORDER_API_URL.replace(/\/+$/, '');
const TOOL = 'get_order_status';
const AGENT = 'Order help';

// AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
const hub = new acruxcore({ baseUrl: process.env.ACRUXCORE_BASE_URL || 'https://api.acruxcore.com/api/v1' });

const found = await hub.tools.list({ search: TOOL });
const tool = found.data.find((t) => t.name === TOOL);

// Copy the description and parameters from the version production serves now,
// so the model reads the same tool as before. Only the executor changes.
const production = tool.aliases.find((a) => a.alias === 'production');
const current = await hub.tools.getVersion(tool.id, production.versionNumber);
const version = await hub.tools.commitVersion(tool.id, {
  parametersSchema: current.parametersSchema,
  description: current.description,
  changelog: 'Runs on our order API instead of in the app, so agents can call it.',
  executor: {
    type: 'http',
    method: 'GET',
    url: `${ORDER_API_URL}/orders/{{arg.order_id}}`,
    headers: [{ name: 'Authorization', value: 'Bearer {{secret.ORDER_API_TOKEN}}' }],
    query: [],
  },
});
await hub.tools.promoteAlias(tool.id, 'production', version.versionNumber);
console.log(`${TOOL}: v${version.versionNumber} is now production and runs over HTTP`);

const run = await hub.agents.run(AGENT, { message: 'Where is my order TG-1042?', newConversation: true });
console.log(`\nQ: Where is my order TG-1042?\nA: ${run.output}`);
