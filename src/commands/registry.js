/**
 * commands/registry.js - command registration and lookup.
 *
 * A command is a plain object:
 * {
 *   name: 'ping',
 *   description: 'Check that the bot is alive',
 *   usage: '!ping',
 *   aliases: ['p'],
 *   cooldownMs: 2000,
 *   validate: (args, ctx) => void,      // optional, may throw ValidationError
 *   run: async (args, ctx) => string    // required, returns the reply
 * }
 *
 * Names and aliases share a single namespace: registering a command whose
 * name or alias collides with an existing name or alias is rejected.
 */

import { AppError, ValidationError } from '../errors.js';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

export class CommandRegistry {
  constructor() {
    /** @type {Map<string, object>} */
    this.commands = new Map(); // canonical name -> command
    /** @type {Map<string, string>} */
    this.lookup = new Map(); // name/alias (lowercase) -> canonical name
  }

  /**
   * Register a command.
   * @param {object} definition
   * @returns {object} the frozen registered command
   * @throws {ValidationError} malformed definition
   * @throws {AppError} duplicate name/alias (code DUPLICATE_COMMAND)
   */
  register(definition) {
    if (!definition || typeof definition !== 'object') {
      throw new ValidationError('Command definition must be an object');
    }
    const { name, run, aliases = [], description = '', usage = '', cooldownMs = 0 } = definition;

    if (typeof name !== 'string' || !NAME_RE.test(name)) {
      throw new ValidationError(`Invalid command name: ${JSON.stringify(name)}`, {
        details: { rule: 'must match /^[a-z0-9][a-z0-9_-]{0,31}$/i' },
      });
    }
    if (typeof run !== 'function') {
      throw new ValidationError(`Command "${name}" must define a run() function`);
    }
    if (!Array.isArray(aliases)) {
      throw new ValidationError(`Command "${name}" aliases must be an array`);
    }
    if (!(Number.isFinite(cooldownMs) && cooldownMs >= 0)) {
      throw new ValidationError(`Command "${name}" cooldownMs must be a non-negative number`);
    }

    const key = name.toLowerCase();
    this.#assertFree(key, name);

    // Validate every alias before mutating the registry, so a failed
    // registration never leaves partial state behind.
    const normalizedAliases = [];
    const seen = new Set([key]);
    for (const alias of aliases) {
      if (typeof alias !== 'string' || !NAME_RE.test(alias)) {
        throw new ValidationError(`Invalid alias for command "${name}": ${JSON.stringify(alias)}`);
      }
      const aliasKey = alias.toLowerCase();
      if (seen.has(aliasKey)) {
        throw new ValidationError(`Command "${name}" declares duplicate alias "${aliasKey}"`);
      }
      this.#assertFree(aliasKey, name);
      seen.add(aliasKey);
      normalizedAliases.push(aliasKey);
    }

    const command = Object.freeze({
      name,
      key,
      description,
      usage: usage || `!${name}`,
      aliases: Object.freeze([...normalizedAliases]),
      cooldownMs,
      validate: typeof definition.validate === 'function' ? definition.validate : null,
      run,
    });

    this.commands.set(key, command);
    this.lookup.set(key, key);
    for (const alias of normalizedAliases) this.lookup.set(alias, key);
    return command;
  }

  #assertFree(candidate, owner) {
    if (this.lookup.has(candidate)) {
      throw new AppError(`Duplicate command name or alias: "${candidate}"`, {
        code: 'DUPLICATE_COMMAND',
        status: 409,
        details: { name: candidate, registeredBy: this.lookup.get(candidate), attemptedBy: owner },
      });
    }
  }

  /**
   * Resolve a name or alias to a command.
   * @param {string} name
   * @returns {object|undefined}
   */
  resolve(name) {
    if (typeof name !== 'string') return undefined;
    const canonical = this.lookup.get(name.toLowerCase());
    return canonical ? this.commands.get(canonical) : undefined;
  }

  /** @param {string} name */
  has(name) {
    return this.resolve(name) !== undefined;
  }

  /** All commands, sorted by name. */
  list() {
    return [...this.commands.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get size() {
    return this.commands.size;
  }
}

export default CommandRegistry;
