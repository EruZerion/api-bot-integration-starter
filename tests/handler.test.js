import test from 'node:test';
import assert from 'node:assert/strict';

import { CommandHandler, parseCommand, formatDuration, editDistance } from '../src/commands/handler.js';
import { CommandRegistry } from '../src/commands/registry.js';
import { registerBasicCommands } from '../src/commands/basic.js';
import { RateLimitError, ValidationError } from '../src/errors.js';

function setup({ cooldownMs = 5000, prefix = '!' } = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const logs = [];
  const logger = {
    debug: (m, meta) => logs.push({ level: 'debug', m, meta }),
    info: (m, meta) => logs.push({ level: 'info', m, meta }),
    warn: (m, meta) => logs.push({ level: 'warn', m, meta }),
    error: (m, meta) => logs.push({ level: 'error', m, meta }),
  };

  const registry = new CommandRegistry();
  registry.register({ name: 'ping', aliases: ['p'], cooldownMs, run: async () => 'pong' });
  registry.register({
    name: 'echo',
    usage: '!echo <text...>',
    run: async (args) => {
      if (!args.length) throw new ValidationError('echo needs text');
      return args.join(' ');
    },
  });
  registry.register({ name: 'boom', run: async () => { throw new Error('super secret stack trace'); } });
  registry.register({ name: 'limited', run: async () => { throw new RateLimitError('slow down', { retryAfter: 7 }); } });

  const handler = new CommandHandler({ registry, prefix, now: clock.now, logger });
  return { handler, registry, clock, logs };
}

test('parseCommand: prefix, name and args', () => {
  assert.equal(parseCommand('hello there'), null);
  assert.equal(parseCommand(''), null);
  assert.deepEqual(parseCommand('!ping'), { name: 'ping', args: [], rawArgs: '', raw: '!ping' });
  assert.deepEqual(parseCommand('  !ECHO hello   world  '), { name: 'echo', args: ['hello', 'world'], rawArgs: 'hello   world', raw: '!ECHO hello   world' });
  assert.equal(parseCommand('?ping', { prefix: '?' })?.name, 'ping');
  assert.equal(parseCommand('!', {}), null);
});

test('CommandHandler: runs a command and returns its reply', async () => {
  const { handler } = setup();
  assert.equal(await handler.handle('!ping', { userId: 'u1' }), 'pong');
  assert.equal(await handler.handle('!p', { userId: 'u2' }), 'pong');
});

test('CommandHandler: returns null for non-commands', async () => {
  const { handler } = setup();
  assert.equal(await handler.handle('just chatting', { userId: 'u1' }), null);
});

test('CommandHandler: unknown command includes a hint and suggestion', async () => {
  const { handler } = setup();
  const reply = await handler.handle('!pign', { userId: 'u1' });
  assert.match(reply, /Unknown command "pign"/);
  assert.match(reply, /Did you mean !ping\?/);
  assert.match(reply, /!help/);

  const noSuggestion = await handler.handle('!zzzzzzzz', { userId: 'u1' });
  assert.match(noSuggestion, /Unknown command/);
  assert.ok(!noSuggestion.includes('Did you mean'));
});

test('CommandHandler: enforces a per-user cooldown', async () => {
  const { handler, clock } = setup({ cooldownMs: 5000 });

  assert.equal(await handler.handle('!ping', { userId: 'alice' }), 'pong');
  const blocked = await handler.handle('!ping', { userId: 'alice' });
  assert.match(blocked, /on cooldown/);
  assert.match(blocked, /5s/);

  clock.advance(2000);
  const stillBlocked = await handler.handle('!ping', { userId: 'alice' });
  assert.match(stillBlocked, /3s/);

  // Another user is not affected.
  assert.equal(await handler.handle('!ping', { userId: 'bob' }), 'pong');

  clock.advance(3000);
  assert.equal(await handler.handle('!ping', { userId: 'alice' }), 'pong');
});

test('CommandHandler: resetCooldown clears one user or everyone', async () => {
  const { handler } = setup({ cooldownMs: 60_000 });
  await handler.handle('!ping', { userId: 'alice' });
  await handler.handle('!ping', { userId: 'bob' });

  handler.resetCooldown('alice');
  assert.equal(await handler.handle('!ping', { userId: 'alice' }), 'pong');
  assert.match(await handler.handle('!ping', { userId: 'bob' }), /on cooldown/);

  handler.resetCooldown();
  assert.equal(await handler.handle('!ping', { userId: 'bob' }), 'pong');
});

test('CommandHandler: validation errors are user-friendly and include usage', async () => {
  const { handler } = setup();
  const reply = await handler.handle('!echo', { userId: 'u1' });
  assert.match(reply, /Invalid arguments for "echo"/);
  assert.match(reply, /echo needs text/);
  assert.match(reply, /Usage: !echo <text\.\.\.>/);
});

test('CommandHandler: unexpected errors are hidden from the user but logged', async () => {
  const { handler, logs } = setup();
  const reply = await handler.handle('!boom', { userId: 'u1' });
  assert.equal(reply, 'Something went wrong while running "boom". Please try again later.');
  assert.ok(!reply.includes('secret'));
  const errorLog = logs.find((l) => l.level === 'error');
  assert.ok(errorLog);
  assert.equal(errorLog.meta.command, 'boom');
  assert.match(String(errorLog.meta.error), /super secret stack trace/);
});

test('CommandHandler: rate limit errors surface the retry window', async () => {
  const { handler } = setup();
  const reply = await handler.handle('!limited', { userId: 'u1' });
  assert.match(reply, /rate limited/);
  assert.match(reply, /7s/);
});

test('CommandHandler: custom prefix is used everywhere', async () => {
  const { handler } = setup({ prefix: '?' });
  assert.equal(await handler.handle('?ping', { userId: 'u1' }), 'pong');
  assert.equal(await handler.handle('!ping', { userId: 'u1' }), null);
  const unknown = await handler.handle('?nope', { userId: 'u1' });
  assert.match(unknown, /Type \?help/);
});

test('basic commands: ping, help and echo work end to end', async () => {
  const registry = new CommandRegistry();
  registerBasicCommands(registry);
  const handler = new CommandHandler({ registry, now: () => 0 });

  assert.equal(await handler.handle('!ping', { userId: 'u1' }), 'pong');
  assert.equal(await handler.handle('!echo hello world', { userId: 'u1' }), 'hello world');

  const help = await handler.handle('!help', { userId: 'u1' });
  assert.match(help, /Available commands/);
  assert.match(help, /!ping/);
  assert.match(help, /!echo/);

  const detail = await handler.handle('!help echo', { userId: 'u1' });
  assert.match(detail, /^!echo - Repeat the text back/);
  assert.match(detail, /Usage: !echo <text\.\.\.>/);

  const tooLong = await handler.handle(`!echo ${'x'.repeat(501)}`, { userId: 'u1' });
  assert.match(tooLong, /Invalid arguments/);
  assert.match(tooLong, /too long/);
});

test('formatDuration and editDistance helpers', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(999), '1s');
  assert.equal(formatDuration(61_000), '1m 1s');
  assert.equal(editDistance('ping', 'pign'), 2);
  assert.equal(editDistance('', 'abc'), 3);
  assert.equal(editDistance('same', 'same'), 0);
});
