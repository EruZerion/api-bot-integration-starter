import test from 'node:test';
import assert from 'node:assert/strict';

import { CommandRegistry } from '../src/commands/registry.js';
import { AppError, ValidationError } from '../src/errors.js';

const ping = { name: 'ping', description: 'alive?', run: async () => 'pong' };

test('CommandRegistry: registers and resolves by name, alias and case', () => {
  const registry = new CommandRegistry();
  registry.register({ ...ping, aliases: ['p'] });
  assert.equal(registry.resolve('ping')?.name, 'ping');
  assert.equal(registry.resolve('PING')?.name, 'ping');
  assert.equal(registry.resolve('p')?.name, 'ping');
  assert.equal(registry.resolve('nope'), undefined);
  assert.equal(registry.has('p'), true);
  assert.equal(registry.size, 1);
});

test('CommandRegistry: rejects duplicate command names', () => {
  const registry = new CommandRegistry();
  registry.register(ping);
  assert.throws(
    () => registry.register({ ...ping, description: 'again' }),
    (err) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, 'DUPLICATE_COMMAND');
      assert.equal(err.status, 409);
      return true;
    },
  );
  assert.equal(registry.size, 1);
});

test('CommandRegistry: rejects aliases that collide with names or other aliases', () => {
  const registry = new CommandRegistry();
  registry.register({ ...ping, aliases: ['p'] });

  assert.throws(() => registry.register({ name: 'pong', aliases: ['p'], run: async () => 'x' }), /Duplicate/);
  assert.throws(() => registry.register({ name: 'pong', aliases: ['ping'], run: async () => 'x' }), /Duplicate/);

  registry.register({ name: 'pong', aliases: ['q'], run: async () => 'x' });
  assert.throws(() => registry.register({ name: 'other', aliases: ['q'], run: async () => 'x' }), /Duplicate/);
});

test('CommandRegistry: rejects duplicate aliases inside one definition', () => {
  const registry = new CommandRegistry();
  assert.throws(() => registry.register({ ...ping, aliases: ['p', 'p'] }), ValidationError);
  assert.equal(registry.size, 0);
});

test('CommandRegistry: a failed registration leaves no partial aliases behind', () => {
  const registry = new CommandRegistry();
  assert.throws(() => registry.register({ ...ping, aliases: ['good', 'not valid!'] }), ValidationError);
  assert.equal(registry.resolve('good'), undefined);
  assert.equal(registry.size, 0);
  // the alias is still free
  registry.register({ name: 'other', aliases: ['good'], run: async () => 'x' });
  assert.equal(registry.resolve('good')?.name, 'other');
});

test('CommandRegistry: validates definitions', () => {
  const registry = new CommandRegistry();
  assert.throws(() => registry.register(), ValidationError);
  assert.throws(() => registry.register({ name: 'x' }), /run\(\)/);
  assert.throws(() => registry.register({ name: 'bad name', run: async () => '' }), /Invalid command name/);
  assert.throws(() => registry.register({ name: 'x', run: async () => '', aliases: 'nope' }), /aliases/);
  assert.throws(() => registry.register({ name: 'x', run: async () => '', aliases: ['bad alias'] }), /Invalid alias/);
  assert.throws(() => registry.register({ name: 'x', run: async () => '', cooldownMs: -5 }), /cooldownMs/);
});

test('CommandRegistry: list() is sorted and returns frozen metadata', () => {
  const registry = new CommandRegistry();
  registry.register({ name: 'zebra', run: async () => '' });
  registry.register({ name: 'alpha', run: async () => '', usage: '!alpha' });
  const list = registry.list();
  assert.deepEqual(list.map((c) => c.name), ['alpha', 'zebra']);
  assert.deepEqual(list[0].aliases, []);
  assert.equal(list[0].usage, '!alpha');
  assert.ok(Object.isFrozen(list[0]));
});
