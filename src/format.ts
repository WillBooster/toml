import type { Data, TableData } from './data.js';
import { TomlDateTime } from './dateTime.js';

export interface FormatStyle {
  eol: string;
  /** Whether numbers are written as floats even when they are whole, which leaves integers to bigints. */
  numbersAsFloat?: boolean;
}

/** Longer arrays are written with one element per line. */
const MAX_ARRAY_LENGTH = 80;
export const INDENT = '  ';

/** Writes the content of a table, preceded by its header unless `path` is empty or the header is redundant. */
export function formatTable(table: TableData, path: readonly string[], style: FormatStyle, isElement = false): string {
  let statements = '';
  const children: string[] = [];
  for (const [key, value] of table) {
    const childPath = [...path, key];
    if (value instanceof Map) {
      children.push(formatTable(value, childPath, style));
    } else if (isTableArray(value)) {
      for (const item of value) children.push(formatTable(item, childPath, style, true));
    } else {
      statements += `${formatKey(key)} = ${formatValue(value, '', style)}${style.eol}`;
    }
  }
  let header = '';
  if (isElement) header = `[[${formatKeys(path)}]]${style.eol}`;
  else if (path.length > 0 && (statements || children.length === 0)) header = `[${formatKeys(path)}]${style.eol}`;
  const own = header + statements;
  return (own ? [own, ...children] : children).join(style.eol);
}

export function isTableArray(value: Data): value is TableData[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => item instanceof Map);
}

/** `indent` is the indentation of the line on which the value starts. */
export function formatValue(value: Data, indent: string, style: FormatStyle): string {
  if (typeof value === 'string') return formatString(value);
  if (typeof value === 'number') return formatNumber(value, style.numbersAsFloat);
  if (value instanceof TomlDateTime) return value.text;
  if (Array.isArray(value)) {
    const items = value.map((item) => formatValue(item, indent + INDENT, style));
    const line = `[${items.join(', ')}]`;
    if (line.length <= MAX_ARRAY_LENGTH) return line;
    const lines = items.map((item) => `${indent}${INDENT}${item},${style.eol}`);
    return `[${style.eol}${lines.join('')}${indent}]`;
  }
  if (value instanceof Map) {
    if (value.size === 0) return '{}';
    return `{ ${Array.from(value, ([key, child]) => `${formatKey(key)} = ${formatValue(child, indent, style)}`).join(', ')} }`;
  }
  return String(value);
}

export function formatKeys(keys: readonly string[]): string {
  return keys.map(formatKey).join('.');
}

function formatKey(key: string): string {
  return /^[\w-]+$/.test(key) ? key : formatString(key);
}

function formatString(text: string): string {
  // Every escape sequence that `JSON.stringify` writes for well-formed strings is valid in TOML 1.0.
  return JSON.stringify(text).replaceAll('\u007F', String.raw`\u007F`);
}

function formatNumber(value: number, asFloat = false): string {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  if (Object.is(value, -0)) return '-0.0';
  const text = String(value);
  return (asFloat || !Number.isSafeInteger(value)) && /^-?\d+$/.test(text) ? `${text}.0` : text;
}
