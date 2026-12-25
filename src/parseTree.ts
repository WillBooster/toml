import { TomlDateTime } from './dateTime.js';
import type {
  ArrayNode,
  BlockTableNode,
  Body,
  InlineTableNode,
  Key,
  ListItem,
  Node,
  ScalarNode,
  Section,
  Statement,
  TableNode,
  Tree,
  ValueNode,
} from './tree.js';

/**
 * The deepest nesting of tables and arrays that is read and written, which keeps recursion within the call stack.
 * Editing nested values takes several times the stack of parsing, and callers can have a small stack left.
 */
export const MAX_DEPTH = 200;
const MIN_INTEGER = -(2n ** 63n);
const MAX_INTEGER = 2n ** 63n - 1n;

const WHITESPACE = /[\t ]*/y;
const NEWLINE = /\r?\n/y;
// oxlint-disable-next-line no-control-regex -- TOML forbids these characters.
const COMMENT = /#[^\u0000-\u0008\n-\u001F\u007F]*/y;
const BARE_KEY = /[\w-]+/y;
const BARE_VALUE = /[\w+\-.:]+/y;
const TIME_AFTER_SPACE = / \d{2}:[\w+\-.:]*/y;
// oxlint-disable-next-line no-control-regex -- TOML forbids these characters.
const BASIC_TEXT = /[^"\\\u0000-\u0008\n-\u001F\u007F]*/y;
// oxlint-disable-next-line no-control-regex -- TOML forbids these characters.
const LITERAL_TEXT = /[^'\u0000-\u0008\n-\u001F\u007F]*/y;
const LINE_CONTINUATION = /\\[\t ]*\r?\n/y;
const UNICODE_ESCAPE = /x[\dA-Fa-f]{2}|u[\dA-Fa-f]{4}|U[\dA-Fa-f]{8}/y;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_START = /^(?:\d{4}-|\d{2}:)/;
// Repeated groups would exhaust the stack of V8 on long numbers, so underscores are checked and removed first.
const MISPLACED_UNDERSCORE = /(?<!\d)_|_(?!\d)/;
const MISPLACED_HEX_UNDERSCORE = /(?<![\dA-Fa-f])_|_(?![\dA-Fa-f])/;
const DECIMAL_INTEGER = /^[+-]?(?:0|[1-9]\d*)$/;
const PREFIXED_INTEGER = /^0(?:x[\dA-Fa-f]+|o[0-7]+|b[01]+)$/;
const FLOAT = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?$/;
const SPECIAL_FLOAT = /^([+-]?)(inf|nan)$/;

const SIMPLE_ESCAPES = new Map([
  ['b', '\b'],
  ['t', '\t'],
  ['n', '\n'],
  ['f', '\f'],
  ['r', '\r'],
  ['e', '\u001B'],
  ['"', '"'],
  ['\\', '\\'],
]);

/** Thrown when the input is not valid TOML, or nests tables and arrays more than 200 levels deep. */
export class TomlParseError extends Error {
  override readonly name = 'TomlParseError';
  /** 0-based position in the input, in UTF-16 code units. */
  readonly offset: number;
  /** 1-based line in the input. */
  readonly line: number;
  /** 1-based position in the line, in UTF-16 code units. A byte order mark does not count. */
  readonly column: number;

  constructor(message: string, offset: number, line: number, column: number) {
    super(`${message} (line ${line}, column ${column})`);
    this.offset = offset;
    this.line = line;
    this.column = column;
  }
}

export function parseTree(text: string): Tree {
  return new Parser(text).parse();
}

class Parser {
  readonly #text: string;
  readonly #comments: number[] = [];
  #position: number;

  constructor(text: string) {
    this.#text = text;
    this.#position = getContentStart(text);
  }

  parse(): Tree {
    const loneSurrogate = this.#text.search(/\p{Surrogate}/u);
    if (loneSurrogate !== -1) throw this.#createError('Invalid lone surrogate', loneSurrogate);

    let leadStart = this.#position;
    let section: Section = { leadStart, lineEnd: leadStart, path: [], start: leadStart, statements: [] };
    const sections: Tree['sections'] = [section];
    const root: BlockTableNode = { body: section, entries: new Map(), kind: 'table', origin: 'root' };
    let table = root;
    while (this.#position < this.#text.length) {
      this.#skip(WHITESPACE);
      if (this.#skip(NEWLINE)) {
        leadStart = this.#position;
        continue;
      }
      if (this.#position === this.#text.length || this.#peek() === '#') {
        this.#endLine();
        continue;
      }
      if (this.#peek() === '[') {
        ({ section, table } = this.#parseHeader(root, leadStart));
        sections.push(section);
        section.lineEnd = this.#endLine();
      } else {
        const statement = this.#parseStatement(table, section, section.path.length);
        statement.leadStart = leadStart;
        statement.lineEnd = this.#endLine();
      }
      leadStart = this.#position;
    }
    return { comments: this.#comments, root, sections };
  }

  #skipComment(): void {
    const start = this.#position;
    if (this.#skip(COMMENT)) this.#comments.push(start);
  }

  /** Returns the end of the line before its line break. */
  #endLine(): number {
    this.#skip(WHITESPACE);
    this.#skipComment();
    const lineEnd = this.#position;
    if (lineEnd < this.#text.length && !this.#skip(NEWLINE)) throw this.#createUnexpectedError('a line break');
    return lineEnd;
  }

  // code-gauge-allow functionCognitiveComplexity -- One branch per rule of the specification on defining a table again.
  // code-gauge-allow functionNcss -- One branch per rule of the specification on defining a table again.
  #parseHeader(root: BlockTableNode, leadStart: number): { section: Section; table: BlockTableNode } {
    const start = this.#position;
    const isArray = this.#text.startsWith('[[', start);
    this.#position += isArray ? 2 : 1;
    const keys = this.#parseKeys(0);
    const closing = isArray ? ']]' : ']';
    if (!this.#text.startsWith(closing, this.#position)) throw this.#createUnexpectedError(closing);
    this.#position += closing.length;

    const section: Section = { leadStart, lineEnd: this.#position, path: [], start, statements: [] };
    const parent = this.#enterParents(root, keys, section.path);
    const lastKey = keys.at(-1) as Key;
    section.path.push(lastKey.name);
    const table: BlockTableNode = { body: section, entries: new Map(), kind: 'table', origin: 'header' };
    const existing = parent.entries.get(lastKey.name);
    if (isArray) {
      if (existing && existing.kind !== 'tableArray') throw this.#createDuplicateError(lastKey);
      if (existing) existing.items.push({ node: table });
      else parent.entries.set(lastKey.name, { items: [{ node: table }], kind: 'tableArray' });
      section.path.push(existing ? existing.items.length - 1 : 0);
    } else if (existing) {
      if (existing.kind !== 'table' || existing.origin !== 'implicit') throw this.#createDuplicateError(lastKey);
      existing.origin = 'header';
      existing.body = section;
      return { section, table: existing };
    } else {
      parent.entries.set(lastKey.name, table);
    }
    this.#assertDepth(section.path.length, start);
    return { section, table };
  }

  /** Finds or creates the tables that all keys but the last lead to, and adds the way there to the path. */
  #enterParents(root: BlockTableNode, keys: readonly Key[], path: Section['path']): BlockTableNode {
    let parent = root;
    for (const key of keys.slice(0, -1)) {
      path.push(key.name);
      let child = parent.entries.get(key.name);
      if (!child) {
        child = { entries: new Map(), kind: 'table', origin: 'implicit' };
        parent.entries.set(key.name, child);
      }
      if (child.kind === 'tableArray') {
        path.push(child.items.length - 1);
        child = (child.items.at(-1) as { node: BlockTableNode }).node;
      }
      if (child.kind !== 'table' || child.origin === 'inline') throw this.#createDuplicateError(key);
      parent = child;
    }
    return parent;
  }

  /** Reads `key = value` into the table and the body that holds the table's pairs. */
  #parseStatement(table: TableNode, body: Body, depth: number): Statement {
    const start = this.#position;
    const keys = this.#parseKeys(depth);
    if (this.#peek() !== '=') throw this.#createUnexpectedError('=');
    this.#position++;
    this.#skip(WHITESPACE);
    const node = this.#parseValue(depth + keys.length);

    let parent = table;
    for (const key of keys.slice(0, -1)) {
      let child = parent.entries.get(key.name);
      if (!child) {
        child = { body, entries: new Map(), kind: 'table', origin: 'dotted' };
        parent.entries.set(key.name, child);
      }
      if (child.kind !== 'table' || child.origin !== 'dotted' || child.body !== body) {
        throw this.#createDuplicateError(key);
      }
      parent = child;
    }
    const lastKey = keys.at(-1) as Key;
    if (parent.entries.has(lastKey.name)) throw this.#createDuplicateError(lastKey);
    parent.entries.set(lastKey.name, node);

    const end = this.#position;
    const statement: Statement = { end, keys, leadStart: start, lineEnd: end, node, start };
    body.statements.push(statement);
    return statement;
  }

  #parseKeys(depth: number): Key[] {
    const keys: Key[] = [];
    do {
      if (keys.length > 0) this.#position++;
      this.#skip(WHITESPACE);
      const start = this.#position;
      const quote = this.#peek();
      const name = quote === '"' || quote === "'" ? this.#parseLineString(quote) : this.#match(BARE_KEY);
      if (name === undefined) throw this.#createUnexpectedError('a key');
      keys.push({ name, start });
      this.#assertDepth(depth + keys.length, start);
      this.#skip(WHITESPACE);
    } while (this.#peek() === '.');
    return keys;
  }

  #parseValue(depth: number): ValueNode {
    const start = this.#position;
    const first = this.#peek();
    if (first === '[') return this.#parseArray(depth);
    if (first === '{') return this.#parseInlineTable(depth);
    if (first === '"' || first === "'") {
      const value = this.#text.startsWith(first.repeat(3), start)
        ? this.#parseMultilineString(first)
        : this.#parseLineString(first);
      return { end: this.#position, isInteger: false, kind: 'scalar', start, value };
    }
    return this.#parseBareValue();
  }

  #parseArray(depth: number): ArrayNode {
    const start = this.#position++;
    this.#assertDepth(depth + 1, start);
    const items: ArrayNode['items'] = [];
    this.#parseItems(']', start, () => {
      const node = this.#parseValue(depth + 1);
      const item: ListItem = { end: node.end, node, start: node.start };
      items.push(item);
      return item;
    });
    return { end: this.#position, items, kind: 'array', start };
  }

  #parseInlineTable(depth: number): InlineTableNode {
    const start = this.#position++;
    const entries: InlineTableNode['entries'] = new Map();
    const table: InlineTableNode = { end: start, entries, kind: 'table', origin: 'inline', start, statements: [] };
    this.#parseItems('}', start, () => this.#parseStatement(table, table, depth));
    table.end = this.#position;
    return table;
  }

  #parseItems(closing: string, start: number, parseItem: () => { comma?: number }): void {
    while (true) {
      this.#skipTrivia();
      if (this.#peek() === closing) break;
      if (this.#position >= this.#text.length) throw this.#createError(`Missing the closing ${closing}`, start);
      const item = parseItem();
      this.#skipTrivia();
      if (this.#peek() === ',') item.comma = this.#position++;
      else if (this.#peek() !== closing) {
        if (this.#position >= this.#text.length) throw this.#createError(`Missing the closing ${closing}`, start);
        throw this.#createUnexpectedError(`, or ${closing}`);
      }
    }
    this.#position++;
  }

  #skipTrivia(): void {
    do {
      this.#skip(WHITESPACE);
      this.#skipComment();
    } while (this.#skip(NEWLINE));
  }

  #parseLineString(quote: '"' | "'"): string {
    const start = this.#position++;
    let value = '';
    while (true) {
      value += this.#match(quote === '"' ? BASIC_TEXT : LITERAL_TEXT);
      if (this.#peek() === quote) break;
      if (this.#peek() !== '\\') throw this.#createStringError(start);
      value += this.#parseEscape();
    }
    this.#position++;
    return value;
  }

  // code-gauge-allow functionCognitiveComplexity -- One branch per kind of character in the string.
  #parseMultilineString(quote: '"' | "'"): string {
    const start = this.#position;
    const delimiter = quote.repeat(3);
    this.#position += 3;
    this.#skip(NEWLINE);
    let value = '';
    while (true) {
      value += this.#match(quote === '"' ? BASIC_TEXT : LITERAL_TEXT);
      if (this.#peek() === quote) {
        if (this.#text.startsWith(delimiter, this.#position)) break;
        value += quote;
        this.#position++;
      } else if (this.#peek() === '\\') {
        if (this.#skip(LINE_CONTINUATION)) this.#skipBlank();
        else value += this.#parseEscape();
      } else {
        const newline = this.#match(NEWLINE);
        if (!newline) throw this.#createStringError(start);
        value += newline;
      }
    }
    this.#position += 3;
    // Up to two quotes directly before the delimiter belong to the string.
    for (let i = 0; i < 2 && this.#peek() === quote; i++) {
      value += quote;
      this.#position++;
    }
    return value;
  }

  #skipBlank(): void {
    do {
      this.#skip(WHITESPACE);
    } while (this.#skip(NEWLINE));
  }

  #parseEscape(): string {
    const start = this.#position++;
    const simple = SIMPLE_ESCAPES.get(this.#peek());
    if (simple !== undefined) {
      this.#position++;
      return simple;
    }
    const escape = this.#match(UNICODE_ESCAPE);
    const codePoint = escape === undefined ? Number.NaN : Number.parseInt(escape.slice(1), 16);
    if (!(codePoint <= 0x10_ff_ff) || (codePoint >= 0xd8_00 && codePoint <= 0xdf_ff)) {
      throw this.#createError('Invalid escape sequence', start);
    }
    return String.fromCodePoint(codePoint);
  }

  #parseBareValue(): ScalarNode {
    const start = this.#position;
    let text = this.#match(BARE_VALUE);
    if (text === undefined) throw this.#createUnexpectedError('a value');
    if (DATE.test(text)) text += this.#match(TIME_AFTER_SPACE) ?? '';
    const node = { end: this.#position, kind: 'scalar', start } as const;

    if (text === 'true' || text === 'false') return { ...node, isInteger: false, value: text === 'true' };
    const misplacedUnderscore = text.startsWith('0x') ? MISPLACED_HEX_UNDERSCORE : MISPLACED_UNDERSCORE;
    const digits = misplacedUnderscore.test(text) ? '' : text.replaceAll('_', '');
    if (DECIMAL_INTEGER.test(digits) || PREFIXED_INTEGER.test(digits)) {
      return { ...node, isInteger: true, value: this.#toInteger(digits, start) };
    }
    if (FLOAT.test(digits)) return { ...node, isInteger: false, value: Number(digits) };
    const [, sign, name] = SPECIAL_FLOAT.exec(text) ?? [];
    if (name) {
      const value = name === 'nan' ? Number.NaN : Number(`${sign}Infinity`);
      return { ...node, isInteger: false, value };
    }
    if (DATE_TIME_START.test(text)) {
      try {
        return { ...node, isInteger: false, value: new TomlDateTime(text) };
      } catch (error) {
        throw this.#createError((error as RangeError).message, start);
      }
    }
    throw this.#createError('Invalid value', start);
  }

  #toInteger(text: string, start: number): number | bigint {
    // Conversion to a number is linear and never brings an integer beyond the 64-bit range near it, while BigInt takes
    // superlinear time for long input.
    const approximation = Number(text);
    if (Number.isSafeInteger(approximation)) return approximation + 0;
    if (Math.abs(approximation) <= 2 ** 63) {
      const value = text.startsWith('-') ? -BigInt(text.slice(1)) : BigInt(text);
      if (value >= MIN_INTEGER && value <= MAX_INTEGER) return value;
    }
    throw this.#createError('Integer beyond the signed 64-bit range', start);
  }

  #peek(): string {
    return this.#text.charAt(this.#position);
  }

  #match(pattern: RegExp): string | undefined {
    const start = this.#position;
    return this.#skip(pattern) ? this.#text.slice(start, this.#position) : undefined;
  }

  #skip(pattern: RegExp): boolean {
    pattern.lastIndex = this.#position;
    if (!pattern.test(this.#text)) return false;
    this.#position = pattern.lastIndex;
    return true;
  }

  #assertDepth(depth: number, offset: number): void {
    if (depth > MAX_DEPTH) throw this.#createError(`Nested more than ${MAX_DEPTH} levels deep`, offset);
  }

  #createDuplicateError(key: Key): TomlParseError {
    return this.#createError(`The key ${JSON.stringify(key.name)} is already defined`, key.start);
  }

  #createStringError(start: number): TomlParseError {
    const next = this.#peek();
    return next === '' || next === '\n' || this.#text.startsWith('\r\n', this.#position)
      ? this.#createError('Unterminated string', start)
      : this.#createError('Invalid control character in a string', this.#position);
  }

  #createUnexpectedError(expected: string): TomlParseError {
    const codePoint = this.#text.codePointAt(this.#position);
    const found = codePoint === undefined ? 'the end of the input' : JSON.stringify(String.fromCodePoint(codePoint));
    return this.#createError(`Expected ${expected} but found ${found}`, this.#position);
  }

  #createError(message: string, offset: number): TomlParseError {
    let line = 1;
    let lineStart = getContentStart(this.#text);
    for (let i = this.#text.indexOf('\n'); i !== -1 && i < offset; i = this.#text.indexOf('\n', i + 1)) {
      line++;
      lineStart = i + 1;
    }
    return new TomlParseError(message, offset, line, offset - lineStart + 1);
  }
}

/** Skips a byte order mark. */
export function getContentStart(text: string): number {
  return text.startsWith('\uFEFF') ? 1 : 0;
}

export function getChild(node: Node, key: string | number): Node | undefined {
  if (node.kind === 'scalar') return undefined;
  if (node.kind === 'table') return typeof key === 'string' ? node.entries.get(key) : undefined;
  return typeof key === 'number' ? node.items[key]?.node : undefined;
}
