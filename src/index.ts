import type { TomlTable } from './data.js';
import { isPlainObject } from './data.js';
import { formatTable } from './format.js';
import { parseValues } from './parseTree.js';

export type { TomlTable, TomlValue } from './data.js';
export type { TomlDateTimeKind } from './dateTime.js';
export { TomlDateTime } from './dateTime.js';
export type { SetOptions } from './document.js';
export { parseDocument, TomlDocument } from './document.js';
export { TomlParseError } from './error.js';
export type { TomlPath } from './tree.js';

export interface ParseOptions {
  /**
   * Returns every integer as a bigint, so that numbers are always floats. Defaults to `false`, which returns bigints
   * only for integers that a number cannot hold exactly.
   */
  integersAsBigInt?: boolean;
}

export interface StringifyOptions {
  /** Writes every number as a float, such as `1.0`, so that only bigints become integers. Defaults to `false`. */
  numbersAsFloat?: boolean;
}

/**
 * Parses TOML 1.1, which includes TOML 1.0. A leading byte order mark is ignored. `stringify` writes the comments of the
 * text back as long as the returned objects and arrays are changed in place, because copies of them have none of their own.
 *
 * @throws {TomlParseError} if the input is malformed.
 */
export function parse(text: string, options: ParseOptions = {}): TomlTable {
  return parseValues(text, options.integersAsBigInt);
}

/**
 * Writes a table as TOML 1.0, with the comments that `parse` found in it. Keys whose value is `undefined` are skipped, and a `Date` becomes a date-time in UTC.
 *
 * @throws {TypeError} if TOML cannot represent a value.
 * @throws {RangeError} if a bigint or a date is out of range, or the value is nested too deeply.
 */
export function stringify(table: object, options: StringifyOptions = {}): string {
  if (!isPlainObject(table)) throw new TypeError('The root must be a table.');
  return formatTable(table, undefined, { eol: '\n', numbersAsFloat: options.numbersAsFloat });
}
