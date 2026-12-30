import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, expect, test } from 'vitest';

const rootDirPath = path.resolve(import.meta.dirname, '../..');
const consumerDirPath = path.join(rootDirPath, '.tmp/test-package');

const PROGRAM = `
const document = parseDocument('a.b = 1 # c');
document.setIn(['a', 'b'], new TomlDateTime('07:32'));
process.stdout.write(String(document) + '|' + stringify(parse(String(document))));
try {
  parse('a');
} catch (error) {
  process.stdout.write(String(error instanceof TomlParseError));
}
`;
const PROGRAM_OUTPUT = 'a.b = 07:32:00 # c|[a]\nb = 07:32:00 # c\ntrue';

beforeAll(() => {
  const packageDirPath = path.join(consumerDirPath, 'node_modules/@willbooster/toml');
  fs.rmSync(consumerDirPath, { force: true, recursive: true });
  fs.mkdirSync(packageDirPath, { recursive: true });
  // Without it, the package name resolves to this repository's own package.json instead of the packed files.
  fs.writeFileSync(path.join(consumerDirPath, 'package.json'), '{"type":"module"}');
  run('bun', ['run', 'build'], rootDirPath);
  run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', path.join(consumerDirPath, 'package.tgz')], rootDirPath);
  run('tar', ['-xzf', 'package.tgz', '-C', packageDirPath, '--strip-components=1'], consumerDirPath);
}, 120_000);

afterAll(() => {
  fs.rmSync(consumerDirPath, { force: true, recursive: true });
});

test.each(['node', 'bun'])('the published package runs in %s as ESM and CommonJS', (runtime) => {
  const names = '{ parse, parseDocument, stringify, TomlDateTime, TomlParseError }';
  fs.writeFileSync(path.join(consumerDirPath, 'main.mjs'), `import ${names} from '@willbooster/toml';${PROGRAM}`);
  fs.writeFileSync(path.join(consumerDirPath, 'main.cjs'), `const ${names} = require('@willbooster/toml');${PROGRAM}`);
  expect(run(runtime, ['main.mjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
  expect(run(runtime, ['main.cjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
});

test.each([
  ['node', ['--expose-gc']],
  ['bun', []],
])(
  'a string kept from a document does not hold the text in %s',
  (runtime, options) => {
    fs.writeFileSync(
      path.join(consumerDirPath, 'memory.mjs'),
      `import { parse } from '@willbooster/toml';
const collectGarbage = globalThis.gc ?? (() => Bun.gc(true));
const kept = [];
function keep(index) {
  const text = Buffer.from(\`a = "a string of some length"\\nb = \${index}\\n\${'# comment\\n'.repeat(20_000)}\`).toString();
  kept.push(parse(text).a);
}
function measure() {
  collectGarbage();
  return process.memoryUsage().heapUsed;
}
// Compiled code can treat strings in another way than interpreted code.
for (let i = 0; i < 20; i++) keep(i);
const before = measure();
// Garbage collectors may keep a few of the texts for a while, so the average is over many.
for (let i = 0; i < 400; i++) keep(i);
process.stdout.write(String((measure() - before) / (kept.length - 20)));
`
    );
    expect(Number(run(runtime, [...options, 'memory.mjs'], consumerDirPath))).toBeLessThan(20_000);
  },
  60_000
);

test('the published types describe the values', () => {
  fs.writeFileSync(
    path.join(consumerDirPath, 'types.ts'),
    `import type { TomlPath, TomlTable, TomlValue } from '@willbooster/toml';
import { parse, parseDocument, stringify } from '@willbooster/toml';

interface Config {
  name?: string;
}
declare const config: Config;
declare const path: TomlPath;

export const table: TomlTable = parse('a = 1', { integersAsBigInt: true });
export const casted = parse('name = "a"') as Config;
export const text: string = stringify(config, { numbersAsFloat: true });
export const value: TomlValue | undefined = parseDocument('').getIn(path);
parseDocument('').set('a', ['b'], { comments: ['c', undefined] });
// @ts-expect-error -- The value may be missing.
export const missing: TomlValue = parseDocument('').get('a');
`
  );
  typeCheck('types.ts');
});

test('the source uses only standard ECMAScript APIs', () => {
  typeCheck(path.join(rootDirPath, 'src/index.ts'));
});

function typeCheck(filePath: string): void {
  fs.writeFileSync(
    path.join(consumerDirPath, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        types: [],
        lib: ['es2024'],
        target: 'es2024',
        module: 'nodenext',
      },
      files: [filePath],
    })
  );
  run('bun', ['check', '--no-script', '--project', 'tsconfig.json'], consumerDirPath);
}

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}
