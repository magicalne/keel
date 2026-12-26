import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitWorktreeWorkspaceProvider, RepoRegistry } from "../src/index.ts";

const tempDirs: string[] = [];
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "keel-wt-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Keel Test"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "# demo\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("@keel/workspace-worktree", () => {
  test("acquire, inspect, diff (LOD 1 + LOD 2), and release isolated worktree", async () => {
    const repo = makeRepo();
    const provider = new GitWorktreeWorkspaceProvider();

    const ref = await provider.acquire({ taskId: "task-alpha", basePath: repo });
    expect(existsSync(ref.path)).toBe(true);
    expect(ref.branch).toBe("keel/task-alpha");

    writeFileSync(join(ref.path, "README.md"), "# demo updated\n");
    writeFileSync(join(ref.path, "new.txt"), "hello\n");

    const info = await provider.inspect(ref);
    expect(info.branch).toBe("keel/task-alpha");
    expect(info.dirtyCount).toBe(2);

    const diff = await provider.diff(ref);
    expect(diff.filesChanged).toBe(2);
    expect(diff.summary).toContain("1 file changed");
    expect(diff.summary).toContain("1 untracked");
    expect(diff.patch).toContain("+demo updated".replace("demo", "# demo"));

    await provider.release(ref, { removeBranch: true });
    expect(existsSync(ref.path)).toBe(false);
  });

  test("RepoRegistry scans non-git workspace, imports external repo, opens, removes, and persists", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "keel-ws-"));
    const dataDir = mkdtempSync(join(tmpdir(), "keel-data-"));
    const externalParent = mkdtempSync(join(tmpdir(), "keel-ext-"));
    tempDirs.push(workspaceDir, dataDir, externalParent);

    // Non-git workspace initially resolves with isGit=false
    const reg = new RepoRegistry({ dataDir, workspaceDir });
    const emptyTarget = await reg.resolveTargetRepo();
    expect(emptyTarget.isGit).toBe(false);
    expect(emptyTarget.path).toBe(workspaceDir);

    // Add a nested git repo inside workspaceDir and scan
    const insideRepo = join(workspaceDir, "alpha");
    mkdirSync(insideRepo, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: insideRepo });
    execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: insideRepo });
    execFileSync("git", ["config", "user.name", "Keel Test"], { cwd: insideRepo });
    writeFileSync(join(insideRepo, "README.md"), "# alpha\n");
    execFileSync("git", ["add", "."], { cwd: insideRepo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: insideRepo });

    const scanned = await reg.scanWorkspace();
    expect(scanned.length).toBe(1);
    expect(scanned[0]?.name).toBe("alpha");
    expect(scanned[0]?.active).toBe(true);
    expect(scanned[0]?.branch).toBe("main");

    // Import an external git repo outside workspaceDir
    const extRepo = makeRepo();
    const imported = await reg.importRepo(extRepo, { alias: "ext-app", activate: true });
    expect(imported.name).toBe("ext-app");
    expect(imported.active).toBe(true);
    expect(reg.getActive()?.name).toBe("ext-app");

    // Reload from disk and verify persistence
    const reloaded = new RepoRegistry({ dataDir, workspaceDir });
    expect(reloaded.list().map((r) => r.name)).toEqual(["ext-app", "alpha"]);
    expect(reloaded.getActive()?.name).toBe("ext-app");

    // Switch active repo by alias
    const switched = await reloaded.openRepo("alpha");
    expect(switched.active).toBe(true);
    expect(reloaded.getActive()?.path).toBe(realpathSync(insideRepo));

    // Remove active repo -> falls back to remaining repo without deleting files
    expect(reloaded.removeRepo(switched.id)).toBe(true);
    expect(existsSync(insideRepo)).toBe(true);
    expect(reloaded.getActive()?.name).toBe("ext-app");
  });

  test("external worktree root keeps parent repo git status clean", async () => {
    const repo = makeRepo();
    const externalRoot = mkdtempSync(join(tmpdir(), "keel-ext-wt-"));
    tempDirs.push(externalRoot);

    const provider = new GitWorktreeWorkspaceProvider(".keel-worktrees", externalRoot);
    const ref = await provider.acquire({ taskId: "feat-clean", basePath: repo });
    expect(existsSync(ref.path)).toBe(true);
    expect(ref.path.startsWith(externalRoot)).toBe(true);
    expect(ref.branch).toBe("keel/feat-clean");

    const parentStatus = execFileSync("git", ["status", "--porcelain"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    expect(parentStatus).toBe("");

    await provider.release(ref, { removeBranch: true });
    expect(existsSync(ref.path)).toBe(false);
  });
});
