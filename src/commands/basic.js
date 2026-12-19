/**
 * commands/basic.js - the built-in commands: ping, help, echo.
 */

import { ValidationError } from '../errors.js';

export const MAX_ECHO_LENGTH = 500;

/**
 * Register the built-in commands on a registry.
 *
 * @param {import('./registry.js').CommandRegistry} registry
 * @param {object} [options]
 * @param {() => number} [options.now] injectable clock (tests)
 * @param {number} [options.maxEchoLength]
 * @returns {import('./registry.js').CommandRegistry} the same registry
 */
export function registerBasicCommands(registry, { now = () => Date.now(), maxEchoLength = MAX_ECHO_LENGTH } = {}) {
  registry.register({
    name: 'ping',
    description: 'Check that the bot is alive',
    usage: '!ping',
    aliases: ['p'],
    cooldownMs: 1000,
    run: async () => 'pong',
  });

  registry.register({
    name: 'help',
    description: 'List commands, or show details for one command',
    usage: '!help [command]',
    aliases: ['h', 'commands'],
    run: async (args, ctx) => {
      const prefix = ctx?.prefix ?? '!';
      const registry2 = ctx?.registry ?? registry;

      if (args.length > 1) throw new ValidationError('help accepts at most one command name');
      if (args.length === 1) {
        const command = registry2.resolve(args[0]);
        if (!command) throw new ValidationError(`unknown command "${args[0]}"`);
        const aliases = command.aliases.length ? `\nAliases: ${command.aliases.map((a) => `${prefix}${a}`).join(', ')}` : '';
        const cooldown = command.cooldownMs ? `\nCooldown: ${command.cooldownMs}ms` : '';
        return `${prefix}${command.name} - ${command.description}\nUsage: ${command.usage}${aliases}${cooldown}`;
      }

      const lines = registry2.list().map((c) => `  ${c.usage.padEnd(16)} ${c.description}`);
      return [`Available commands (prefix "${prefix}"):`, ...lines].join('\n');
    },
  });

  registry.register({
    name: 'echo',
    description: 'Repeat the text back',
    usage: '!echo <text...>',
    run: async (args) => {
      if (args.length === 0) throw new ValidationError('echo needs some text, e.g. !echo hello world');
      const text = args.join(' ');
      if (text.length > maxEchoLength) {
        throw new ValidationError(`text is too long (${text.length} > ${maxEchoLength} characters)`);
      }
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) {
        throw new ValidationError('text contains control characters');
      }
      return text;
    },
  });

  return registry;
}

export default registerBasicCommands;
