#!/usr/bin/env node
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { RULES, lint, loadConfig } from "../src/index.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const HELP = `agentlint ${VERSION}
Lint the instruction files AI coding agents read: AGENTS.md, CLAUDE.md, GEMINI.md,
.cursorrules, .cursor/rules/*.mdc, .windsurfrules, .clinerules, .github/copilot-instructions.md

Usage: agentlint [dir] [options]

Options:
  --format <f>       stylish (default) | json | github
  --max-tokens <n>   Warn when a file is larger than ~n tokens (default 6000)
  --strict           Exit with code 1 on warnings too
  --quiet            Only report errors
  --list             Just list the instruction files found, with token estimates
  --rules            Print every rule and exit
  -v, --version      Print version
  -h, --help         Show this help

Config: .agentlintrc.json or "agentlint" in package.json
  { "maxTokens": 4000, "rules": { "duplicate-line": "off", "too-long": "error" }, "ignore": ["examples/**"] }

Exit codes: 0 clean, 1 problems found, 2 usage error`;

const COLORS = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (COLORS ? `\x1b[${code}m${s}\x1b[0m` : s);
const SEV = { error: (s) => c(31, s), warning: (s) => c(33, s), info: (s) => c(36, s) };

function parseArgs(argv) {
  const o = { dir: ".", format: "stylish", strict: false, quiet: false, list: false, maxTokens: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) usage(`missing value for ${a}`);
      return v;
    };
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "-v" || a === "--version") o.version = true;
    else if (a === "--format" || a === "-f") o.format = val();
    else if (a === "--max-tokens") o.maxTokens = Number(val());
    else if (a === "--strict") o.strict = true;
    else if (a === "--quiet") o.quiet = true;
    else if (a === "--list") o.list = true;
    else if (a === "--rules") o.rules = true;
    else if (a.startsWith("-")) usage(`unknown option ${a}`);
    else o.dir = a;
  }
  if (!["stylish", "json", "github"].includes(o.format)) usage(`unknown format "${o.format}"`);
  if (o.maxTokens !== undefined && !(o.maxTokens > 0)) usage("--max-tokens must be a positive number");
  return o;
}

function usage(msg) {
  process.stderr.write(`agentlint: ${msg}\nRun "agentlint --help" for usage.\n`);
  process.exit(2);
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) return void console.log(HELP);
  if (o.version) return void console.log(VERSION);
  if (o.rules) {
    for (const [name, r] of Object.entries(RULES)) console.log(`${name.padEnd(20)} ${r.severity.padEnd(8)} ${r.description}`);
    return;
  }

  const root = resolve(o.dir);
  let result;
  try {
    const cfg = loadConfig(root);
    if (o.maxTokens) cfg.maxTokens = o.maxTokens;
    result = lint(root, cfg);
  } catch (e) {
    usage(e.message);
  }

  if (o.quiet) {
    for (const f of result.files) f.findings = f.findings.filter((x) => x.severity === "error");
    result.counts.warning = 0;
    result.counts.info = 0;
  }

  if (o.list) {
    if (!result.files.length) console.log("No agent instruction files found.");
    for (const f of result.files) console.log(`${f.file.padEnd(50)} ${f.kind.padEnd(14)} ~${f.tokens} tokens`);
    return;
  }

  if (o.format === "json") {
    console.log(JSON.stringify(result, null, 2));
  } else if (o.format === "github") {
    for (const f of result.files) {
      for (const x of f.findings) {
        const level = x.severity === "error" ? "error" : x.severity === "warning" ? "warning" : "notice";
        const msg = `${x.message} (${x.rule})`.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
        console.log(`::${level} file=${f.file},line=${x.line},col=${x.column},title=agentlint::${msg}`);
      }
    }
    summary(result);
  } else {
    if (!result.files.length) {
      console.log("No agent instruction files found (AGENTS.md, CLAUDE.md, .cursorrules, ...).");
      return;
    }
    for (const f of result.files) {
      if (!f.findings.length) continue;
      console.log(`\n${c(4, f.file)}`);
      for (const x of f.findings) {
        const pos = `${x.line}:${x.column}`.padEnd(7);
        console.log(`  ${c(2, pos)} ${SEV[x.severity](x.severity.padEnd(7))} ${x.message}  ${c(2, x.rule)}`);
      }
    }
    summary(result);
  }

  const failed = result.counts.error > 0 || (o.strict && result.counts.warning > 0);
  process.exitCode = failed ? 1 : 0;
}

function summary(result) {
  const { error, warning, info } = result.counts;
  const n = result.files.length;
  const files = `${n} instruction file${n === 1 ? "" : "s"}`;
  if (error + warning + info === 0) {
    console.log(c(32, `\n✓ ${files} checked, no problems`));
  } else {
    const parts = [`${error} error${error === 1 ? "" : "s"}`, `${warning} warning${warning === 1 ? "" : "s"}`];
    if (info) parts.push(`${info} info`);
    console.log(`\n${error ? c(31, "✖") : c(33, "!")} ${parts.join(", ")} in ${files}`);
  }
}

main();
