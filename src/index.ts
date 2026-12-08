/**
 * ops-mcp — an MCP server for a SaaS company's internal admin panel.
 *
 * Deploy this on its own, then register its public URL on platform.armoriq.ai
 * as an MCP named `ops-mcp`.
 *
 * It speaks MCP over HTTP ("Streamable HTTP"), which is what Google ADK's
 * MCPToolset connects to and what the ArmorIQ platform expects.
 */
import { timingSafeEqual } from 'node:crypto';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { registerTools } from './tools.js';
import { resetData } from './data.js';

const PORT = Number(process.env.PORT ?? 8788);

// Shared secret for the MCP endpoint. Without it, anyone who finds the URL can call every tool directly and
// skip ArmorIQ, because enforcement lives in the agent layer, not here. Generate one with: openssl rand -hex 32
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN;
if (!AUTH_TOKEN && process.env.NODE_ENV === 'production') {
  console.error('MCP_AUTH_TOKEN is not set. Refusing to start in production without it (set it, or run locally without NODE_ENV=production).');
  process.exit(1);
}

/** Requires "Authorization: Bearer <MCP_AUTH_TOKEN>". With no token set (local dev only) it lets requests through. */
function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!AUTH_TOKEN) return next();
  const given = Buffer.from(req.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${AUTH_TOKEN}`);
  if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
  res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null });
}

const app = express();
app.use(express.json());

/**
 * The MCP endpoint.
 *
 * We build a fresh server per request ("stateless mode"). That keeps things
 * simple and means the service can scale horizontally — any instance can handle
 * any request, so this deploys cleanly to Cloud Run.
 */
app.post('/mcp', requireAuth, async (req, res) => {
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
app.get('/mcp', requireAuth, (_req, res) => {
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
app.post('/reset', requireAuth, (_req, res) => {
  resetData();
  res.json({ status: 'reset' });
});

/**
 * Render's free plan spins a service down after 15 minutes with no inbound
 * traffic. The next request then hits a cold boot (10-25s), and Render's edge
 * proxy can return its own 502 page if a client's request lands before the
 * container finishes starting — which is what shows up as "Failed to create
 * MCP session" on the agent side. Self-pinging on an interval shorter than
 * the idle timeout keeps this service from ever going to sleep.
 *
 * RENDER_EXTERNAL_URL is set automatically by Render on deployed services, so
 * this is a no-op for local runs.
 */
const externalUrl = process.env.RENDER_EXTERNAL_URL;
if (externalUrl) {
  const PING_INTERVAL_MS = 10 * 60 * 1000;
  setInterval(() => {
    fetch(`${externalUrl}/health`).catch(() => {});
  }, PING_INTERVAL_MS);
}

app.listen(PORT, () => {
  console.log(`ops-mcp listening on http://localhost:${PORT}/mcp`);
  console.log('16 tools in 4 risk tiers. No permission checks — that is the agent layer\'s job.');
});
