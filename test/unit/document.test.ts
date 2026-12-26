import { describe, expect, test } from 'vitest';

import type { TomlDocument } from '../../src/index.js';
import { parseDocument, TomlParseError } from '../../src/index.js';

type EditCase = [name: string, before: string, edit: (document: TomlDocument) => void, after: string];

test('reads values and tells whether they exist', () => {
  const document = parseDocument('a.b = [1, { c = 2 }]\n[[t]]\nx = 1\n');
  expect(document.get('a')).toEqual({ b: [1, { c: 2 }] });
  expect(document.getIn(['a', 'b', 1, 'c'])).toBe(2);
  expect(document.getIn(['t', 0])).toEqual({ x: 1 });
  expect(document.getIn([])).toEqual(document.toJS());
  expect([document.has('t'), document.has('toString'), document.hasIn(['a', 'b', 2])]).toEqual([true, false, false]);
  expect([document.get('b'), document.getIn(['a', 'b', 'length'])]).toEqual([undefined, undefined]);
  expect(() => parseDocument('a')).toThrow(TomlParseError);
});

describe('a key is replaced or added wherever its table is written', () => {
  test.each<[string, string, string]>([
    [
      'under a header',
      '[tools] # t\nbun = "1" # b\n\n# next\n[env]\n',
      '[tools] # t\nbun = "2" # b\nfnox = "3"\n\n# next\n[env]\n',
    ],
    ['under an indented header', ' [ tools ]\n  "bun" = \'1\'', ' [ tools ]\n  "bun" = "2"\n  fnox = "3"'],
    ['under a header alone', '[tools]\n# c\n', '[tools]\nbun = "2"\nfnox = "3"\n# c\n'],
    ['in dotted keys', 'tools . "bun" = "1"\nx = 1\n', 'tools . "bun" = "2"\ntools.fnox = "3"\nx = 1\n'],
    [
      'in dotted keys under a header',
      '[a]\n[tools]\nbun."x y" = 1\n[b]\n',
      '[a]\n[tools]\nbun = "2"\nfnox = "3"\n[b]\n',
    ],
    ['in an inline table', 'tools = { bun = "1" } # t\n', 'tools = { bun = "2", fnox = "3" } # t\n'],
    ['in an empty inline table', 'tools = {}\n', 'tools = { bun = "2", fnox = "3" }\n'],
    [
      'in an inline table of several lines',
      'tools = {\n  bun = "1", # b\n}\n',
      'tools = {\n  bun = "2", # b\n  fnox = "3",\n}\n',
    ],
    [
      'only through the header of a subtable',
      '[tools.a]\nx = 1\n',
      '[tools.a]\nx = 1\n\n[tools]\nbun = "2"\nfnox = "3"\n',
    ],
    ['nowhere', 'x = 1', 'x = 1\n\n[tools]\nbun = "2"\nfnox = "3"\n'],
    ['nowhere, in an empty text', '', '[tools]\nbun = "2"\nfnox = "3"\n'],
    ['nowhere, with CRLF', '\uFEFFx = 1\r\n', '\uFEFFx = 1\r\n\r\n[tools]\r\nbun = "2"\r\nfnox = "3"\r\n'],
  ])('%s', (_, before, after) => {
    expect(edit(before, setTools)).toBe(after);
  });
});

describe('a new key', () => {
  test.each<EditCase>([
    [
      'above the first header goes below the comment of the file',
      '#:schema x\n\n# t\n[t]\n',
      (document) => {
        document.set('a', 1);
      },
      '#:schema x\n\na = 1\n\n# t\n[t]\n',
    ],
    [
      'in a file with only comments does not own them',
      '\uFEFF# file',
      (document) => {
        document.set('a', 1);
      },
      '\uFEFF# file\n\na = 1\n',
    ],
    [
      'above the first header leaves the comment of the header there',
      '# t\n[t]\n',
      (document) => {
        document.set('a', 1);
      },
      'a = 1\n\n# t\n[t]\n',
    ],
    [
      'that holds a table is inline, except at the root',
      '[a]\n',
      (document) => {
        document.setIn(['a', 'b'], { c: [1] });
        document.set('d', { e: 1 });
      },
      '[a]\nb = { c = [1] }\n\n[d]\ne = 1\n',
    ],
    [
      'of a table in an array of tables stays in that table',
      '[[a]]\nx = 1\n[a.b]\ny = 1\n\n# second\n[[a]]\n',
      (document) => {
        document.setIn(['a', 0, 'z'], 1);
        document.setIn(['a', 0, 'c', 'd'], 1);
        document.setIn(['a', 2, 'e'], 1);
      },
      '[[a]]\nx = 1\nz = 1\n[a.b]\ny = 1\n\n[a.c]\nd = 1\n\n# second\n[[a]]\n\n[[a]]\ne = 1\n',
    ],
    [
      'can start an array',
      '',
      (document) => {
        document.setIn(['a', 'b', 0, 'c'], 1);
      },
      '[a]\nb = [{ c = 1 }]\n',
    ],
  ])('%s', (_, before, change, after) => {
    expect(edit(before, change)).toBe(after);
  });
});

describe('deleting', () => {
  test.each<EditCase>([
    [
      'a key takes its comments and keeps detached ones',
      '# file\n\n# a\na = 1 # a\n\nb = 1\n',
      (document) => {
        document.delete('a');
      },
      '# file\n\nb = 1\n',
    ],
    [
      'a table takes its subtables and dotted keys wherever they are',
      'x = 1\n\n[a.b]\n\n[c]\n\n# sub\n[a.b.d]\ny = 1\n\n# detached\n\nz = 1\n',
      (document) => {
        document.deleteIn(['a', 'b']);
      },
      'x = 1\n\n[c]\n\n# detached\n',
    ],
    [
      'the last key deletes a table without a header, but not one with it',
      'a.b.c = 1\n[d]\ne = 1\n',
      (document) => {
        document.deleteIn(['a', 'b', 'c']);
        document.deleteIn(['d', 'e']);
      },
      '[d]\n',
    ],
    [
      'elements keeps the commas, spaces, and comments of the others',
      'a = [ 1, 2, 3 ]\nb = {x = 1}\nc = [\n\n  # group\n\n  1, # one\n  # two\n  2,\n  3 # three\n]\n',
      (document) => {
        document.deleteIn(['a', 0]);
        document.deleteIn(['a', 1]);
        document.deleteIn(['b', 'x']);
        document.deleteIn(['c', 2]);
        document.deleteIn(['c', 0]);
      },
      'a = [ 2 ]\nb = {}\nc = [\n\n  # group\n\n  # two\n  2\n]\n',
    ],
  ])('%s', (_, before, change, after) => {
    expect(edit(before, change)).toBe(after);
  });

  test('returns whether the value existed', () => {
    const document = parseDocument('a = 1');
    expect([document.delete('b'), document.delete('a'), document.delete('a')]).toEqual([false, true, false]);
  });
});

describe('setting an array', () => {
  const toml = `a = [
  "x", # x
  # above y
  "y",

  # group

  "z" # z
] # a
`;
  test.each<[string, unknown[], string]>([
    [
      'keeps the comments of kept elements when others are inserted and deleted',
      ['w', 'y', 'z', 'v'],
      'a = [\n  "w", # x\n  # above y\n  "y",\n\n  # group\n\n  "z", # z\n  "v"\n] # a\n',
    ],
    ['moves elements with their comments', ['y', 'x'], 'a = [\n  # above y\n  "y",\n  "x" # x\n\n  # group\n\n] # a\n'],
    [
      'keeps the comments of an element that changes between two that swap',
      ['z', 'v', 'x'],
      'a = [\n\n  # group\n\n  "z", # z\n  # above y\n  "v",\n  "x" # x\n] # a\n',
    ],
    [
      'gives no comment of a deleted element to a new one at another index',
      ['w', 'z', 'x'],
      'a = [\n  "w",\n\n  # group\n\n  "z", # z\n  "x" # x\n] # a\n',
    ],
    ['keeps comments that belong to no element', [], 'a = [\n\n  # group\n\n] # a\n'],
  ])('%s', (_, value, after) => {
    expect(
      edit(toml, (document) => {
        document.set('a', value);
      })
    ).toBe(after);
  });

  test.each<[string, string, (document: TomlDocument) => void, string]>([
    [
      'replaces elements in any layout',
      'a = [1, 2 # 2\n  , 3]\n',
      (document) => {
        document.set('a', [0, 2, 4], { comments: [undefined] });
      },
      'a = [0, 2 # 2\n  , 4]\n',
    ],
    [
      'resizes an array with several items per line',
      '[tui]\nstatus_line = [\n  "model", "current-dir",\n]',
      (document) => {
        document.setIn(['tui', 'status_line'], ['model-with-reasoning', 'current-dir', 'git-branch']);
      },
      '[tui]\nstatus_line = [\n  "model-with-reasoning",\n  "current-dir",\n  "git-branch",\n]',
    ],
    [
      'resizes an array whose brackets share lines with items',
      'status_line = ["model",\n "current-dir"]',
      (document) => {
        document.set('status_line', ['model-with-reasoning', 'current-dir', 'git-branch']);
      },
      'status_line = [\n "model-with-reasoning",\n "current-dir",\n "git-branch"\n]',
    ],
    [
      'keeps comments around retained items when shrinking a mixed layout',
      'a = [ # start\n  1, 2, # two\n  # three\n  3, 4] # end',
      (document) => {
        document.set('a', [3, 2]);
      },
      'a = [ # start\n  # three\n  3,\n  2 # two\n] # end',
    ],
    [
      'indents the lines of a new element like the others',
      `a = [\n\t[1],\n]\n`,
      (document) => {
        document.setIn(['a', 1], ['x'.repeat(80)]);
      },
      `a = [\n\t[1],\n\t[\n\t  "${'x'.repeat(80)}",\n\t],\n]\n`,
    ],
    [
      'adds no trailing comma to an inline table',
      'a = {\n}\n',
      (document) => {
        document.setIn(['a', 'b'], 1);
      },
      'a = {\n  b = 1\n}\n',
    ],
  ])('%s', (_, before, change, after) => {
    expect(edit(before, change)).toBe(after);
  });

  test('changes only what differs in the tables of an array', () => {
    const before = '# 1\n[[a]]\nx = 1 # 1\n\n# 2\n[[a]]\nx = 2 # 2\n\n[b]\n';
    expect(
      edit(before, (document) => {
        document.set('a', [{ x: 0 }, { x: 2, y: 1 }]);
      })
    ).toBe('# 1\n[[a]]\nx = 0 # 1\n\n# 2\n[[a]]\nx = 2 # 2\ny = 1\n\n[b]\n');
    expect(
      edit(before, (document) => {
        document.set('a', [{ x: 2 }, { x: 3 }]);
      })
    ).toBe('# 2\n[[a]]\nx = 2 # 2\n\n[[a]]\nx = 3\n\n[b]\n');
    expect(
      edit('# 1\n[[a]]\nx = 1\n\n# 2\n[[a]]\nx = 2\n\n# 3\n[[a]]\nx = 3\n', (document) => {
        document.set('a', [{ x: 3 }, { x: 1 }, { x: 2 }]);
      })
    ).toBe('# 3\n[[a]]\nx = 3\n\n# 1\n[[a]]\nx = 1\n\n# 2\n[[a]]\nx = 2\n');
    expect(
      edit('# 1\n[[a]]\nx = 1\n\n# 2\n[[a]]\nx = 2\n\n# 3\n[[a]]\nx = 3\n', (document) => {
        document.set('a', [{ x: 3 }, { x: 2 }, { x: 1 }]);
      })
    ).toBe('# 3\n[[a]]\nx = 3\n\n# 2\n[[a]]\nx = 2\n\n# 1\n[[a]]\nx = 1\n');
    expect(
      edit('# 1\n[[a]]\nx = 1\n\n# 2\n[[a]]\nx = 2\n\n# 3\n[[a]]\nx = 3\n\n# 4\n[[a]]\nx = 4\n', (document) => {
        document.set('a', [{ x: 4 }, { x: 2, y: 1 }, { x: 3 }, { x: 1 }]);
      })
    ).toBe('# 4\n[[a]]\nx = 4\n\n# 2\n[[a]]\nx = 2\ny = 1\n\n# 3\n[[a]]\nx = 3\n\n# 1\n[[a]]\nx = 1\n');
    expect(
      edit('# 1\n[[a]]\nx = 1 # x\n\n\n# s\n[a.s]\n\n[b]\n# t\n[a.t]\n\n[[a]]\nx = 2\n', (document) => {
        document.set('a', [{ x: 2 }, { s: {}, t: {}, x: 1 }]);
      })
    ).toBe('[b]\n\n[[a]]\nx = 2\n\n# 1\n[[a]]\nx = 1 # x\n\n\n# s\n[a.s]\n\n# t\n[a.t]\n');
  });
});

describe('comments of elements', () => {
  test.each<[string, string, string]>([
    ['a new array', '', '[t]\na = [\n  "x", # new x\n  "y",\n]\n'],
    ['an array on one line', '  [t]\n  a = ["y"] # a\n', '  [t]\n  a = [\n    "x", # new x\n    "y",\n  ] # a\n'],
    [
      'an array on several lines',
      '[t]\na = [\n  # above\n  "x", # x\n  "y", # y\n]\n',
      '[t]\na = [\n  # above\n  "x", # new x\n  "y", # y\n]\n',
    ],
  ])('are written in %s', (_, before, after) => {
    const comments = ['new x', undefined];
    const document = parseDocument(before);
    document.setIn(['t', 'a'], ['x', 'y'], { comments });
    expect(String(document)).toBe(after);
    document.setIn(['t', 'a'], ['x', 'y'], { comments });
    expect(String(document)).toBe(after);
  });

  test('setIn keeps and adds recipient comments in a mixed layout', () => {
    const document = parseDocument('[age]\r\nrecipients = ["a", "b", # Bob\r\n]');
    document.setIn(['age', 'recipients'], ['b', 'c', 'a'], { comments: [undefined, 'Carol', 'Alice'] });
    expect(String(document)).toBe('[age]\r\nrecipients = [\r\n  "b", # Bob\r\n  "c", # Carol\r\n  "a", # Alice\r\n]');
  });

  test('are removed by an empty string', () => {
    expect(
      edit('a = [\n  1, # one\n  2 #\n]', (document) => {
        document.set('a', [1, 2], { comments: ['', ''] });
      })
    ).toBe('a = [\n  1,\n  2\n]');
  });
});

test.each<[string, (document: TomlDocument) => void, new () => Error]>([
  ['a value inside a scalar', (document) => document.setIn(['a', 'b'], 1), TypeError],
  ['a string key in an array', (document) => document.setIn(['c', 'b'], 1), TypeError],
  ['an index in a table', (document) => document.setIn(['t', 0], 1), TypeError],
  ['another value in an array of tables', (document) => document.setIn(['r', 0], 1), TypeError],
  ['another value appended to an array of tables', (document) => document.setIn(['r', 1], 1), TypeError],
  [
    'the deletion of an element in an array with a comment before a comma',
    (document) => document.deleteIn(['c', 0]),
    TypeError,
  ],
  ['an array with an unclear choice of equal elements', (document) => document.set('d', [0, 2, 2, 3]), TypeError],
  ['comments in an array of tables', (document) => document.set('r', [{}, 1], { comments: ['x'] }), TypeError],
  [
    'a path of more than 200 keys',
    (document) =>
      document.setIn(
        Array.from({ length: 201 }, () => 'x'),
        1
      ),
    RangeError,
  ],
  ['an index beyond the end', (document) => document.setIn(['c', 3], 1), RangeError],
  ['an undefined value', (document) => document.set('a', undefined), TypeError],
  ['a root that is not a table', (document) => document.setIn([], [1]), TypeError],
  ['the deletion of the root', (document) => document.deleteIn([]), TypeError],
  ['comments without an array', (document) => document.set('a', 1, { comments: ['x'] }), TypeError],
  ['more comments than elements', (document) => document.set('a', [], { comments: ['x'] }), TypeError],
  ['a comment with a line break', (document) => document.set('a', [1], { comments: ['x\ny'] }), TypeError],
])('rejects %s and stays as it was', (_, change, errorClass) => {
  const document = parseDocument('a = 1\nc = [1\n# c\n, 2]\nd = [\n1, # x\n1,\n2,\n]\n[t]\n[[r]]\n');
  expect(() => {
    change(document);
  }).toThrow(errorClass);
  expect(String(document)).toBe('a = 1\nc = [1\n# c\n, 2]\nd = [\n1, # x\n1,\n2,\n]\n[t]\n[[r]]\n');
});

function edit(before: string, change: (document: TomlDocument) => void): string {
  const document = parseDocument(before);
  change(document);
  return String(document);
}

function setTools(document: TomlDocument): void {
  document.setIn(['tools', 'bun'], '2');
  document.setIn(['tools', 'fnox'], '3');
}
