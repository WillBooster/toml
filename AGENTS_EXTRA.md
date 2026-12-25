## Maintenance Scope

This package parses, stringifies, and edits TOML while keeping comments and formatting. Keep these properties:

- No runtime dependencies, and only a few devDependencies: the package exists to reduce npm supply-chain risk.
- Only standard ECMAScript APIs, so that it runs in Node.js, Bun, browsers, and Cloudflare Workers.
- Parsing takes time linear in the input size.
- Malformed input throws an error with its position instead of being guessed at.
