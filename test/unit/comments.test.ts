import { describe, expect, test } from 'vitest';

import type { TomlTable, TomlValue } from '../../src/index.js';
import { parse, stringify } from '../../src/index.js';

const TOML = `# About the file.

# About the name.
name = "x" # Beside the name.

# About the list.
list = [ # Behind the bracket.
  # Above an element.
  "a", # Beside an element.
  "b",
  # At the end of the array.
] # Beside the list.
# At the end of the keys.

# Between tables.

# About the table.
[table] # Beside the header.
key = 1
# At the end of the table.

# Above an element.
[[elements]] # Beside an element.
id = 1

[[elements]]
id = 2 # Two.

# At the end of the file.
`;

test('comments in the usual places stay where they are', () => {
  expect(stringify(parse(TOML))).toBe(TOML);
  expect(stringify(parse(TOML.replaceAll('\n', '\r\n')))).toBe(TOML);
  expect(stringify(parse('# Only a comment.\n'))).toBe('# Only a comment.\n');
});

test('comments move with what they belong to when stringify changes the layout', () => {
  const toml = `# Dotted.
a.b = 1 # b
# Inline.
c = { # Opening.
  # d
  d = 2, # Beside d.
}
# Elements.
e = [
  # First.
  { f = 3 }, # Beside the first.
]
g = [[1, { # Nested.
  h = 4 }]]
`;
  expect(stringify(parse(toml))).toBe(`g = [
  [
    1,
    # Nested.
    { h = 4 },
  ],
]

[a]
# Dotted.
b = 1 # b

# Inline.
[c] # Opening.
# d
d = 2 # Beside d.

# Elements.
# First.
[[e]] # Beside the first.
f = 3
`);
});

test('a table inside is written with its own comments', () => {
  const { a } = parse('a = { # 1\n  # 2\n  b = 1, # 3\n  # 4\n}\n');
  const written = '# 1\n\n# 2\nb = 1 # 3\n# 4\n';
  expect(stringify(a as TomlTable)).toBe(written);
  expect(stringify(parse(written))).toBe(written);
});

test('comments keep characters that end a line only in JavaScript', () => {
  const toml = 'a = [\n  # 1\u2028# 2\n  1, # 3\u2029# 4\n]\n';
  expect(stringify(parse(toml))).toBe(toml);
});

describe('changes in place', () => {
  test.each<[string, (table: TomlTable) => void, string, string]>([
    ['replacing a value keeps its comments', (table) => (table.a = 'x'), '# 1\na = 1 # 2\n', '# 1\na = "x" # 2\n'],
    [
      'deleting a key deletes its comments',
      (table) => delete table.a,
      '# 0\n\n# 1\na = 1 # 2\nb = 2 # 3\n',
      '# 0\n\nb = 2 # 3\n',
    ],
    [
      'comments above a blank line are deleted with what is below them, except at the top',
      (table) => {
        delete table.a;
        delete table.d;
        (table.c as TomlValue[]).shift();
      },
      '# 1\n\na = 1\n\n# 2\n\n# 3\nb = 2\nc = [\n  # 4\n\n  4,\n  5, # 5\n]\n\n# 6\n\n[[d]]\n\n# 7\n\n[e.f]\n',
      '# 1\n\n# 2\n\n# 3\nb = 2\nc = [\n  5, # 5\n]\n\n# 7\n\n[e.f]\n',
    ],
    [
      'a new key goes behind the others',
      (table) => ((table.t as TomlTable).b = 2),
      '[t]\na = 1 # 1\n# 2\n',
      '[t]\na = 1 # 1\nb = 2\n# 2\n',
    ],
    [
      'a zero of the other sign is another element',
      negateA,
      'a = [\n  0, # 1\n  2, # 2\n]\n',
      'a = [\n  -0.0,\n  2, # 2\n]\n',
    ],
    ['moved elements take their comments along', reverseA, 'a = [\n  1, # 1\n  2,\n]\n', 'a = [\n  2,\n  1, # 1\n]\n'],
    [
      'elements that repeat lose their comments',
      (table) => (table.a as TomlValue[]).shift(),
      'a = [\n  1, # 1\n  1, # 2\n  3, # 3\n]\n',
      'a = [\n  1,\n  3, # 3\n]\n',
    ],
    [
      'moved tables take their comments along',
      reverseA,
      '# 1\n[[a]]\nb = 1 # 2\n\n[[a]]\n',
      '[[a]]\n\n# 1\n[[a]]\nb = 1 # 2\n',
    ],
  ])('%s', (_, change, before, after) => {
    const table = parse(before);
    change(table);
    expect(stringify(table)).toBe(after);
  });
});

test('values have no trace of their comments, and copies lose them', () => {
  const table = parse(TOML);
  const plain = parse(TOML.replaceAll(/ *#.*/g, ''));
  expect(Reflect.ownKeys(table)).toEqual(Reflect.ownKeys(plain));
  expect(table).toStrictEqual(plain);
  expect(stringify(structuredClone(table))).toBe(stringify(plain));
  const written = stringify({ ...table });
  expect(written).not.toContain('# About the name.');
  expect(written).toContain('# Behind the bracket.');
});

function negateA(table: TomlTable): void {
  (table.a as TomlValue[])[0] = -0;
}

function reverseA(table: TomlTable): void {
  (table.a as TomlValue[]).reverse();
}

test('comments around dotted keys and inline tables stay in scope when written with headers', () => {
  const table = parse(`a.b = 1 # value
c = [ # list
  { # table
    start = 07:30, # time
  }, # element
  # end
] # key
# last

# footer`);
  const written = `# last

[a]
b = 1 # value

# key
# list
# table
[[c]] # element
start = 07:30:00 # time
# end

# footer
`;
  expect(stringify(table)).toBe(written);
  expect(stringify(parse(written))).toBe(written);
});

test('only an unchanged sequence keeps comments on repeated scalars', () => {
  const source = 'a = [\n  nan, # first\n  nan,\n  {},\n  0, # zero\n  -0.0, # negative\n]\n';
  const table = parse(source);
  const items = table.a as TomlValue[];
  const original = items[2] as TomlTable;
  expect(stringify(table)).toBe(source);
  items[2] = {};
  expect(stringify(table)).toBe(source.replace(' # first', ''));
  items[2] = original;
  expect(stringify(table)).toBe(source);
  items.reverse();
  expect(stringify(table)).toBe('a = [\n  -0.0, # negative\n  0, # zero\n  {},\n  nan,\n  nan,\n]\n');
});

test('dates and tables match by identity, including after a second edit', () => {
  const table = parse('a = [1979-05-27, # date\n1979-05-27, {}, # table\n{}]');
  const items = table.a as TomlValue[];
  const date = items[0] as TomlValue;
  items.reverse();
  const written = 'a = [\n  {},\n  {}, # table\n  1979-05-27,\n  1979-05-27, # date\n]\n';
  expect(stringify(table)).toBe(written);
  items.push(date, date);
  expect(stringify(table)).not.toContain('# date');
  items.length = 4;
  expect(stringify(table)).toBe(written);
});

test('a unique NaN keeps its comment until duplicated', () => {
  const table = parse('a = [nan, # unique\n1]');
  const items = table.a as TomlValue[];
  items.reverse();
  expect(stringify(table)).toBe('a = [\n  1,\n  nan, # unique\n]\n');
  items.push(Number.NaN);
  expect(stringify(table)).toBe('a = [1, nan, nan]\n');
});

test.each(['', '[dependencies]\n'])('a commented-out sibling stays in its original table under %j', (header) => {
  const source = `${header}serde = { version = "1" }\n# tokio = "1"\n`;
  const written = stringify(parse(source));
  expect(parse(written.replace('# tokio', 'tokio'))).toEqual(parse(source.replace('# tokio', 'tokio')));
});

test('an uncommented duplicate still makes a sparse comment ambiguous after an edit', () => {
  const table = parse('a = [1, # first\n{}, 2, 3, 1]');
  const items = table.a as TomlValue[];
  const original = stringify(table);
  expect(original).toContain('# first');
  items.pop();
  expect(stringify(table)).not.toContain('# first');
  items.push(1);
  expect(stringify(table)).toBe(original);
});
