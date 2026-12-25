/* oxlint-disable unicorn/prefer-code-point -- All comparisons are with ASCII characters, for which `charCodeAt` is faster. */
import { TomlDateTime } from './dateTime.js';
import { TomlParseError } from './error.js';
import type { ScalarNode } from './tree.js';

const MIN_INTEGER = -(2n ** 63n);
const MAX_INTEGER = 2n ** 63n - 1n;

const [TAB, LINE_FEED, CARRIAGE_RETURN, SPACE, DELETE] = [0x09, 0x0a, 0x0d, 0x20, 0x7f];
const [DOUBLE_QUOTE, SINGLE_QUOTE, BACKSLASH] = [0x22, 0x27, 0x5c];
const [ZERO, NINE] = [0x30, 0x39];

/** Whether the ASCII character with the code can be in a bare key, and in a number, boolean, or date-time. */
const IS_BARE_KEY = Array.from({ length: 128 }, (_, code) => /[\w-]/.test(String.fromCodePoint(code)));
const IS_BARE_VALUE = Array.from({ length: 128 }, (_, code) => /[\w+\-.:]/.test(String.fromCodePoint(code)));
/** An integer with this many digits is always safe. */
const SAFE_DIGIT_COUNT = 15;

/**
 * After this many characters, an expression skips the rest of a text. V8 runs that faster than a loop over long texts,
 * but starting it takes longer than a loop over short ones.
 */
const LOOP_LENGTH = 32;
const COMMENT_TEXT = /[^\u0000-\u0008\n-\u001F\u007F]*/y;
const BASIC_TEXT = /[^"\\\u0000-\u0008\n-\u001F\u007F]*/y;
const LITERAL_TEXT = /[^'\u0000-\u0008\n-\u001F\u007F]*/y;
const MULTILINE_BASIC_TEXT = /[^"\\\u0000-\u0008\u000B-\u001F\u007F]*/y;
const MULTILINE_LITERAL_TEXT = /[^'\u0000-\u0008\u000B-\u001F\u007F]*/y;

const TIME_AFTER_SPACE = / \d{2}:[\w+\-.:]*/y;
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

/** Strings are cut from copies of this many characters of the text. */
const CHUNK_LENGTH = 1024;

/** Reads the parts of TOML that contain no other values: keys, strings, numbers, booleans, and date-times. */
export class Scanner {
  protected readonly text: string;
  protected position: number;
  readonly #integersAsBigInt: boolean;

  #chunk = '';
  #chunkStart = 0;
  #chunkEnd = 0;

  constructor(text: string, integersAsBigInt = false) {
    this.text = text;
    this.position = getContentStart(text);
    this.#integersAsBigInt = integersAsBigInt;
  }

  protected skipWhitespace(): void {
    let position = this.position;
    let code = this.text.charCodeAt(position);
    while (code === SPACE || code === TAB) code = this.text.charCodeAt(++position);
    this.position = position;
  }

  protected skipNewline(): boolean {
    const length = this.#getNewlineLength(this.position);
    this.position += length;
    return length > 0;
  }

  #getNewlineLength(position: number): number {
    const code = this.text.charCodeAt(position);
    if (code === LINE_FEED) return 1;
    return code === CARRIAGE_RETURN && this.text.charCodeAt(position + 1) === LINE_FEED ? 2 : 0;
  }

  protected parseKey(): string {
    const start = this.position;
    const code = this.peek();
    if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) return this.#parseLineString(code);
    let position = start;
    while (isBareKeyCode(this.text.charCodeAt(position))) position++;
    if (position === start) throw this.createUnexpectedError('a key');
    this.position = position;
    return this.slice(start, position);
  }

  protected parseScalar(): ScalarNode['value'] {
    const start = this.position;
    const code = this.peek();
    if (code !== DOUBLE_QUOTE && code !== SINGLE_QUOTE) return this.#parseBareValue(code);
    const isMultiline = this.text.charCodeAt(start + 1) === code && this.text.charCodeAt(start + 2) === code;
    return isMultiline ? this.#parseMultilineString(code) : this.#parseLineString(code);
  }

  /** Skips a comment up to the end of its line. */
  protected skipComment(): void {
    let position = this.position + 1;
    const loopEnd = position + LOOP_LENGTH;
    while (position < loopEnd && isTextCode(this.text.charCodeAt(position))) position++;
    this.position = position < loopEnd ? position : this.#skipMatch(COMMENT_TEXT, position);
  }

  /** Returns the end of the characters that mean nothing special in a string. Those from `loopEnd` on match `pattern`. */
  #skipText(start: number, quote: number, loopEnd: number, pattern: RegExp): number {
    let position = start;
    while (position < loopEnd) {
      const code = this.text.charCodeAt(position);
      if (code === quote || !isTextCode(code) || (code === BACKSLASH && quote === DOUBLE_QUOTE)) return position;
      position++;
    }
    return this.#skipMatch(pattern, position);
  }

  /** `pattern` must be sticky and match an empty text. */
  #skipMatch(pattern: RegExp, position: number): number {
    pattern.lastIndex = position;
    pattern.test(this.text);
    return pattern.lastIndex;
  }

  #parseLineString(quote: number): string {
    const start = this.position;
    const loopEnd = start + LOOP_LENGTH;
    const pattern = quote === DOUBLE_QUOTE ? BASIC_TEXT : LITERAL_TEXT;
    let position = start + 1;
    let pieceStart = position;
    let value = '';
    while (true) {
      position = this.#skipText(position, quote, loopEnd, pattern);
      const code = this.text.charCodeAt(position);
      if (code === quote) break;
      this.position = position;
      if (code !== BACKSLASH) throw this.#createStringError(start);
      value += this.slice(pieceStart, position);
      value += this.#parseEscape();
      position = pieceStart = this.position;
    }
    this.position = position + 1;
    return value + this.slice(pieceStart, position);
  }

  // code-gauge-allow functionCognitiveComplexity -- One branch per kind of character in the string.
  #parseMultilineString(quote: number): string {
    const start = this.position;
    const delimiter = this.text.slice(start, start + 3);
    const loopEnd = start + LOOP_LENGTH;
    const pattern = quote === DOUBLE_QUOTE ? MULTILINE_BASIC_TEXT : MULTILINE_LITERAL_TEXT;
    let position = start + 3 + this.#getNewlineLength(start + 3);
    let pieceStart = position;
    let value = '';
    while (true) {
      position = this.#skipText(position, quote, loopEnd, pattern);
      const code = this.text.charCodeAt(position);
      if (code === quote) {
        if (this.text.startsWith(delimiter, position)) break;
        position++;
        continue;
      }
      this.position = position;
      if (code === BACKSLASH) {
        value += this.slice(pieceStart, position);
        value += this.#skipLineContinuation() ? '' : this.#parseEscape();
        position = pieceStart = this.position;
      } else {
        const length = this.#getNewlineLength(position);
        if (length === 0) throw this.#createStringError(start);
        position += length;
      }
    }
    // Up to two quotes directly before the delimiter belong to the string.
    for (let i = 0; i < 2 && this.text.charCodeAt(position + 3) === quote; i++) position++;
    this.position = position + 3;
    return value + this.slice(pieceStart, position);
  }

  /** Skips a backslash at the end of a line, with the whitespace and line breaks behind it. */
  #skipLineContinuation(): boolean {
    const start = this.position++;
    this.skipWhitespace();
    if (!this.skipNewline()) {
      this.position = start;
      return false;
    }
    do this.skipWhitespace();
    while (this.skipNewline());
    return true;
  }

  #parseEscape(): string {
    const start = this.position++;
    const simple = SIMPLE_ESCAPES.get(this.text.charAt(this.position));
    if (simple !== undefined) {
      this.position++;
      return simple;
    }
    const escape = this.#match(UNICODE_ESCAPE);
    const codePoint = escape === undefined ? Number.NaN : Number.parseInt(escape.slice(1), 16);
    if (!(codePoint <= 0x10_ff_ff) || (codePoint >= 0xd8_00 && codePoint <= 0xdf_ff)) {
      throw this.createError('Invalid escape sequence', start);
    }
    return String.fromCodePoint(codePoint);
  }

  // code-gauge-allow functionCognitiveComplexity -- One branch per kind of value.
  // code-gauge-allow functionNcss -- One branch per kind of value.
  #parseBareValue(firstCode: number): ScalarNode['value'] {
    const start = this.position;
    let position = start;
    let code = firstCode;
    let integer = 0;
    while (code >= ZERO && code <= NINE) {
      integer = integer * 10 + code - ZERO;
      code = this.text.charCodeAt(++position);
    }
    const digitCount = position - start;
    if (
      digitCount > 0 &&
      digitCount <= SAFE_DIGIT_COUNT &&
      (digitCount === 1 || firstCode !== ZERO) &&
      !IS_BARE_VALUE[code]
    ) {
      this.position = position;
      return this.#integersAsBigInt ? BigInt(integer) : integer;
    }

    while (IS_BARE_VALUE[code]) code = this.text.charCodeAt(++position);
    if (position === start) throw this.createUnexpectedError('a value');
    this.position = position;
    let text = this.slice(start, position);
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (DATE.test(text)) text += this.#match(TIME_AFTER_SPACE) ?? '';
    if (DATE_TIME_START.test(text)) {
      try {
        return new TomlDateTime(text);
      } catch (error) {
        throw this.createError((error as RangeError).message, start);
      }
    }
    const digits = text.includes('_') ? removeUnderscores(text) : text;
    if (DECIMAL_INTEGER.test(digits) || PREFIXED_INTEGER.test(digits)) {
      const value = this.#toInteger(digits, start);
      return this.#integersAsBigInt ? BigInt(value) : value;
    }
    if (FLOAT.test(digits)) return Number(digits);
    const [, sign, name] = SPECIAL_FLOAT.exec(text) ?? [];
    if (name) return name === 'nan' ? Number.NaN : Number(`${sign}Infinity`);
    throw this.createError('Invalid value', start);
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
    throw this.createError('Integer beyond the signed 64-bit range', start);
  }

  /** Returns the code of the current character, or NaN at the end. */
  protected peek(): number {
    return this.text.charCodeAt(this.position);
  }

  #match(pattern: RegExp): string | undefined {
    const start = this.position;
    pattern.lastIndex = start;
    if (!pattern.test(this.text)) return undefined;
    this.position = pattern.lastIndex;
    return this.slice(start, this.position);
  }

  /**
   * Cuts a string from a copy of a short part of the text. JavaScript engines keep the whole string alive that a slice
   * is from, so a single value would hold the text in memory.
   */
  protected slice(start: number, end: number): string {
    if (end > this.#chunkEnd || start <= this.#chunkStart) {
      this.#chunkEnd = Math.max(end, start + CHUNK_LENGTH);
      this.#chunk = ` ${this.text.slice(start, this.#chunkEnd)}`;
      // Engines copy the characters only once a string that was put together is read, and skip a read without a use.
      this.#chunkStart = start - (this.#chunk.charCodeAt(0) === SPACE ? 1 : 0);
    }
    return this.#chunk.slice(start - this.#chunkStart, end - this.#chunkStart);
  }

  #createStringError(start: number): TomlParseError {
    return this.position >= this.text.length || this.#getNewlineLength(this.position) > 0
      ? this.createError('Unterminated string', start)
      : this.createError('Invalid control character in a string', this.position);
  }

  protected createUnexpectedError(expected: string): TomlParseError {
    const codePoint = this.text.codePointAt(this.position);
    const found = codePoint === undefined ? 'the end of the input' : JSON.stringify(String.fromCodePoint(codePoint));
    return this.createError(`Expected ${expected} but found ${found}`, this.position);
  }

  protected createError(message: string, offset: number): TomlParseError {
    let line = 1;
    let lineStart = getContentStart(this.text);
    for (let i = this.text.indexOf('\n'); i !== -1 && i < offset; i = this.text.indexOf('\n', i + 1)) {
      line++;
      lineStart = i + 1;
    }
    return new TomlParseError(message, offset, line, offset - lineStart + 1);
  }
}

/** Returns an empty string if an underscore is not between two digits. */
function removeUnderscores(text: string): string {
  const misplacedUnderscore = text.startsWith('0x') ? MISPLACED_HEX_UNDERSCORE : MISPLACED_UNDERSCORE;
  return misplacedUnderscore.test(text) ? '' : text.replaceAll('_', '');
}

/** Whether a string can contain the character unescaped, apart from quotes, backslashes, and line breaks. */
function isTextCode(code: number): boolean {
  return code >= SPACE ? code !== DELETE : code === TAB;
}

export function isBareKeyCode(code: number): boolean {
  return IS_BARE_KEY[code] === true;
}

/** Skips a byte order mark. */
export function getContentStart(text: string): number {
  return text.startsWith('\uFEFF') ? 1 : 0;
}
