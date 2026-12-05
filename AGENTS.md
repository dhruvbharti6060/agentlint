# agentlint

Zero-dependency Node.js CLI (ESM, Node 18+) that lints AI agent instruction files.

## Layout

- `bin/agentlint.js`: CLI, argument parsing and output formats
- `src/discover.js`: finds instruction files
- `src/rules.js`: every rule; each takes a parsed doc and returns findings
- `src/index.js`: `lint()` ties discovery, rules and config together
- `test/agentlint.test.js`: tests using `node:test`, each building a throwaway repo

## Working on it

- Run `npm test` before every commit.
- Run `npm run lint:self` to lint this file with the tool itself.
- No runtime dependencies. Keep it that way.
- New rules need an entry in `RULES`, a README row and tests for both a hit and a near-miss false positive.
- Prefer missing a problem over a false positive: people disable noisy linters.
