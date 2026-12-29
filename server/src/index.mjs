import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { WebSocketServer } from 'ws';
import { ChromeBridge } from './bridge.mjs';
import { CONFIG } from './config.mjs';
import { registerChromeTools } from './mcp-tools.mjs';

const bridge = new ChromeBridge(CONFIG.token, CONFIG.requestTimeoutMs);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const formattedMcpHost = CONFIG.mcpHost.includes(':') && !CONFIG.mcpHost.startsWith('[')
  ? `[${CONFIG.mcpHost}]`
  : CONFIG.mcpHost;
const ALLOWED_MCP_HOSTS = Array.from(
  new Set([
    `127.0.0.1:${CONFIG.mcpPort}`,
    `localhost:${CONFIG.mcpPort}`,
    `${formattedMcpHost}:${CONFIG.mcpPort}`,
  ])
);

// --- 1. WebSocket server for Chrome Extension ---
const wsHttpServer = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ service: 'chrome-bridge-ws', wsPath: '/ws' }));
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 32 * 1024 * 1024, // Support large full-page PNG screenshots
});

wsHttpServer.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }

  if (url.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const queryToken = url.searchParams.get('token') || '';
  const candidateToken = bearerToken || queryToken;

  const origin = req.headers.origin || '';
  if (origin && !origin.startsWith('chrome-extension://')) {
    bridge.addLog('origin_rejected', req.socket.remoteAddress || 'unknown');
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  if (!bridge.verifyToken(candidateToken)) {
    bridge.addLog('auth_failed', req.socket.remoteAddress || 'unknown');
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    bridge.attachSocket(ws, req.socket.remoteAddress);
  });
});

const heartbeatTimer = setInterval(() => bridge.heartbeat(), 20000);
heartbeatTimer.unref();

// --- 2. Streamable HTTP MCP Server (localhost by default) ---
const sessions = new Map();

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > 4 * 1024 * 1024) {
        tooLarge = true;
        chunks.length = 0;
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (chunks.length === 0) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function createSessionMcpServer() {
  const server = new McpServer({
    name: 'chrome-bridge',
    version: '1.0.0',
  });
  registerChromeTools(server, bridge);
  return server;
}

const mcpHttpServer = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Bad Request' }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    const status = bridge.getStatus();
    const health = LOOPBACK_HOSTS.has(CONFIG.mcpHost)
      ? { ok: true, ...status }
      : { ok: true, connected: Boolean(status.connected) };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(health, null, 2));
    return;
  }

  if (url.pathname !== '/mcp') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
    return;
  }

  try {
    const sessionId = req.headers['mcp-session-id'];

    if (req.method === 'POST') {
      const body = await readJsonBody(req);

      if (sessionId && sessions.has(sessionId)) {
        const entry = sessions.get(sessionId);
        await entry.transport.handleRequest(req, res, body);
        return;
      }

      if (!sessionId && isInitializeRequest(body)) {
        let entry;
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableDnsRebindingProtection: true,
          allowedHosts: ALLOWED_MCP_HOSTS,
          allowedOrigins: [],
          onsessioninitialized: (sid) => {
            sessions.set(sid, entry);
          },
        });

        const server = createSessionMcpServer();
        entry = { server, transport };

        transport.onclose = () => {
          if (transport.sessionId) {
            sessions.delete(transport.sessionId);
          }
          server.close().catch(() => {});
        };

        await server.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }

      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Bad Request: missing or unknown mcp-session-id' },
          id: null,
        })
      );
      return;
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      if (!sessionId || !sessions.has(sessionId)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid or missing mcp-session-id' }));
        return;
      }
      const entry = sessions.get(sessionId);
      await entry.transport.handleRequest(req, res);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
  } catch (err) {
    console.error('MCP HTTP error:', err);
    if (!res.headersSent) {
      const status = err?.statusCode === 413 ? 413 : 500;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        ...(status === 413 ? { Connection: 'close' } : {}),
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: {
            code: status === 413 ? -32600 : -32603,
            message: err instanceof Error ? err.message : 'Internal server error',
          },
          id: null,
        }),
        status === 413 ? () => req.destroy() : undefined
      );
    }
  }
});

wsHttpServer.listen(CONFIG.wsPort, CONFIG.wsHost, () => {
  console.log(`Chrome Bridge WS listening on ws://${CONFIG.wsHost}:${CONFIG.wsPort}/ws`);
  if (!LOOPBACK_HOSTS.has(CONFIG.wsHost)) {
    console.warn(
      'Warning: WS_HOST is bound to a non-loopback interface. Only expose it over a private network (e.g. Tailscale/WireGuard) or behind TLS (wss://).'
    );
  }
});

mcpHttpServer.listen(CONFIG.mcpPort, CONFIG.mcpHost, () => {
  console.log(`Chrome Bridge MCP listening on http://${formattedMcpHost}:${CONFIG.mcpPort}/mcp`);
  console.log(`Auth token loaded from ${CONFIG.tokenSource}`);
  if (!LOOPBACK_HOSTS.has(CONFIG.mcpHost)) {
    console.warn(
      'WARNING: MCP_HOST is bound to a non-loopback interface. The /mcp endpoint is UNAUTHENTICATED — only expose it over a trusted private network (e.g. Tailscale/WireGuard) or behind an authenticating reverse proxy.'
    );
  }
});

function shutdown() {
  clearInterval(heartbeatTimer);
  for (const entry of sessions.values()) {
    entry.transport.close().catch(() => {});
  }
  wss.close();
  wsHttpServer.close();
  mcpHttpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
