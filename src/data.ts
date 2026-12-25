import { TomlDateTime } from './dateTime.js';
import { MAX_DEPTH } from './parseTree.js';
import type { Node } from './tree.js';

/** A value as TOML represents it. Safe integers may be numbers or bigints. */
export type TomlValue = string | number | bigint | boolean | TomlDateTime | TomlValue[] | TomlTable;
export interface TomlTable {
  [key: string]: TomlValue;
}

/** A checked value to write. Tables are maps, so that no key can touch a prototype. */
export type Data = string | number | bigint | boolean | TomlDateTime | Data[] | TableData;
export type TableData = Map<string, Data>;

const MAX_INTEGER = 2n ** 63n;

/** Checks and copies a value to write. `depth` is the number of keys and indices that lead to it. */
export function toData(value: unknown, depth: number): Data {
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
      if (value instanceof Date) return new TomlDateTime(value.toISOString());
      if (Array.isArray(value)) {
        assertDepth(depth + 1);
        // `Array.from` visits the holes that `map` would skip.
        return Array.from(value, (item: unknown) => toData(item, depth + 1));
      }
      if (value !== null && isPlainObject(value)) {
        return toTableData(value, depth);
      }
    }
  }
  throw new TypeError(`Cannot write ${Object.prototype.toString.call(value)} as TOML.`);
}

function toTableData(value: object, depth: number): TableData {
  const table: TableData = new Map();
  for (const [key, child] of Object.entries(value) as [string, unknown][]) {
    if (child === undefined) continue;
    assertDepth(depth + 1);
    table.set(assertWellFormed(key), toData(child, depth + 1));
  }
  return table;
}

/** Returns the same text for values that TOML does not tell apart, whatever the order of their keys. */
export function canonicalize(data: Data): string {
  if (typeof data === 'string') return JSON.stringify(data);
  if (typeof data === 'number' && Number.isSafeInteger(data) && !Object.is(data, -0)) return `integer ${data}`;
  if (typeof data === 'number') return `float ${Object.is(data, -0) ? '-0' : data}`;
  if (typeof data === 'bigint') return `integer ${data}`;
  if (typeof data === 'boolean') return String(data);
  if (data instanceof TomlDateTime) return `date-time ${data.text}`;
  if (Array.isArray(data)) return `[${data.map(canonicalize).join(',')}]`;
  return `{${[...data]
    .map(([key, value]) => `${JSON.stringify(key)}:${canonicalize(value)}`)
    .toSorted()
    .join(',')}}`;
}

export function nodeToData(node: Node): Data {
  if (node.kind === 'scalar') return node.value;
  if (node.kind === 'table') return new Map(Array.from(node.entries, ([key, child]) => [key, nodeToData(child)]));
  return node.items.map((item) => nodeToData(item.node));
}

export function nodeToValue(node: Node, integersAsBigInt = false): TomlValue {
  if (node.kind === 'scalar') return integersAsBigInt && node.isInteger ? BigInt(node.value as number) : node.value;
  if (node.kind !== 'table') return node.items.map((item) => nodeToValue(item.node, integersAsBigInt));
  const table: TomlTable = {};
  for (const [key, child] of node.entries) {
    const value = nodeToValue(child, integersAsBigInt);
    if (key === '__proto__') {
      // Assignment would call the setter inherited from Object.prototype.
      Object.defineProperty(table, key, { configurable: true, enumerable: true, value, writable: true });
    } else {
      table[key] = value;
    }
  }
  return table;
}

/** Accepts plain objects of other realms too, whose prototype is another `Object.prototype`. */
function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

function assertWellFormed(text: string): string {
  if (/\p{Surrogate}/u.test(text)) throw new TypeError('Cannot write a lone surrogate as TOML.');
  return text;
}

function assertDepth(depth: number): void {
  if (depth > MAX_DEPTH) throw new RangeError(`Cannot write values nested more than ${MAX_DEPTH} levels deep.`);
}
