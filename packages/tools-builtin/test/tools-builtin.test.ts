import { describe, expect, test } from "bun:test";
import { computeHmacSha256, createKeel } from "@keel/core";
import { createBuiltinTools, createGitHubWebhookSource } from "../src/index.ts";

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
});
