import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { computeHmacSha256, createKeel } from "@keel/core";
import { createGitHubWebhookSource } from "@keel/tools-builtin";
import { WebSocket } from "ws";
import { KeelDaemon, resolveVoiceSidecarCommand } from "../src/index.ts";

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

  test("resolveVoiceSidecarCommand handles explicit, env, source, compiled fallback, and absent", () => {
    const repoRoot = process.cwd();
    const explicit = resolveVoiceSidecarCommand({
      explicit: { command: "custom-voice", args: ["--port", "9999"] },
      env: {},
    });
    expect(explicit).toEqual({ command: "custom-voice", args: ["--port", "9999"] });

    const fromEnv = resolveVoiceSidecarCommand({
      env: { KEEL_VOICE_SIDECAR_CMD: "bun /opt/keel/voice.ts --flag" },
    });
    expect(fromEnv).toEqual({ command: "bun", args: ["/opt/keel/voice.ts", "--flag"] });

    const compiledFallback = resolveVoiceSidecarCommand({
      moduleUrl: "file:///$bunfs/root/keel",
      execPath: "/usr/local/bin/keel",
      repoPath: repoRoot,
      env: {},
    });
    expect(compiledFallback?.command).toBe("bun");
    expect(compiledFallback?.args[0]).toContain("packages/voice-sidecar/src/server-cli.ts");

    const missing = resolveVoiceSidecarCommand({
      moduleUrl: "file:///$bunfs/root/keel",
      execPath: "/usr/local/bin/keel",
      repoPath: "/nonexistent/keel-repo",
      env: {},
    });
    expect(missing).toBeNull();

    const pkgDir = mkdtempSync(join(tmpdir(), "keel-daemon-pkg-"));
    try {
      const sibling = join(pkgDir, "voice-sidecar.mjs");
      writeFileSync(sibling, "// packaged sidecar stub\n");
      const fromPkg = resolveVoiceSidecarCommand({
        moduleUrl: pathToFileURL(join(pkgDir, "keel.mjs")).href,
        execPath: "/usr/local/bin/node",
        repoPath: "/nonexistent/keel-repo",
        env: {},
      });
      expect(fromPkg).toEqual({ command: "/usr/local/bin/node", args: [sibling] });
    } finally {
      rmSync(pkgDir, { recursive: true, force: true });
    }
  });

  test("auto-voice round-trip: VAD -> stt_final -> chat -> daemon auto-speaks reply -> barge-in", async () => {
    const { startVoiceSidecar } = await import("@keel/voice-sidecar");
    const { float32ToPcm16 } = await import("../../voice-sidecar/src/wav.ts");
    const sidecar = await startVoiceSidecar({ token: "rt-token", fake: true });
    const keel = createKeel({ profileId: "personal-ade", sqlitePath: ":memory:" });
    await keel.start();

    const daemon = new KeelDaemon({
      keel,
      token: "rt-token",
      machine: "rt-box",
      writePairJson: false,
      voice: { url: () => sidecar.url, ready: () => true },
      onChat: async (text, source) => {
        keel.projections.publish({
          type: "chat_final",
          entry: {
            id: `reply-${Date.now()}`,
            role: "assistant",
            text: `Heard (${source}): ${text}. All checks are passing.`,
            source: "text",
            ts: Date.now(),
            agentId: "meta",
            status: "final",
          },
        });
      },
    });
    const pair = await daemon.listen(0, "127.0.0.1");

    const ctrlWs = new WebSocket(`ws://127.0.0.1:${pair.port}/ws`);
    const voiceWs = new WebSocket(`ws://127.0.0.1:${pair.port}/voice`);
    const vFrames: Array<Record<string, any>> = [];
    let ttsBytes = 0;

    await Promise.all([
      new Promise<void>((resolve, reject) => {
        ctrlWs.once("open", () =>
          ctrlWs.send(JSON.stringify({ type: "hello", token: "rt-token", client: "test" })),
        );
        ctrlWs.on("message", (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === "hello_ok") resolve();
          if (m.type === "hello_fail") reject(new Error(m.error));
        });
      }),
      new Promise<void>((resolve, reject) => {
        voiceWs.once("open", () =>
          voiceWs.send(
            JSON.stringify({ type: "hello", token: "rt-token", client: "test", mode: "vad" }),
          ),
        );
        voiceWs.on("message", (d, isBin) => {
          if (isBin) {
            ttsBytes += (d as Buffer).length;
            return;
          }
          const m = JSON.parse(d.toString());
          vFrames.push(m);
          if (m.type === "voice_hello_ok") resolve();
          if (m.type === "voice_hello_fail") reject(new Error(m.error));
        });
      }),
    ]);

    // 1. Stream voiced audio + silence -> stt_final
    const loud = new Float32Array(5120);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.2) * 0.5;
    voiceWs.send(float32ToPcm16(loud), { binary: true });
    voiceWs.send(float32ToPcm16(new Float32Array(12800)), { binary: true });

    const transcript = await new Promise<string>((resolve) => {
      const t = setInterval(() => {
        const hit = vFrames.find((f) => f.type === "stt_final");
        if (hit) {
          clearInterval(t);
          resolve(String(hit.text));
        }
      }, 10);
    });
    expect(transcript).toBe("quick brown fox");

    // 2. Send voice chat -> daemon auto-forwards assistant reply to /voice
    ctrlWs.send(JSON.stringify({ type: "chat", text: transcript, source: "voice" }));
    const ttsDone = await new Promise<Record<string, any>>((resolve) => {
      const t = setInterval(() => {
        const hit = vFrames.find((f) => f.type === "tts_end");
        if (hit) {
          clearInterval(t);
          resolve(hit);
        }
      }, 10);
    });
    const ttsStart = vFrames.find((f) => f.type === "tts_start");
    expect(ttsStart?.rate).toBeGreaterThan(0);
    expect(ttsBytes).toBeGreaterThan(0);
    expect(ttsDone.interrupted).toBe(false);

    // 3. Second turn + barge-in interrupt
    vFrames.length = 0;
    ctrlWs.send(
      JSON.stringify({
        type: "chat",
        text: "Give a longer spoken reply please for interruption test",
        source: "voice",
      }),
    );
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (vFrames.some((f) => f.type === "tts_start")) {
          clearInterval(t);
          resolve();
        }
      }, 10);
    });
    voiceWs.send(JSON.stringify({ type: "interrupt" }));
    const interrupted = await new Promise<boolean>((resolve) => {
      const t = setInterval(() => {
        const hit = vFrames.find((f) => f.type === "tts_end");
        if (hit) {
          clearInterval(t);
          resolve(Boolean(hit.interrupted));
        }
      }, 5);
    });
    expect(interrupted).toBe(true);

    ctrlWs.close();
    voiceWs.close();
    await daemon.close();
    await sidecar.close();
    await keel.stop();
  }, 15_000);

  test("repo_import, repo_open, and repo_remove broadcast updated state_snapshot", async () => {
    const { execFileSync } = await import("node:child_process");
    const { RepoRegistry } = await import("@keel/workspace-worktree");
    const wsDir = mkdtempSync(join(tmpdir(), "keel-dws-"));
    const dataDir = mkdtempSync(join(tmpdir(), "keel-ddata-"));
    const repoDir = mkdtempSync(join(tmpdir(), "keel-drepo-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Keel Test"], { cwd: repoDir });
      writeFileSync(join(repoDir, "README.md"), "# repo\n");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

      const repoRegistry = new RepoRegistry({ dataDir, workspaceDir: wsDir });
      const keel = createKeel({ profileId: "personal-ade", sqlitePath: ":memory:" });
      await keel.start();
      const daemon = new KeelDaemon({
        keel,
        token: "repo-tok",
        machine: "repo-box",
        writePairJson: false,
        repoRegistry,
      });
      const pair = await daemon.listen(0, "127.0.0.1");
      const ws = new WebSocket(`ws://127.0.0.1:${pair.port}/ws`);
      const events: Array<Record<string, any>> = [];
      await new Promise<void>((resolve) => {
        ws.once("open", () => {
          ws.send(JSON.stringify({ type: "hello", token: "repo-tok", client: "test" }));
        });
        ws.on("message", (d) => {
          const ev = JSON.parse(d.toString());
          events.push(ev);
          if (ev.type === "hello_ok") resolve();
        });
      });
      expect(events[0]?.snapshot?.workspaceDir).toBe(wsDir);
      expect(events[0]?.snapshot?.repos).toEqual([]);

      const waitSnap = (pred: (snap: Record<string, any>) => boolean) =>
        new Promise<Record<string, any>>((resolve, reject) => {
          const deadline = Date.now() + 5000;
          const t = setInterval(() => {
            const hit = [...events]
              .reverse()
              .find((e) => e.type === "state_snapshot" && pred(e.snapshot));
            if (hit) {
              clearInterval(t);
              resolve(hit.snapshot);
            } else if (Date.now() > deadline) {
              clearInterval(t);
              reject(new Error(`Timed out waiting for snapshot; saw ${JSON.stringify(events)}`));
            }
          }, 15);
        });

      ws.send(
        JSON.stringify({ type: "repo_import", path: repoDir, alias: "my-repo", activate: true }),
      );
      const afterImport = await waitSnap((s) => s.repos?.some((r: any) => r.name === "my-repo"));
      const importedId = afterImport.repos[0].id;
      expect(afterImport.repos[0].active).toBe(true);
      expect(afterImport.repos[0].branch).toBe("main");

      ws.send(JSON.stringify({ type: "repo_open", idOrPath: "my-repo" }));
      const afterOpen = await waitSnap((s) => s.repos?.some((r: any) => r.active === true));
      expect(afterOpen.repos[0].name).toBe("my-repo");

      ws.send(JSON.stringify({ type: "repo_remove", id: importedId }));
      const afterRemove = await waitSnap((s) => Array.isArray(s.repos) && s.repos.length === 0);
      expect(afterRemove.repos).toEqual([]);

      ws.close();
      await daemon.close();
      await keel.stop();
    } finally {
      rmSync(wsDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
