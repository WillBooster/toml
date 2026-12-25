import { expect, test, vi } from 'vitest';

import { parse, parseDocument, stringify } from '../../src/index.js';

const SCALE = 10;

// On a busy machine, all attempts together take longer than the default timeout.
vi.setConfig({ testTimeout: 120_000 });

test.each<[string, (size: number) => string]>([
  ['many pairs', (size) => createLines(size, (i) => `key${i} = "a" # b\r`)],
  ['many tables', (size) => createLines(size, (i) => `[a.b${i}]\nc = 1.5`)],
  ['many tables in an array', (size) => createLines(size, () => '[[a.b]]\nc.d = 1979-05-27')],
  ['a long array', (size) => `a = [${'1, # b\n'.repeat(size)}]`],
  ['a long inline table', (size) => `a = {${createLines(size, (i) => `b${i} = 1,`)}}`],
  ['many escape sequences', (size) => `a = "${String.raw`\n`.repeat(size)}"`],
  ['many quotes in a string', (size) => `a = """${'""\\\n'.repeat(size)}"""`],
  ['an unterminated string', (size) => `a = """${String.raw`""\ `.repeat(size)}`],
  ['much whitespace', (size) => `a = [${' '.repeat(size * 5)}${'\n'.repeat(size * 5)}x`],
  ['many blank lines and comments', (size) => '\n\n# a\n'.repeat(size)],
  ['a long decimal integer', (size) => `a = ${'9'.repeat(size * 5)}`],
  ['a long hexadecimal integer', (size) => `a = 0x${'0'.repeat(size * 5)}20000000000001`],
  ['a long malformed number', (size) => `a = ${'1_'.repeat(size * 5)}`],
  ['a long malformed date-time', (size) => `a = 1979-05-27T07:32:00.${'0'.repeat(size * 5)}x`],
  ['an error after many lines', (size) => `${'\n'.repeat(size * 5)}=`],
])('parses %s in linear time', (_, createInput) => {
  expectLinearTime(createInput, parseIgnoringErrors);
});

test('stringifies in linear time', () => {
  expectLinearTime(
    (size) => ({ a: Array.from({ length: size }, (_, i) => ({ b: `"${i}`, c: { d: [i] } })) }),
    stringify
  );
});

test.each<[string, (size: number) => string]>([
  ['elements', (size) => `a = [\n${createLines(size, (i) => `# ${i}\n${i}, # ${i}`)}]`],
  ['keys', (size) => createLines(size, (i) => `\n# ${i}\na${i} = 1 # ${i}`)],
  ['keys of an inline table', (size) => `a = [1, {\n${createLines(size, (i) => `# ${i}\n\na${i} = 1,`)}}]`],
  ['the end of the file', (size) => `a = 1\n${createLines(size, (i) => `\n# ${i}`)}`],
])('writes back comments at %s in linear time', (_, createInput) => {
  expectLinearTime(createInput, (input) => stringify(parse(input)));
});

test.each<[string, (size: number) => string, unknown]>([
  ['a long array', (size) => `a = [\n${createLines(size, (i) => `  ${i}, # ${i}`)}]`, ['b']],
  ['many tables', (size) => `${createLines(size, (i) => `[a.b${i}]\n`)}`, 1],
  ['many blank lines', (size) => `a = 1${'\n'.repeat(size)}`, 'b'],
])('edits %s in linear time', (_, createInput, value) => {
  expectLinearTime(createInput, (input) => {
    const document = parseDocument(input);
    document.set('a', value);
    document.delete('a');
  });
});

test.each<[string, (index: number) => number]>([
  ['different', (index) => index],
  ['equal', () => 1],
])('sets a long array of %s elements in linear time', (_, createItem) => {
  expectLinearTime(
    (size) => Array.from({ length: size }, (_, i) => createItem(i)),
    (items) => {
      const document = parseDocument(`a = [${items.join(',')}]`);
      document.set('a', ['b', ...items.toReversed(), 'b'], { comments: ['c'] });
    }
  );
});

function createLines(size: number, createLine: (index: number) => string): string {
  return Array.from({ length: size }, (_, i) => `${createLine(i)}\n`).join('');
}

function parseIgnoringErrors(input: string): void {
  try {
    parse(input);
  } catch {
    // Finding the position of an error must take linear time too.
  }
}

function expectLinearTime<T>(createInput: (size: number) => T, run: (input: T) => void): void {
  const size = 5000;
  const [small, large] = [createInput(size), createInput(size * SCALE)];
  run(small);
  const isLinear = (): boolean => {
    const [smallTime, largeTime] = [measure(() => run(small)), measure(() => run(large))];
    // Quadratic time would multiply the time by SCALE ** 2. The added milliseconds absorb timer and GC noise.
    return largeTime < (smallTime + 2) * SCALE * 2;
  };
  // Other processes can slow down some attempts, but quadratic time fails all of them.
  expect(Array.from({ length: 10 }).some(isLinear)).toBe(true);
}

/** The fastest of several runs in milliseconds of CPU time, which other processes disturb less than elapsed time. */
function measure(run: () => void): number {
  return Math.min(
    ...Array.from({ length: 5 }, () => {
      const start = process.cpuUsage();
      run();
      const { system, user } = process.cpuUsage(start);
      return (system + user) / 1000;
    })
  );
}
