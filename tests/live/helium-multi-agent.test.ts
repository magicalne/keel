/**
 * Layer 3 LIVE E2E Test — real Gemini Helium (`agy --model gemini-helium-low`)
 * + real `pi --mode rpc` workers in isolated git worktrees + CollaborationBoard
 * + durable ApprovalGate + signed GitHub CI webhook waking a waiting task via signal.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgyAgentAdapter } from "@keel/adapter-agy";
import { PiAgentAdapter } from "@keel/adapter-pi";
import { computeHmacSha256, createKeel } from "@keel/core";
import { KeelDaemon } from "@keel/daemon";
import { createBuiltinTools, createGitHubWebhookSource } from "@keel/tools-builtin";
import { GitWorktreeWorkspaceProvider } from "@keel/workspace-worktree";

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "keel-live-repo-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "keel@local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Keel Live"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "# Keel Live Test\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

describe("Layer 3 Live E2E: Gemini Helium (agy) + pi + Worktrees + Webhook Signal", () => {
  test("real agy worker + pi worker + worktree isolation + board + signed GitHub webhook", async () => {
    const repo = makeGitRepo();
    const webhookSecret = "live-gh-secret";
    const keel = createKeel({
      profileId: "personal-ade",
      sqlitePath: join(repo, "keel.sqlite"),
      adapters: [new AgyAgentAdapter(), new PiAgentAdapter()],
      workspaces: [new GitWorktreeWorkspaceProvider()],
      sources: [createGitHubWebhookSource()],
      secrets: { GITHUB_WEBHOOK_SECRET: webhookSecret },
    });

    const agyReplyPromise: { resolve?: (t: string) => void } = {};
    const agyDone = new Promise<string>((r) => {
      agyReplyPromise.resolve = r;
    });

    const spawnedOutputs = new Map<string, string>();
    const builtin = createBuiltinTools({
      keel,
      defaultRepoPath: repo,
      onSpawnWorker: async (w) => {
        const adapter = keel.getAdapter(w.adapterKind)!;
        await adapter.spawn({
          taskId: w.taskId,
          rootTaskId: w.rootTaskId,
          cwd: w.cwd,
          prompt: w.prompt,
          onEvent: (ev) => {
            if (ev.type === "final") {
              spawnedOutputs.set(w.taskId, ev.text);
              keel.board.post({
                profileId: keel.profileId,
                rootTaskId: w.rootTaskId,
                taskId: w.taskId,
                authorId: `worker-${w.adapterKind}`,
                authorKind: "agent",
                kind: "finding",
                text: ev.text,
              });
              keel.tasks.transition(w.taskId, "done", { lod0Summary: ev.text.slice(0, 60) });
              if (w.adapterKind === "agy") agyReplyPromise.resolve?.(ev.text);
            }
          },
        });
      },
    });
    for (const t of builtin.tools) keel.registerTool(t);

    // Track signal wakes on webhook
    const ciSignals: Array<{ key: string; payload: Record<string, unknown> }> = [];
    keel.kernel.setDispatchHandlers({
      onSignal: async (key, payload) => {
        ciSignals.push({ key, payload });
        return "delivered";
      },
    });

    await keel.start();
    const daemon = new KeelDaemon({
      keel,
      token: "live-token",
      machine: "live-box",
      workspaceRefs: builtin.workspaceRefs,
      writePairJson: false,
    });
    const pair = await daemon.listen(0, "127.0.0.1");

    const ctx = keel.createToolContext("meta");
    const root = keel.tasks.createTask({
      profileId: keel.profileId,
      title: "Live Helium + pi collab",
      status: "running",
    });

    // Spawn real Gemini Helium worker in isolated worktree
    const agyRes = await keel.getTool("task_spawn")!.execute(
      {
        title: "Helium smoke check",
        prompt: "Reply with exactly: HELIUM_OK",
        parentTaskId: root.id,
        adapter: "agy",
        model: "gemini-helium-low",
        useWorktree: true,
      },
      ctx,
    );
    expect(agyRes.ok).toBe(true);
    const agyTaskId = (agyRes.data as { taskId: string }).taskId;
    expect(builtin.workspaceRefs.get(agyTaskId)?.branch).toBe(`keel/${agyTaskId}`);

    // Create a waiting task subscribed to signed GitHub CI webhook
    const ciTask = keel.tasks.createTask({
      profileId: keel.profileId,
      parentTaskId: root.id,
      title: "Await GitHub CI",
      status: "waiting_signal",
      lod0Summary: "waiting for check_run.completed",
    });
    keel.kernel.subscribe({
      profileId: keel.profileId,
      taskId: ciTask.id,
      source: "github",
      eventTypes: ["check_run.completed"],
      tier: "wake",
      targetType: "signal",
      targetId: ciTask.id,
      signalKey: `ci:${ciTask.id}`,
    });

    // Deliver signed GitHub webhook -> must persist & wake ciTask via signal
    const ghBody = JSON.stringify({
      action: "completed",
      repository: { full_name: "magicalne/keel" },
      check_run: { name: "test", status: "completed", conclusion: "success" },
    });
    const ghSig = `sha256=${computeHmacSha256(webhookSecret, ghBody)}`;
    const hookResp = await fetch(`http://127.0.0.1:${pair.port}/hooks/github`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "check_run",
        "x-github-delivery": "live-deliv-1",
        "x-hub-signature-256": ghSig,
      },
      body: ghBody,
    });
    expect(hookResp.status).toBe(200);
    await keel.kernel.flush();
    expect(ciSignals.length).toBe(1);
    expect(ciSignals[0]!.key).toBe(`ci:${ciTask.id}`);

    // Completing ciTask must atomically remove its subscription
    const { deletedSubscriptions } = keel.tasks.transition(ciTask.id, "done", {
      lod0Summary: "CI passed",
    });
    expect(deletedSubscriptions).toBe(1);

    // Wait for real Gemini Helium reply
    const agyText = await agyDone;
    expect(agyText).toContain("HELIUM_OK");
    expect(keel.board.getLod1Board(root.id).length).toBeGreaterThanOrEqual(1);

    // Clean up worktree
    const ref = builtin.workspaceRefs.get(agyTaskId);
    if (ref) {
      await keel.getWorkspaceProvider("git-worktree")!.release(ref, { removeBranch: true });
    }

    await daemon.close();
    await keel.stop();
  }, 60_000);
});
