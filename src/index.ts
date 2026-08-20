/**
 * ops-mcp — an MCP server for a SaaS company's internal admin panel.
 *
 * Deploy this on its own, then register its public URL on platform.armoriq.ai
 * as an MCP named `ops-mcp`.
 *
 * It speaks MCP over HTTP ("Streamable HTTP"), which is what Google ADK's
 * MCPToolset connects to and what the ArmorIQ platform expects.
 */
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { registerTools } from './tools.js';
import { resetData } from './data.js';

const PORT = Number(process.env.PORT ?? 8788);

const app = express();
app.use(express.json());

/**
 * The MCP endpoint.
 *
 * We build a fresh server per request ("stateless mode"). That keeps things
 * simple and means the service can scale horizontally — any instance can handle
 * any request, so this deploys cleanly to Cloud Run.
 */
app.post('/mcp', async (req, res) => {
  const server = new McpServer({ name: 'ops-mcp', version: '1.0.0' });
  registerTools(server);

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true,
  });

  // Tidy up when the client disconnects.
  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

/**
 * A stateless server has no server-initiated event stream, so the MCP spec says
 * to answer GET with 405. Express would otherwise return 404, which makes
 * clients log a confusing "transport error".
 */
app.get('/mcp', (_req, res) => {
  res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0',
    id: null,
    error: { code: -32000, message: 'This server is stateless. Use POST.' },
  });
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', server: 'ops-mcp' });
});

/** Restores the fake data, so you can run the demo more than once. */
app.post('/reset', (_req, res) => {
  resetData();
  res.json({ status: 'reset' });
});

app.listen(PORT, () => {
  console.log(`ops-mcp listening on http://localhost:${PORT}/mcp`);
  console.log('16 tools in 4 risk tiers. No permission checks — that is the agent layer\'s job.');
});
