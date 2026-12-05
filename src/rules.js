import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, isAbsolute } from "node:path";

/**
 * @typedef {{ rule: string, severity: "error"|"warning"|"info", message: string, line: number, column: number }} Finding
 * @typedef {{ path: string, rel: string, kind: string, text: string, lines: string[], root: string, inFence: boolean[] }} Doc
 */

export const RULES = {
  "broken-path": { severity: "error", description: "A file or folder the instructions point to does not exist." },
  "broken-import": { severity: "error", description: "A CLAUDE.md @import points to a file that does not exist." },
  "missing-script": { severity: "error", description: "A package.json script or Makefile target the instructions tell the agent to run does not exist." },
  "secret": { severity: "error", description: "Something that looks like an API key, token or private key." },
  "too-long": { severity: "warning", description: "The file is long enough to eat a meaningful part of the agent's context window." },
  "out-of-sync": { severity: "warning", description: "Two root instruction files (e.g. AGENTS.md and CLAUDE.md) have different content and will drift." },
  "empty-section": { severity: "warning", description: "A heading with nothing under it." },
  "placeholder": { severity: "warning", description: "TODO / TBD / <placeholder> text left in instructions." },
  "duplicate-line": { severity: "info", description: "The same instruction appears more than once in a file." },
  "cursor-frontmatter": { severity: "warning", description: "A .cursor/rules .mdc file without description, globs or alwaysApply, so Cursor never applies it." },
};

// ------------------------------------------------------------------ helpers

/** Mark which lines are inside fenced code blocks. */
export function fenceMap(lines) {
  const out = new Array(lines.length).fill(false);
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      out[i] = true;
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && lines[i].trim() === m[1]) fence = null;
    } else if (m) {
      out[i] = true;
      fence = m[1];
    }
  }
  return out;
}

/** Skip YAML frontmatter at the top of a file. */
function frontmatterEnd(lines) {
  if (lines[0]?.trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) if (lines[i].trim() === "---") return i + 1;
  return 0;
}

const FILE_EXT =
  /\.(md|mdx|mdc|txt|json|jsonc|ya?ml|toml|ini|cfg|lock|ts|tsx|mts|cts|js|jsx|mjs|cjs|py|pyi|rs|go|java|kt|kts|swift|rb|php|cs|fs|cpp|cc|c|h|hpp|m|scala|sh|bash|zsh|ps1|css|scss|sass|less|html|vue|svelte|astro|sql|prisma|graphql|gql|proto|dockerfile|xml|gradle|tf|hcl|lua|dart|ex|exs|erl|clj|zig|nim|r|ipynb)$/i;
const KNOWN_BARE = new Set(["Dockerfile", "Makefile", "Justfile", "justfile", "Procfile", "Gemfile", "Rakefile", "LICENSE", "README", "CODEOWNERS"]);

/**
 * Decide if a code span or link target looks like a repo path worth checking.
 * Deliberately conservative: false positives make people turn linters off.
 */
export function looksLikePath(s) {
  if (!s || s.length > 200) return false;
  if (/[\s<>{}()[\]$*?|;,'"`=!]/.test(s)) return false; // commands, globs, templates, code
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return false; // urls, c:\, mailto:
  if (s.startsWith("@") || s.startsWith("~") || s.startsWith("-") || s.startsWith("#")) return false;
  if (isAbsolute(s)) return false;
  if (/^\.?env(\.|$)/i.test(s.split("/").pop() ?? "")) return false; // .env files are usually gitignored
  if (/(^|\/)\.{3}/.test(s)) return false;
  const last = s.replace(/\/$/, "").split("/").pop() ?? "";
  if (s.startsWith("./") || s.startsWith("../")) return true;
  // A bare name like `state.json` or `basic.ts` is usually a naming example or a file
  // somewhere else in the tree, not a pointer. Only check things that contain a folder.
  if (!s.replace(/\/$/, "").includes("/")) return false;
  if (s.endsWith("/")) return !/^\.+\/$/.test(s);
  return KNOWN_BARE.has(last) || FILE_EXT.test(last);
}

/** Lines that describe what NOT to do or give examples usually mention paths that shouldn't exist. */
const HYPOTHETICAL = /\b(do not|don't|never|avoid|instead of|rather than|no longer|deprecated|removed|renamed|e\.g\.|for example|such as|like this)\b/i;

const GENERATED_ROOTS = new Set([
  "node_modules", "dist", "build", "out", "target", "vendor", ".venv", "venv", "coverage",
  ".next", ".nuxt", ".turbo", ".cache", "__pycache__", ".git", "tmp", ".tmp",
]);

/** Parse the root .gitignore into matchers (good enough for the common cases). */
export function gitignoreMatcher(root) {
  const file = join(root, ".gitignore");
  if (!existsSync(file)) return () => false;
  const pats = [];
  for (let line of readFileSync(file, "utf8").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const anchored = line.startsWith("/") || line.replace(/\/$/, "").includes("/");
    const body = line.replace(/^\//, "").replace(/\/$/, "");
    let re = "";
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (ch === "*" && body[i + 1] === "*") { re += ".*"; i++; if (body[i + 1] === "/") i++; }
      else if (ch === "*") re += "[^/]*";
      else if (ch === "?") re += "[^/]";
      else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    pats.push(new RegExp(anchored ? `^${re}(/|$)` : `(^|/)${re}(/|$)`));
  }
  return (p) => pats.some((re) => re.test(p));
}

function exists(doc, target) {
  const clean = target.replace(/[#?].*$/, "");
  if (!clean) return true;
  const candidates = [resolve(dirname(doc.path), clean), resolve(doc.root, clean)];
  if (candidates.some((c) => existsSync(c))) return true;
  // Folders are often described relative to a sub-project ("add tests under `generics/legacy/`").
  // Accept the reference if some path in the repo ends with it.
  const suffix = clean.replace(/^\.\//, "").replace(/\/$/, "");
  if (!suffix.startsWith("../") && doc.index) {
    for (const p of doc.index) if (p === suffix || p.endsWith("/" + suffix)) return true;
  }
  return false;
}

/**
 * `packages/core` has no extension or trailing slash, but if `packages/` is a real folder
 * next to the instruction file (or at the repo root) it is clearly a path. This keeps
 * `owner/repo` or `feature/branch` out while still catching renamed folders.
 */
function rootedFolderPath(doc, s) {
  if (!/^[\w.-]+(\/[\w.@-]+)+$/.test(s) || /\.\./.test(s)) return false;
  const first = s.split("/")[0];
  return [dirname(doc.path), doc.root].some((base) => isDir(join(base, first)));
}

/** Paths that are generated, installed or gitignored can't be checked from a clean checkout. */
function unverifiable(doc, target) {
  const clean = target.replace(/^\.\//, "").replace(/[#?].*$/, "");
  const first = clean.split("/")[0];
  if (GENERATED_ROOTS.has(first)) return true;
  return doc.ignored ? doc.ignored(clean.replace(/\/$/, "")) : false;
}

function findPackageJson(startDir, root) {
  let dir = startDir;
  for (;;) {
    const p = join(dir, "package.json");
    if (existsSync(p)) return p;
    if (resolve(dir) === resolve(root)) return null;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function makeTargets(makefile) {
  const targets = new Set();
  for (const line of readFileSync(makefile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_./%-][A-Za-z0-9_ ./%-]*?)\s*:(?!=)/);
    if (m && !line.startsWith("\t")) for (const t of m[1].split(/\s+/)) if (t) targets.add(t);
  }
  return targets;
}

// ------------------------------------------------------------------ rules

/** @param {Doc} doc @returns {Finding[]} */
export function checkPaths(doc) {
  const out = [];
  const start = frontmatterEnd(doc.lines);
  for (let i = start; i < doc.lines.length; i++) {
    if (doc.inFence[i]) continue;
    const line = doc.lines[i];
    if (HYPOTHETICAL.test(line)) continue;
    // inline code spans
    for (const m of line.matchAll(/(`+)([^`]+?)\1/g)) {
      const target = m[2].trim();
      let candidate = looksLikePath(target) || rootedFolderPath(doc, target);
      // `vercel/next.js`, `vuejs/vue.js`: a GitHub repo, not a file, unless that folder exists here
      if (candidate && /^[\w-]+\/[a-z]+\.js$/i.test(target) && !rootedFolderPath(doc, target.replace(/\.js$/, ""))) candidate = false;
      if (candidate && !unverifiable(doc, target) && !exists(doc, target)) {
        out.push({ rule: "broken-path", severity: "error", line: i + 1, column: m.index + 1, message: `"${target}" does not exist` });
      }
    }
    // markdown links / images to relative targets
    for (const m of line.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const target = decodeURIComponentSafe(m[1]);
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#") || target.startsWith("/")) continue;
      if (!unverifiable(doc, target) && !exists(doc, target)) {
        out.push({ rule: "broken-path", severity: "error", line: i + 1, column: m.index + 1, message: `link target "${target}" does not exist` });
      }
    }
  }
  return out;
}

function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** CLAUDE.md supports `@path/to/file` imports. */
export function checkImports(doc) {
  if (doc.kind !== "claude") return [];
  const out = [];
  for (let i = frontmatterEnd(doc.lines); i < doc.lines.length; i++) {
    if (doc.inFence[i]) continue;
    const line = doc.lines[i].replace(/(`+)[^`]*?\1/g, (s) => " ".repeat(s.length));
    for (const m of line.matchAll(/(^|[\s(])@([^\s)`'"]+)/g)) {
      let target = m[2].replace(/[.,;:!?]+$/, "");
      if (target.startsWith("~/") || isAbsolute(target)) continue;
      const last = target.split("/").pop() ?? "";
      const isFileish = FILE_EXT.test(last) || KNOWN_BARE.has(last) || target.startsWith("./") || target.startsWith("../");
      if (!isFileish) continue; // @mentions, @scope/pkg, decorators
      if (!exists(doc, target)) {
        out.push({ rule: "broken-import", severity: "error", line: i + 1, column: m.index + m[1].length + 1, message: `@import "${target}" does not exist` });
      }
    }
  }
  return out;
}

const RUN_RE = /\b(npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)([A-Za-z0-9:_.\-/@]+)|\bnpm\s+(test|t)(?![\w:-])|\bmake\s+([A-Za-z0-9_./-]+)/g;

/** Only the code parts of a line: the whole line inside a fence, otherwise its inline code spans. */
function codeOf(doc, i) {
  if (doc.inFence[i]) return doc.lines[i];
  const line = doc.lines[i];
  let code = "";
  for (const m of line.matchAll(/(`+)([^`]+?)\1/g)) code += m[2] + "  ";
  return code;
}

/** Commands like `npm run lint` or `make test` that refer to scripts/targets that don't exist. */
export function checkScripts(doc) {
  const out = [];
  const pkgPath = findPackageJson(dirname(doc.path), doc.root);
  let scripts = null;
  if (pkgPath) {
    try {
      scripts = JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {};
    } catch {
      scripts = null;
    }
  }
  const makefile = [join(dirname(doc.path), "Makefile"), join(doc.root, "Makefile")].find((p) => existsSync(p));
  const targets = makefile ? makeTargets(makefile) : null;

  for (let i = frontmatterEnd(doc.lines); i < doc.lines.length; i++) {
    const line = doc.lines[i];
    for (const m of line.matchAll(RUN_RE)) {
      if (m[2] !== undefined) {
        if (!scripts) continue;
        const name = m[2].replace(/[.,;:]+$/, "");
        if (name.includes("/") || FILE_EXT.test(name)) continue; // `bun run src/x.ts` runs a file
        if (!(name in scripts)) {
          out.push({ rule: "missing-script", severity: "error", line: i + 1, column: m.index + 1, message: `"${m[1]} run ${name}" but package.json has no "${name}" script` });
        }
      } else if (m[3] !== undefined) {
        if (scripts && !("test" in scripts)) {
          out.push({ rule: "missing-script", severity: "error", line: i + 1, column: m.index + 1, message: `"npm test" but package.json has no "test" script` });
        }
      } else if (m[4] !== undefined) {
        if (!targets) continue;
        if (!codeOf(doc, i).includes(m[0])) continue; // "make sure ..." in prose
        const t = m[4].replace(/[.,;:]+$/, "");
        if (t.startsWith("-")) continue;
        if (!targets.has(t) && ![...targets].some((x) => x.includes("%"))) {
          out.push({ rule: "missing-script", severity: "error", line: i + 1, column: m.index + 1, message: `"make ${t}" but the Makefile has no "${t}" target` });
        }
      }
    }
  }
  return out;
}

const SECRET_PATTERNS = [
  ["AWS access key", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["GitHub token", /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI API key", /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["Stripe live key", /\b(sk|rk)_live_[A-Za-z0-9]{20,}/],
  ["private key", /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY( BLOCK)?-----/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];

export function checkSecrets(doc) {
  const out = [];
  doc.lines.forEach((line, i) => {
    for (const [name, re] of SECRET_PATTERNS) {
      const m = line.match(re);
      if (m && !/(x{6,}|\.\.\.|<|example|your[-_ ]?)/i.test(m[0])) {
        out.push({ rule: "secret", severity: "error", line: i + 1, column: (m.index ?? 0) + 1, message: `looks like ${/^[AEIOU]/.test(name) ? "an" : "a"} ${name}; agents send this file to an LLM on every request` });
        break;
      }
    }
  });
  return out;
}

export function checkLength(doc, maxTokens) {
  const tokens = estimateTokens(doc.text);
  if (tokens <= maxTokens) return [];
  return [{
    rule: "too-long",
    severity: "warning",
    line: 1,
    column: 1,
    message: `~${tokens.toLocaleString("en-US")} tokens (limit ${maxTokens.toLocaleString("en-US")}); it is loaded into context on every request, so trim it or split it into imported files`,
  }];
}

/** Rough token estimate (~4 characters per token for English/code). */
export function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

export function checkEmptySections(doc) {
  const out = [];
  const heads = [];
  doc.lines.forEach((l, i) => {
    if (doc.inFence[i]) return;
    const m = l.match(/^(#{1,6})\s+\S/);
    if (m) heads.push({ i, level: m[1].length });
  });
  heads.forEach((h, k) => {
    const next = heads[k + 1];
    const end = next ? next.i : doc.lines.length;
    const body = doc.lines.slice(h.i + 1, end).some((l) => l.trim() !== "");
    const hasChildren = next && next.level > h.level;
    if (!body && !hasChildren) {
      out.push({ rule: "empty-section", severity: "warning", line: h.i + 1, column: 1, message: `heading "${doc.lines[h.i].replace(/^#+\s*/, "")}" has no content` });
    }
  });
  return out;
}

export function checkPlaceholders(doc) {
  const out = [];
  doc.lines.forEach((line, i) => {
    if (doc.inFence[i]) return;
    const m = line.match(/\b(TODO|TBD|FIXME|XXX)\b|lorem ipsum|<(your|insert|add|replace)[-_ a-z]*>/i);
    if (m) out.push({ rule: "placeholder", severity: "warning", line: i + 1, column: (m.index ?? 0) + 1, message: `placeholder "${m[0]}" left in instructions` });
  });
  return out;
}

export function checkDuplicates(doc) {
  const out = [];
  const seen = new Map();
  doc.lines.forEach((line, i) => {
    if (doc.inFence[i]) return;
    const norm = line.replace(/^\s*([-*+]|\d+\.)\s+/, "").trim().toLowerCase();
    if (norm.length < 25 || /^#/.test(norm) || /^\|/.test(norm)) return;
    if (seen.has(norm)) {
      out.push({ rule: "duplicate-line", severity: "info", line: i + 1, column: 1, message: `same instruction as line ${seen.get(norm)}` });
    } else seen.set(norm, i + 1);
  });
  return out;
}

export function checkCursorFrontmatter(doc) {
  if (doc.kind !== "cursor" || !doc.rel.endsWith(".mdc")) return [];
  const end = frontmatterEnd(doc.lines);
  const fm = doc.lines.slice(1, Math.max(1, end - 1)).join("\n");
  const has = (k) => new RegExp(`^${k}\\s*:\\s*\\S`, "m").test(fm);
  if (end === 0) {
    return [{ rule: "cursor-frontmatter", severity: "warning", line: 1, column: 1, message: "no frontmatter; add description, globs or alwaysApply so Cursor knows when to use this rule" }];
  }
  const always = /^alwaysApply\s*:\s*true\b/m.test(fm);
  if (!always && !has("description") && !has("globs")) {
    return [{ rule: "cursor-frontmatter", severity: "warning", line: 1, column: 1, message: "frontmatter has no description, globs or alwaysApply: true, so this rule is never applied" }];
  }
  return [];
}

/**
 * Cross-file check: root AGENTS.md / CLAUDE.md / GEMINI.md / copilot-instructions with
 * diverging content. A CLAUDE.md that simply imports AGENTS.md, or a symlink, is fine.
 * @param {Doc[]} docs
 */
export function checkSync(docs) {
  const roots = docs.filter((d) => /^(AGENTS\.md|CLAUDE\.md|GEMINI\.md|\.github\/copilot-instructions\.md)$/i.test(d.rel));
  if (roots.length < 2) return [];
  const out = [];
  const real = (d) => {
    try {
      return realpathSync(d.path);
    } catch {
      return d.path;
    }
  };
  const norm = (t) => t.replace(/\r/g, "").replace(/\s+$/gm, "").trim();
  const base = roots.find((d) => /^AGENTS\.md$/i.test(d.rel)) ?? roots[0];
  for (const d of roots) {
    if (d === base) continue;
    if (real(d) === real(base)) continue;
    if (new RegExp(`(^|\\s)@\\.?/?${base.rel.replace(/\./g, "\\.")}\\b`, "i").test(d.text)) continue; // imports it
    if (d.text.includes(base.rel) && d.text.length < 600) continue; // short pointer file
    if (norm(d.text) === norm(base.text)) {
      out.push({ doc: d, finding: { rule: "out-of-sync", severity: "warning", line: 1, column: 1, message: `identical copy of ${base.rel}; replace with a symlink or "@${base.rel}" so they cannot drift` } });
    } else {
      out.push({ doc: d, finding: { rule: "out-of-sync", severity: "warning", line: 1, column: 1, message: `differs from ${base.rel}; agents reading different files will get different instructions. Keep one source and import it (e.g. "@${base.rel}")` } });
    }
  }
  return out;
}

export function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
