import { describe, expect, test } from 'vitest';

import type { TomlTable, TomlValue } from '../../src/index.js';
import { parse, parseDocument, TomlDateTime, TomlParseError } from '../../src/index.js';

test('integers are numbers unless a number cannot hold them', () => {
  const toml = 'safe = 9007199254740991\nunsafe = -9007199254740992\nfloat = 1.0\nzero = -0';
  expect(parse(toml)).toEqual({ float: 1, safe: 9_007_199_254_740_991, unsafe: -9_007_199_254_740_992n, zero: 0 });
  expect(parse(toml, { integersAsBigInt: true })).toEqual({
    float: 1,
    safe: 9_007_199_254_740_991n,
    unsafe: -9_007_199_254_740_992n,
    zero: 0n,
  });
});

test.each([
  ['1979-05-27t07:32z', 'offset-date-time', '1979-05-27T07:32:00Z'],
  ['1979-05-27 07:32:00.123456789-07:00', 'offset-date-time', '1979-05-27T07:32:00.123456789-07:00'],
  ['1979-05-27 07:32:01', 'local-date-time', '1979-05-27T07:32:01'],
  ['1990-12-31T15:59:60.5-08:00', 'offset-date-time', '1990-12-31T15:59:60.5-08:00'],
  ['1991-01-01T00:59:60+01:00', 'offset-date-time', '1991-01-01T00:59:60+01:00'],
  ['1979-05-27', 'local-date', '1979-05-27'],
  ['07:32', 'local-time', '07:32:00'],
])('reads the date-time %s', (text, kind, normalized) => {
  const value = parse(`a = ${text}`).a as TomlDateTime;
  expect(value).toBeInstanceOf(TomlDateTime);
  expect(value).toMatchObject({ kind, text: normalized });
  expect(Object.isFrozen(value)).toBe(true);
  expect(`${String(value)} ${JSON.stringify(value)}`).toBe(`${normalized} "${normalized}"`);
});

test.each([
  '',
  'T',
  '1979-02-29',
  '24:00',
  '07:32Z',
  '1979-05-27T',
  '1979-05-2707:32',
  '1979-05-27T07:32+24:00',
  '1990-12-31T23:59:60',
  '1990-12-31T23:59:60+01:00',
  '1990-12-30T23:59:60Z',
])('rejects the date-time %j', (text) => {
  expect(() => new TomlDateTime(text)).toThrow(RangeError);
});

test('keys named after members of Object.prototype are ordinary properties', () => {
  const table = parse('__proto__.a = 1\nconstructor = 2\n[x.__proto__]\nb = 3');
  expect(Object.keys(table)).toEqual(['__proto__', 'constructor', 'x']);
  expect(Object.getPrototypeOf(table)).toBe(Object.prototype);
  expect(Object.getOwnPropertyDescriptor(table, '__proto__')?.value).toEqual({ a: 1 });
  expect(({} as Record<string, unknown>).a).toBeUndefined();
});

describe('malformed input', () => {
  test.each<[string, string, number, number, number]>([
    ['a duplicate key, at the key', '\uFEFFa.b = 1\r\na.b = 2', 12, 2, 3],
    ['a duplicate table, at its last key', '[a]\n[ a ]', 6, 2, 3],
    ['a missing value', 'a =', 3, 1, 4],
    ['text after a value', 'a = 1 2', 6, 1, 7],
    ['an invalid value', 'a = 01', 4, 1, 5],
    ['an unterminated string, at its opening quote', 'a = "b\n', 4, 1, 5],
    ['an unterminated array, at its opening bracket', 'a = [\n1,\n', 4, 1, 5],
    ['an invalid escape sequence', String.raw`a = "b\q"`, 6, 1, 7],
    ['a lone CR', 'a = 1\rb = 2', 5, 1, 6],
    ['an integer beyond 64 bits', 'a = 9223372036854775808', 4, 1, 5],
    ['a lone surrogate', 'a = 1\n# \uD800', 8, 2, 3],
  ])('reports the position of %s', (_, input, offset, line, column) => {
    expect(getParseError(input)).toMatchObject({ column, line, name: 'TomlParseError', offset });
  });

  test.each<[string, (depth: number) => string]>([
    ['arrays', (depth) => `a = ${'['.repeat(depth - 1)}${']'.repeat(depth - 1)}`],
    ['inline tables', (depth) => `${'a = { '.repeat(depth - 1)}a = 1${' }'.repeat(depth - 1)}`],
    ['dotted keys', (depth) => `${'a.'.repeat(depth - 1)}a = 1`],
    ['headers', (depth) => `[${'a.'.repeat(depth - 2)}a]\na = 1`],
  ])('reads and edits %s nested 200 levels deep, but not deeper', (_, createInput) => {
    const document = parseDocument(createInput(200));
    const root = document.toJS();
    let depth = 1;
    let innermost: TomlTable | TomlValue[] = root;
    for (let child = root.a; typeof child === 'object'; depth++) {
      innermost = child as TomlTable;
      child = Object.values(innermost)[0];
    }
    expect(depth).toBe(200);
    if (Array.isArray(innermost)) innermost.push(2);
    else innermost.b = 2;
    document.setIn([], root);
    expect(document.toJS()).toEqual(root);

    expect(getParseError(createInput(201)).message).toContain('200 levels');
    expect(getParseError(createInput(100_000)).message).toContain('200 levels');
  });
});

test.each([
  ['a basic string', 'a = "', '"'],
  ['a literal string', "a = '", "'"],
  ['a multi-line basic string', 'a = """', '"""'],
  ['a multi-line literal string', "a = '''", "'''"],
  ['a comment', '#', ''],
])('every character means the same near the start of %s as far behind it', (_, opening, closing) => {
  const read = (code: number, prefixLength: number): unknown => {
    try {
      const { a } = parse(`${opening}${'x'.repeat(prefixLength)}${String.fromCodePoint(code)}n${closing}`);
      return typeof a === 'string' ? a.slice(prefixLength) : a;
    } catch (error) {
      const { message, offset } = error as TomlParseError;
      return [message.replace(/ \(.*/, ''), offset > opening.length ? offset - prefixLength : offset];
    }
  };
  for (const code of [...Array.from({ length: 256 }).keys(), 0x20_28, 0xff_ff]) {
    expect(read(code, 100), String(code)).toEqual(read(code, 1));
  }
});

function getParseError(input: string): TomlParseError {
  try {
    parse(input);
  } catch (error) {
    if (error instanceof TomlParseError) return error;
    throw error;
  }
  throw new Error('The input is valid.');
}
