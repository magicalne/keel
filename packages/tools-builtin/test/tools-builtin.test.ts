import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeHmacSha256, createKeel } from "@keel/core";
import {
  type RepoRegistryLike,
  createBuiltinTools,
  createGitHubWebhookSource,
} from "../src/index.ts";

describe("@keel/tools-builtin", () => {
  test("GitHub webhook source verifies HMAC and normalizes check_run event", () => {
    const keel = createKeel({
      profileId: "p1",
      sqlitePath: ":memory:",
      sources: [createGitHubWebhookSource()],
      secrets: { GITHUB_WEBHOOK_SECRET: "gh-secret" },
    });
    const body = JSON.stringify({
      action: "completed",
      repository: { full_name: "magicalne/keel" },
      check_run: { name: "ci", status: "completed", conclusion: "success", head_sha: "abc123" },
    });
    const sig = `sha256=${computeHmacSha256("gh-secret", body)}`;
    const res = keel.ingestWebhook(
      "github",
      {
        "x-github-event": "check_run",
        "x-github-delivery": "deliv-1",
        "x-hub-signature-256": sig,
      },
      body,
    );
    expect(res.statusCode).toBe(200);
    expect(res.accepted).toBe(true);
    const events = keel.store.listEvents({ source: "github" });
    expect(events[0]?.envelope.type).toBe("check_run.completed");
    expect(events[0]?.envelope.entityKey).toBe("github:magicalne/keel:check:ci");
  });

  test("task_spawn + board_post + task_cancel operate on kernel state", async () => {
    const keel = createKeel({ profileId: "p1", sqlitePath: ":memory:" });
    const { tools } = createBuiltinTools({ keel });
    for (const t of tools) keel.registerTool(t);
    const ctx = keel.createToolContext("meta");

    const spawnRes = await keel
      .getTool("task_spawn")!
      .execute({ title: "Test worker", prompt: "say hi", adapter: "agy", useWorktree: false }, ctx);
    expect(spawnRes.ok).toBe(true);
    expect(spawnRes.hint).toBeDefined();
    const { taskId, rootTaskId } = spawnRes.data as { taskId: string; rootTaskId: string };

    const postRes = await keel
      .getTool("board_post")!
      .execute({ rootTaskId, taskId, kind: "finding", text: "Found root cause" }, ctx);
    expect(postRes.ok).toBe(true);

    const cancelRes = await keel.getTool("task_cancel")!.execute({ taskId, reason: "done" }, ctx);
    expect(cancelRes.ok).toBe(true);
    expect(keel.tasks.get(taskId)?.status).toBe("cancelled");
  });

  test("repo_manage and task_spawn handle non-git workspace gracefully", async () => {
    const ws = mkdtempSync(join(tmpdir(), "keel-tools-ws-"));
    try {
      const repos: Array<{
        id: string;
        name: string;
        path: string;
        branch?: string;
        active: boolean;
        addedAt: number;
      }> = [];
      const registry: RepoRegistryLike = {
        getWorkspaceDir: () => ws,
        list: () => repos,
        getActive: () => repos.find((r) => r.active),
        async importRepo(p, opts) {
          const rec = {
            id: "r-1",
            name: opts?.alias ?? "demo",
            path: p,
            branch: "main",
            active: true,
            addedAt: Date.now(),
          };
          repos.push(rec);
          return rec;
        },
        async openRepo() {
          return repos[0]!;
        },
        removeRepo(id) {
          const idx = repos.findIndex((r) => r.id === id);
          if (idx === -1) return false;
          repos.splice(idx, 1);
          return true;
        },
        async scanWorkspace() {
          return repos;
        },
        async resolveTargetRepo() {
          return { path: ws, isGit: false };
        },
      };

      const keel = createKeel({ profileId: "p1", sqlitePath: ":memory:" });
      const { tools } = createBuiltinTools({ keel, workspaceDir: ws, repoRegistry: registry });
      for (const t of tools) keel.registerTool(t);
      const ctx = keel.createToolContext("meta");

      // Explicit useWorktree: true on non-git workspace returns actionable error
      const failSpawn = await keel
        .getTool("task_spawn")!
        .execute({ title: "Needs git", prompt: "edit", useWorktree: true }, ctx);
      expect(failSpawn.ok).toBe(false);

      // Omitted useWorktree on non-git workspace runs directly in workspace folder
      const okSpawn = await keel
        .getTool("task_spawn")!
        .execute({ title: "Non-git task", prompt: "inspect" }, ctx);
      expect(okSpawn.ok).toBe(true);
      expect((okSpawn.data as { workspace: string }).workspace).toBe(ws);

      const listed = await keel.getTool("repo_manage")!.execute({ action: "list" }, ctx);
      expect(listed.ok).toBe(true);
      const imported = await keel
        .getTool("repo_manage")!
        .execute({ action: "import", path: "/tmp/demo", alias: "demo" }, ctx);
      expect(imported.ok).toBe(true);
      const removed = await keel
        .getTool("repo_manage")!
        .execute({ action: "remove", id: "r-1" }, ctx);
      expect(removed.ok).toBe(true);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
