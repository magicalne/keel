/**
 * Structured git diff inspection and safe ship operations (commit / push / PR)
 * executed on the PC daemon for any repo or isolated worktree.
 */

import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DiffFileEntry, ShipAction } from "@keel/protocol";

const execFileAsync = promisify(execFile);
const MAX_PATCH_BYTES = 32 * 1024;

async function runCmd(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(cmd, args, { cwd, maxBuffer: 10 * 1024 * 1024 });
  return { stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") };
}

function capPatch(text: string): string {
  if (Buffer.byteLength(text, "utf8") <= MAX_PATCH_BYTES) return text;
  return `${text.slice(0, MAX_PATCH_BYTES)}\n... (diff truncated at 32 KB)`;
}

function synthesizeUntrackedPatch(cwd: string, relPath: string): { added: number; patch: string } {
  const full = join(cwd, relPath);
  if (!existsSync(full)) return { added: 0, patch: "" };
  try {
    const st = statSync(full);
    if (!st.isFile() || st.size > 128 * 1024) {
      return { added: 0, patch: `new file (${st.size} bytes)\n` };
    }
    const raw = readFileSync(full, "utf8");
    const lines = raw.split("\n");
    const body = lines
      .slice(0, 200)
      .map((l) => `+${l}`)
      .join("\n");
    return {
      added: lines.length,
      patch: capPatch(
        `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${Math.min(lines.length, 200)} @@\n${body}\n`,
      ),
    };
  } catch {
    return { added: 0, patch: "(unreadable untracked file)\n" };
  }
}

export async function getStructuredDiff(cwd: string): Promise<{
  summary: string;
  files: DiffFileEntry[];
}> {
  if (!existsSync(cwd)) {
    return { summary: `directory not found: ${cwd}`, files: [] };
  }
  try {
    await runCmd("git", ["rev-parse", "--show-toplevel"], cwd);
  } catch {
    return { summary: "not a git repository", files: [] };
  }

  let hasHead = true;
  try {
    await runCmd("git", ["rev-parse", "--verify", "HEAD"], cwd);
  } catch {
    hasHead = false;
  }

  let statusOut = "";
  try {
    statusOut = (await runCmd("git", ["status", "--porcelain"], cwd)).stdout;
  } catch {
    return { summary: "failed to read git status", files: [] };
  }

  const numstat = new Map<string, { added: number; removed: number }>();
  if (hasHead) {
    try {
      const { stdout } = await runCmd("git", ["diff", "--numstat", "HEAD"], cwd);
      for (const line of stdout.split("\n")) {
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const added = Number.parseInt(parts[0] ?? "0", 10) || 0;
        const removed = Number.parseInt(parts[1] ?? "0", 10) || 0;
        const p = parts.slice(2).join("\t").trim();
        if (p) numstat.set(p, { added, removed });
      }
    } catch {
      // ignore numstat errors
    }
  }

  const files: DiffFileEntry[] = [];
  for (const rawLine of statusOut.split("\n")) {
    if (rawLine.length < 4) continue;
    const code = rawLine.slice(0, 2);
    let relPath = rawLine.slice(3).trim();
    if (relPath.includes(" -> ")) {
      relPath = relPath.split(" -> ").pop()!.trim();
    }
    if (!relPath) continue;

    if (code === "??") {
      const syn = synthesizeUntrackedPatch(cwd, relPath);
      files.push({
        path: relPath,
        status: "untracked",
        added: syn.added,
        removed: 0,
        patch: syn.patch,
      });
      continue;
    }

    const status = code.includes("D") ? "deleted" : code.includes("A") ? "added" : "modified";
    const stats = numstat.get(relPath) ?? { added: 0, removed: 0 };
    let patch = "";
    try {
      const args = hasHead ? ["diff", "HEAD", "--", relPath] : ["diff", "--cached", "--", relPath];
      patch = capPatch((await runCmd("git", args, cwd)).stdout);
    } catch {
      patch = "";
    }
    files.push({
      path: relPath,
      status,
      added: stats.added,
      removed: stats.removed,
      patch,
    });
  }

  if (files.length === 0) {
    return { summary: "clean working tree", files: [] };
  }
  const totalAdd = files.reduce((s, f) => s + f.added, 0);
  const totalDel = files.reduce((s, f) => s + f.removed, 0);
  return {
    summary: `${files.length} file${files.length === 1 ? "" : "s"} changed, +${totalAdd} -${totalDel}`,
    files,
  };
}

export async function shipChanges(
  cwd: string,
  opts: { action: ShipAction; message?: string; title?: string; body?: string },
): Promise<{ ok: boolean; output: string; url?: string }> {
  try {
    if (opts.action === "commit") {
      const status = (await runCmd("git", ["status", "--porcelain"], cwd)).stdout.trim();
      if (!status) {
        return { ok: true, output: "Nothing to commit — working tree is clean." };
      }
      await runCmd("git", ["add", "-A"], cwd);
      const msg = opts.message?.trim() || "chore: commit agent changes";
      const { stdout, stderr } = await runCmd("git", ["commit", "-m", msg], cwd);
      return { ok: true, output: (stdout || stderr || `Committed: ${msg}`).trim() };
    }

    const branch = (await runCmd("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd)).stdout.trim();
    if (!branch || branch === "HEAD") {
      return { ok: false, output: "Cannot push from detached HEAD." };
    }

    if (opts.action === "push") {
      const { stdout, stderr } = await runCmd("git", ["push", "-u", "origin", branch], cwd);
      return { ok: true, output: (stdout || stderr || `Pushed ${branch} to origin`).trim() };
    }

    // PR: push branch first, then invoke gh pr create.
    await runCmd("git", ["push", "-u", "origin", branch], cwd);
    const title = opts.title?.trim() || opts.message?.trim() || `Keel changes (${branch})`;
    const body = opts.body?.trim() || "Created from Keel ADE.";
    const { stdout, stderr } = await runCmd(
      "gh",
      ["pr", "create", "--title", title, "--body", body],
      cwd,
    );
    const combined = `${stdout}\n${stderr}`.trim();
    const urlMatch = combined.match(/https:\/\/\S+\/pull\/\d+/);
    return {
      ok: true,
      output: combined || `Opened PR for ${branch}`,
      ...(urlMatch ? { url: urlMatch[0] } : {}),
    };
  } catch (err) {
    const e = err as Error & { stderr?: string; stdout?: string };
    return {
      ok: false,
      output: (e.stderr || e.stdout || e.message || String(err)).trim(),
    };
  }
}
