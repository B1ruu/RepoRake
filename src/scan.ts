import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  sep,
  isAbsolute,
} from "node:path";
import { fileURLToPath } from "node:url";

export const kinds = [
  "node_modules",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".parcel-cache",
  "__pycache__",
  "dist",
];
const skip = new Set([
  ".git",
  ".hg",
  ".svn",
  ".venv",
  "venv",
  ".pnpm-store",
  "system volume information",
]);
const xdgHome = process.env.XDG_DATA_HOME;
const xdgTrash =
  xdgHome && isAbsolute(xdgHome) ? join(xdgHome, "Trash") : undefined;

function isTrashDirectory(path: string) {
  const name = basename(path).toLowerCase();
  if (name === "$recycle.bin" || /^\.trash(?:es|-\d+)?$/.test(name))
    return true;
  if (name !== "trash") return false;
  const parent = dirname(path);
  return (
    (basename(parent) === "share" && basename(dirname(parent)) === ".local") ||
    (xdgTrash !== undefined && relative(xdgTrash, path) === "")
  );
}

function inTrash(path: string) {
  for (let dir = path; ; dir = dirname(dir)) {
    if (isTrashDirectory(dir)) return true;
    if (dir === dirname(dir)) return false;
  }
}
export interface Filters {
  only?: string[];
  minBytes?: number;
  before?: number;
}
export interface Candidate {
  path: string;
  kind: string;
  bytes: number;
  modified: number;
  blocked?: string;
  fingerprint: string;
}
export interface Report {
  root: string;
  items: Candidate[];
  issues: { path: string; code: string }[];
}

export function inside(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function gitProtection(path: string): string | undefined {
  // A missing Git executable must never look like an empty index.
  try {
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) {
        // Query each enclosing index from its own root. Match the complete
        // literal path even when the worktree and index disagree about case.
        const target = relative(dir, path).split(sep).join("/");
        const env = Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) => !key.toUpperCase().startsWith("GIT_"),
          ),
        );
        const tracked = execFileSync(
          "git",
          [
            "-C",
            dir,
            "-c",
            "core.fsmonitor=false",
            "ls-files",
            "--cached",
            "--",
            ":(top,icase,literal)" + target,
          ],
          {
            env,
            timeout: 5000,
            windowsHide: true,
            stdio: ["ignore", "pipe", "ignore"],
          },
        );
        if (tracked.length) return "contains Git-tracked files";
      }
      if (dirname(dir) === dir) return;
    }
  } catch {
    return "cannot check Git index";
  }
}

export function inspect(path: string, kind: string): Candidate | undefined {
  if (inTrash(path)) return;
  const parent = dirname(path);
  if (
    kind !== "__pycache__" &&
    !lstatSync(join(parent, "package.json"), {
      throwIfNoEntry: false,
    })?.isFile()
  )
    return;
  const top = lstatSync(path);
  if (!top.isDirectory() || top.isSymbolicLink()) return;
  const digest = createHash("sha256");
  const stack = [path];
  let bytes = 0,
    modified = top.mtimeMs;
  let blocked = kind === "dist" ? "review manually" : undefined;
  if (inside(path, realpathSync.native(process.cwd())))
    blocked = "contains working directory";
  const cliFile = fileURLToPath(import.meta.url);
  if (
    inside(path, cliFile) ||
    inside(path, process.execPath) ||
    path === join(dirname(dirname(cliFile)), "node_modules")
  )
    blocked = "contains running CLI";
  while (stack.length) {
    const current = stack.pop()!;
    const stat = lstatSync(current);
    digest.update(
      JSON.stringify([
        relative(path, current),
        stat.dev,
        stat.ino,
        stat.mode,
        stat.size,
        stat.mtimeMs,
        stat.ctimeMs,
      ]),
    );
    modified = Math.max(modified, stat.mtimeMs);
    if (stat.isSymbolicLink()) {
      if (kind === "__pycache__") blocked = "unexpected Python cache contents";
      continue;
    }
    if (stat.dev !== top.dev) throw new Error("Filesystem boundary");
    if (stat.isFile()) {
      bytes += stat.size;
      if (kind === "__pycache__" && !/\.py[co]$/i.test(current))
        blocked = "unexpected Python cache contents";
    } else if (stat.isDirectory()) {
      if (kind === "__pycache__" && current !== path)
        blocked = "unexpected Python cache contents";
      const entries = readdirSync(current);
      // A bare repository stores its metadata directly in its root.
      if (
        entries.includes("HEAD") &&
        entries.includes("objects") &&
        entries.includes("refs")
      ) {
        blocked = "contains a repository";
        continue;
      }
      if (isTrashDirectory(current)) {
        blocked = "contains system Trash";
        continue;
      }
      for (const entry of entries.sort()) {
        if ([".git", ".hg", ".svn"].includes(entry.toLowerCase())) {
          blocked = "contains a repository";
          continue;
        }
        stack.push(join(current, entry));
      }
    } else blocked = "special file";
  }
  blocked ??= gitProtection(path);
  return {
    path,
    kind,
    bytes,
    modified,
    blocked,
    fingerprint: digest.digest("hex"),
  };
}

export function scan(input: string, filters: Filters = {}): Report {
  const root = realpathSync.native(resolve(input));
  if (!lstatSync(root).isDirectory())
    throw new Error("Choose a directory to scan.");
  const report: Report = { root, items: [], issues: [] };
  if (inTrash(root)) return report;
  const issue = (path: string, error: unknown) =>
    report.issues.push({
      path,
      code: (error as NodeJS.ErrnoException).code ?? "UNREADABLE",
    });
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop()!;
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      const entries = readdirSync(dir, { withFileTypes: true });
      const hasPackage = entries.some(
        (e) => e.name === "package.json" && e.isFile(),
      );
      for (const entry of entries) {
        if (
          !entry.isDirectory() ||
          entry.isSymbolicLink() ||
          skip.has(entry.name.toLowerCase())
        )
          continue;
        const kind = entry.name;
        const path = join(dir, kind);
        if (isTrashDirectory(path)) continue;
        if (!kinds.includes(kind) || (kind === "dist" && !hasPackage)) {
          pending.push(path);
          continue;
        }
        // A module tree can contain thousands of nested module trees. Count it once.
        if (filters.only && !filters.only.includes(kind)) continue;
        try {
          const item = inspect(path, kind);
          if (
            item &&
            item.bytes >= (filters.minBytes ?? 0) &&
            item.modified <= (filters.before ?? Infinity)
          )
            report.items.push(item);
        } catch (error) {
          issue(path, error);
        }
      }
    } catch (error) {
      if (dir === root) throw error;
      issue(dir, error);
    }
  }
  report.items.sort(
    (a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path),
  );
  return report;
}
