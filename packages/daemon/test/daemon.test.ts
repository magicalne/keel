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

  test("uniform sessions: session_create, session_select isolation, model_set, worktree_diff, worktree_ship, session_close", async () => {
    const { execFileSync } = await import("node:child_process");
    const { RepoRegistry } = await import("@keel/workspace-worktree");
    const { SessionManager } = await import("../src/session-manager.ts");
    const { loadOrCreateHostConfig } = await import("../src/config.ts");

    const wsDir = mkdtempSync(join(tmpdir(), "keel-sm-ws-"));
    const dataDir = mkdtempSync(join(tmpdir(), "keel-sm-data-"));
    const repoDir = mkdtempSync(join(tmpdir(), "keel-sm-repo-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Keel Test"], { cwd: repoDir });
      writeFileSync(join(repoDir, "README.md"), "# demo\n");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

      const hostConfig = loadOrCreateHostConfig(dataDir);
      const repoRegistry = new RepoRegistry({ dataDir, workspaceDir: wsDir });
      await repoRegistry.importRepo(repoDir, { alias: "demo", activate: true });

      // Seed a legacy v0.5.0 sessions.json with meta pointing to agy -> must auto-migrate to pi-durable!
      writeFileSync(
        join(dataDir, "sessions.json"),
        JSON.stringify({
          activeSessionId: "meta",
          sessions: [
            {
              id: "meta",
              title: "Meta Coordinator",
              agentKind: "agy",
              modelId: "gemini-helium-low",
              thinkingLevel: "off",
              mode: "accept-edits",
              cwd: repoDir,
              status: "idle",
              statusText: "",
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        }),
      );

      let resetCalled = 0;
      let compactCalled = 0;
      let configuredModel: { provider: string; modelId: string } | undefined;
      const fakeRuntime = {
        async open() {},
        resume() {},
        async close() {},
        async submit() {
          return {
            submissionId: "sub-1",
            async wait() {
              return { status: "done" as const };
            },
          };
        },
        async signal() {
          return { status: "not_found" as const };
        },
        async abort() {},
        async reset() {
          resetCalled++;
        },
        async compact() {
          compactCalled++;
        },
        async configure(_sid: string, opts: any) {
          if (opts.model) configuredModel = opts.model;
        },
        watchEvents() {
          return () => {};
        },
        registerBeforeToolHook() {},
      };

      const keel = createKeel({
        profileId: "personal-ade",
        sqlitePath: ":memory:",
        runtime: fakeRuntime,
      });
      await keel.start();
      const fakeAdapter = {
        kind: "agy",
        capabilities: { streaming: true, resumable: true, interactiveApprovals: false },
        async spawn(opts: any) {
          queueMicrotask(() => {
            opts.onEvent({ type: "text_delta", delta: "Reply: " });
            opts.onEvent({ type: "final", text: `Reply: ${opts.prompt}` });
          });
          return {
            handleId: "fake-1",
            adapterKind: "agy",
            taskId: opts.taskId,
            status: "running" as const,
          };
        },
        async send(_id: string, msg: string) {
          void msg;
        },
        async interrupt() {},
        async terminate() {},
        async inspect() {
          return undefined;
        },
      };

      const daemonRef: { current?: KeelDaemon } = {};
      const sessionManager = new SessionManager({
        dataDir,
        keel,
        hostConfig,
        metaModel: { provider: "anthropic", modelId: "claude-haiku-4-5" },
        repoRegistry,
        onChange: () => daemonRef.current?.broadcastSnapshot(),
        getAdapter: (k) => (k === "agy" ? fakeAdapter : undefined),
      });
      const initialMeta = sessionManager.get("meta");
      expect(initialMeta?.agentKind).toBe("pi-durable");
      expect(initialMeta?.provider).toBe("anthropic");
      expect(initialMeta?.modelId).toBe("claude-haiku-4-5");

      const daemon = new KeelDaemon({
        keel,
        token: "sm-tok",
        machine: "sm-box",
        writePairJson: false,
        dataDir,
        hostConfig,
        repoRegistry,
        sessionManager,
        modelCatalog: {
          agents: [
            {
              kind: "pi",
              label: "pi",
              available: true,
              defaultModel: "anthropic/claude-haiku-4-5",
            },
            { kind: "agy", label: "agy", available: true, defaultModel: "gemini-helium-low" },
          ],
          models: [
            {
              provider: "anthropic",
              id: "claude-haiku-4-5",
              label: "Claude Haiku 4.5",
              agentKind: "pi-durable",
            },
            {
              provider: "anthropic",
              id: "claude-sonnet-5",
              label: "Claude Sonnet 5",
              agentKind: "pi-durable",
            },
            {
              provider: "agy",
              id: "gemini-helium-low",
              label: "Gemini Helium (Low)",
              agentKind: "agy",
            },
          ],
        },
      });
      daemonRef.current = daemon;
      const pair = await daemon.listen(0, "127.0.0.1");
      const ws = new WebSocket(`ws://127.0.0.1:${pair.port}/ws`);
      const events: Array<Record<string, any>> = [];
      await new Promise<void>((resolve) => {
        ws.once("open", () => {
          ws.send(JSON.stringify({ type: "hello", token: "sm-tok", client: "test" }));
        });
        ws.on("message", (d) => {
          const ev = JSON.parse(d.toString());
          events.push(ev);
          if (ev.type === "hello_ok") resolve();
        });
      });

      const waitFor = (pred: (ev: Record<string, any>) => boolean) =>
        new Promise<Record<string, any>>((resolve, reject) => {
          const deadline = Date.now() + 5000;
          const t = setInterval(() => {
            const hit = [...events].reverse().find(pred);
            if (hit) {
              clearInterval(t);
              resolve(hit);
            } else if (Date.now() > deadline) {
              clearInterval(t);
              reject(new Error(`Timeout waiting for event; count=${events.length}`));
            }
          }, 15);
        });

      // Seed a message in meta session
      keel.store.upsertChatEntry("personal-ade", {
        id: "meta-msg-1",
        sessionId: "meta",
        role: "user",
        text: "Meta-only message",
        source: "text",
        ts: Date.now(),
      });

      // Create a new agy session bound to repo "demo"
      ws.send(
        JSON.stringify({
          type: "session_create",
          agentKind: "agy",
          repoIdOrPath: "demo",
          title: "Repo Agent",
          prompt: "hello repo",
        }),
      );
      const createdEv = await waitFor(
        (e) =>
          e.type === "state_snapshot" &&
          e.snapshot?.sessions?.some((s: any) => s.title === "Repo Agent") &&
          e.snapshot?.chat?.some((c: any) => c.text === "Reply: hello repo"),
      );
      const newSessionId = createdEv.snapshot.activeSessionId;
      expect(newSessionId).not.toBe("meta");
      // Meta-only message must NOT leak into the new session transcript
      expect(createdEv.snapshot.chat.some((c: any) => c.text === "Meta-only message")).toBe(false);

      // Switch back to meta -> meta message reloads, repo message does not leak
      ws.send(JSON.stringify({ type: "session_select", sessionId: "meta" }));
      const metaSnap = await waitFor(
        (e) =>
          e.type === "state_snapshot" &&
          e.snapshot?.activeSessionId === "meta" &&
          e.snapshot?.chat?.some((c: any) => c.text === "Meta-only message"),
      );
      expect(metaSnap.snapshot.chat.some((c: any) => c.text === "Reply: hello repo")).toBe(false);

      // Switch model on meta (pi-durable) & default worker agent (must NOT clobber meta model!)
      ws.send(
        JSON.stringify({
          type: "model_set",
          provider: "anthropic",
          modelId: "claude-sonnet-5",
          thinkingLevel: "medium",
          mode: "plan",
        }),
      );
      const afterModel = await waitFor(
        (e) =>
          e.type === "state_snapshot" && e.snapshot?.defaultModel === "anthropic/claude-sonnet-5",
      );
      expect(afterModel.snapshot.defaultMode).toBe("plan");
      expect(configuredModel).toEqual({ provider: "anthropic", modelId: "claude-sonnet-5" });

      ws.send(
        JSON.stringify({ type: "agent_set_default", agentKind: "agy", modelId: "worker-ignored" }),
      );
      const afterDefaultAgent = await waitFor(
        (e) => e.type === "state_snapshot" && e.snapshot?.defaultAgent === "agy",
      );
      expect(afterDefaultAgent.snapshot.defaultModel).toBe("anthropic/claude-sonnet-5");

      // session_compact & session_reset must forward to pi-durable runtime
      ws.send(JSON.stringify({ type: "session_compact", sessionId: "meta" }));
      await waitFor(
        (e) =>
          e.type === "notification" && typeof e.body === "string" && e.body.includes("pi-durable"),
      );
      expect(compactCalled).toBe(1);

      ws.send(JSON.stringify({ type: "session_reset", sessionId: "meta" }));
      await waitFor((e) => e.type === "state_snapshot" && e.snapshot?.chat?.length === 0);
      expect(resetCalled).toBe(1);

      // Modify file in repoDir -> verify structured worktree_diff + worktree_ship commit
      const fsResp = await fetch(
        `http://127.0.0.1:${pair.port}/api/fs/complete?prefix=${encodeURIComponent(repoDir)}`,
        { headers: { authorization: "Bearer sm-tok" } },
      );
      expect(fsResp.status).toBe(200);
      const fsJson = (await fsResp.json()) as {
        ok: boolean;
        entries: Array<{ name: string; isGit: boolean }>;
      };
      expect(fsJson.ok).toBe(true);
      expect(fsJson.entries.some((e) => e.isGit)).toBe(true);

      writeFileSync(join(repoDir, "README.md"), "# demo updated\n");
      ws.send(JSON.stringify({ type: "worktree_diff", sessionId: newSessionId }));
      const diffEv = await waitFor((e) => e.type === "diff_result");
      expect(diffEv.files.length).toBe(1);
      expect(diffEv.files[0].path).toBe("README.md");

      ws.send(
        JSON.stringify({
          type: "worktree_ship",
          action: "commit",
          sessionId: newSessionId,
          message: "feat: update readme",
        }),
      );
      const shipEv = await waitFor((e) => e.type === "ship_result");
      expect(shipEv.ok).toBe(true);

      // Close session
      ws.send(JSON.stringify({ type: "session_close", sessionId: newSessionId }));
      await waitFor(
        (e) =>
          e.type === "state_snapshot" &&
          !e.snapshot?.sessions?.some((s: any) => s.id === newSessionId),
      );

      ws.close();
      await daemon.close();
      await keel.stop();
    } finally {
      rmSync(wsDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("session_close resets bot-* to dormant preserving model/history and cleans up worktrees without workspaceRefs", async () => {
    const { execFileSync } = await import("node:child_process");
    const { existsSync } = await import("node:fs");
    const { GitWorktreeWorkspaceProvider, RepoRegistry } = await import("@keel/workspace-worktree");
    const { SessionManager } = await import("../src/session-manager.ts");
    const { loadOrCreateHostConfig } = await import("../src/config.ts");

    const wsDir = mkdtempSync(join(tmpdir(), "keel-hyg-ws-"));
    const dataDir = mkdtempSync(join(tmpdir(), "keel-hyg-data-"));
    const extWtRoot = mkdtempSync(join(tmpdir(), "keel-hyg-wt-"));
    const repoDir = mkdtempSync(join(tmpdir(), "keel-hyg-repo-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Keel Test"], { cwd: repoDir });
      writeFileSync(join(repoDir, "README.md"), "# hyg\n");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

      const hostConfig = loadOrCreateHostConfig(dataDir);
      const repoRegistry = new RepoRegistry({ dataDir, workspaceDir: wsDir });
      const repo = await repoRegistry.importRepo(repoDir, { alias: "hyg", activate: true });

      const keel = createKeel({
        profileId: "personal-ade",
        sqlitePath: ":memory:",
        workspaces: [new GitWorktreeWorkspaceProvider(".keel-worktrees", extWtRoot)],
      });
      await keel.start();

      // Empty workspaceRefs simulates a fresh daemon restart.
      const workspaceRefs = new Map();
      const sessionManager = new SessionManager({
        dataDir,
        keel,
        hostConfig,
        repoRegistry,
        workspaceRefs,
      });

      // (a) Dismissing bot-<repoId> resets it to dormant while keeping model & chat history.
      const botId = `bot-${repo.id}`;
      await sessionManager.configure(botId, { provider: "anthropic", modelId: "claude-sonnet-5" });
      sessionManager.recordSessionActivity(botId, {
        preview: "Earlier chat",
        unreadDelta: 2,
        diffSummary: "+1 -0",
      });
      keel.store.upsertChatEntry("personal-ade", {
        id: "bot-hist-1",
        sessionId: botId,
        role: "user",
        text: "Keep this history",
        source: "text",
        ts: Date.now(),
      });
      sessionManager.select(botId);

      const dismissed = await sessionManager.close(botId, { removeWorktree: false });
      expect(dismissed).toBe(true);
      expect(sessionManager.getActiveId()).toBe("meta");
      const afterDismiss = sessionManager.get(botId);
      expect(afterDismiss?.lastMessageAt).toBeUndefined();
      expect(afterDismiss?.lastMessagePreview).toBeUndefined();
      expect(afterDismiss?.diffSummary).toBeUndefined();
      expect(afterDismiss?.unreadCount).toBe(0);
      expect(afterDismiss?.modelId).toBe("claude-sonnet-5");
      expect(
        keel.store.listChatEntries("personal-ade", { sessionId: botId, limit: 10 }).entries.length,
      ).toBe(1);

      // (b) Archiving a worktree session after restart still releases the git worktree on disk.
      const wtProvider = keel.getWorkspaceProvider("git-worktree")!;
      const ref = await wtProvider.acquire({ taskId: "wt-restart", basePath: repoDir });
      expect(existsSync(ref.path)).toBe(true);
      const wtSess = sessionManager.registerWorkerSession({
        taskId: "t-wt-restart",
        title: "wt-restart",
        agentKind: "pi",
        cwd: ref.path,
        worktreeBranch: ref.branch,
        worktreePath: ref.path,
        repoId: repo.id,
        repoName: repo.name,
      });
      expect(workspaceRefs.size).toBe(0);

      const archived = await sessionManager.close(wtSess.id, { removeWorktree: true });
      expect(archived).toBe(true);
      expect(existsSync(ref.path)).toBe(false);
      expect(sessionManager.get(wtSess.id)).toBeUndefined();

      await keel.stop();
    } finally {
      rmSync(wsDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(extWtRoot, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
