import type { CommentLines } from './comments.js';
import { getCurrentComments, joinLines, stripBlankLine } from './comments.js';
import { assertDepth, assertWellFormed, isPlainObject, toScalar } from './data.js';
import { TomlDateTime } from './dateTime.js';
import { isBareKeyCode } from './scanner.js';

export interface FormatStyle {
  /** Comments are written only with line feeds. */
  eol: string;
  /** Whether numbers are written as floats even when they are whole, which leaves integers to bigints. */
  numbersAsFloat?: boolean;
}

/** What to write above the content of a table. */
interface Heading {
  /** The keys that lead to the table, as TOML. */
  name: string;
  /** Whether the table is an element of an `[[array of tables]]`. */
  isElement: boolean;
  above: CommentLines;
  beside: string;
}

/** Collects the comments in an inline table, which has no place for them, to write them above the array element. */
interface Hoist {
  lines: CommentLines;
}

/** Longer arrays are written with one element per line. */
const MAX_ARRAY_LENGTH = 80;
export const INDENT = '  ';

/**
 * Writes a table with the comments that `parse` found in it, and checks its values. Headers are left out if they are
 * redundant. `depth` is the number of keys and indices that lead to the table.
 *
 * @throws {TypeError | RangeError} if TOML cannot represent a value.
 */
// code-gauge-allow functionCognitiveComplexity -- Pairs and child tables are collected in one pass over the keys.
export function formatTable(table: object, heading: Heading | undefined, style: FormatStyle, depth = 0): string {
  assertDepth(depth);
  const comments = getCurrentComments(table);
  let statements = '';
  const children: string[] = [];
  for (const key of Object.keys(table)) {
    const value = (table as Record<string, unknown>)[key];
    if (value === undefined) continue;
    const { above, beside } = comments?.entries.get(key) ?? NO_COMMENTS;
    const name = formatKey(key);
    const isArray = isTableArray(value);
    if (isArray || isPlainObject(value)) {
      const childHeading = { above, beside, isElement: isArray, name: heading ? `${heading.name}.${name}` : name };
      children.push(
        isArray
          ? formatTableArray(value, childHeading, style, depth + 1)
          : formatTable(value, childHeading, style, depth + 1)
      );
    } else {
      if (above) statements += statements || heading ? above : stripBlankLine(above);
      statements += `${name} = ${formatValue(value, '', style, depth + 1)}`;
      if (beside) statements += ` ${beside}`;
      statements += style.eol;
    }
  }
  const end = comments?.end ?? '';
  statements += statements ? end : stripBlankLine(end);

  const { foot = '', head = '', opening = '' } = comments ?? {};
  if (!heading) {
    return [head, stripBlankLine(statements), ...children, foot].filter(Boolean).join(style.eol);
  }
  const own = formatOwnPart(heading, head, opening, statements, children.length > 0, style);
  return [own, ...children, foot].filter(Boolean).join(style.eol);
}

/** Writes the header and the `key = value` pairs of a table, or only what is needed of them if child tables follow. */
function formatOwnPart(
  heading: Heading,
  head: CommentLines,
  opening: string,
  statements: string,
  hasChildren: boolean,
  style: FormatStyle
): string {
  const beside = heading.beside || opening;
  const above = stripBlankLine(joinLines(joinLines(heading.above, head), heading.beside && toLine(opening)));
  const header = heading.isElement ? `[[${heading.name}]]` : `[${heading.name}]`;
  // Comments that a blank line separates from the header do not need it.
  const isDetached = above === '' || above.endsWith('\n\n');
  if (!heading.isElement && !statements && !beside && isDetached && hasChildren) return above.slice(0, -1);
  return `${above}${header}${formatBeside(beside)}${style.eol}${statements}`;
}

const NO_COMMENTS = { above: '', beside: '' };

/** Writes an array as `[[array of tables]]`. The comments next to its brackets have no other place than its elements. */
function formatTableArray(array: readonly object[], heading: Heading, style: FormatStyle, depth: number): string {
  const comments = getCurrentComments(array);
  const texts = array.map((item, index) => {
    const entry = comments?.entries.get(index) ?? NO_COMMENTS;
    const lines = index === 0 ? heading.above + toLine(heading.beside) + toLine(comments?.opening ?? '') : '';
    return formatTable(item, { ...heading, ...entry, above: joinLines(lines, entry.above) }, style, depth + 1);
  });
  return texts.join(style.eol) + (comments?.end ?? '');
}

export function isTableArray(value: unknown): value is Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  // `every` would skip holes.
  for (const item of value) if (!isPlainObject(item)) return false;
  return true;
}

/** `indent` is the indentation of the line on which the value starts. */
export function formatValue(value: unknown, indent: string, style: FormatStyle, depth = 0, hoist?: Hoist): string {
  assertDepth(depth);
  if (typeof value === 'string') return formatString(value);
  if (typeof value === 'number') return formatNumber(value, style.numbersAsFloat);
  const scalar = toScalar(value);
  if (scalar instanceof TomlDateTime) return scalar.text;
  if (scalar !== undefined) return String(scalar);
  return Array.isArray(value)
    ? formatArray(value, indent, style, depth)
    : formatInlineTable(value as object, indent, style, depth, hoist);
}

function formatArray(array: readonly unknown[], indent: string, style: FormatStyle, depth: number): string {
  assertDepth(depth + 1);
  const comments = getCurrentComments(array);
  const itemIndent = indent + INDENT;
  let hasComments = Boolean(comments?.opening || comments?.end);
  const texts: string[] = [];
  const leads: CommentLines[] = [];
  const hoist = { lines: '' };
  for (let index = 0; index < array.length; index++) {
    hoist.lines = comments?.entries.get(index)?.above ?? '';
    texts.push(formatValue(array[index], itemIndent, style, depth + 1, hoist));
    leads.push(hoist.lines);
    if (hoist.lines || comments?.entries.get(index)) hasComments = true;
  }
  if (!hasComments) {
    const line = `[${texts.join(', ')}]`;
    if (line.length <= MAX_ARRAY_LENGTH && !line.includes('\n')) return line;
    const separator = `,${style.eol}`;
    return `[${style.eol}${itemIndent}${texts.join(separator + itemIndent)}${separator}${indent}]`;
  }
  let lines = '';
  for (const [index, text] of texts.entries()) {
    const beside = formatBeside(comments?.entries.get(index)?.beside ?? '');
    lines += `${indentLines(leads[index] as string, itemIndent)}${itemIndent}${text},${beside}${style.eol}`;
  }
  const opening = `[${formatBeside(comments?.opening ?? '')}${style.eol}`;
  return `${opening}${lines}${indentLines(comments?.end ?? '', itemIndent)}${indent}]`;
}

function formatInlineTable(table: object, indent: string, style: FormatStyle, depth: number, hoist?: Hoist): string {
  const comments = getCurrentComments(table);
  const addLines = (lines: CommentLines): void => {
    if (hoist && lines) hoist.lines = joinLines(hoist.lines, lines);
  };
  addLines((comments?.head ?? '') + toLine(comments?.opening ?? ''));
  const pairs: string[] = [];
  for (const key of Object.keys(table)) {
    const value = (table as Record<string, unknown>)[key];
    if (value === undefined) continue;
    const { above, beside } = comments?.entries.get(key) ?? NO_COMMENTS;
    addLines(above);
    pairs.push(`${formatKey(key)} = ${formatValue(value, indent, style, depth + 1, hoist)}`);
    addLines(toLine(beside));
  }
  addLines((comments?.end ?? '') + (comments?.foot ?? ''));
  return pairs.length > 0 ? `{ ${pairs.join(', ')} }` : '{}';
}

function formatBeside(comment: string): string {
  return comment && ` ${comment}`;
}

function toLine(comment: string): CommentLines {
  return comment && `${comment}\n`;
}

function indentLines(lines: CommentLines, indent: string): string {
  // The flag `m` would also match behind U+2028 and U+2029, which do not end a TOML comment.
  return lines && lines.replaceAll(/(^|\n)#/g, `$1${indent}#`);
}

export function formatKeys(keys: readonly string[]): string {
  return keys.map(formatKey).join('.');
}

function formatKey(key: string): string {
  for (let i = 0; i < key.length; i++) {
    // oxlint-disable-next-line unicorn/prefer-code-point -- Bare keys are ASCII, for which `charCodeAt` is faster.
    if (!isBareKeyCode(key.charCodeAt(i))) return formatString(key);
  }
  return key === '' ? '""' : key;
}

function formatString(text: string): string {
  // Every escape sequence that `JSON.stringify` writes for well-formed strings is valid in TOML 1.0.
  const literal = JSON.stringify(assertWellFormed(text));
  return literal.includes('\u007F') ? literal.replaceAll('\u007F', String.raw`\u007F`) : literal;
}

function formatNumber(value: number, asFloat = false): string {
  if (Number.isSafeInteger(value) && !asFloat && !Object.is(value, -0)) return String(value);
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  if (Object.is(value, -0)) return '-0.0';
  const text = String(value);
  // Numbers with an exponent are floats already.
  const isInteger = Number.isInteger(value) && (asFloat || !Number.isSafeInteger(value)) && !text.includes('e');
  return isInteger ? `${text}.0` : text;
}
