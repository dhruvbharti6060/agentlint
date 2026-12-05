import { readdirSync, lstatSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Instruction files understood by AI coding agents, matched against repo-relative POSIX paths. */
export const KINDS = [
  { kind: "agents", test: (p) => /(^|\/)AGENTS\.md$/i.test(p) },
  { kind: "claude", test: (p) => /(^|\/)CLAUDE(\.local)?\.md$/i.test(p) || /^\.claude\/CLAUDE\.md$/i.test(p) },
  { kind: "gemini", test: (p) => /(^|\/)GEMINI\.md$/i.test(p) },
  { kind: "cursor-legacy", test: (p) => /(^|\/)\.cursorrules$/.test(p) },
  { kind: "cursor", test: (p) => /^\.cursor\/rules\/.+\.mdc?$/.test(p) },
  { kind: "windsurf", test: (p) => /(^|\/)\.windsurfrules$/.test(p) || /^\.windsurf\/rules\/.+\.md$/.test(p) },
  { kind: "copilot", test: (p) => p === ".github/copilot-instructions.md" || /^\.github\/instructions\/.+\.instructions\.md$/.test(p) },
  { kind: "cline", test: (p) => /(^|\/)\.clinerules$/.test(p) || /^\.clinerules\/.+\.md$/.test(p) },
];

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "target", "vendor", ".venv", "venv",
  "__pycache__", ".next", ".nuxt", "coverage", ".turbo", ".cache", ".idea",
]);

export function kindOf(relPosix) {
  for (const k of KINDS) if (k.test(relPosix)) return k.kind;
  return null;
}

/**
 * Walk `root` and return every agent instruction file found.
 * @param {string} root
 * @param {{ ignore?: string[], maxDepth?: number }} [opts]
 * @returns {{ path: string, rel: string, kind: string }[]}
 */
export function discover(root, opts = {}) {
  const ignore = (opts.ignore ?? []).map(globToRegExp);
  const maxDepth = opts.maxDepth ?? 8;
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      const rel = relative(root, full).split(sep).join("/");
      if (ignore.some((re) => re.test(rel))) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || depth >= maxDepth) continue;
        walk(full, depth + 1);
      } else if (e.isFile() || e.isSymbolicLink()) {
        const kind = kindOf(rel);
        if (kind && existsSync(full) && !lstatSync(full).isDirectory()) found.push({ path: full, rel, kind });
      }
    }
  };
  walk(root, 0);
  return found.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** Minimal glob: `**` any path, `*` any segment chars, `?` one char. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      re += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}(/.*)?$`);
}
