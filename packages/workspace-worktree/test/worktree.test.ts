import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitWorktreeWorkspaceProvider } from "../src/index.ts";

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
});
