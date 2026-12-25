import type { Random } from './random.js';

const KEYS = ['a', 'b', 'c', '"a"', "'b'", '"d e"', '1'];
const SCALARS = [
  '1',
  '-2',
  '0x1F',
  '9_007_199_254_740_993',
  '1.0',
  '-0.0',
  '1e3',
  'inf',
  'nan',
  'true',
  'false',
  '""',
  '"x"',
  "'y'",
  String.raw`"\u0041\n#"`,
  '"""\n[a]\n# no comment\n"""',
  "'''a\n\n]'''",
  '"]"',
  '"あ😀"',
  '1979-05-27',
  '07:32:00.5',
  '1979-05-27 07:32:00Z',
  '1979-05-27T07:32:00.123456-07:00',
];

/**
 * Returns TOML that uses every kind of layout. It can be invalid because keys and headers may repeat. Edits reject lists
 * with mixed line breaks.
 */
export function createToml(random: Random, hasMixedLists: boolean): string {
  let commentCount = 0;
  const createComment = (): string => `# comment ${commentCount++}.`;
  const pickSpace = (): string => random.pick(['', ' ', ' ', '  ', '\t']);
  const createKeys = (maxCount: number): string =>
    Array.from({ length: 1 + random.integer(maxCount) }, () => random.pick(KEYS)).join(random.pick(['.', '.', ' . ']));
  const createPair = (depth: number): string => `${createKeys(2)} = ${createValue(depth)}`;

  function createValue(depth: number): string {
    const kind = random.integer(depth > 2 ? 4 : 8);
    if (kind < 4) return random.pick(SCALARS);
    const isArray = kind < 7;
    const items = Array.from({ length: random.integer(4) }, () =>
      isArray ? createValue(depth + 1) : createPair(depth + 1)
    );
    const [opening, closing] = isArray ? ['[', ']'] : ['{', '}'];
    const hasLastComma = random.integer(2) === 0;
    const join = (createStart: () => string, createComma: () => string, createEnd: () => string): string =>
      items
        .map(
          (item, i) => createStart() + item + (i < items.length - 1 || hasLastComma ? createComma() : '') + createEnd()
        )
        .join('');

    const layout = random.integer(hasMixedLists ? 3 : 2);
    if (layout === 0)
      return opening + join(pickSpace, () => random.pick([',', ' ,']), pickSpace) + pickSpace() + closing;
    if (layout === 1) {
      const endLine = (): string => `${random.pick(['', '', '  ', ` ${createComment()}`])}\n`;
      const createLinesAbove = (): string =>
        random.pick(['', '', '\n', `  ${createComment()}\n`, `\n  ${createComment()}\n`, `  ${createComment()}\n\n`]);
      const body = join(
        () => `${createLinesAbove()}  `,
        () => random.pick([',', ',', ' ,']),
        endLine
      );
      return opening + endLine() + body + createLinesAbove() + random.pick(['', '  ']) + closing;
    }
    const createBreak = (): string =>
      random.pick(['', ' ', '\n  ', ` ${createComment()}\n  `, `\n\n  ${createComment()}\n  `]);
    return opening + join(createBreak, () => `${createBreak()},`, createBreak) + closing;
  }

  const createLine = (): string => {
    const kind = random.integer(12);
    const indent = random.pick(['', '', '', '  ']);
    const end = random.pick(['', '', '  ', ` ${createComment()}`]);
    if (kind < 6) return indent + createPair(0) + end;
    if (kind < 8) return `${indent}[${createKeys(3)}]${end}`;
    if (kind < 9) return `${indent}[[${createKeys(2)}]]${end}`;
    // A blank line on both sides keeps the comment from belonging to anything, so that no edit may delete it.
    if (kind < 10) return `\n# detached ${commentCount++}.\n`;
    return kind < 11 ? random.pick(['', '', '  ']) : indent + createComment();
  };
  const text =
    Array.from({ length: random.integer(12) }, createLine).join('\n') + random.pick(['', '\n', '\n', '\n\n']);
  return random.pick(['', '', '', '\uFEFF']) + (random.integer(4) === 0 ? text.replaceAll('\n', '\r\n') : text);
}
