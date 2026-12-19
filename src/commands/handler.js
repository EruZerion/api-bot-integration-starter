/**
 * commands/handler.js - turn chat messages into command replies.
 *
 * Responsibilities:
 *  - parse "!cmd args..." (configurable prefix)
 *  - resolve the command through the registry
 *  - enforce a per-user, per-command cooldown
 *  - validate arguments and convert every failure into a friendly reply
 *    string (details go to the logger, never to the chat)
 */

import { RateLimitError, ValidationError } from '../errors.js';

/**
 * Parse a message into a command invocation.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {string} [options.prefix]
 * @returns {{name: string, args: string[], rawArgs: string, raw: string}|null}
 *   null when the message is not a command
 */
export function parseCommand(text, { prefix = '!' } = {}) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith(prefix)) return null;

  const withoutPrefix = trimmed.slice(prefix.length);
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(withoutPrefix);
  if (!match) return null;

  const name = match[1].toLowerCase();
  const rawArgs = (match[2] ?? '').trim();
  const args = rawArgs === '' ? [] : rawArgs.split(/\s+/);
  return { name, args, rawArgs, raw: trimmed };
}

/**
 * Format a duration in ms as a short human string.
 * @param {number} ms
 */
export function formatDuration(ms) {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

export class CommandHandler {
  /**
   * @param {object} options
   * @param {import('./registry.js').CommandRegistry} options.registry
   * @param {string} [options.prefix]
   * @param {() => number} [options.now] injectable clock (tests)
   * @param {Map<string, number>} [options.cooldowns] shared cooldown store
   * @param {object} [options.logger]
   */
  constructor({ registry, prefix = '!', now = () => Date.now(), cooldowns = new Map(), logger } = {}) {
    if (!registry) throw new TypeError('CommandHandler: registry is required');
    this.registry = registry;
    this.prefix = prefix;
    this.now = now;
    this.cooldowns = cooldowns; // key -> timestamp when the cooldown expires
    this.logger = logger;
  }

  /** Cooldown key for a command + user pair. */
  static cooldownKey(commandName, userId) {
    return `${commandName}:${userId}`;
  }

  /**
   * Execute a chat message.
   *
   * @param {string} text raw message
   * @param {object} [context]
   * @param {string} [context.userId]
   * @param {string} [context.userName]
   * @param {string} [context.channel]
   * @returns {Promise<string|null>} reply string, or null when not a command
   */
  async handle(text, context = {}) {
    const parsed = parseCommand(text, { prefix: this.prefix });
    if (!parsed) return null;

    const { userId = 'anonymous', userName, channel } = context;
    const command = this.registry.resolve(parsed.name);

    if (!command) {
      const suggestions = this.#suggest(parsed.name);
      const hint = suggestions.length ? ` Did you mean ${suggestions.map((s) => `${this.prefix}${s}`).join(' or ')}?` : '';
      return `Unknown command "${parsed.name}".${hint} Type ${this.prefix}help to see what I can do.`;
    }

    const cooldown = this.#checkCooldown(command, userId);
    if (cooldown > 0) {
      return `Command "${command.name}" is on cooldown. Try again in ${formatDuration(cooldown)}.`;
    }

    const ctx = {
      userId,
      userName,
      channel,
      prefix: this.prefix,
      registry: this.registry,
      handler: this,
      command,
      rawArgs: parsed.rawArgs,
    };

    try {
      if (command.validate) command.validate(parsed.args, ctx);
      const result = await command.run(parsed.args, ctx);
      this.logger?.info?.('command executed', { command: command.name, userId, channel });
      if (result === undefined || result === null) return '';
      return typeof result === 'string' ? result : String(result);
    } catch (err) {
      this.logger?.error?.('command failed', { command: command.name, userId, error: err });

      if (err instanceof ValidationError) {
        return `Invalid arguments for "${command.name}": ${err.message}\nUsage: ${command.usage}`;
      }
      if (err instanceof RateLimitError) {
        const wait = err.retryAfter ? ` Try again in ${formatDuration(err.retryAfter * 1000)}.` : '';
        return `"${command.name}" is rate limited.${wait}`;
      }
      return `Something went wrong while running "${command.name}". Please try again later.`;
    }
  }

  /**
   * Remaining cooldown in ms for a command/user pair (0 when available).
   * @param {object} command
   * @param {string} userId
   * @returns {number}
   */
  #checkCooldown(command, userId) {
    if (!command.cooldownMs) return 0;
    const key = CommandHandler.cooldownKey(command.name, userId);
    const now = this.now();
    const expiresAt = this.cooldowns.get(key);

    if (expiresAt !== undefined && now < expiresAt) return expiresAt - now;

    // Expired (or first use): clean up and start a new window.
    if (expiresAt !== undefined) this.cooldowns.delete(key);
    this.cooldowns.set(key, now + command.cooldownMs);
    return 0;
  }

  /** Clear cooldowns (all, or one user's). */
  resetCooldown(userId) {
    if (userId === undefined) {
      this.cooldowns.clear();
      return;
    }
    for (const key of [...this.cooldowns.keys()]) {
      if (key.endsWith(`:${userId}`)) this.cooldowns.delete(key);
    }
  }

  /** Cheap "did you mean" via edit distance over command names. */
  #suggest(name, maxDistance = 2) {
    return this.registry
      .list()
      .map((c) => c.name)
      .map((candidate) => ({ candidate, distance: editDistance(name, candidate) }))
      .filter(({ distance }) => distance <= maxDistance)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 2)
      .map(({ candidate }) => candidate);
  }
}

/** Levenshtein distance (small strings only). */
export function editDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[b.length];
}

export default CommandHandler;
