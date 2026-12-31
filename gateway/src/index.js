import { monitorProxy } from './network.js';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { loadConfig } from './config.js';
import { ensureCLIProxy, localGatewayOnline } from './cliproxy.js';
import { Gateway } from './gateway.js';
import { loadAiMemory } from './ai-memory.js';
import { DEFAULT_RELAY_ENDPOINT, loadRelayIdentity, RelayHost } from './relay.js';
import { startLan } from './lan.js';

function json(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

export async function startGatewayServer({ config, identity } = {}) {
  const resolvedConfig = config ?? await loadConfig();
  const gateway = new Gateway({ token: resolvedConfig.token,
    aiMemory: loadAiMemory(path.resolve('.local', 'ai-memory.json')),
    memoryDirectory: path.resolve('.local', 'continuity') });
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/health') {
      json(response, 200, { ok: true });
      return;
    }
    json(response, 404, { error: 'not_found' });
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 24 * 1024 * 1024 });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/gateway') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (webSocket) => {
      sockets.emit('connection', webSocket, request);
    });
  });
  sockets.on('connection', (socket) => gateway.handleConnection(socket));

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(resolvedConfig.port, resolvedConfig.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : resolvedConfig.port;

  let relay = null;
  let lan = null;
  try {
    if (process.env.SINGULA_RELAY_DISABLED !== '1') {
      const resolvedIdentity = identity ?? await loadRelayIdentity();
      relay = new RelayHost({
        gateway,
        identity: resolvedIdentity,
        endpoint: process.env.SINGULA_RELAY_ENDPOINT || DEFAULT_RELAY_ENDPOINT,
      });
      relay.start();
      if (process.env.SINGULA_LAN_DISABLED !== '1' && process.env.SINGULA_P2P !== 'off') {
        lan = startLan({ gateway, identity: resolvedIdentity, token: resolvedConfig.token });
      }
    }
  } catch (error) {
    relay?.close();
    await new Promise((resolve) => server.close(resolve));
    throw error;
  }
  console.log(`Singula Gateway listening on ws://${resolvedConfig.host}:${port}/gateway`);
  if (relay) console.log('Singula Relay is enabled.');

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const closed = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets.clients) socket.terminate();
    relay?.close();
    lan?.close();
    await gateway.close();
    await new Promise((resolve) => sockets.close(resolve));
    await closed;
  };
  process.once('SIGINT', () => void shutdown().then(() => process.exit(0)));
  process.once('SIGTERM', () => void shutdown().then(() => process.exit(0)));

  return { config: resolvedConfig, gateway, port, relay, server, shutdown };
}

// Only user launchers manage local programs. Embedded/test servers stay isolated.
export async function startLocalGateway({ config, identity } = {}) {
  const resolved = config ?? await loadConfig();
  let service;
  try {
    service = await startGatewayServer({ config: resolved, identity });
  } catch (error) {
    if (error.code !== 'EADDRINUSE' || !await localGatewayOnline(resolved)) { throw error; }
    console.log('Singula Gateway 已在运行，保留当前连接。');
  }
  if (service) service.server.once('close', monitorProxy(service.gateway));
  await ensureCLIProxy();
  return service;
}

const isEntrypoint = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  startLocalGateway().catch(() => {
    console.error('Singula Gateway failed to start.');
    process.exitCode = 1;
  });
}
