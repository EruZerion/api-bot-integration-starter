/**
 * examples/demo.js - end-to-end demo wiring all modules together.
 *
 * Starts the mock API in-process, calls it through ApiClient, runs a few
 * chat commands and posts a signed webhook request to the local server.
 *
 * Run:  node examples/demo.js
 */

import { createMockApi } from './mock-api.js';
import { ApiClient } from '../src/api/client.js';
import { TokenBucket } from '../src/api/rateLimit.js';
import { CommandRegistry } from '../src/commands/registry.js';
import { registerBasicCommands } from '../src/commands/basic.js';
import { CommandHandler } from '../src/commands/handler.js';
import { createWebhookServer, signPayload } from '../src/webhook/server.js';
import { createLogger } from '../src/logger.js';

const logger = createLogger({ level: 'warn' });

function listen(server, port = 0) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server.address().port)));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

// 1. Local API -----------------------------------------------------------
const apiServer = createMockApi();
const apiPort = await listen(apiServer);
const api = new ApiClient({ baseUrl: `http://127.0.0.1:${apiPort}`, maxRetries: 2, retryBaseMs: 20 });

const { data: users, count } = await api.get('/users');
console.log(`API: ${count} users -> ${users.map((u) => u.name).join(', ')}`);

const created = await api.post('/messages', { text: 'hello from the starter' });
console.log(`API: created message ${created.id}`);

// 2. Rate limiting -------------------------------------------------------
const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 5 });
console.log(`Rate limit: burst of 2 -> ${bucket.tryTake()}, ${bucket.tryTake()}, third now? ${bucket.tryTake()}`);
console.log(`Rate limit: wait ${bucket.waitTimeMs()}ms for the next token`);

// 3. Chat commands -------------------------------------------------------
const registry = new CommandRegistry();
registerBasicCommands(registry);
const handler = new CommandHandler({ registry, logger });

for (const message of ['!ping', '!echo hello world', '!help', '!nope', 'plain text']) {
  const reply = await handler.handle(message, { userId: 'demo-user', channel: '#demo' });
  console.log(`Bot ${message.padEnd(20)} -> ${JSON.stringify(reply)}`);
}

// 4. Signed webhook ------------------------------------------------------
const secret = 'demo_secret_not_a_real_secret_123';
const webhook = createWebhookServer({
  secret,
  logger,
  routes: {
    'GET /health': { public: true, handler: () => ({ status: 'ok' }) },
    'POST /webhook/chat': async ({ body }) => {
      const reply = await handler.handle(body?.message ?? '', { userId: body?.userId ?? 'webhook-user' });
      return { status: 200, body: { reply } };
    },
  },
});
const webhookPort = await listen(webhook);

const payload = JSON.stringify({ userId: 'u_001', message: '!ping' });
const response = await fetch(`http://127.0.0.1:${webhookPort}/webhook/chat`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-signature-256': signPayload(secret, payload) },
  body: payload,
});
console.log(`Webhook: ${response.status} ${JSON.stringify(await response.json())}`);

const rejected = await fetch(`http://127.0.0.1:${webhookPort}/webhook/chat`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-signature-256': 'sha256=deadbeef' },
  body: payload,
});
console.log(`Webhook (bad signature): ${rejected.status} ${JSON.stringify(await rejected.json())}`);

// Cleanup ----------------------------------------------------------------
await close(webhook);
await close(apiServer);
console.log('Done.');
