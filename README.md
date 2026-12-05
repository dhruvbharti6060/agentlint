<div align="center">

# agentlint

**ESLint for your AI agent instructions.**

Catches broken paths, renamed scripts, leaked API keys, bloat and drift in
`AGENTS.md` · `CLAUDE.md` · `GEMINI.md` · `.cursorrules` · `.cursor/rules` · `.windsurfrules` · `.clinerules` · `copilot-instructions.md`

[![CI](https://github.com/dhruvbharti6060/agentlint/actions/workflows/ci.yml/badge.svg)](https://github.com/dhruvbharti6060/agentlint/actions/workflows/ci.yml)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![Node](https://img.shields.io/badge/node-%3E%3D18-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

</div>

---

Your AI coding agent obeys its instruction file exactly. When that file says *"run `npm run test:unit`"* but the script was renamed last month, or *"the API lives in `src/server/`"* after someone moved it, the agent loses time, guesses, or confidently does the wrong thing. Nobody reviews these files, so they rot.

`agentlint` checks them the way a linter checks code: in a second, locally or in CI.

```console
$ npx github:dhruvbharti6060/agentlint

AGENTS.md
  21:3    error   "packages/ai" does not exist  broken-path
  363:6   error   "pnpm run lint:fixx" but package.json has no "lint:fixx" script  missing-script
  363:48  error   looks like an Anthropic API key; agents send this file to an LLM on every request  secret

CLAUDE.md
  1:1     warning differs from AGENTS.md; agents reading different files will get different instructions. Keep one source and import it (e.g. "@AGENTS.md")  out-of-sync

✖ 3 errors, 1 warning in 4 instruction files
```

## Quick start

```bash
# run it in any repo, no install
npx github:dhruvbharti6060/agentlint

# or install globally
npm install -g github:dhruvbharti6060/agentlint
agentlint
```

Zero dependencies. Node 18+. Works on macOS, Linux and Windows.

## What it checks

| Rule | Default | Catches |
|---|---|---|
| `broken-path` | error | File and folder paths (in `code spans` and links) that don't exist, e.g. after a refactor |
| `broken-import` | error | `@path/to/file` imports in CLAUDE.md that point nowhere |
| `missing-script` | error | `npm/pnpm/yarn/bun run <x>`, `npm test` and `make <x>` where the script or target doesn't exist, using the nearest package.json for monorepos |
| `secret` | error | API keys and tokens (OpenAI, Anthropic, AWS, GitHub, Google, Slack, Stripe, JWTs, private keys), which get sent to an LLM on every request |
| `too-long` | warning | Files over ~6,000 tokens (configurable): they're loaded into context every time and crowd out your code |
| `out-of-sync` | warning | AGENTS.md and CLAUDE.md (or GEMINI.md, Copilot) with different content, so each agent gets different rules |
| `cursor-frontmatter` | warning | `.cursor/rules/*.mdc` without `description`, `globs` or `alwaysApply`, which Cursor never applies |
| `empty-section` | warning | Headings with nothing under them |
| `placeholder` | warning | `TODO`, `TBD`, `<your-name>`, lorem ipsum left in |
| `duplicate-line` | info | The same instruction repeated in one file |

### Built to stay quiet

People turn off noisy linters, so every rule leans towards silence:

- Bare names like `` `basic.ts` `` or `` `state.json` `` are treated as examples, not pointers.
- Lines saying *don't*, *never*, *instead of*, *e.g.* or *for example* are skipped.
- `node_modules/`, `dist/`, `build/` and anything in `.gitignore` are skipped, since they don't exist in a clean checkout.
- Folders described relative to a sub-project (`` `generics/legacy/` ``) are matched anywhere in the repo.
- `vercel/next.js`, `@types/node` and `owner/repo` are recognised as names, not paths.
- Code inside fenced blocks isn't checked for paths, but *is* checked for scripts.

It reports zero false positives on the agent files of [openai/codex](https://github.com/openai/codex), [vercel/ai](https://github.com/vercel/ai) and [astral-sh/ruff](https://github.com/astral-sh/ruff). Rename one folder in those repos and it flags every stale reference.

## Use it in CI

### GitHub Action

```yaml
# .github/workflows/agentlint.yml
name: agentlint
on: [push, pull_request]
jobs:
  agentlint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: dhruvbharti6060/agentlint@v1.0.0
        with:
          strict: "false"     # "true" fails on warnings too
          # max-tokens: "4000"
          # path: "."
```

Problems show up as annotations on the pull request's changed lines.

### Anywhere else

```bash
npx github:dhruvbharti6060/agentlint --format json   # machine-readable
npx github:dhruvbharti6060/agentlint --strict        # warnings fail the build
```

Exit codes: `0` clean, `1` problems found, `2` usage error.

### pre-commit hook

```bash
# .git/hooks/pre-commit
npx -y github:dhruvbharti6060/agentlint --quiet || exit 1
```

## CLI

```
agentlint [dir] [options]

  --format <f>       stylish (default) | json | github
  --max-tokens <n>   Warn when a file is larger than ~n tokens (default 6000)
  --strict           Exit 1 on warnings too
  --quiet            Only report errors
  --list             List the instruction files found, with token estimates
  --rules            Print every rule
```

## Configuration

`.agentlintrc.json` in the repo root (or an `"agentlint"` key in package.json):

```json
{
  "maxTokens": 4000,
  "rules": {
    "duplicate-line": "off",
    "too-long": "error"
  },
  "ignore": ["examples/**", "vendor/**"]
}
```

Rule levels: `"off"`, `"info"`, `"warning"`, `"error"`.

## Files it understands

| File | Used by |
|---|---|
| `AGENTS.md` (any folder) | OpenAI Codex, Cursor, Jules, Amp, Zed, Factory, many others |
| `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md` | Claude Code |
| `GEMINI.md` | Gemini CLI |
| `.cursorrules`, `.cursor/rules/*.mdc` | Cursor |
| `.windsurfrules`, `.windsurf/rules/*.md` | Windsurf |
| `.clinerules`, `.clinerules/*.md` | Cline |
| `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md` | GitHub Copilot |

## Programmatic API

```js
import { lint } from "agentlint";

const { files, counts } = lint("/path/to/repo", { maxTokens: 4000 });
for (const f of files) for (const x of f.findings) console.log(f.file, x.line, x.rule, x.message);
```

## Tips for good agent files

- **Keep one source of truth.** Write `AGENTS.md`, and make `CLAUDE.md` a single line: `@AGENTS.md`.
- **Short beats complete.** Every token is re-read on every request. Link to docs instead of pasting them.
- **Commands must be copy-pasteable.** If the agent can't run what you wrote, it will guess.
- **Run agentlint in CI** so refactors that break instructions fail the PR that caused them.

## Contributing

Issues and PRs welcome, especially false positives and real-world cases a rule misses. See [AGENTS.md](AGENTS.md) for the layout. Run `npm test` before opening a PR.

## License

[MIT](LICENSE)
