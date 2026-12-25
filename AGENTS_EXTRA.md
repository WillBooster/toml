## Maintenance Scope

This package parses, stringifies, and edits TOML while keeping comments and formatting. Keep these properties:

- No runtime dependencies, and only a few devDependencies: the package exists to reduce npm supply-chain risk.
- Only standard ECMAScript APIs, so that it runs in Node.js, Bun, browsers, and Cloudflare Workers.
- Parsing takes time linear in the input size.
- Malformed input throws an error with its position instead of being guessed at.
- Reading accepts TOML 1.1, and writing uses only syntax that is also valid in TOML 1.0.
- An edit changes only the text that it needs to. `parseDocument` has the same method names and comment rules as `@willbooster/jsonc`; change both together.
- `test/fixtures/toml-test` is pinned to a release tag. To update it, check out a newer tag and fix what its cases report.
