# @willbooster/toml

[![npm version](https://img.shields.io/npm/v/@willbooster/toml.svg)](https://www.npmjs.com/package/@willbooster/toml)
[![license](https://img.shields.io/npm/l/@willbooster/toml.svg)](https://www.npmjs.com/package/@willbooster/toml)
[![Test](https://github.com/WillBooster/toml/actions/workflows/test.yml/badge.svg)](https://github.com/WillBooster/toml/actions/workflows/test.yml)
[![semantic-release](https://img.shields.io/badge/%20%20%F0%9F%93%A6%F0%9F%9A%80-semantic--release-e10079.svg)](https://github.com/semantic-release/semantic-release)
[![wbfy](https://img.shields.io/badge/wbfy-22.24.0-1e90ff.svg)](https://github.com/WillBooster/shared/tree/main/packages/wbfy)

Zero-dependency TOML parser, stringifier, and editor written in TypeScript. Comments survive `parse` and `stringify`, and
the editor keeps formatting too. It runs in Node.js, Bun, browsers, and Cloudflare Workers.

[smol-toml](https://github.com/squirrelchat/smol-toml) is an established TOML library for JavaScript, and we are grateful
to its author, Cynthia Rey, and its contributors. It reads and writes `Temporal` objects and has more options, so choose
it when you need neither comments nor edits. This package is written from scratch and contains
no code from smol-toml, but we studied it, and its API guided ours. We also thank the authors of the
[TOML specification](https://toml.io/) and of [toml-test](https://github.com/toml-lang/toml-test). This package is tested
against smol-toml and toml-test.

## Support Scope

This package maintains only what WillBooster uses:

- It reads [TOML 1.1](https://toml.io/en/v1.1.0), which includes TOML 1.0, and writes only syntax that is also valid in
  TOML 1.0.
- Malformed input throws an error with its position. The parser never guesses.
- Parsing takes time linear in the length of the input, and tables and arrays may be nested up to 200 levels deep.
- There are no runtime dependencies.

Streaming, `Temporal` objects, and functions to read or change comments and syntax nodes are out of scope.

## Usage

```sh
npm install @willbooster/toml
```

```ts
import type { TomlTable } from '@willbooster/toml';
import { parse, parseDocument, stringify, TomlParseError } from '@willbooster/toml';

parse('[tools]\nbun = "1.5.0"\n');
// { tools: { bun: '1.5.0' } }

stringify({ name: 'a', tools: { bun: '1.5.0' } });
// 'name = "a"\n\n[tools]\nbun = "1.5.0"\n'

const document = parseDocument(`[tools]
bun = "1.4.0" # same as in CI

# Shared by all tasks
[env]
CI = "1"
`);
document.setIn(['tools', 'bun'], '1.5.0');
document.setIn(['tools', 'node'], '26.15.1');
document.deleteIn(['env', 'CI']);
String(document);
// [tools]
// bun = "1.5.0" # same as in CI
// node = "26.15.1"
//
// # Shared by all tasks
// [env]

try {
  parse('a = 1\nb = "');
} catch (error) {
  if (error instanceof TomlParseError) console.error(error.offset, error.line, error.column); // 10 2 5
}
```

### Values

| TOML                          | JavaScript                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| String, boolean, array, table | `string`, `boolean`, `Array`, plain object                                                      |
| Integer                       | `number`, or `bigint` beyond `Number.MAX_SAFE_INTEGER`; an error beyond the signed 64-bit range |
| Float                         | `number`                                                                                        |
| Date, time, or date-time      | `TomlDateTime`                                                                                  |

`TomlDateTime` is an immutable object with the `text` of the value, such as `1979-05-27T07:32:00.123456-07:00`, and its
`kind`: `offset-date-time`, `local-date-time`, `local-date`, or `local-time`. It keeps the offset and every digit of the
seconds, which a `Date` would lose. Use `new Date(value.text)` to get the instant of an `offset-date-time`, except for
leap seconds, which `Date` does not support, and `new TomlDateTime('07:32:00')` to create a value.

Every key, including `__proto__`, becomes an own property of a plain object.

JavaScript does not tell `1.0` from `1`, so a float without a fraction becomes an integer when it is written again. To
keep the difference, use both `parse(text, { integersAsBigInt: true })`, which returns every integer as a `bigint`, and
`stringify(table, { numbersAsFloat: true })`, which writes every `number` as a float. Edits of a document do not touch
the values that they do not change.

`stringify` and edits also take a `Date`, which becomes an `offset-date-time` in UTC, and skip keys whose value is
`undefined`. `null`, functions, class instances such as `Map`, strings with lone surrogates, and `undefined` in arrays
throw `TypeError`. An array longer than 80 characters is written with one element per line.

### Comments

`stringify` writes the comments back that `parse` found in the text:

```ts
const config = parse(`# Managed by the infrastructure team.

[tools]
# Same as in CI.
bun = "1.4.0"
node = "26.15.1" # LTS
`);
const tools = config.tools as TomlTable;
tools.bun = '1.5.0';
tools.deno = '3.1.0';
delete tools.node;
stringify(config);
// # Managed by the infrastructure team.
//
// [tools]
// # Same as in CI.
// bun = "1.5.0"
// deno = "3.1.0"
```

- The values are the same as without comments: they get no extra properties. The comments belong to the very objects and
  arrays that `parse` returned. A copy has none of its own: `structuredClone(config)` loses all comments, and
  `{ ...config }` loses those of the root table, while the tables and arrays inside keep theirs. Change the values in
  place to keep comments. A table or array that you put in two places is written with its comments in both.
- A comment on the same line as a key, table, or element, or above it, stays there when the value of the key changes, and
  is deleted with the key or element. This includes comments above it with a blank line in between, except at the top of
  the file: those stay there.
- Comments directly below the last key stay with its table when the file ends there or a blank line follows them.
  When every key becomes a child table header, these comments precede the headers so that a commented-out setting
  stays in its original table. Without a blank line before the next header, comments move with that header.
  Comments separated from the last table by a blank line at the end of the file stay at the end.
- When elements of an array are added, removed, or moved, each unchanged element keeps its comments, unless it repeats in
  the array before or after the change. Elements that repeat or are replaced lose their comments. Values are compared
  with `Object.is`, so dates, tables, and nested arrays match by identity. Restoring the original sequence restores its
  comments, including those on repeated values.
- `stringify` writes its own formatting. It puts the keys of a table before its child tables, and writes inline tables
  and arrays of them with headers. Comments move along, and those without a place in the new form, such as in an inline
  table that is an element among other values, go above the element. Blank lines stay only next to comments.

To keep the formatting as well, or the comments of repeated elements, use `parseDocument`.

### `parseDocument(text)`

| Method                                                      | Description                                                             |
| ----------------------------------------------------------- | ----------------------------------------------------------------------- |
| `toString()`                                                | Returns the text. Without edits, it is exactly the input.               |
| `toJS()`                                                    | Returns the values that `parse` returns for the text, without comments. |
| `has(key)`, `hasIn(path)`                                   | Tells whether there is a value.                                         |
| `get(key)`, `getIn(path)`                                   | Returns a plain JavaScript value, or `undefined` if there is none.      |
| `set(key, value, options?)`, `setIn(path, value, options?)` | Changes or adds a value. `setIn` creates the missing tables on the way. |
| `delete(key)`, `deleteIn(path)`                             | Deletes a value and returns whether there was one.                      |

A path is an array of keys and array indices, such as `['fmt', 'overrides', 0, 'files']`. It works for every way to write
a table: headers, dotted keys, inline tables, and arrays of tables.

Setting a value changes only what differs from the current one, at any depth, and a value equal to the current one
changes nothing:

- A new key goes behind the last key of its table, above the blank lines and comments that follow. A table without a
  header of its own gets one at the end of the file, or at the end of the table around it in an array of tables.
- A new table is written with headers if the path is a single key. With a longer path, it becomes an inline table, as in
  `key = { a = 1 }`. A new element of an array of tables gets a `[[header]]`.
- What `key = value` holds is replaced in its place. A table in another form is changed where it is. If that form cannot
  hold the new value, such as dotted keys for an empty table or `[[key]]` for a single table, it is deleted and written
  like a new one.
- Equal elements of an array keep their text and comments, even when they move, unless their value repeats. The other new
  elements replace the old ones at the same index if the part between the equal elements at both ends of the array keeps
  its length. If not, they replace the old ones between two equal elements that stay in order if as many are added there
  as removed. Otherwise, the old ones are deleted and the new ones inserted. This holds for arrays of tables too.
- The length of an array as the last index appends an element. An element of an array of tables can only be a table: set
  the whole array to write other values, which deletes the comments in its tables.
- New text follows the indentation around it and uses the kind of line break (LF or CRLF) that the file uses first.

A comment belongs to a key, table, or element if it is on the same line, or on the lines directly above. It stays there
when neighbors change, and is deleted with it. Deleting the last key of a table that has no header, such as `a` in
`a.b = 1`, deletes the table too, and so does deleting the last table of an array of tables.

Setting a whole array throws `TypeError` if comments are on or between the elements that change, and one of their values
stays in the array but repeats before or after the edit, because it is unclear which of the equal elements to keep. Set
or delete single elements by their indices instead. Setting `comments` in an existing `[[array of tables]]` throws
`TypeError` too.

When several elements share a line, comments directly above belong to the first element and a trailing comment belongs
to the last. A comment after the opening bracket stays with the array.

Replacing a single item works in every array and inline table. Adding, moving, or deleting items and setting comments
work in single-line and multiline arrays, including arrays where items share lines with each other or with brackets.
If there is a line break between elements or next to a bracket, these edits put each element on its own line. Line
breaks inside an element do not count. For inline tables, use one line or give each brace and each item its own line.
In both arrays and inline tables, these edits throw `TypeError` if a line break separates an item from its comma.

An edit that throws leaves the document as it was. Each changed key takes time linear in the length of the text, and so
does each added, moved, or deleted table, so generate long files with `stringify` instead of adding key by key.

To write comments after the elements of an array, pass them in the same order. The array is then written with one element
per line:

```ts
document.setIn(['providers', 'age', 'recipients'], ['age1x', 'age1y'], { comments: ['Alice', 'Bob'] });
// [providers.age]
// recipients = [
//   "age1x", # Alice
//   "age1y", # Bob
// ]
```

`undefined` keeps the comment that an element has, and an empty string removes it.

## Migrating from smol-toml

| smol-toml                                       | @willbooster/toml                                          |
| ----------------------------------------------- | ---------------------------------------------------------- |
| `parse(text)`                                   | `parse(text)`                                              |
| `parse(text, { integersAsBigInt: 'asNeeded' })` | `parse(text)`, which returns large integers as `bigint`    |
| `stringify(value, { numbersAsFloat: true })`    | The same                                                   |
| `TomlError`                                     | `TomlParseError`, which has an `offset` and no `codeblock` |
| `TomlDate`, which extends `Date`                | `TomlDateTime`, which does not                             |

- Malformed dates that smol-toml 1.9.1 accepts, such as `1979-05-:7`, throw, and so do integers beyond 64 bits.
- `stringify` writes the comments that `parse` found, and long arrays with one element per line.
- `stringify` throws on `null` instead of skipping the key, and on lone surrogates in strings instead of replacing them.

## Development

```sh
mise install
git submodule update --init
bun install --frozen-lockfile
bun run verify
bun run test
```

`test/fixtures/toml-test` is a submodule under
[its own license](https://github.com/toml-lang/toml-test/blob/master/LICENSE). It is not a part of the npm package.
