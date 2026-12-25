import * as smolToml from 'smol-toml';
import { expect, test } from 'vitest';

import { nodeToValue } from '../../src/data.js';
import { Editor } from '../../src/editor.js';
import type { TomlDocument, TomlTable, TomlValue } from '../../src/index.js';
import { parse, parseDocument, stringify, TomlDateTime, TomlParseError } from '../../src/index.js';
import { parseTree } from '../../src/parseTree.js';
import type { Node } from '../../src/tree.js';
import type { Random } from '../helpers/random.js';
import { createRandom } from '../helpers/random.js';
import { createToml } from '../helpers/randomToml.js';

const CASE_COUNT = 10_000;
const TIMEOUT = 60_000;
/** The start of every date-time that createToml writes, with a valid month and day of 1979. */
const VALID_DATE = /^1979-(?:0[1-9]|1[0-2])-(?:0[1-9]|1\d|2[0-8])(?![\d-])/;

test(
  'parse accepts, reads, and rejects the same inputs as smol-toml',
  () => {
    const random = createRandom(1);
    let acceptedCount = 0;
    for (let i = 0; i < CASE_COUNT * 2; i++) {
      const toml = random.integer(3) === 0 ? mutate(createToml(random, true), random) : createToml(random, true);
      const expected = readWithOracle(toml);
      const actual = tryParse(toml);
      if (!actual && expected) {
        // smol-toml accepts some malformed dates, such as `1979-05-:7`.
        const error = getParseError(toml);
        expect(error.message, JSON.stringify(toml)).toContain('Invalid date-time');
        expect(toml.slice(error.offset), JSON.stringify(toml)).not.toMatch(VALID_DATE);
        continue;
      }
      expect(actual && simplify(actual), JSON.stringify(toml)).toEqual(expected && simplify(expected));
      if (actual) acceptedCount++;
    }
    expect(acceptedCount).toBeGreaterThan(CASE_COUNT / 2);
    expect(acceptedCount).toBeLessThan(CASE_COUNT * 1.8);
  },
  TIMEOUT
);

test(
  'parse reads back the table that stringify wrote, and smol-toml reads the same',
  () => {
    const random = createRandom(2);
    for (let i = 0; i < CASE_COUNT; i++) {
      const table = createTable(random, 0);
      const toml = stringify(table);
      expect(parse(toml), toml).toEqual(table);
      expect(simplify(readWithOracle(toml) as TomlTable), toml).toEqual(simplify(table));
    }
  },
  TIMEOUT
);

test(
  'stringify writes back each comment that parse read, also after changes in place',
  () => {
    const random = createRandom(5);
    for (let i = 0; i < CASE_COUNT; i++) {
      const toml = createToml(random, true);
      const table = tryParse(toml);
      if (!table) continue;
      const written = expectStableToml(table, toml);
      expect(listComments(written), toml).toEqual(listComments(toml));

      for (let count = 1 + random.integer(3); count > 0; count--) changeInPlace(table, random);
      const comments = listComments(expectStableToml(table, toml));
      expect(new Set(comments).size, toml).toBe(comments.length);
    }
  },
  TIMEOUT
);

test(
  'a changed array never writes a comment next to another element than its own',
  () => {
    const random = createRandom(6);
    let commentCount = 0;
    for (let i = 0; i < CASE_COUNT; i++) {
      const valueCount = 1 + random.integer(8);
      // The comment of each element is its identity, which equal elements do not share.
      let nextId = 0;
      const createItem = (): { id: number; value: number } => ({ id: nextId++, value: random.integer(valueCount) });
      const items = Array.from({ length: random.integer(6) }, createItem);
      const array = parse(`a = [\n${items.map(({ id, value }) => `${value}, # ${id}.\n`).join('')}]`).a as number[];
      const original = [...array];
      for (let count = random.integer(4); count > 0; count--) {
        const index = random.integer(items.length + 1);
        const kind = random.integer(4);
        if (kind === 0) {
          const item = createItem();
          items.splice(index, 0, item);
          array.splice(index, 0, item.value);
        } else if (kind === 1) {
          items.splice(index, 1);
          array.splice(index, 1);
        } else if (kind === 2) {
          items.reverse();
          array.reverse();
        } else {
          items.sort((a, b) => a.value - b.value);
          array.sort((a, b) => a - b);
        }
      }
      const written = stringify({ a: array });
      expect(parse(written)).toEqual({ a: items.map(({ value }) => value) });
      // Moves among equal elements can bring back the original array, which keeps all comments.
      if (String(array) === String(original)) continue;
      for (const [, value, id] of written.matchAll(/(\d+), # (\d+)\./g)) {
        commentCount++;
        const owner = items.find((item) => item.id === Number(id));
        // An added element can stand for an equal one that was removed.
        if (owner) expect(owner.value).toBe(Number(value));
        const index = written.slice(0, written.indexOf(`# ${id}.`)).split('\n').length - 2;
        if (owner) expect(items.indexOf(owner), written).toBe(index);
      }
    }
    expect(commentCount).toBeGreaterThan(CASE_COUNT / 2);
  },
  TIMEOUT
);

test(
  'edits give the intended data, keep unrelated comments, and change nothing when the value is equal',
  () => {
    const random = createRandom(3);
    let editCount = 0;
    while (editCount < CASE_COUNT) {
      const toml = createToml(random, false);
      if (!tryParse(toml)) continue;
      const document = parseDocument(toml);
      expect(String(document)).toBe(toml);
      for (let i = 0; i < 3; i++, editCount++) edit(document, random);
    }
  },
  TIMEOUT
);

test(
  'edits leave the same tree as reading the edited text',
  () => {
    const random = createRandom(7);
    for (let i = 0; i < CASE_COUNT / 2; i++) {
      const toml = createToml(random, false);
      if (!tryParse(toml)) continue;
      const editor = new Editor(toml, parseTree(toml));
      for (let count = 0; count < 3; count++) {
        const path = pickPath(parse(editor.text), random);
        const before = editor.text;
        try {
          if (random.integer(3) === 0) editor.delete(path);
          else editor.set(path, createValue(random, 1));
        } catch (error) {
          expect(error).toBeInstanceOf(TypeError);
          break;
        }
        const message = JSON.stringify({ after: editor.text, before, path });
        const tree = parseTree(editor.text);
        expect(editor.tree, message).toEqual(tree);
        // The comparison above ignores the order of keys.
        expect(listInOrder(editor.tree.root), message).toBe(listInOrder(tree.root));
      }
    }
  },
  TIMEOUT
);

test(
  'setting a whole array with repeated values keeps the comments of values that stay, or changes nothing',
  () => {
    const random = createRandom(4);
    let refusedCount = 0;
    for (let i = 0; i < CASE_COUNT * 5; i++) {
      const valueCount = 2 + random.integer(5);
      const current = Array.from({ length: random.integer(6) }, () => random.integer(valueCount));
      const lines = current.map((value, index) => `  ${value},${random.integer(2) === 0 ? ` # ${index}.` : ''}\n`);
      const toml = `a = [\n${lines.join('')}]\n`;
      const values = changeItems(current, random, valueCount);
      const document = parseDocument(toml);
      try {
        document.set('a', values);
      } catch (error) {
        expect(String(error)).toContain('which of several equal elements');
        expect(toml).toContain('#');
        expect(String(document)).toBe(toml);
        refusedCount++;
        continue;
      }
      const message = JSON.stringify({ after: String(document), before: toml, values });
      expect(parse(String(document)), message).toEqual({ a: values });
      expect(document.toJS(), message).toEqual({ a: values });
      const after = String(document).split('\n');
      for (const [index, line] of lines.entries()) {
        const isCommented = line.includes('#');
        if (isCommented && values.includes(current[index] as number)) expect(after, message).toContain(line.trimEnd());
      }
      if (values.length === current.length) {
        const isUnchanged = (_: unknown, index: number): boolean => values[index] === current[index];
        expect(after.slice(1, -2).filter(isUnchanged), message).toEqual(
          lines.filter(isUnchanged).map((line) => line.trimEnd())
        );
      }
    }
    expect(refusedCount).toBeGreaterThan(CASE_COUNT / 10);
    expect(refusedCount).toBeLessThan(CASE_COUNT);
  },
  TIMEOUT
);

function listInOrder(node: Node): string {
  return JSON.stringify(nodeToValue(node), (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value));
}

/** Checks what `stringify` writes, and that writing it again changes nothing. */
function expectStableToml(table: TomlTable, source: string): string {
  const written = stringify(table);
  expect(tryParse(written), JSON.stringify({ source, written })).toEqual(table);
  expect(simplify(readWithOracle(written)), written).toEqual(simplify(table));
  expect(stringify(parse(written)), source).toBe(written);
  return written;
}

function listComments(toml: string): string[] {
  return (toml.match(/# (?:comment|detached) \d+\./g) ?? []).toSorted();
}

/** Adds, replaces, deletes, or moves values in a random table or array. */
function changeInPlace(root: TomlTable, random: Random): void {
  const containers: (TomlTable | TomlValue[])[] = [];
  const visit = (value: TomlValue): void => {
    if (!isContainer(value)) return;
    containers.push(value);
    for (const child of Object.values(value)) visit(child as TomlValue);
  };
  visit(root);
  const container = random.pick(containers);
  if (!Array.isArray(container)) {
    const key = random.pick([...Object.keys(container), 'a', 'x']);
    if (random.integer(2) === 0) delete container[key];
    else container[key] = createValue(random, 3);
    return;
  }
  const kind = random.integer(4);
  if (kind === 0) container.reverse();
  else if (kind === 1) container.push(createValue(random, 3));
  else if (kind === 2) container.splice(random.integer(container.length + 1), 1);
  else container.sort((a, b) => stringify({ a }).localeCompare(stringify({ a: b })));
}

/** Inserts, deletes, replaces, and moves some items. */
function changeItems(items: readonly number[], random: Random, valueCount: number): number[] {
  const result = [...items];
  for (let count = 1 + random.integer(4); count > 0; count--) {
    const index = random.integer(result.length + 1);
    const removed = result.splice(index, random.integer(2));
    const inserted = random.pick([[], [random.integer(valueCount)], removed]);
    result.splice(random.integer(result.length + 1), 0, ...inserted);
  }
  return result;
}

function edit(document: TomlDocument, random: Random): void {
  const before = String(document);
  const expected = document.toJS();
  const path = pickPath(expected, random);
  const current = document.getIn(path);

  if (current !== undefined) {
    document.setIn(path, reverseKeys(current));
    expect(String(document)).toBe(before);
  }
  const deleted = parseDocument(before);
  expect(deleted.deleteIn(path)).toBe(current !== undefined);
  const deletable = new Set(listLostComments(before, String(deleted)));
  expect(listOrphanedComments(before, String(deleted), deletable), JSON.stringify({ before, path })).toEqual([]);

  if (random.integer(3) === 0) {
    const parent = expectContainer(readPath(expected, path.slice(0, -1)));
    if (Array.isArray(parent)) parent.splice(path.at(-1) as number, 1);
    else delete parent[path.at(-1) as string];
    // Tables without a header of their own vanish with their last key.
    for (let end = path.length - 1; end > 0 && !deleted.hasIn(path.slice(0, end)); end--) {
      const container = expectContainer(readPath(expected, path.slice(0, end)));
      expect(Object.keys(container)).toEqual([]);
      delete (readPath(expected, path.slice(0, end - 1)) as TomlTable)[path[end - 1] as string];
    }
    document.deleteIn(path);
    expect(String(document)).toBe(String(deleted));
    if (current === undefined) expect(String(document)).toBe(before);
  } else {
    const value = createValue(random, 1);
    let parent = expected;
    for (const key of path.slice(0, -1)) parent = expectContainer((parent[key] ??= {})) as TomlTable;
    parent[path.at(-1) as string] = value;
    try {
      document.setIn(path, value);
    } catch (error) {
      expect(String(error)).toContain('Only a table can be an element');
      expect(String(document)).toBe(before);
      return;
    }
    const lost = listLostComments(before, String(document)).filter((comment) => !deletable.has(comment));
    expect(lost, JSON.stringify({ after: String(document), before, path })).toEqual([]);
  }
  const message = JSON.stringify({ after: String(document), before, path });
  expect(String(document).match(/# detached \d+\./g), message).toEqual(before.match(/# detached \d+\./g));
  expect(simplify(document.getIn([])), message).toEqual(simplify(expected));
  expect(document.toJS(), message).toEqual(document.getIn([]));
  expect(simplify(parse(String(document))), message).toEqual(simplify(expected));
  expect(simplify(readWithOracle(String(document)) as TomlTable), message).toEqual(simplify(expected));
}

function pickPath(root: TomlTable, random: Random): (string | number)[] {
  const path: (string | number)[] = [];
  let node: TomlValue | undefined = root;
  do {
    if (Array.isArray(node)) {
      path.push(random.integer(node.length + 1));
      node = node[path.at(-1) as number];
    } else {
      const keys = Object.keys(node as TomlTable);
      const key: string =
        keys.length > 0 && random.integer(4) > 0 ? random.pick(keys) : random.pick(['a', 'x', 'new key']);
      path.push(key);
      node = (node as TomlTable)[key];
    }
  } while (isContainer(node) && random.integer(3) > 0);
  if (node === undefined && random.integer(3) === 0) path.push('y');
  return path;
}

function readPath(root: TomlValue, path: readonly (string | number)[]): TomlValue | undefined {
  let node: TomlValue | undefined = root;
  for (const key of path) node = (node as TomlTable | undefined)?.[key];
  return node;
}

function isContainer(value: TomlValue | undefined): value is TomlTable | TomlValue[] {
  return typeof value === 'object' && !(value instanceof TomlDateTime);
}

/** A missing container means that nothing exists to delete. */
function expectContainer(value: TomlValue | undefined): TomlTable | TomlValue[] {
  if (value === undefined) return {};
  expect(isContainer(value)).toBe(true);
  return value as TomlTable;
}

function listLostComments(before: string, after: string): string[] {
  return (before.match(/# comment \d+\./g) ?? []).filter((comment) => !after.includes(comment));
}

/** Lists the lost comments whose line, or the line of code directly below them, is still there. */
function listOrphanedComments(before: string, after: string, lost: ReadonlySet<string>): string[] {
  const lines = before.split(/\r?\n/);
  const afterCodes = after.split(/\r?\n/).map(removeComment);
  return lines.flatMap((line, index) => {
    const comment = /# comment \d+\./.exec(line)?.[0];
    if (!comment || !lost.has(comment)) return [];
    const owner = removeComment(lines.slice(index).find((text) => text.trim() === '' || removeComment(text)) ?? '');
    const count = lines.filter((text) => removeComment(text) === owner).length;
    // A line with only brackets can end the deleted value.
    return /[^\s[\]{},]/.test(owner) && afterCodes.filter((code) => code === owner).length === count ? [comment] : [];
  });
}

function removeComment(line: string): string {
  return line.replace(/# (?:comment|detached) \d+\./, '').trim();
}

function reverseKeys(value: TomlValue): TomlValue {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (!isContainer(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toReversed()
      .map(([key, child]) => [key, reverseKeys(child)])
  );
}

function createTable(random: Random, depth: number): TomlTable {
  const keys = Array.from({ length: random.integer(5) }, () => random.pick(['a', 'b', 'c d', 'é', '', '"', '-1']));
  return Object.fromEntries(keys.map((key) => [key, createValue(random, depth + 1)]));
}

function createValue(random: Random, depth: number): TomlValue {
  const kind = random.integer(depth > 3 ? 4 : 7);
  if (kind === 0) return random.text(['a', ' ', '"', "'", '\\', '\n', '\r', '\t', '\0', '\u007F', '#', '😀'], 60);
  if (kind === 1) return random.pick([0, -0, 1, -1.5, 1e100, 1e-7, 1e20, 5e-324, Number.NaN, Infinity, -Infinity]);
  if (kind === 2) return random.pick([true, false, 2n ** 63n - 1n, -(2n ** 63n)]);
  if (kind === 3) {
    return new TomlDateTime(
      random.pick(['1979-05-27', '07:32', '1979-05-27t07:32:01.25', '0001-01-01 00:00:00+09:30'])
    );
  }
  if (kind === 4) return createTable(random, depth);
  const createItem = kind === 5 ? createTable : createValue;
  return Array.from({ length: random.integer(4) }, () => createItem(random, depth + 1));
}

function mutate(text: string, random: Random): string {
  // oxlint-disable-next-line typescript/no-misused-spread -- Splitting surrogate pairs would make inputs that only smol-toml accepts.
  const characters = [...text];
  const start = random.integer(characters.length + 1);
  const inserted = random.text(
    ['[', ']', '{', '}', ',', '=', '.', '"', "'", '#', '\n', '\r', '\\', '0', '_', '-', ':'],
    2
  );
  characters.splice(start, random.integer(3), inserted);
  return characters.join('');
}

function getParseError(toml: string): TomlParseError {
  try {
    parse(toml);
  } catch (error) {
    if (error instanceof TomlParseError) return error;
    throw error;
  }
  throw new Error('The input is valid.');
}

function tryParse(toml: string): TomlTable | undefined {
  try {
    return parse(toml);
  } catch (error) {
    if (error instanceof TomlParseError) return undefined;
    throw error;
  }
}

function readWithOracle(toml: string): TomlTable | undefined {
  try {
    // smol-toml has a type for tables of its own.
    return smolToml.parse(toml, { integersAsBigInt: 'asNeeded' }) as unknown as TomlTable;
  } catch (error) {
    if (error instanceof smolToml.TomlError) return undefined;
    throw error;
  }
}

/** Replaces what the two libraries represent differently: date-times, and the sign of zero in integers. */
function simplify(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(simplify);
  if (value instanceof TomlDateTime) return simplifyDateTime(value.text);
  if (value instanceof Date) return simplifyDateTime(value.toISOString());
  if (typeof value === 'object' && value) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, simplify(child)]));
  }
  return value;
}

/** smol-toml keeps milliseconds only. */
function simplifyDateTime(text: string): string {
  const [, start, fraction = '.', zone] = /^([^.]*?)(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.exec(text) ?? [];
  return `date-time ${start}${start?.includes(':') ? fraction.slice(0, 4).padEnd(4, '0') : ''}${zone ?? ''}`;
}
