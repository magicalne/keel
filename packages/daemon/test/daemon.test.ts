import { describe, expect, test } from "bun:test";
import { computeHmacSha256, createKeel } from "@keel/core";
import { createGitHubWebhookSource } from "@keel/tools-builtin";
import { WebSocket } from "ws";
import { KeelDaemon } from "../src/index.ts";

describe("@keel/daemon", () => {
  test("serves /api/health, /api/pair, signed /hooks/github, and authenticated WS /ws snapshot", async () => {
    const keel = createKeel({
      profileId: "personal-ade",
      sqlitePath: ":memory:",
      sources: [createGitHubWebhookSource()],
      secrets: { GITHUB_WEBHOOK_SECRET: "hook-sec" },
    });
    await keel.start();

    const daemon = new KeelDaemon({
      keel,
      token: "test-pair-token",
      machine: "test-box",
      writePairJson: false,
    });
    const pair = await daemon.listen(0, "127.0.0.1");

    const health = (await (await fetch(`http://127.0.0.1:${pair.port}/api/health`)).json()) as any;
    expect(health.ok).toBe(true);
    expect(health.profileId).toBe("personal-ade");

    // Signed webhook persists before 200
    const body = JSON.stringify({
      action: "completed",
      repository: { full_name: "org/repo" },
      check_run: { name: "unit", status: "completed", conclusion: "success" },
    });
    const sig = `sha256=${computeHmacSha256("hook-sec", body)}`;
    const hookResp = await fetch(`http://127.0.0.1:${pair.port}/hooks/github`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "check_run",
        "x-github-delivery": "d-1",
        "x-hub-signature-256": sig,
      },
      body,
    });
    expect(hookResp.status).toBe(200);
    expect(keel.store.listEvents({ source: "github" }).length).toBe(1);

    // WS auth + approval flow
    const ws = new WebSocket(`ws://127.0.0.1:${pair.port}/ws`);
    const events: any[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "test-pair-token", client: "test" }));
      });
      ws.on("message", (d) => {
        const msg = JSON.parse(d.toString());
        events.push(msg);
        if (msg.type === "hello_ok") resolve();
        if (msg.type === "hello_fail") reject(new Error(msg.error));
      });
      ws.once("error", reject);
    });
    expect(events[0]?.type).toBe("hello_ok");

    const apr = keel.approvals.request({
      id: "apr-ws-1",
      profileId: "personal-ade",
      toolName: "shell_exec",
      actionSummary: "Deploy?",
      payloadPreview: "echo hi",
    });

    const decidedPromise = new Promise<void>((resolve) => {
      ws.on("message", (d) => {
        const m = JSON.parse(d.toString());
        if (
          m.type === "approval_upsert" &&
          m.approval.id === apr.id &&
          m.approval.status === "approved"
        ) {
          resolve();
        }
      });
    });
    ws.send(JSON.stringify({ type: "approval_decide", approvalId: apr.id, decision: "approved" }));
    await decidedPromise;
    expect(keel.approvals.get(apr.id)?.status).toBe("approved");

    ws.close();
    await daemon.close();
    await keel.stop();
  });
});
