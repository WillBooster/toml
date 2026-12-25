import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import type { TomlValue } from '../../src/index.js';
import { parse, parseDocument, stringify, TomlDateTime, TomlParseError } from '../../src/index.js';

const testsDirPath = path.resolve(import.meta.dirname, '../fixtures/toml-test/tests');
const DATE_TIME_TYPES = {
  'local-date': 'date-local',
  'local-date-time': 'datetime-local',
  'local-time': 'time-local',
  'offset-date-time': 'datetime',
};

type TaggedValue = { type: string; value: string } | TaggedValue[] | { [key: string]: TaggedValue };

const validNames = new Set([...listNames('1.0.0', 'valid'), ...listNames('1.1.0', 'valid')]);
const invalidNames = listNames('1.1.0', 'invalid');

test('the fixtures are checked out', () => {
  expect(validNames.size).toBeGreaterThan(200);
  expect(invalidNames.length).toBeGreaterThan(400);
});

describe('valid', () => {
  test.each([...validNames])('%s', (name) => {
    const text = decode(fs.readFileSync(toPath(name)));
    const expected = JSON.parse(fs.readFileSync(toPath(name).replace(/toml$/, 'json'), 'utf8')) as TaggedValue;
    const value = parse(text, { integersAsBigInt: true });
    expect(tag(value)).toEqual(normalizeExpected(expected));

    // What `stringify` writes keeps every type, including the difference between integers and floats.
    const written = stringify(value, { numbersAsFloat: true });
    expect(tag(parse(written, { integersAsBigInt: true }))).toEqual(normalizeExpected(expected));

    expect(String(parseDocument(text))).toBe(text);
  });
});

describe('invalid', () => {
  test.each(invalidNames)('%s', (name) => {
    const bytes = fs.readFileSync(toPath(name));
    let text: string;
    try {
      text = decode(bytes);
    } catch {
      // The input is not UTF-8, so that it cannot become a string to parse.
      return;
    }
    expect(() => parse(text)).toThrow(TomlParseError);
  });
});

function listNames(version: string, kind: string): string[] {
  const list = fs.readFileSync(path.join(testsDirPath, `files-toml-${version}`), 'utf8');
  return list.split('\n').filter((name) => name.startsWith(`${kind}/`) && name.endsWith('.toml'));
}

function toPath(name: string): string {
  return path.join(testsDirPath, name);
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

function tag(value: TomlValue): TaggedValue {
  if (Array.isArray(value)) return value.map(tag);
  if (value instanceof TomlDateTime) {
    return { type: DATE_TIME_TYPES[value.kind], value: normalizeFraction(value.text) };
  }
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, tag(child)]));
  }
  if (typeof value === 'bigint') return { type: 'integer', value: String(value) };
  if (typeof value === 'number') return { type: 'float', value: String(value) };
  if (typeof value === 'boolean') return { type: 'bool', value: String(value) };
  return { type: 'string', value };
}

function normalizeExpected(expected: TaggedValue): TaggedValue {
  if (Array.isArray(expected)) return expected.map(normalizeExpected);
  const { type, value } = expected as { type: unknown; value: unknown };
  if (typeof type === 'string' && typeof value === 'string') {
    if (type === 'float') return { type, value: String(Number(value.replace(/inf$/, 'Infinity'))) };
    return { type, value: type.includes('date') || type.includes('time') ? normalizeFraction(value) : value };
  }
  return Object.fromEntries(
    Object.entries(expected as Record<string, TaggedValue>).map(([key, child]) => [key, normalizeExpected(child)])
  );
}

function normalizeFraction(text: string): string {
  return text.replace(/(\.\d*?)0+(?=\D|$)/, '$1').replace(/\.(?=\D|$)/, '');
}
