/**
 * Persistent multi-repo registry for Keel ADE.
 * Tracks a default workspace folder plus any opened/imported git repositories
 * (inside or outside the workspace folder) in `<dataDir>/repos.json`.
 */

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  type Dirent,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { RepoRecord } from "@keel/protocol";

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  "node_modules",
  ".keel-worktrees",
  "dist",
  "build",
  "target",
  ".gradle",
  ".next",
  ".venv",
]);

interface PersistedRepoState {
  activeRepoId?: string;
  repos: RepoRecord[];
}

export function expandHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return trimmed;
}

export async function isGitRepository(dir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd: dir,
    });
    const top = stdout.trim();
    return top ? resolve(top) : null;
  } catch {
    return null;
  }
}

async function readCurrentBranch(repoRoot: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repoRoot,
    });
    const branch = stdout.trim();
    return branch || undefined;
  } catch {
    return undefined;
  }
}

function readRepoDescription(repoRoot: string): string | undefined {
  const cap = (s: string) => {
    const cleaned = s.replace(/\s+/g, " ").trim();
    return cleaned ? cleaned.slice(0, 120) : undefined;
  };
  try {
    const pkgPath = join(repoRoot, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { description?: unknown };
      if (typeof pkg.description === "string") {
        const hit = cap(pkg.description);
        if (hit) return hit;
      }
    }
  } catch {
    // ignore invalid package.json
  }
  for (const manifest of ["Cargo.toml", "pyproject.toml"]) {
    try {
      const path = join(repoRoot, manifest);
      if (!existsSync(path)) continue;
      const m = readFileSync(path, "utf8").match(/^\s*description\s*=\s*["']([^"']+)["']/m);
      if (m?.[1]) {
        const hit = cap(m[1]);
        if (hit) return hit;
      }
    } catch {
      // ignore
    }
  }
  try {
    const readmePath = join(repoRoot, "README.md");
    if (existsSync(readmePath)) {
      const lines = readFileSync(readmePath, "utf8").split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (
          !line ||
          line.startsWith("#") ||
          line.startsWith("!") ||
          line.startsWith("[!") ||
          line.startsWith("<") ||
          line.startsWith("```")
        ) {
          continue;
        }
        const hit = cap(line.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"));
        if (hit) return hit;
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

function normalizeAliases(raw: readonly string[] | undefined): string[] | undefined {
  if (!raw) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const clean = item.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.length > 0 ? out : undefined;
}

function slugify(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "repo";
}

export interface RepoRegistryOptions {
  dataDir: string;
  workspaceDir: string;
  onChange?: () => void;
}

export class RepoRegistry {
  private readonly storePath: string;
  private readonly workspaceDir: string;
  private readonly onChange?: () => void;
  private activeRepoId?: string;
  private repos: RepoRecord[] = [];

  constructor(opts: RepoRegistryOptions) {
    mkdirSync(opts.dataDir, { recursive: true });
    this.storePath = join(opts.dataDir, "repos.json");
    this.workspaceDir = resolve(expandHomePath(opts.workspaceDir));
    this.onChange = opts.onChange;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.storePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, "utf8")) as PersistedRepoState;
      if (Array.isArray(parsed.repos)) {
        this.repos = parsed.repos.filter(
          (r) =>
            r &&
            typeof r.id === "string" &&
            typeof r.name === "string" &&
            typeof r.path === "string",
        );
      }
      if (typeof parsed.activeRepoId === "string") {
        this.activeRepoId = parsed.activeRepoId;
      }
      if (this.activeRepoId && !this.repos.some((r) => r.id === this.activeRepoId)) {
        this.activeRepoId = this.repos[0]?.id;
      }
    } catch {
      // Ignore corrupt repos.json and start clean.
      this.repos = [];
      this.activeRepoId = undefined;
    }
  }

  private save(): void {
    const payload: PersistedRepoState = {
      ...(this.activeRepoId ? { activeRepoId: this.activeRepoId } : {}),
      repos: this.repos.map((r) => ({ ...r, active: r.id === this.activeRepoId })),
    };
    writeFileSync(this.storePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  }

  private emitChange(): void {
    this.onChange?.();
  }

  private resolveCandidatePath(rawPath: string): string {
    const expanded = expandHomePath(rawPath);
    if (isAbsolute(expanded)) return resolve(expanded);
    const inWorkspace = resolve(this.workspaceDir, expanded);
    if (existsSync(inWorkspace)) return inWorkspace;
    return resolve(process.cwd(), expanded);
  }

  private uniqueName(baseRaw: string): string {
    const base = slugify(baseRaw);
    if (!this.repos.some((r) => r.name.toLowerCase() === base)) return base;
    let i = 2;
    while (this.repos.some((r) => r.name.toLowerCase() === `${base}-${i}`)) {
      i += 1;
    }
    return `${base}-${i}`;
  }

  getWorkspaceDir(): string {
    return this.workspaceDir;
  }

  list(): RepoRecord[] {
    return this.repos
      .map((r) => ({ ...r, active: r.id === this.activeRepoId }))
      .sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  }

  getActive(): RepoRecord | undefined {
    if (!this.activeRepoId) return undefined;
    const hit = this.repos.find((r) => r.id === this.activeRepoId);
    return hit ? { ...hit, active: true } : undefined;
  }

  async importRepo(
    rawPath: string,
    opts?: { alias?: string; activate?: boolean },
  ): Promise<RepoRecord> {
    const candidate = this.resolveCandidatePath(rawPath);
    if (!existsSync(candidate)) {
      throw new Error(`Path does not exist: ${candidate}`);
    }
    const topLevel = await isGitRepository(candidate);
    if (!topLevel) {
      throw new Error(`Not a git repository: ${candidate}`);
    }
    const branch = await readCurrentBranch(topLevel);
    const detectedDescription = readRepoDescription(topLevel);
    const existing = this.repos.find((r) => resolve(r.path) === topLevel);
    if (existing) {
      existing.branch = branch;
      if (!existing.description && detectedDescription) {
        existing.description = detectedDescription;
      }
      if (opts?.alias?.trim()) {
        const nextSlug = slugify(opts.alias);
        if (
          existing.name.toLowerCase() !== nextSlug &&
          !this.repos.some((r) => r.id !== existing.id && r.name.toLowerCase() === nextSlug)
        ) {
          existing.name = nextSlug;
        }
      }
      if (opts?.activate !== false || !this.activeRepoId) {
        this.activeRepoId = existing.id;
      }
      this.save();
      this.emitChange();
      return { ...existing, active: existing.id === this.activeRepoId };
    }

    const name = this.uniqueName(opts?.alias?.trim() || basename(topLevel));
    const record: RepoRecord = {
      id: `repo-${randomUUID().slice(0, 8)}`,
      name,
      path: topLevel,
      ...(branch ? { branch } : {}),
      ...(detectedDescription ? { description: detectedDescription } : {}),
      active: false,
      addedAt: Date.now(),
    };
    this.repos.push(record);
    if (opts?.activate !== false || !this.activeRepoId) {
      this.activeRepoId = record.id;
    }
    this.save();
    this.emitChange();
    return { ...record, active: record.id === this.activeRepoId };
  }

  async openRepo(idOrPath: string): Promise<RepoRecord> {
    const needle = idOrPath.trim();
    if (!needle) throw new Error("Repository alias, id, or path is required");
    const lower = needle.toLowerCase();
    const byIdOrName = this.repos.find((r) => r.id === needle || r.name.toLowerCase() === lower);
    if (byIdOrName) {
      const branch = await readCurrentBranch(byIdOrName.path);
      byIdOrName.branch = branch;
      this.activeRepoId = byIdOrName.id;
      this.save();
      this.emitChange();
      return { ...byIdOrName, active: true };
    }
    const candidate = this.resolveCandidatePath(needle);
    const byPath = this.repos.find((r) => resolve(r.path) === candidate);
    if (byPath) {
      const branch = await readCurrentBranch(byPath.path);
      byPath.branch = branch;
      this.activeRepoId = byPath.id;
      this.save();
      this.emitChange();
      return { ...byPath, active: true };
    }
    return this.importRepo(needle, { activate: true });
  }

  updateRepo(
    idOrName: string,
    patch: { aliases?: string[]; description?: string },
  ): RepoRecord | undefined {
    const needle = idOrName.trim();
    if (!needle) return undefined;
    const lower = needle.toLowerCase();
    const hit = this.repos.find((r) => r.id === needle || r.name.toLowerCase() === lower);
    if (!hit) return undefined;
    if (patch.aliases !== undefined) {
      const normalized = normalizeAliases(patch.aliases);
      if (normalized) hit.aliases = normalized;
      else Reflect.deleteProperty(hit, "aliases");
    }
    if (patch.description !== undefined) {
      const clean = patch.description.replace(/\s+/g, " ").trim().slice(0, 120);
      if (clean) hit.description = clean;
      else Reflect.deleteProperty(hit, "description");
    }
    this.save();
    this.emitChange();
    return { ...hit, active: hit.id === this.activeRepoId };
  }

  removeRepo(id: string): boolean {
    const idx = this.repos.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    this.repos.splice(idx, 1);
    if (this.activeRepoId === id) {
      this.activeRepoId = this.repos[0]?.id;
    }
    this.save();
    this.emitChange();
    return true;
  }

  async scanWorkspace(maxDepth = 2, maxRepos = 32): Promise<RepoRecord[]> {
    if (!existsSync(this.workspaceDir)) return this.list();
    const hadActive = Boolean(this.activeRepoId);
    const discovered: string[] = [];

    const top = await isGitRepository(this.workspaceDir);
    if (top) {
      discovered.push(top);
    } else {
      const walk = (dir: string, depth: number) => {
        if (depth > maxDepth || discovered.length >= maxRepos) return;
        let entries: Dirent[];
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (discovered.length >= maxRepos) break;
          const name = String(entry.name);
          if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
          const full = join(dir, name);
          let isDir = entry.isDirectory();
          if (!isDir && entry.isSymbolicLink()) {
            try {
              isDir = statSync(full).isDirectory();
            } catch {
              isDir = false;
            }
          }
          if (!isDir) continue;
          if (existsSync(join(full, ".git"))) {
            discovered.push(resolve(full));
          } else if (depth < maxDepth) {
            walk(full, depth + 1);
          }
        }
      };
      walk(this.workspaceDir, 1);
    }

    const addedCount = { value: 0 };
    for (const dir of discovered) {
      const before = this.repos.length;
      const shouldActivate = !hadActive && discovered.length === 1;
      await this.importRepo(dir, { activate: shouldActivate }).catch(() => {});
      if (this.repos.length > before) addedCount.value += 1;
    }
    if (addedCount.value > 0) {
      this.emitChange();
    }
    return this.list();
  }

  async resolveTargetRepo(
    hint?: string,
  ): Promise<{ path: string; isGit: boolean; repo?: RepoRecord }> {
    const trimmed = hint?.trim();
    if (trimmed) {
      const lower = trimmed.toLowerCase();
      const matched = this.repos.find((r) => r.id === trimmed || r.name.toLowerCase() === lower);
      if (matched) {
        return {
          path: matched.path,
          isGit: true,
          repo: { ...matched, active: matched.id === this.activeRepoId },
        };
      }
      const candidate = this.resolveCandidatePath(trimmed);
      const top = await isGitRepository(candidate);
      return top ? { path: top, isGit: true } : { path: candidate, isGit: false };
    }

    const active = this.getActive();
    if (active && existsSync(active.path)) {
      const top = await isGitRepository(active.path);
      if (top) return { path: top, isGit: true, repo: active };
    }

    if (existsSync(this.workspaceDir)) {
      const top = await isGitRepository(this.workspaceDir);
      if (top) return { path: top, isGit: true };
    }
    return { path: this.workspaceDir, isGit: false };
  }
}
