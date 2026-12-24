import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { completeDirectoryPath } from "../src/index.ts";

describe("completeDirectoryPath", () => {
  test("lists directories, prioritizes prefix and git repos/worktrees, gates dotfiles", () => {
    const base = mkdtempSync(join(tmpdir(), "keel-path-comp-"));
    try {
      mkdirSync(join(base, "alpha-git", ".git"), { recursive: true });
      mkdirSync(join(base, "beta-wt"), { recursive: true });
      writeFileSync(join(base, "beta-wt", ".git"), "gitdir: /somewhere/.git/worktrees/beta-wt\n");
      mkdirSync(join(base, "aa-plain"), { recursive: true });
      mkdirSync(join(base, ".hidden-dir"), { recursive: true });
      writeFileSync(join(base, "plain-file.txt"), "hello");
      mkdirSync(join(base, "my-alpha"), { recursive: true });

      const all = completeDirectoryPath("", base);
      // Files & hidden dirs excluded
      expect(all.some((e) => e.name === "plain-file.txt")).toBe(false);
      expect(all.some((e) => e.name === ".hidden-dir")).toBe(false);
      // Git repos sorted before plain dirs
      expect(all[0]?.name).toBe("alpha-git");
      expect(all[0]?.isGit).toBe(true);
      expect(all[1]?.name).toBe("beta-wt");
      expect(all[1]?.isGit).toBe(true);
      expect(all[2]?.isGit).toBe(false);

      // Prefix match ranks before substring match
      const filtered = completeDirectoryPath("alpha", base);
      expect(filtered.map((e) => e.name)).toEqual(["alpha-git", "my-alpha"]);

      // Explicit leading dot includes hidden dirs
      const hidden = completeDirectoryPath(".", base);
      expect(hidden.some((e) => e.name === ".hidden-dir")).toBe(true);

      // Missing dir returns [] safely
      expect(completeDirectoryPath("/definitely-does-not-exist-keel-xyz/", base)).toEqual([]);

      // Tilde completion returns home entry + children
      const homeEntries = completeDirectoryPath("~", base);
      expect(homeEntries[0]?.displayPath).toBe("~");
      expect(homeEntries[0]?.path).toBe(homedir());
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
