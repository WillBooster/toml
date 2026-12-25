import { expect, test } from 'vitest';

import { parse, stringify, TomlDateTime } from '../../src/index.js';

test('writes pairs before tables, and tables without redundant headers', () => {
  const table = {
    server: { http: { port: 80 } },
    name: 'x',
    points: [{ x: 1, label: { text: 'a' } }, {}],
    mixed: [1, { 'a b': true, c: {} }],
    empty: {},
    skipped: undefined,
  };
  const toml = `name = "x"
mixed = [1, { "a b" = true, c = {} }]

[server.http]
port = 80

[[points]]
x = 1

[points.label]
text = "a"

[[points]]

[empty]
`;
  expect(stringify(table)).toBe(toml);
  expect(stringify({})).toBe('');
});

test('writes numbers and date-times without losing their type', () => {
  const table = {
    values: [1, 1n, -0, 1.5, 1e21, 2 ** 53, 2n ** 63n - 1n, Number.NaN, -Infinity],
    dates: [new TomlDateTime('07:32'), new Date(0)],
  };
  expect(stringify(table)).toBe(
    `values = [1, 1, -0.0, 1.5, 1e+21, 9007199254740992.0, 9223372036854775807, nan, -inf]
dates = [07:32:00, 1970-01-01T00:00:00.000Z]
`
  );
  expect(stringify({ float: 1, integer: 1n }, { numbersAsFloat: true })).toBe('float = 1.0\ninteger = 1\n');
});

test('writes an array longer than 80 characters with one element per line', () => {
  const [short, long] = ['a'.repeat(76), 'a'.repeat(77)];
  expect(stringify({ a: [short], b: [long], c: [[long]] })).toBe(
    `a = ["${short}"]\nb = [\n  "${long}",\n]\nc = [\n  [\n    "${long}",\n  ],\n]\n`
  );
});

test('escapes strings and quotes keys', () => {
  const text = '"\\\0\b\t\n\f\r\u001B\u007F\u0080😀';
  const toml = stringify({ '': text, [text]: '' });
  // oxlint-disable-next-line no-control-regex -- TOML forbids these characters.
  expect(toml).toMatch(/^[^\0-\u0009\u000B-\u001F\u007F]*$/);
  expect(parse(toml)).toEqual({ '': text, [text]: '' });
});

test.each([
  // oxlint-disable-next-line unicorn/no-null -- `null` has no counterpart in TOML.
  { a: null },
  { a: [undefined] },
  { a: Array.from({ length: 1 }) },
  { a: Object.assign([], { 1: {} }) },
  { a: () => 1 },
  { a: Symbol('a') },
  { a: new Map() },
  { a: new (class {})() },
  { a: '\uD800' },
  { '\uD800': 1 },
  [],
  new Date(0),
])('rejects the unsupported value %o', (value) => {
  expect(() => stringify(value)).toThrow(TypeError);
});

test('rejects values out of range', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.a = [cyclic];
  for (const a of [2n ** 63n, new Date(Number.NaN), new Date(-1e14), cyclic]) {
    expect(() => stringify({ a })).toThrow(RangeError);
  }
});
