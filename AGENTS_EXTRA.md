## Maintenance Scope

This package parses, stringifies, and edits TOML while keeping comments and formatting. Keep these properties:

- No runtime dependencies, and only a few devDependencies: the package exists to reduce npm supply-chain risk.
- Only standard ECMAScript APIs, so that it runs in Node.js, Bun, browsers, and Cloudflare Workers.
- Parsing takes time linear in the input size.
- Malformed input throws an error with its position instead of being guessed at.
- Reading accepts TOML 1.1, and writing uses only syntax that is also valid in TOML 1.0.
- `stringify` writes the comments back that `parse` found. They are in a `WeakMap`, so that values get no extra properties. Every comment is written exactly once for each place that holds its table or array, writing a result again changes nothing, and a comment never moves to another element. The rules on where comments go match `@willbooster/jsonc`.
- Values that `parse` returns do not keep the text in memory: strings are cut from copies of short parts of it.
- An edit changes only the text that it needs to. The methods `has`, `get`, `set`, `delete`, their `In` variants, `toJS`, and `toString`, and the rule that a comment on the line of a value or directly above it belongs to the value, match `@willbooster/jsonc`.
- `test/fixtures/toml-test` is pinned to a release tag. To update it, check out a newer tag and fix what its cases report.
