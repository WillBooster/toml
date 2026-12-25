import { TomlDateTime } from './dateTime.js';
import type { Node, ScalarNode } from './tree.js';

/** A value as TOML represents it. Safe integers may be numbers or bigints. */
export type TomlValue = string | number | bigint | boolean | TomlDateTime | TomlValue[] | TomlTable;
export interface TomlTable {
  [key: string]: TomlValue;
}

/**
 * The deepest nesting of tables and arrays that is read and written, which keeps recursion within the call stack.
 * Editing nested values takes several times the stack of parsing, and callers can have a small stack left.
 */
export const MAX_DEPTH = 200;
const MAX_INTEGER = 2n ** 63n;

/** Checks and copies a value to write. `depth` is the number of keys and indices that lead to it. */
export function toData(value: unknown, depth: number): TomlValue {
  assertDepth(depth);
  const scalar = toScalar(value);
  if (scalar !== undefined) return scalar;
  if (Array.isArray(value)) {
    assertDepth(depth + 1);
    // `Array.from` visits the holes that `map` would skip.
    return Array.from(value, (item: unknown) => toData(item, depth + 1));
  }
  const table: TomlTable = {};
  for (const [key, child] of Object.entries(value as object) as [string, unknown][]) {
    if (child !== undefined) setProperty(table, assertWellFormed(key), toData(child, depth + 1));
  }
  return table;
}

/**
 * Checks a value to write, and returns it as TOML represents it, or `undefined` for arrays and tables.
 *
 * @throws {TypeError | RangeError} if TOML cannot represent the value.
 */
export function toScalar(value: unknown): ScalarNode['value'] | undefined {
  switch (typeof value) {
    case 'string': {
      return assertWellFormed(value);
    }
    case 'bigint': {
      if (value >= MAX_INTEGER || value < -MAX_INTEGER) {
        throw new RangeError('TOML integers must be in the signed 64-bit range.');
      }
      return value;
    }
    case 'number':
    case 'boolean': {
      return value;
    }
    case 'object': {
      if (value instanceof TomlDateTime) return value;
      if (Array.isArray(value) || isPlainObject(value)) return undefined;
      if (value instanceof Date) return new TomlDateTime(value.toISOString());
    }
  }
  throw new TypeError(`Cannot write ${Object.prototype.toString.call(value)} as TOML.`);
}

/** Returns the same text for values that TOML does not tell apart, whatever the order of their keys. */
export function canonicalize(data: TomlValue): string {
  if (typeof data === 'string') return JSON.stringify(data);
  if (typeof data === 'number' && Number.isSafeInteger(data) && !Object.is(data, -0)) return `integer ${data}`;
  if (typeof data === 'number') return `float ${Object.is(data, -0) ? '-0' : data}`;
  if (typeof data === 'bigint') return `integer ${data}`;
  if (typeof data === 'boolean') return String(data);
  if (data instanceof TomlDateTime) return `date-time ${data.text}`;
  if (Array.isArray(data)) return `[${data.map(canonicalize).join(',')}]`;
  return `{${Object.entries(data)
    .map(([key, value]) => `${JSON.stringify(key)}:${canonicalize(value)}`)
    .toSorted()
    .join(',')}}`;
}

export function nodeToValue(node: Node): TomlValue {
  if (node.kind === 'scalar') return node.value;
  if (node.kind !== 'table') return node.items.map((item) => nodeToValue(item.node));
  const table: TomlTable = {};
  for (const [key, child] of node.entries) setProperty(table, key, nodeToValue(child));
  return table;
}

export function setProperty(table: TomlTable, key: string, value: TomlValue): void {
  if (key === '__proto__') {
    // Assignment would call the setter inherited from Object.prototype.
    Object.defineProperty(table, key, { configurable: true, enumerable: true, value, writable: true });
  } else {
    table[key] = value;
  }
}

/** Accepts plain objects of other realms too, whose prototype is another `Object.prototype`. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype || Object.getPrototypeOf(prototype) === null;
}

export function assertWellFormed(text: string): string {
  if (!text.isWellFormed()) throw new TypeError('Cannot write a lone surrogate as TOML.');
  return text;
}

export function assertDepth(depth: number): void {
  if (depth > MAX_DEPTH) throw new RangeError(`Cannot write values nested more than ${MAX_DEPTH} levels deep.`);
}
