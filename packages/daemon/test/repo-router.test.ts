import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentAdapter, type DurableRuntime, createKeel } from "@keel/core";
import type { RepoRecord, ServerProjectionEvent } from "@keel/protocol";
import { RepoRegistry } from "@keel/workspace-worktree";
import { WebSocket } from "ws";
import {
  KeelDaemon,
  SessionManager,
  parseTextRepoMentions,
  phoneticKey,
  resolveClarificationReply,
  routeVoiceTranscript,
  sortReposForVoiceSlots,
} from "../src/index.ts";

function makeGitRepo(dir: string, pkgDescription?: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  if (pkgDescription) {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ description: pkgDescription }));
  }
  writeFileSync(join(dir, "README.md"), "# repo\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

function makeFakeAdapter(
  kind: string,
  calls: Array<{ handleId: string; cwd: string; prompt: string; isSend: boolean }>,
): AgentAdapter {
  let seq = 0;
  return {
    kind,
    capabilities: { streaming: false, resumable: true, interactiveApprovals: false },
    async spawn(req) {
      seq += 1;
      const handleId = `${kind}-${seq}`;
      calls.push({ handleId, cwd: req.cwd, prompt: req.prompt, isSend: false });
      req.onEvent({ type: "final", text: `ack:${req.prompt}` });
      return { handleId, adapterKind: kind, taskId: req.taskId, status: "running" };
    },
    async send(handleId, text) {
      calls.push({ handleId, cwd: "", prompt: text, isSend: true });
    },
    async interrupt() {},
    async terminate() {},
    async inspect() {
      return undefined;
    },
  };
}

describe("repo-router pure logic", () => {
  const repos: RepoRecord[] = [
    {
      id: "r-keel",
      name: "keel",
      path: "/ws/keel",
      branch: "main",
      active: true,
      addedAt: 1,
    },
    {
      id: "r-api",
      name: "api-gateway",
      path: "/ws/api-gateway",
      branch: "main",
      aliases: ["gateway"],
      active: false,
      addedAt: 2,
    },
    {
      id: "r-k8s",
      name: "k8s-ops",
      path: "/ws/k8s-ops",
      branch: "main",
      aliases: ["k8 zops", "k8s"],
      active: false,
      addedAt: 3,
    },
    {
      id: "r-auth",
      name: "auth-service",
      path: "/ws/auth-service",
      branch: "main",
      active: false,
      addedAt: 4,
    },
  ];

  test("phoneticKey folds STT homophones and punctuation cleanly", () => {
    expect(phoneticKey("keel")).toBe(phoneticKey("Kiel"));
    expect(phoneticKey("k8s-ops")).toBe(phoneticKey("K8 ZOPS"));
    expect(phoneticKey("api-gateway")).toBe(phoneticKey("API Gateway"));
  });

  test("sortReposForVoiceSlots is alphabetical regardless of active repo", () => {
    const names = sortReposForVoiceSlots(repos).map((r) => r.name);
    expect(names).toEqual(["api-gateway", "auth-service", "k8s-ops", "keel"]);
  });

  test("parseTextRepoMentions handles direct, @meta, mid-sentence, multi-repo, and file paths", () => {
    expect(parseTextRepoMentions("@keel fix failing tests", repos)).toEqual({
      kind: "direct_repo",
      repo: repos[0]!,
      strippedText: "fix failing tests",
    });
    expect(parseTextRepoMentions("@meta summarize active work", repos)).toEqual({
      kind: "direct_meta",
      strippedText: "summarize active work",
    });
    expect(parseTextRepoMentions("fix auth in @api-gateway", repos)).toEqual({
      kind: "meta_with_targets",
      repos: [repos[1]!],
      text: "fix auth in @api-gateway",
    });
    expect(parseTextRepoMentions("sync @keel and @api-gateway", repos)).toEqual({
      kind: "meta_with_targets",
      repos: [repos[0]!, repos[1]!],
      text: "sync @keel and @api-gateway",
    });
    expect(parseTextRepoMentions("check @src/index.ts for bugs", repos)).toEqual({
      kind: "none",
    });
  });

  test("routeVoiceTranscript handles slot switching, sticky target, phonetic fallback, hallucination guard, and clarify", async () => {
    // Numbered slots (1=api-gateway, 2=auth-service, 3=k8s-ops, 4=keel)
    const sw2 = await routeVoiceTranscript({
      transcript: "Switch to project two",
      repos,
      stickyTarget: "meta",
    });
    expect(sw2.kind).toBe("switch_repo");
    if (sw2.kind === "switch_repo") expect(sw2.repo.name).toBe("auth-service");

    const slotCmd = await routeVoiceTranscript({
      transcript: "Project 2, check the build",
      repos,
      stickyTarget: "meta",
    });
    expect(slotCmd).toEqual({
      kind: "switch_repo",
      repo: repos[3]!,
      trailingCommand: "check the build",
    });

    const backMeta = await routeVoiceTranscript({
      transcript: "Back to Meta",
      repos,
      stickyTarget: "r-keel",
    });
    expect(backMeta).toEqual({ kind: "switch_meta" });

    // Sticky target skips classifier completely
    let classifierCalled = false;
    const sticky = await routeVoiceTranscript({
      transcript: "Run the unit tests",
      repos,
      stickyTarget: "r-keel",
      llmClassify: async () => {
        classifierCalled = true;
        return null;
      },
    });
    expect(classifierCalled).toBe(false);
    expect(sticky).toEqual({
      kind: "direct_repo",
      repo: repos[0]!,
      command: "Run the unit tests",
      sticky: true,
    });

    // Offline phonetic fallback handles real Parakeet distortions
    expect(
      (
        await routeVoiceTranscript({
          transcript: "In Kiel, run the tests.",
          repos,
          stickyTarget: "meta",
        })
      ).kind,
    ).toBe("direct_repo");
    const k8s = await routeVoiceTranscript({
      transcript: "At K8 ZOPS check the cluster",
      repos,
      stickyTarget: "meta",
    });
    expect(k8s.kind === "direct_repo" && k8s.repo.id).toBe("r-k8s");
    const auth = await routeVoiceTranscript({
      transcript: "Add auth service check the token",
      repos,
      stickyTarget: "meta",
    });
    expect(auth.kind === "direct_repo" && auth.repo.id).toBe("r-auth");

    // Hallucinated repo ID from LLM classifier is rejected safely back to Meta
    const hallucinated = await routeVoiceTranscript({
      transcript: "check something",
      repos,
      stickyTarget: "meta",
      llmClassify: async () => ({
        action: "direct_repo",
        repoIds: ["does-not-exist"],
        confidence: 0.99,
        cleanedCommand: "check something",
      }),
    });
    expect(hallucinated).toEqual({ kind: "meta", command: "check something" });

    // Low-confidence LLM classification triggers safety clarification
    const lowConf = await routeVoiceTranscript({
      transcript: "check the service",
      repos,
      stickyTarget: "meta",
      llmClassify: async () => ({
        action: "direct_repo",
        repoIds: ["r-auth"],
        confidence: 0.62,
        cleanedCommand: "check the service",
      }),
    });
    expect(lowConf.kind).toBe("clarify");
    expect(resolveClarificationReply("the first one", [repos[3]!, repos[1]!], repos)).toEqual(
      repos[3]!,
    );
    expect(resolveClarificationReply("project 2", [repos[0]!], repos)).toEqual(repos[3]!);
    expect(resolveClarificationReply("cancel", [repos[0]!], repos)).toBe("cancel");

    // Empty-repo clarify decision from LLM MUST fall back to Meta (never hijack!)
    const emptyClarify = await routeVoiceTranscript({
      transcript: "me you",
      repos,
      stickyTarget: "meta",
      llmClassify: async () => ({
        action: "clarify",
        repoIds: [],
        confidence: 0.4,
        cleanedCommand: "me you",
        clarifyQuestion: "Which repo?",
      }),
    });
    expect(emptyClarify).toEqual({ kind: "meta", command: "me you" });

    // recentTurns and interruptedAssistantText are forwarded to llmClassify
    let seenRecent: Array<{ role: "user" | "assistant"; text: string }> | undefined;
    let seenInterrupted: string | undefined;
    await routeVoiceTranscript({
      transcript: "yeah scan it",
      repos,
      stickyTarget: "meta",
      recentTurns: [{ role: "assistant", text: "Want me to scan your repos?" }],
      interruptedAssistantText: "Want me to scan",
      llmClassify: async (inp) => {
        seenRecent = inp.recentTurns;
        seenInterrupted = inp.interruptedAssistantText;
        return {
          action: "meta",
          repoIds: [],
          confidence: 0.95,
          cleanedCommand: inp.transcript,
        };
      },
    });
    expect(seenRecent).toEqual([{ role: "assistant", text: "Want me to scan your repos?" }]);
    expect(seenInterrupted).toBe("Want me to scan");
  });
});

describe("@keel/daemon hybrid @repo & voice target routing", () => {
  test("routes text @repo directly, multi-repo to Meta with targets, and voice directly to Meta without classifier", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "keel-router-"));
    try {
      const wsDir = join(tmp, "ws");
      const dataDir = join(tmp, "data");
      const keelDirPath = join(wsDir, "keel");
      const apiDirPath = join(wsDir, "api-gateway");
      makeGitRepo(keelDirPath, "Keel control plane");
      makeGitRepo(apiDirPath, "API gateway service");

      const registry = new RepoRegistry({ dataDir, workspaceDir: wsDir });
      const keelRepo = await registry.importRepo(keelDirPath, { activate: true });
      const apiRepo = await registry.importRepo(apiDirPath, { activate: false });

      const metaCalls: Array<{ text: string; extra?: string }> = [];
      const runtime: DurableRuntime = {
        open: async () => {},
        resume: () => {},
        close: async () => {},
        watchEvents: () => () => {},
        submit: async (_sid, input) => {
          metaCalls.push({ text: input.content });
          return { submissionId: "s-1", wait: async () => ({ status: "done" as const }) };
        },
        abort: async () => {},
        signal: async () => ({ status: "delivered" }),
        configure: async () => {},
        reset: async () => {},
        registerBeforeToolHook: () => {},
      };

      const keel = createKeel({
        profileId: "personal-ade",
        sqlitePath: join(dataDir, "keel.sqlite"),
        runtime,
      });
      await keel.start();

      const adapterCalls: Array<{
        handleId: string;
        cwd: string;
        prompt: string;
        isSend: boolean;
      }> = [];
      const fakePi = makeFakeAdapter("pi", adapterCalls);
      const cfg = {
        token: "tok",
        machine: "box",
        defaultProfile: "personal-ade",
        defaultAgent: "pi",
        defaultThinkingLevel: "off" as const,
        defaultMode: "accept-edits" as const,
        ttsMuted: false,
        ttsProvider: "auto",
      };
      const sessionManager = new SessionManager({
        dataDir,
        keel,
        hostConfig: cfg,
        repoRegistry: registry,
        getAdapter: (k) => (k === "pi" ? fakePi : undefined),
      });

      const daemon = new KeelDaemon({
        keel,
        token: "tok",
        machine: "box",
        repoRegistry: registry,
        sessionManager,
        hostConfig: cfg,
        writePairJson: false,
      });
      const pair = await daemon.listen(0, "127.0.0.1");
      const ws = new WebSocket(`ws://127.0.0.1:${pair.port}/ws`);
      const events: ServerProjectionEvent[] = [];

      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => {
          ws.send(JSON.stringify({ type: "hello", token: "tok", client: "test" }));
        });
        ws.on("message", (d) => {
          const ev = JSON.parse(d.toString()) as ServerProjectionEvent;
          events.push(ev);
          if (ev.type === "hello_ok") resolve();
        });
        ws.once("error", reject);
      });

      const waitFor = (pred: (e: ServerProjectionEvent) => boolean) =>
        new Promise<void>((resolve, reject) => {
          const start = performance.now();
          const t = setInterval(() => {
            if (events.some(pred)) {
              clearInterval(t);
              resolve();
            } else if (performance.now() - start > 2000) {
              clearInterval(t);
              reject(new Error("timeout waiting for daemon event"));
            }
          }, 10);
        });

      // 1. repo_update saves aliases
      ws.send(
        JSON.stringify({
          type: "repo_update",
          id: keelRepo.id,
          aliases: ["kiel"],
          description: "Control plane",
        }),
      );
      await waitFor(
        (e) =>
          e.type === "state_snapshot" &&
          (e.snapshot.repos?.find((r) => r.id === keelRepo.id)?.aliases?.includes("kiel") ?? false),
      );

      // 2. Single leading @keel routes straight to persistent bot session (0 Meta calls)
      ws.send(JSON.stringify({ type: "chat", text: "@keel fix tests", source: "text" }));
      await waitFor(
        (e) => e.type === "state_snapshot" && e.snapshot.activeSessionId === `bot-${keelRepo.id}`,
      );
      expect(metaCalls.length).toBe(0);
      expect(adapterCalls.length).toBe(1);
      expect(adapterCalls[0]?.prompt).toBe("fix tests");

      // Second @keel reuses exact same persistent bot handle
      ws.send(JSON.stringify({ type: "chat", text: "@keel also check lint", source: "text" }));
      await new Promise((r) => setTimeout(r, 80));
      expect(adapterCalls.length).toBe(2);
      expect(adapterCalls[1]?.isSend).toBe(true);
      expect(adapterCalls[1]?.handleId).toBe(adapterCalls[0]?.handleId);

      // 3. Multi-repo @keel and @api-gateway routes to Meta with pre-resolved metadata
      ws.send(
        JSON.stringify({
          type: "chat",
          text: "sync @keel and @api-gateway",
          source: "text",
        }),
      );
      await waitFor((e) => e.type === "state_snapshot" && e.snapshot.activeSessionId === "meta");
      expect(metaCalls.length).toBe(1);
      expect(metaCalls[0]?.text).toContain("[Resolved Repo Targets]");
      expect(metaCalls[0]?.text).toContain(`"repoId":"${keelRepo.id}"`);
      expect(metaCalls[0]?.text).toContain(`"repoId":"${apiRepo.id}"`);

      // 4. Voice turns route straight to Meta (zero classifier, zero clarify hijack, never leaves Meta)
      const callsBeforeVoice = adapterCalls.length;
      const metaBeforeVoice = metaCalls.length;
      ws.send(JSON.stringify({ type: "chat", text: "ambiguous check build", source: "voice" }));
      await new Promise((r) => setTimeout(r, 80));
      expect(adapterCalls.length).toBe(callsBeforeVoice);
      expect(metaCalls.length).toBe(metaBeforeVoice + 1);
      expect(metaCalls.at(-1)?.text).toContain("[Registered Repos:");
      expect(metaCalls.at(-1)?.text).toContain("User: ambiguous check build");

      // 5. voice_target_set updates snapshot voiceTarget (backward-compatible)
      ws.send(JSON.stringify({ type: "voice_target_set", target: apiRepo.id }));
      await waitFor((e) => e.type === "state_snapshot" && e.snapshot.voiceTarget === apiRepo.id);

      ws.close();
      await daemon.close();
      await keel.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("syncRepoBots, worker tree linking, unread counts, live handle steering, and passive return note", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "keel-tree-"));
    try {
      const wsDir = join(tmp, "ws");
      const dataDir = join(tmp, "data");
      const keelDirPath = join(wsDir, "keel");
      const apiDirPath = join(wsDir, "api-gateway");
      makeGitRepo(keelDirPath, "Keel control plane");
      makeGitRepo(apiDirPath, "API gateway service");

      const registry = new RepoRegistry({ dataDir, workspaceDir: wsDir });
      const keelRepo = await registry.importRepo(keelDirPath, { activate: true });
      const apiRepo = await registry.importRepo(apiDirPath, { activate: false });

      const metaCalls: string[] = [];
      const runtime: DurableRuntime = {
        open: async () => {},
        resume: () => {},
        close: async () => {},
        watchEvents: () => () => {},
        submit: async (_sid, input) => {
          metaCalls.push(input.content);
          return { submissionId: "s-tree", wait: async () => ({ status: "done" as const }) };
        },
        abort: async () => {},
        signal: async () => ({ status: "delivered" }),
        configure: async () => {},
        reset: async () => {},
        registerBeforeToolHook: () => {},
      };

      const keel = createKeel({
        profileId: "personal-ade",
        sqlitePath: join(dataDir, "keel.sqlite"),
        runtime,
      });
      await keel.start();

      const adapterCalls: Array<{
        handleId: string;
        cwd: string;
        prompt: string;
        isSend: boolean;
      }> = [];
      const fakePi = makeFakeAdapter("pi", adapterCalls);
      const cfg = {
        token: "tok",
        machine: "box",
        defaultProfile: "personal-ade",
        defaultAgent: "pi",
        defaultThinkingLevel: "off" as const,
        defaultMode: "accept-edits" as const,
        ttsMuted: false,
        ttsProvider: "auto",
      };
      const sm = new SessionManager({
        dataDir,
        keel,
        hostConfig: cfg,
        repoRegistry: registry,
        getAdapter: (k) => (k === "pi" ? fakePi : undefined),
      });

      // 1. Lazy #main bots exist for every repo with zero spawned handles
      const listed = sm.list();
      expect(listed.some((s) => s.id === `bot-${keelRepo.id}`)).toBe(true);
      expect(listed.some((s) => s.id === `bot-${apiRepo.id}`)).toBe(true);
      expect(adapterCalls.length).toBe(0);

      // 2. Meta-spawned worktree links to parent repo, persists prompt, and tracks unread off-session
      const wt = sm.registerWorkerSession({
        taskId: "t-wt-1",
        title: "fix-sse-dedupe",
        agentKind: "pi",
        cwd: `${keelRepo.path}/.keel-worktrees/fix-sse-dedupe`,
        worktreeBranch: "fix-sse-dedupe",
        worktreePath: `${keelRepo.path}/.keel-worktrees/fix-sse-dedupe`,
        prompt: "Unify activeMessageIds per turn",
      });
      expect(wt.repoId).toBe(keelRepo.id);
      expect(wt.unreadCount).toBe(1);
      const wtChat = keel.store.listChatEntries("personal-ade", { sessionId: wt.id });
      expect(wtChat.entries[0]?.text).toBe("Unify activeMessageIds per turn");

      sm.attachWorkerHandle(wt.id, fakePi, "pi-live-1");
      sm.recordWorkerEvent(wt.id, { type: "final", text: "SSE dedupe tests green." });
      expect(sm.get(wt.id)?.unreadCount).toBe(2);
      expect(sm.get(wt.id)?.lastMessagePreview).toContain("SSE dedupe tests green.");

      // 3. Selecting worktree clears unread; follow-up chat steers live handle instead of respawning
      sm.select(wt.id);
      expect(sm.get(wt.id)?.unreadCount).toBe(0);
      await sm.sendMessage(wt.id, "Also add a unit test", "text");
      expect(adapterCalls.length).toBe(1);
      expect(adapterCalls[0]?.isSend).toBe(true);
      expect(adapterCalls[0]?.handleId).toBe("pi-live-1");

      // 4. Returning to Meta captures passive lastReturnedNote and injects it once into Meta's next turn
      sm.select("meta");
      const note = sm.getLastReturnedNote();
      expect(note).toContain("keel / fix-sse-dedupe");
      await sm.sendMessage("meta", "Summarize progress", "text");
      expect(metaCalls[0]).toContain("[Recent Direct Chat:");
      expect(metaCalls[0]).toContain("keel / fix-sse-dedupe");
      expect(sm.getLastReturnedNote()).toBeUndefined();

      await keel.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("barge-in injects spoken interruption context without aborting tools, and TTS ignores non-Meta sessions", async () => {
    const { startVoiceSidecar } = await import("@keel/voice-sidecar");
    const tmp = mkdtempSync(join(tmpdir(), "keel-barge-ctx-"));
    try {
      const wsDir = join(tmp, "ws");
      const dataDir = join(tmp, "data");
      const keelDirPath = join(wsDir, "keel");
      makeGitRepo(keelDirPath, "Keel control plane");

      const registry = new RepoRegistry({ dataDir, workspaceDir: wsDir });
      await registry.importRepo(keelDirPath, { activate: true });

      const metaCalls: string[] = [];
      let abortCount = 0;
      const runtime: DurableRuntime = {
        open: async () => {},
        resume: () => {},
        close: async () => {},
        watchEvents: () => () => {},
        submit: async (_sid, input) => {
          metaCalls.push(input.content);
          return { submissionId: `s-${metaCalls.length}`, wait: async () => ({ status: "done" }) };
        },
        abort: async () => {
          abortCount += 1;
        },
        signal: async () => ({ status: "delivered" }),
        configure: async () => {},
        reset: async () => {},
        registerBeforeToolHook: () => {},
      };

      const keel = createKeel({
        profileId: "personal-ade",
        sqlitePath: join(dataDir, "keel.sqlite"),
        runtime,
      });
      await keel.start();

      const cfg = {
        token: "tok",
        machine: "box",
        defaultProfile: "personal-ade",
        defaultAgent: "pi",
        defaultThinkingLevel: "off" as const,
        defaultMode: "accept-edits" as const,
        ttsMuted: false,
        ttsProvider: "auto",
      };
      const sessionManager = new SessionManager({
        dataDir,
        keel,
        hostConfig: cfg,
        repoRegistry: registry,
      });

      const sidecar = await startVoiceSidecar({
        token: "tok",
        fake: true,
        synthesize: async (_text, signal, onChunk) => {
          for (let i = 0; i < 10; i++) {
            if (signal.aborted) return;
            onChunk(Buffer.alloc(4800));
            await Bun.sleep(50);
          }
        },
      });

      const daemon = new KeelDaemon({
        keel,
        token: "tok",
        machine: "box",
        repoRegistry: registry,
        sessionManager,
        hostConfig: cfg,
        writePairJson: false,
        voice: { url: () => sidecar.url, ready: () => true },
      });
      const pair = await daemon.listen(0, "127.0.0.1");
      const ctrlWs = new WebSocket(`ws://127.0.0.1:${pair.port}/ws`);
      const voiceWs = new WebSocket(`ws://127.0.0.1:${pair.port}/voice`);
      const vFrames: Array<Record<string, any>> = [];

      await Promise.all([
        new Promise<void>((resolve) => {
          ctrlWs.once("open", () =>
            ctrlWs.send(JSON.stringify({ type: "hello", token: "tok", client: "test" })),
          );
          ctrlWs.on("message", (d) => {
            if (JSON.parse(d.toString()).type === "hello_ok") resolve();
          });
        }),
        new Promise<void>((resolve) => {
          voiceWs.once("open", () =>
            voiceWs.send(
              JSON.stringify({ type: "hello", token: "tok", client: "test", mode: "vad" }),
            ),
          );
          voiceWs.on("message", (d, isBin) => {
            if (isBin) return;
            const m = JSON.parse(d.toString());
            vFrames.push(m);
            if (m.type === "voice_hello_ok") resolve();
          });
        }),
      ]);

      // Emit an assistant reply so daemon speaks it via /voice
      keel.projections.publish({
        type: "chat_final",
        entry: {
          id: "a-barge-1",
          sessionId: "meta",
          role: "assistant",
          text: "In keel, I can run the test suite and check recent commits for regressions right now.",
          source: "text",
          ts: Date.now(),
          agentId: "meta",
          status: "final",
        },
      });
      await new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (vFrames.some((f) => f.type === "tts_start")) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > 1500) {
            clearInterval(t);
            reject(new Error("timeout waiting for tts_start"));
          }
        }, 5);
      });

      // Manual interrupt with playedMs -> must NOT abort running session/tools!
      voiceWs.send(JSON.stringify({ type: "interrupt", playedMs: 260 }));
      await new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (vFrames.some((f) => f.type === "tts_end" && f.interrupted === true)) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > 1000) {
            clearInterval(t);
            reject(new Error("timeout waiting for tts_end"));
          }
        }, 5);
      });
      expect(abortCount).toBe(0);

      // Voice turn routes straight to Meta with barge-in context
      ctrlWs.send(
        JSON.stringify({ type: "chat", text: "actually just check git status", source: "voice" }),
      );
      await Bun.sleep(100);

      expect(metaCalls.length).toBe(1);
      expect(metaCalls[0]).toContain("[Voice Barge-In Context:");
      expect(metaCalls[0]).toContain("In keel, I can run");
      expect(metaCalls[0]).toContain("User: actually just check git status");

      // Non-Meta session completion must NOT trigger TTS playback over Meta Live Voice
      const ttsStartsBefore = vFrames.filter((f) => f.type === "tts_start").length;
      keel.projections.publish({
        type: "chat_final",
        entry: {
          id: "a-worker-1",
          sessionId: "sess-worker-1",
          role: "assistant",
          text: "Background worker finished a long refactor.",
          source: "text",
          ts: Date.now(),
          agentId: "agy",
          status: "final",
        },
      });
      await Bun.sleep(120);
      expect(vFrames.filter((f) => f.type === "tts_start").length).toBe(ttsStartsBefore);

      ctrlWs.close();
      voiceWs.close();
      await daemon.close();
      await sidecar.close();
      await keel.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
