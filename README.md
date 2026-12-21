# api-bot-integration-starter

A zero-dependency Node.js (ESM) starter for services that speak to an API, answer chat commands and receive signed webhooks. Everything is plain `node:*` modules: no framework, no build step, no `node_modules`.

## 📸 Preview

![Preview](./docs/preview-api-bot-integration-starter.png)

*Keluaran nyata dari `node examples/demo.js` dan `node --test`.*

## Architecture

```
                        ┌──────────────────────────────┐
  chat message  ──────► │ commands/handler.js          │
  "!ping"               │  parse → cooldown → validate │
                        └──────────────┬───────────────┘
                                       │
                        ┌──────────────▼───────────────┐
                        │ commands/registry.js        │
                        │  name / alias → command      │
                        └──────────────┬───────────────┘
                                       │ run(args, ctx)
                        ┌──────────────▼───────────────┐
                        │ commands/basic.js            │
                        │  ping · help · echo         │
                        └──────────────────────────────┘

  HTTP POST  ──► webhook/server.js
  raw bytes      │ 1. read raw body (size limited)
                 │ 2. HMAC-SHA256 + timingSafeEqual ──► 401
                 │ 3. JSON parse ─────────────────────► 400
                 │ 4. route dispatch ────────────────► 404 / 405
                 ▼
              handler(ctx) ──► response

  outbound  ──► api/client.js      api/rateLimit.js
                fetch + timeout      token bucket
                retry 429/5xx        capacity / refill
                Retry-After
```

Supporting modules: `config.js` (`.env` parsing + validation), `logger.js` (levels, JSON lines, secret redaction), `errors.js` (`AppError`, `ValidationError`, `RateLimitError`, …).

## Features

- **Zero dependencies** - only Node built-ins; ESM throughout.
- **Typed error hierarchy** with machine codes and HTTP status mapping.
- **Config loader** - tiny `.env` parser, schema validation, never logs values.
- **Structured logger** - levels, JSON-lines mode, recursive redaction of `token|secret|key|password`.
- **API client** - base URL, timeouts via `AbortController`, exponential backoff with jitter, `Retry-After` support, injectable `fetch`/`sleep`/`jitter` for tests.
- **Token-bucket rate limiter** with an injectable clock.
- **Command registry** - aliases, metadata, duplicate detection.
- **Command handler** - parsing, per-user cooldowns, friendly error replies, "did you mean" suggestions.
- **Webhook server** - raw-body HMAC verification with `crypto.timingSafeEqual`, JSON parsing, route dispatch, 401/405/413 handling.
- **70 tests** using `node:test`, no test framework needed.

## Quick start

Requires Node.js **18.17+** (tested on Node 26).

```bash
# 1. Copy the repo and configure the environment
cp .env.example .env
# edit .env and set API_BASE_URL and WEBHOOK_SECRET

# 2. Nothing to install - there are no dependencies.

# 3. Run the end-to-end demo (mock API + commands + signed webhook)
node examples/demo.js

# 4. Run the tests
node --test
```

Start the dummy API on its own:

```bash
node examples/mock-api.js   # http://localhost:3000
```

## Project structure

```
api-bot-integration-starter/
├── src/
│   ├── index.js              # public exports
│   ├── config.js             # .env parser + schema validation
│   ├── logger.js             # levels, JSON lines, redaction
│   ├── errors.js             # AppError, ValidationError, RateLimitError, ...
│   ├── api/
│   │   ├── client.js         # fetch wrapper: timeout, retry, backoff
│   │   └── rateLimit.js      # token-bucket limiter
│   ├── commands/
│   │   ├── registry.js       # register / resolve / duplicate checks
│   │   ├── handler.js        # parse, cooldown, error handling
│   │   └── basic.js          # ping, help, echo
│   └── webhook/
│       └── server.js         # node:http + HMAC verification + routing
├── examples/
│   ├── mock-api.js           # local dummy API
│   └── demo.js               # wires every module together
├── tests/                    # node:test suites
├── .env.example
├── CONTRIBUTING.md
├── SECURITY.md
├── CODE_OF_CONDUCT.md
└── LICENSE
```

## Environment variables

| Name              | Required | Default | Description                                        |
| ----------------- | -------- | ------- | -------------------------------------------------- |
| `API_BASE_URL`    | yes      | -       | Upstream API base URL (`http`/`https`)              |
| `WEBHOOK_SECRET`  | yes      | -       | HMAC secret for webhook signatures (16+ chars)      |
| `BOT_PREFIX`      | no       | `!`     | Command prefix                                     |
| `LOG_LEVEL`       | no       | `info`  | `debug`, `info`, `warn` or `error`                  |
| `LOG_FORMAT`      | no       | `text`  | `text` or `json` (JSON lines)                       |
| `API_TIMEOUT_MS`  | no       | `10000` | Request timeout in milliseconds                    |
| `API_MAX_RETRIES` | no       | `3`     | Retries for 429/5xx responses                       |
| `PORT`            | no       | `3000`  | Port for the webhook server / mock API              |

Load and validate them with:

```js
import { loadConfig, describeConfig } from './src/config.js';

const config = loadConfig();          // reads .env + process.env
console.log(describeConfig(config)); // secrets appear as "[set]"
```

## Command reference

Commands are registered in a registry and dispatched by the handler.

| Command        | Aliases       | Description                              | Cooldown |
| -------------- | ------------- | ---------------------------------------- | -------- |
| `!ping`        | `!p`          | Check that the bot is alive (`pong`)      | 1s       |
| `!help [cmd]`  | `!h`, `!commands` | List commands or show details for one | -        |
| `!echo <text...>` | -          | Repeat the text back (max 500 chars)      | -        |

Adding your own:

```js
registry.register({
  name: 'roll',
  description: 'Roll a die',
  usage: '!roll [sides]',
  aliases: ['dice'],
  cooldownMs: 1000,
  validate: (args) => {
    if (args.length > 1) throw new ValidationError('at most one argument');
  },
  run: async (args) => {
    const sides = Number(args[0] ?? 6);
    return `🎲 ${1 + Math.floor(Math.random() * sides)}`;
  },
});
```

`handler.handle(text, { userId })` returns the reply string, or `null` when the message is not a command.

## Webhook usage

The server verifies `x-signature-256: sha256=<hex>` over the **raw request body** before parsing JSON.

```js
import { createWebhookServer, signPayload } from './src/webhook/server.js';
import { CommandHandler } from './src/commands/handler.js';
import { CommandRegistry } from './src/commands/registry.js';
import { registerBasicCommands } from './src/commands/basic.js';

const registry = new CommandRegistry();
registerBasicCommands(registry);
const handler = new CommandHandler({ registry });

const server = createWebhookServer({
  secret: process.env.WEBHOOK_SECRET,
  routes: {
    'GET /health': { public: true, handler: () => ({ status: 'ok' }) },
    'POST /webhook/chat': async ({ body }) => {
      const reply = await handler.handle(body.message, { userId: body.userId });
      return { status: 200, body: { reply } };
    },
  },
});
server.listen(3000);
```

Sending a signed request:

```js
import { signPayload } from './src/webhook/server.js';

const payload = JSON.stringify({ userId: 'u_001', message: '!ping' });
await fetch('http://localhost:3000/webhook/chat', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-signature-256': signPayload(process.env.WEBHOOK_SECRET, payload),
  },
  body: payload,
});
```

Or with curl (compute the signature first):

```bash
PAYLOAD='{"userId":"u_001","message":"!ping"}'
SIG=$(node -e "const {createHmac}=require('crypto');console.log('sha256='+createHmac('sha256',process.env.WEBHOOK_SECRET).update(process.argv[1]).digest('hex'))" "$PAYLOAD")
curl -X POST http://localhost:3000/webhook/chat \
  -H "content-type: application/json" \
  -H "x-signature-256: $SIG" \
  -d "$PAYLOAD"
```

Route return values: a string → `text/plain`, any other value → JSON, `{ status, body, headers }` → custom, `undefined` → `204`.

Status codes: `200` ok, `204` no content, `400` invalid JSON / handler validation error, `401` bad or missing signature, `404` unknown path, `405` wrong method (with `Allow`), `413` body too large, `500` handler error.

## API client usage

```js
import { ApiClient, TokenBucket } from './src/index.js';

const api = new ApiClient({ baseUrl: 'http://localhost:3000', timeoutMs: 5000, maxRetries: 2 });
const bucket = new TokenBucket({ capacity: 5, refillPerSecond: 2 });

await bucket.acquire();
const users = await api.get('/users', { query: { page: 1 } });
await api.post('/messages', { text: 'hello' }); // JSON body
```

Retries happen automatically for `408`, `429` and `5xx`; `Retry-After` is honored when present. Timeouts throw `TimeoutError`, exhausted retries throw `HttpError`, and a final `429` throws `RateLimitError` with `retryAfter` in seconds.

## Testing

```bash
node --test            # run everything
node --test tests/webhook.test.js
node --test --watch    # re-run on change
```

The suites cover config validation, logger redaction, token-bucket timing with a fake clock, API retry/timeout behavior with a mocked `fetch`, registry duplicate rejection, handler cooldowns and unknown commands, and webhook signature verification (valid and invalid).

## Security notes

- **Never commit tokens or secrets.** `.env` is git-ignored; `.env.example` contains placeholders only.
- Webhook signatures are compared with `crypto.timingSafeEqual` over the raw bytes - never re-serialize JSON before verifying.
- The logger redacts keys matching `token|secret|key|password` recursively, but redaction is a safety net, not a guarantee: do not log secrets under unrelated key names.
- Error replies to users never include stack traces or upstream internals; details go to the logger only.
- Bodies are size-limited (default 1 MB) to avoid memory exhaustion.
- Use HTTPS/TLS termination in front of the webhook server in production.
- Rotate `WEBHOOK_SECRET` if it may have leaked; see [SECURITY.md](SECURITY.md) for how to report issues.

## Roadmap

- [ ] Pluggable route matching (`:params` and wildcards)
- [ ] Sliding-window rate limiter alongside the token bucket
- [ ] Webhook idempotency keys and replay protection (timestamp headers)
- [ ] Command argument schema helpers (typed options)
- [ ] Optional adapter examples (Discord, Slack, Telegram) using only `fetch`
- [ ] Coverage report via `node --test --experimental-test-coverage`

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

MIT © 2026 EruZerion - see [LICENSE](LICENSE).
