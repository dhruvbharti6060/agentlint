import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { discover } from "./discover.js";
import {
  RULES,
  checkCursorFrontmatter,
  checkDuplicates,
  checkEmptySections,
  checkImports,
  checkLength,
  checkPaths,
  checkPlaceholders,
  checkScripts,
  checkSecrets,
  checkSync,
  estimateTokens,
  fenceMap,
  gitignoreMatcher,
} from "./rules.js";

export { RULES, discover, estimateTokens };

/**
 * @typedef {"off"|"info"|"warning"|"error"} Level
 * @typedef {{ maxTokens?: number, rules?: Record<string, Level>, ignore?: string[] }} Config
 * @typedef {{ rule: string, severity: "error"|"warning"|"info", message: string, line: number, column: number }} Finding
 * @typedef {{ file: string, kind: string, tokens: number, findings: Finding[] }} FileResult
 */

export const DEFAULT_CONFIG = Object.freeze({ maxTokens: 6000, rules: {}, ignore: [] });

/** Load `.agentlintrc.json` (or the `agentlint` key in package.json) from `root`. */
export function loadConfig(root) {
  const rc = join(root, ".agentlintrc.json");
  if (existsSync(rc)) return { ...DEFAULT_CONFIG, ...JSON.parse(readFileSync(rc, "utf8")) };
  const pkg = join(root, "package.json");
  if (existsSync(pkg)) {
    try {
      const cfg = JSON.parse(readFileSync(pkg, "utf8")).agentlint;
      if (cfg) return { ...DEFAULT_CONFIG, ...cfg };
    } catch {
      /* ignore broken package.json */
    }
  }
  return { ...DEFAULT_CONFIG };
}

/**
 * Lint every agent instruction file under `root`.
 * @param {string} root
 * @param {Config} [config]
 * @returns {{ root: string, files: FileResult[], counts: { error: number, warning: number, info: number } }}
 */
export function lint(root, config = loadConfig(root)) {
  root = resolve(root);
  const cfg = { ...DEFAULT_CONFIG, ...config, rules: { ...(config.rules ?? {}) } };
  for (const r of Object.keys(cfg.rules)) {
    if (!(r in RULES)) throw new Error(`unknown rule "${r}" in config. Known rules: ${Object.keys(RULES).join(", ")}`);
  }
  const entries = discover(root, { ignore: cfg.ignore });
  const index = entries.length ? pathIndex(root) : [];
  const ignored = gitignoreMatcher(root);
  const docs = entries.map((e) => {
    const text = readFileSync(e.path, "utf8");
    const lines = text.split(/\r?\n/);
    return { ...e, root, text, lines, inFence: fenceMap(lines), index, ignored };
  });

  const byDoc = new Map(docs.map((d) => [d, []]));
  for (const d of docs) {
    byDoc.get(d).push(
      ...checkPaths(d),
      ...checkImports(d),
      ...checkScripts(d),
      ...checkSecrets(d),
      ...checkLength(d, cfg.maxTokens),
      ...checkEmptySections(d),
      ...checkPlaceholders(d),
      ...checkDuplicates(d),
      ...checkCursorFrontmatter(d),
    );
  }
  for (const { doc, finding } of checkSync(docs)) byDoc.get(doc).push(finding);

  const counts = { error: 0, warning: 0, info: 0 };
  const files = docs.map((d) => {
    const findings = byDoc
      .get(d)
      .map((f) => {
        const level = cfg.rules[f.rule];
        return level ? { ...f, severity: level } : f;
      })
      .filter((f) => f.severity !== "off")
      .sort((a, b) => a.line - b.line || a.column - b.column);
    for (const f of findings) counts[f.severity]++;
    return { file: d.rel, kind: d.kind, tokens: estimateTokens(d.text), findings };
  });
  return { root, files, counts };
}

const INDEX_SKIP = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", ".next", ".turbo", ".cache", "target", "dist", "build", "coverage"]);
const INDEX_LIMIT = 300_000;

/** Every file and folder in the repo (repo-relative, POSIX), used to resolve sub-project-relative paths. */
function pathIndex(root) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < INDEX_LIMIT) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory() && INDEX_SKIP.has(e.name)) continue;
      const full = join(dir, e.name);
      out.push(relative(root, full).split(sep).join("/"));
      if (e.isDirectory()) stack.push(full);
    }
  }
  return out;
}
