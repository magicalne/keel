/**
 * GitWorktreeWorkspaceProvider — isolated git worktree environments decoupled
 * from AgentAdapter implementations (inspired by Orca, zero UI dependencies).
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { WorkspaceDiffResult, WorkspaceProvider, WorkspaceRef } from "@keel/core";

export * from "./path-complete.ts";
export * from "./repo-registry.ts";

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

export class GitWorktreeWorkspaceProvider implements WorkspaceProvider {
  readonly kind = "git-worktree";

  constructor(
    private readonly worktreesDirName = ".keel-worktrees",
    private readonly externalRootDir?: string,
  ) {}

  async acquire(opts: {
    taskId: string;
    basePath: string;
    baseBranch?: string;
  }): Promise<WorkspaceRef> {
    const safeId = opts.taskId.replace(/[^a-zA-Z0-9._-]/g, "-");
    if (
      !safeId ||
      safeId === "." ||
      safeId === ".." ||
      safeId.includes("..") ||
      safeId.startsWith("-")
    ) {
      throw new Error(`Invalid taskId for git worktree: '${opts.taskId}'`);
    }
    const branch = `keel/${safeId}`;
    const rootDir = this.externalRootDir
      ? resolve(
          join(
            this.externalRootDir,
            `${basename(opts.basePath).replace(/[^a-zA-Z0-9._-]/g, "-") || "repo"}-${createHash("sha1").update(resolve(opts.basePath)).digest("hex").slice(0, 6)}`,
          ),
        )
      : resolve(join(opts.basePath, this.worktreesDirName));
    const worktreePath = resolve(join(rootDir, safeId));
    if (!worktreePath.startsWith(`${rootDir}${sep}`)) {
      throw new Error(`Worktree path escapes root directory: '${opts.taskId}'`);
    }
    mkdirSync(rootDir, { recursive: true });

    const base = opts.baseBranch ?? "HEAD";
    await runGit(opts.basePath, ["worktree", "add", "-b", branch, worktreePath, base]);

    return {
      kind: this.kind,
      id: safeId,
      path: worktreePath,
      branch,
      metadata: { basePath: opts.basePath, baseBranch: base },
    };
  }

  async inspect(ref: WorkspaceRef): Promise<{
    path: string;
    branch?: string;
    dirtyCount: number;
    headSha?: string;
  }> {
    const [statusOut, headOut, branchOut] = await Promise.all([
      runGit(ref.path, ["status", "--porcelain"]),
      runGit(ref.path, ["rev-parse", "--short", "HEAD"]),
      runGit(ref.path, ["rev-parse", "--abbrev-ref", "HEAD"]),
    ]);
    const dirtyCount = statusOut
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean).length;
    return {
      path: ref.path,
      branch: branchOut.trim(),
      dirtyCount,
      headSha: headOut.trim(),
    };
  }

  async diff(ref: WorkspaceRef): Promise<WorkspaceDiffResult> {
    const [statOut, patchOut, statusOut] = await Promise.all([
      runGit(ref.path, ["diff", "--stat", "HEAD"]),
      runGit(ref.path, ["diff", "HEAD"]),
      runGit(ref.path, ["status", "--porcelain"]),
    ]);
    const untracked = statusOut
      .split("\n")
      .filter((l) => l.startsWith("?? "))
      .map((l) => l.slice(3).trim());
    const filesChanged = statusOut
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean).length;
    const summaryParts: string[] = [];
    const trimmedStat = statOut.trim();
    if (trimmedStat) {
      const lastLine = trimmedStat.split("\n").pop()!;
      summaryParts.push(lastLine.trim());
    }
    if (untracked.length > 0) {
      summaryParts.push(`${untracked.length} untracked (${untracked.slice(0, 3).join(", ")})`);
    }
    return {
      summary: summaryParts.join("; ") || "clean working tree",
      patch: patchOut,
      filesChanged,
    };
  }

  async release(ref: WorkspaceRef, opts?: { removeBranch?: boolean }): Promise<void> {
    const basePath = typeof ref.metadata?.basePath === "string" ? ref.metadata.basePath : ref.path;
    await runGit(basePath, ["worktree", "remove", "--force", ref.path]);
    await runGit(basePath, ["worktree", "prune"]);
    if (opts?.removeBranch && ref.branch) {
      try {
        await runGit(basePath, ["branch", "-D", ref.branch]);
      } catch {
        // Branch may already be merged or absent.
      }
    }
  }
}
