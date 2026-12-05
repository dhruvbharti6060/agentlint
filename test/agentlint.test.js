import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { lint, discover } from "../src/index.js";
import { looksLikePath, fenceMap } from "../src/rules.js";
import { globToRegExp } from "../src/discover.js";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "agentlint.js");

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "agentlint-"));
  for (const [p, content] of Object.entries(files)) {
    const full = join(root, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}
const rulesOf = (res, file) => res.files.find((f) => f.file === file).findings.map((f) => f.rule);
const run = (args, cwd) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });

test("discovers every supported instruction file and skips node_modules", () => {
  const root = repo({
    "AGENTS.md": "# a",
    "CLAUDE.md": "# c",
    "packages/web/AGENTS.md": "# nested",
    "GEMINI.md": "# g",
    ".cursorrules": "x",
    ".cursor/rules/style.mdc": "---\nalwaysApply: true\n---\nx",
    ".windsurfrules": "x",
    ".clinerules": "x",
    ".github/copilot-instructions.md": "x",
    ".github/instructions/ts.instructions.md": "x",
    "node_modules/pkg/AGENTS.md": "ignored",
    "docs/README.md": "not an instruction file",
  });
  const kinds = discover(root).map((f) => `${f.rel}:${f.kind}`);
  assert.deepEqual(kinds, [
    ".clinerules:cline",
    ".cursor/rules/style.mdc:cursor",
    ".cursorrules:cursor-legacy",
    ".github/copilot-instructions.md:copilot",
    ".github/instructions/ts.instructions.md:copilot",
    ".windsurfrules:windsurf",
    "AGENTS.md:agents",
    "CLAUDE.md:claude",
    "GEMINI.md:gemini",
    "packages/web/AGENTS.md:agents",
  ]);
});

test("clean repo has no findings", () => {
  const root = repo({
    "package.json": JSON.stringify({ scripts: { test: "x", lint: "x", build: "x" } }),
    "src/index.ts": "",
    "docs/arch.md": "",
    "AGENTS.md": "# Project\n\nRun `npm run lint` and `npm test` before committing.\nEntry point: `src/index.ts`. See [architecture](docs/arch.md).\n\n## Style\n\nUse tabs.\n",
  });
  const res = lint(root);
  assert.deepEqual(res.counts, { error: 0, warning: 0, info: 0 });
});

test("broken-path: code spans and links", () => {
  const root = repo({
    "src/a.ts": "",
    "AGENTS.md": [
      "Main file is `src/a.ts`, helpers in `src/helpers/` and config in `config/app.yml`.",
      "Read [the guide](docs/guide.md#setup) and [ok](src/a.ts).",
      "External [link](https://example.com) and [anchor](#x) are fine.",
    ].join("\n"),
  });
  const res = lint(root);
  const msgs = res.files[0].findings.filter((f) => f.rule === "broken-path").map((f) => `${f.line}:${f.message}`);
  assert.deepEqual(msgs, [
    '1:"src/helpers/" does not exist',
    '1:"config/app.yml" does not exist',
    '2:link target "docs/guide.md#setup" does not exist',
  ]);
});

test("broken-path: resolves relative to the file and to the repo root", () => {
  const root = repo({
    "packages/api/src/server.ts": "",
    "tsconfig.json": "{}",
    "packages/api/AGENTS.md": "Edit `src/server.ts`. Shared config: `tsconfig.json`. Up one: `../api/src/server.ts`.",
  });
  assert.deepEqual(rulesOf(lint(root), "packages/api/AGENTS.md"), []);
});

test("looksLikePath is conservative", () => {
  for (const yes of ["src/index.ts", "./scripts/", "../x", "./package.json", "a/b/c.py", "src/utils/", "infra/Dockerfile"]) assert.ok(looksLikePath(yes), yes);
  for (const no of [
    "npm run build", "next.js", "node.js", "useState()", "*.ts", "src/**/*.ts", "https://x.com/a.md",
    "@types/node", "$HOME/x.md", ".env", ".env.local", "<file>.ts", "foo", "x = 1", "--flag", "~/notes.md",
    "/etc/hosts.conf", "owner/repo", "feature/login", "C:/x.md", "{id}.json", "package.json", "basic.ts", "docs/", "Makefile",
  ]) assert.ok(!looksLikePath(no), no);
});

test("paths inside fenced code blocks are not checked", () => {
  const root = repo({ "AGENTS.md": "```bash\ncat `missing/file.ts`\n```\n" });
  assert.deepEqual(rulesOf(lint(root), "AGENTS.md"), []);
});

test("fenceMap handles nested/tilde fences", () => {
  assert.deepEqual(fenceMap(["a", "````md", "```js", "x", "```", "````", "b", "~~~", "y", "~~~"]), [
    false, true, true, true, true, true, false, true, true, true,
  ]);
});

test("broken-import: CLAUDE.md @imports", () => {
  const root = repo({
    "AGENTS.md": "# a\n\nshared",
    "CLAUDE.md": "@AGENTS.md\n@docs/missing.md\nMention @someone and @types/node and `@not/an/import.md` and me@example.com.\n@~/.claude/personal.md\n",
  });
  const f = lint(root).files.find((x) => x.file === "CLAUDE.md").findings.filter((x) => x.rule === "broken-import");
  assert.equal(f.length, 1);
  assert.match(f[0].message, /docs\/missing\.md/);
  assert.equal(f[0].line, 2);
});

test("missing-script: npm/pnpm/yarn/bun and make", () => {
  const root = repo({
    "package.json": JSON.stringify({ scripts: { build: "x", "test:unit": "x" } }),
    "Makefile": "build:\n\tgo build\n.PHONY: lint fmt\nlint fmt:\n\techo\nVAR := 1\n",
    "AGENTS.md": [
      "Run `npm run build`, `pnpm run test:unit`, `yarn run typecheck` and `bun run src/x.ts`.",
      "Then npm test.",
      "Make sure everything passes: `make build`, `make lint`, `make deploy`.",
      "```sh",
      "pnpm run e2e",
      "make fmt",
      "```",
    ].join("\n"),
  });
  const msgs = lint(root).files[0].findings.filter((f) => f.rule === "missing-script").map((f) => f.message);
  assert.deepEqual(msgs, [
    '"yarn run typecheck" but package.json has no "typecheck" script',
    '"npm test" but package.json has no "test" script',
    '"make deploy" but the Makefile has no "deploy" target',
    '"pnpm run e2e" but package.json has no "e2e" script',
  ]);
});

test("missing-script uses the nearest package.json for nested files", () => {
  const root = repo({
    "package.json": JSON.stringify({ scripts: { lint: "x" } }),
    "apps/web/package.json": JSON.stringify({ scripts: { dev: "x" } }),
    "apps/web/AGENTS.md": "Use `npm run dev`. Not `npm run lint`.",
  });
  const msgs = lint(root).files[0].findings.map((f) => f.message);
  assert.deepEqual(msgs, ['"npm run lint" but package.json has no "lint" script']);
});

test("secret detection, ignoring obvious placeholders", () => {
  const root = repo({
    "CLAUDE.md": [
      "key: AKIAIOSFODNN7EXAMPLA",
      "ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123",
      "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "placeholder sk-ant-xxxxxxxxxxxxxxxxxxxxxxxxxx",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
    ].join("\n"),
  });
  const lines = lint(root).files[0].findings.filter((f) => f.rule === "secret").map((f) => f.line);
  assert.deepEqual(lines, [1, 2, 3, 5]);
});

test("too-long respects maxTokens and config overrides", () => {
  const root = repo({ "AGENTS.md": "word ".repeat(2000) });
  assert.deepEqual(rulesOf(lint(root), "AGENTS.md"), []);
  assert.deepEqual(rulesOf(lint(root, { maxTokens: 1000 }), "AGENTS.md"), ["too-long"]);
  const res = lint(root, { maxTokens: 1000, rules: { "too-long": "error" } });
  assert.equal(res.counts.error, 1);
  assert.equal(lint(root, { maxTokens: 1000, rules: { "too-long": "off" } }).counts.warning, 0);
  assert.throws(() => lint(root, { rules: { "nope": "off" } }), /unknown rule/);
});

test("empty sections, placeholders and duplicates", () => {
  const root = repo({
    "AGENTS.md": [
      "# Guide",
      "## Testing",
      "## Style",
      "- Always use strict TypeScript everywhere",
      "TODO: write deploy steps",
      "- Always use strict TypeScript everywhere",
      "## Parent",
      "### Child",
      "content",
      "## Last",
    ].join("\n"),
  });
  const f = lint(root).files[0].findings.map((x) => `${x.line}:${x.rule}`);
  assert.deepEqual(f, ["2:empty-section", "5:placeholder", "6:duplicate-line", "10:empty-section"]);
});

test("out-of-sync between AGENTS.md and CLAUDE.md", () => {
  const diverged = repo({ "AGENTS.md": "# A\nuse pnpm", "CLAUDE.md": "# A\nuse npm" });
  assert.deepEqual(rulesOf(lint(diverged), "CLAUDE.md"), ["out-of-sync"]);

  const imported = repo({ "AGENTS.md": "# A\nuse pnpm", "CLAUDE.md": "@AGENTS.md\n\nClaude-specific: be brief." });
  assert.deepEqual(rulesOf(lint(imported), "CLAUDE.md"), []);

  const linked = repo({ "AGENTS.md": "# A\nuse pnpm" });
  let canLink = true;
  try {
    symlinkSync(join(linked, "AGENTS.md"), join(linked, "CLAUDE.md"));
  } catch {
    canLink = false; // Windows without developer mode
  }
  if (canLink) assert.deepEqual(rulesOf(lint(linked), "CLAUDE.md"), []);

  const copy = repo({ "AGENTS.md": "# A\nuse pnpm\n", "CLAUDE.md": "# A\nuse pnpm" });
  assert.match(lint(copy).files.find((f) => f.file === "CLAUDE.md").findings[0].message, /identical copy/);
});

test("cursor .mdc frontmatter", () => {
  const root = repo({
    ".cursor/rules/none.mdc": "Use tabs",
    ".cursor/rules/empty.mdc": "---\nglobs:\n---\nUse tabs",
    ".cursor/rules/ok.mdc": "---\ndescription: Styling rules\n---\nUse tabs",
    ".cursor/rules/always.mdc": "---\nalwaysApply: true\n---\nUse tabs",
  });
  const res = lint(root);
  assert.deepEqual(rulesOf(res, ".cursor/rules/none.mdc"), ["cursor-frontmatter"]);
  assert.deepEqual(rulesOf(res, ".cursor/rules/empty.mdc"), ["cursor-frontmatter"]);
  assert.deepEqual(rulesOf(res, ".cursor/rules/ok.mdc"), []);
  assert.deepEqual(rulesOf(res, ".cursor/rules/always.mdc"), []);
});

test("config file and ignore globs", () => {
  const root = repo({
    ".agentlintrc.json": JSON.stringify({ rules: { "broken-path": "warning" }, ignore: ["examples/**"] }),
    "AGENTS.md": "see `nope/x.ts`",
    "examples/demo/AGENTS.md": "see `also/missing.ts`",
  });
  const res = lint(root, undefined);
  assert.equal(res.files.length, 1);
  assert.deepEqual(res.counts, { error: 0, warning: 1, info: 0 });
  assert.ok(globToRegExp("examples/**").test("examples/demo/AGENTS.md"));
  assert.ok(!globToRegExp("examples/*.md").test("examples/a/b.md"));
});

test("CLI: exit codes and formats", () => {
  const bad = repo({ "AGENTS.md": "Edit `src/missing.ts`.\n\n## Empty\n" });
  let r = run([], bad);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /AGENTS\.md/);
  assert.match(r.stdout, /1:6 +error +"src\/missing\.ts" does not exist +broken-path/);
  assert.match(r.stdout, /1 error, 1 warning in 1 instruction file/);

  r = run(["--format", "github"], bad);
  assert.match(r.stdout, /^::error file=AGENTS\.md,line=1,col=6,title=agentlint::"src\/missing\.ts" does not exist \(broken-path\)$/m);
  assert.match(r.stdout, /^::warning file=AGENTS\.md,line=3/m);

  r = run(["--format", "json", "--quiet"], bad);
  const json = JSON.parse(r.stdout);
  assert.equal(json.files[0].findings.length, 1);

  const warnOnly = repo({ "AGENTS.md": "## Empty\n" });
  assert.equal(run([], warnOnly).status, 0);
  assert.equal(run(["--strict"], warnOnly).status, 1);

  const clean = repo({ "AGENTS.md": "# Hi\n\nBe nice." });
  r = run([], clean);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no problems/);

  assert.match(run(["--list"], clean).stdout, /AGENTS\.md +agents +~\d+ tokens/);
  assert.match(run(["--rules"], clean).stdout, /broken-path/);
  assert.equal(run(["--bogus"], clean).status, 2);
  assert.equal(run(["--format", "xml"], clean).status, 2);
  assert.match(run([], repo({ "README.md": "x" })).stdout, /No agent instruction files found/);
});

test("real-world false positives are avoided", () => {
  const root = repo({
    ".gitignore": "/.search-index/\ncoverage\n*.log\n",
    "crates/ty/resources/mdtest/generics/legacy/a.md": "",
    "AGENTS.md": [
      "Add cases under `generics/legacy/` when testing generics.",
      "Do not create flat files like `src/stream-text/openai.ts`.",
      "Source files: `kebab-case.ts`. Treat `state.json` as the API.",
      "Read `node_modules/next/dist/docs/` first. Builds go to `dist/index.js`.",
      "In production it reads `.search-index/` and writes `logs/app.log`.",
      "But `src/really/missing.ts` is a real problem.",
    ].join("\n"),
  });
  const msgs = lint(root).files[0].findings.map((f) => `${f.line}:${f.message}`);
  assert.deepEqual(msgs, ['6:"src/really/missing.ts" does not exist']);
});

test("folder paths without a trailing slash are checked when their first folder exists", () => {
  const root = repo({
    "packages/core/index.ts": "",
    "AGENTS.md": "Core lives in `packages/core`, UI in `packages/ui`. Upstream is `vercel/next.js` on branch `feature/login`.",
  });
  const msgs = lint(root).files[0].findings.map((f) => f.message);
  assert.deepEqual(msgs, ['"packages/ui" does not exist']);
});
