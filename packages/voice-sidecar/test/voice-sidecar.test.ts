import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  resolveVadModelPath,
  resolveVadWorkerCommand,
  sanitizeForSpeech,
  startVoiceSidecar,
} from "../src/index.ts";
import { float32ToPcm16 } from "../src/wav.ts";

describe("@keel/voice-sidecar", () => {
  test("LOD 0 spoken prose sanitizer strips code, diffs, JSON, and URLs", () => {
    const raw =
      "Done! Updated auth refresh.\n```diff\n-old\n+new\n```\nSee https://example.com/pr/1";
    const spoken = sanitizeForSpeech(raw);
    expect(spoken).not.toContain("```");
    expect(spoken).not.toContain("-old");
    expect(spoken).not.toContain("https://");
    expect(spoken).toContain("diff is on your screen");
  });

  test("VAD loopback + sub-100ms barge-in interruption (fake deterministic mode)", async () => {
    const sidecar = await startVoiceSidecar({ token: "v-tok", fake: true });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    let audioChunksDuringSpeech = 0;

    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        // Attempt unauthenticated __speak__ before hello — must be silently ignored.
        ws.send(JSON.stringify({ type: "__speak__", id: "unauth-1", text: "should not speak" }));
        setTimeout(() => {
          ws.send(JSON.stringify({ type: "hello", token: "v-tok", client: "test", mode: "vad" }));
        }, 40);
      });
      ws.on("message", (d, isBin) => {
        if (isBin) {
          audioChunksDuringSpeech += 1;
          return;
        }
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });
    expect(frames.some((f) => f.type === "tts_start")).toBe(false);

    // Trigger TTS speaking
    const ttsStarted = new Promise<void>((r) => {
      const check = setInterval(() => {
        if (frames.some((f) => f.type === "tts_start")) {
          clearInterval(check);
          r();
        }
      }, 10);
    });
    ws.send(
      JSON.stringify({
        type: "__speak__",
        id: "tts-1",
        text: "Hello there, this is a longer spoken response.",
      }),
    );
    await ttsStarted;

    // Wait briefly for at least 1 audio chunk, then barge in with manual interrupt and measure latency!
    await Bun.sleep(60);
    expect(audioChunksDuringSpeech).toBeGreaterThanOrEqual(1);

    const t0 = performance.now();
    const interruptedPromise = new Promise<number>((r) => {
      const check = setInterval(() => {
        if (frames.some((f) => f.type === "tts_end" && f.interrupted === true)) {
          clearInterval(check);
          r(performance.now() - t0);
        }
      }, 2);
    });
    ws.send(JSON.stringify({ type: "interrupt" }));
    const latencyMs = await interruptedPromise;
    expect(latencyMs).toBeLessThan(100);

    // Feed voiced PCM16 sine wave -> silence -> assert stt_final
    const sttFinalPromise = new Promise<string>((r) => {
      const check = setInterval(() => {
        const hit = frames.find((f) => f.type === "stt_final");
        if (hit) {
          clearInterval(check);
          r(String(hit.text));
        }
      }, 10);
    });
    const loud = new Float32Array(5120);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(loud), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(12800)), { binary: true });
    expect(await sttFinalPromise).toBe("quick brown fox");

    // Batch WAV upload check against real voice-sample.wav fixture
    const wavBuf = readFileSync(join(import.meta.dir, "fixtures/voice-sample.wav"));
    const resp = await fetch(`${sidecar.url}/transcribe`, {
      method: "POST",
      headers: { authorization: "Bearer v-tok", "content-type": "audio/wav" },
      body: wavBuf,
    });
    expect(resp.status).toBe(200);
    const data = (await resp.json()) as { ok: boolean; transcript: string };
    expect(data.ok).toBe(true);
    expect(data.transcript.length).toBeGreaterThan(0);

    ws.close();
    await sidecar.close();
  });

  test("hands-free speech barge-in ignores brief 1-window blip, cuts TTS in <150ms on sustained speech, and captures interrupting utterance", async () => {
    const sidecar = await startVoiceSidecar({ token: "v-tok", fake: true });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    let audioChunksDuringSpeech = 0;

    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-tok", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) {
          audioChunksDuringSpeech += 1;
          return;
        }
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const ttsStarted = new Promise<void>((r) => {
      const check = setInterval(() => {
        if (frames.some((f) => f.type === "tts_start")) {
          clearInterval(check);
          r();
        }
      }, 10);
    });
    ws.send(
      JSON.stringify({
        type: "__speak__",
        id: "tts-barge",
        text: "This is a long continuous spoken response designed to stay active for barge-in testing.",
      }),
    );
    await ttsStarted;
    await Bun.sleep(60);
    expect(audioChunksDuringSpeech).toBeGreaterThanOrEqual(1);

    // 1. Brief 1-window blip (512 samples) + silence must NOT trigger barge-in.
    const blip = new Float32Array(512);
    for (let i = 0; i < blip.length; i++) blip[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(blip), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(2048)), { binary: true });
    await Bun.sleep(80);
    expect(frames.some((f) => f.type === "tts_end" && f.interrupted === true)).toBe(false);

    // 2. Sustained voiced speech (without manual interrupt) must cut TTS in <150ms.
    const t0 = performance.now();
    const interruptedPromise = new Promise<number>((r) => {
      const check = setInterval(() => {
        if (frames.some((f) => f.type === "tts_end" && f.interrupted === true)) {
          clearInterval(check);
          r(performance.now() - t0);
        }
      }, 2);
    });
    const loud = new Float32Array(5120);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(loud), { binary: true });
    const latencyMs = await interruptedPromise;
    expect(latencyMs).toBeLessThan(150);

    // 3. Silence finalizes the interrupting utterance cleanly with pre-roll preserved.
    const sttFinalPromise = new Promise<string>((r) => {
      const check = setInterval(() => {
        const hit = frames.find((f) => f.type === "stt_final");
        if (hit) {
          clearInterval(check);
          r(String(hit.text));
        }
      }, 10);
    });
    ws.send(float32ToPcm16(new Float32Array(12800)), { binary: true });
    expect(await sttFinalPromise).toBe("quick brown fox");

    ws.close();
    await sidecar.close();
  });

  test("post-synthesis tail-playback keeps barge-in gate active until playback_done", async () => {
    const sidecar = await startVoiceSidecar({
      token: "v-tok",
      fake: true,
      synthesize: async (_text, _signal, onChunk) => {
        // Yield a single 100ms 24 kHz mono PCM16 chunk (4800 B) immediately.
        onChunk(Buffer.alloc(4800));
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];

    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-tok", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: (f: Record<string, any>) => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const check = setInterval(() => {
          if (frames.some(pred)) {
            clearInterval(check);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(check);
            reject(new Error(`timed out waiting for frame (${frames.length} seen)`));
          }
        }, 5);
      });

    // 1. Trigger fast synthesis so tts_end(interrupted: false) arrives before client finishes playback.
    ws.send(JSON.stringify({ type: "__speak__", id: "tts-tail-1", text: "Hello fast world." }));
    await waitFor((f) => f.type === "tts_end" && f.id === "tts-tail-1" && f.interrupted === false);

    // 1-window blip + silence must NOT trigger barge-in during tail playback.
    const blip = new Float32Array(512);
    for (let i = 0; i < blip.length; i++) blip[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(blip), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(2048)), { binary: true });
    await Bun.sleep(80);
    expect(
      frames.some((f) => f.type === "tts_end" && f.id === "tts-tail-1" && f.interrupted === true),
    ).toBe(false);

    // Sustained voiced speech during tail playback must emit tts_end(interrupted: true) and capture utterance.
    const loud = new Float32Array(5120);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(loud), { binary: true });
    await waitFor((f) => f.type === "tts_end" && f.id === "tts-tail-1" && f.interrupted === true);

    ws.send(float32ToPcm16(new Float32Array(12800)), { binary: true });
    await waitFor((f) => f.type === "stt_final" && f.text === "quick brown fox");

    // 2. Follow-up utterance: playback_done immediately transitions voice_state back to listening.
    ws.send(JSON.stringify({ type: "__speak__", id: "tts-tail-2", text: "Second fast reply." }));
    await waitFor((f) => f.type === "tts_end" && f.id === "tts-tail-2" && f.interrupted === false);
    const statesBefore = frames.filter((f) => f.type === "voice_state");
    expect(statesBefore.at(-1)?.state).toBe("speaking");

    const t0 = performance.now();
    const listenAfterDone = new Promise<number>((resolve, reject) => {
      const check = setInterval(() => {
        const last = frames.filter((f) => f.type === "voice_state").at(-1);
        if (last?.state === "listening") {
          clearInterval(check);
          resolve(performance.now() - t0);
        } else if (performance.now() - t0 > 500) {
          clearInterval(check);
          reject(new Error(`voice_state stayed ${String(last?.state)}`));
        }
      }, 2);
    });
    ws.send(JSON.stringify({ type: "playback_done" }));
    const transitionMs = await listenAfterDone;
    expect(transitionMs).toBeLessThan(200);

    ws.close();
    await sidecar.close();
  });

  test("VAD model/worker resolution guards compiled /$bunfs/ paths and supports env overrides", () => {
    const realAsset = join(import.meta.dir, "..", "assets", "silero_vad.onnx");
    expect(
      resolveVadModelPath(undefined, {
        moduleDir: join(import.meta.dir, "..", "src"),
        homeDir: "/nonexistent/home",
        env: {},
      }),
    ).toBe(realAsset);

    expect(
      resolveVadModelPath(undefined, {
        moduleDir: "/$bunfs/root",
        homeDir: "/nonexistent/home",
        env: {},
      }),
    ).toBeNull();

    expect(
      resolveVadModelPath(undefined, {
        moduleDir: "/$bunfs/root",
        homeDir: "/nonexistent/home",
        env: { KEEL_VAD_MODEL: realAsset },
      }),
    ).toBe(realAsset);

    expect(
      resolveVadWorkerCommand(realAsset, {
        moduleDir: "/$bunfs/root",
        execPath: "/usr/local/bin/keel",
        env: {},
      }),
    ).toBeNull();

    expect(
      resolveVadWorkerCommand(realAsset, {
        moduleDir: "/$bunfs/root",
        execPath: "/usr/local/bin/keel",
        env: { KEEL_VAD_WORKER_CMD: "bun /opt/vad.ts" },
      }),
    ).toEqual({ command: "bun", args: ["/opt/vad.ts", realAsset] });

    const devWorker = resolveVadWorkerCommand(realAsset, {
      moduleDir: join(import.meta.dir, "..", "src"),
      execPath: process.execPath,
      env: {},
    });
    expect(devWorker?.command).toBe(process.execPath);
    expect(devWorker?.args[1]).toBe(realAsset);

    const pkgDir = mkdtempSync(join(tmpdir(), "keel-vad-pkg-"));
    try {
      const bundledWorker = join(pkgDir, "vad-worker.mjs");
      writeFileSync(bundledWorker, "// packaged vad worker stub\n");
      const pkgWorker = resolveVadWorkerCommand(realAsset, {
        moduleDir: pkgDir,
        execPath: "/usr/local/bin/node",
        env: {},
      });
      expect(pkgWorker).toEqual({
        command: "/usr/local/bin/node",
        args: [bundledWorker, realAsset],
      });
    } finally {
      rmSync(pkgDir, { recursive: true, force: true });
    }
  });

  test("multi-pause turn compaction emits stt_partial and merges into one stt_final", async () => {
    const phrases = ["I need you to.", "check keel tests."];
    let idx = 0;
    const capturedLengths: number[] = [];
    const sidecar = await startVoiceSidecar({
      token: "v-compact",
      fake: true,
      preRollWindows: 4,
      partialPauseWindows: 4,
      endOfTurnWindows: 8,
      incompleteTurnWindows: 16,
      shortReplyWindows: 6,
      stt: {
        status: { ready: true, label: "seq-stt" },
        transcribe: async (samples) => {
          capturedLengths.push(samples.length);
          return phrases[idx++] ?? "";
        },
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-compact", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: () => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(t);
            reject(new Error(`timeout; frames=${JSON.stringify(frames)}`));
          }
        }, 5);
      });

    const loud = new Float32Array(512 * 4);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.2) * 0.5;

    // Pre-roll silence (4 windows), then first phrase + short pause (10 silence windows < incomplete 16)
    ws.send(float32ToPcm16(new Float32Array(512 * 4)), { binary: true });
    ws.send(float32ToPcm16(loud), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 10)), { binary: true });
    await waitFor(() =>
      frames.some((f) => f.type === "stt_partial" && f.committed === "I need you to."),
    );
    expect(frames.some((f) => f.type === "stt_final")).toBe(false);
    // Pre-roll preserved: 4 pre-roll + 4 voiced + 4 pause = 12 windows (6144 samples)
    expect(capturedLengths[0]).toBe(512 * 12);

    // Resume second phrase + enough silence (10 windows >= endOfTurn 8)
    ws.send(float32ToPcm16(loud), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 10)), { binary: true });
    await waitFor(() => frames.some((f) => f.type === "stt_final"));

    const finals = frames.filter((f) => f.type === "stt_final");
    expect(finals.length).toBe(1);
    expect(finals[0]?.text).toBe("I need you to check keel tests.");

    ws.close();
    await sidecar.close();
  });

  test("explicit commit frame flushes buffered incomplete speech immediately", async () => {
    const sidecar = await startVoiceSidecar({
      token: "v-commit",
      fake: true,
      partialPauseWindows: 4,
      endOfTurnWindows: 40,
      incompleteTurnWindows: 80,
      stt: {
        status: { ready: true, label: "stub-stt" },
        transcribe: async () => "I need you to",
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-commit", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const loud = new Float32Array(512 * 4);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(loud), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 5)), { binary: true });
    await Bun.sleep(60);
    expect(frames.some((f) => f.type === "stt_final")).toBe(false);

    ws.send(JSON.stringify({ type: "commit" }));
    await new Promise<void>((resolve, reject) => {
      const start = performance.now();
      const t = setInterval(() => {
        if (frames.some((f) => f.type === "stt_final")) {
          clearInterval(t);
          resolve();
        } else if (performance.now() - start > 1000) {
          clearInterval(t);
          reject(new Error("timed out waiting for commit stt_final"));
        }
      }, 5);
    });
    expect(frames.find((f) => f.type === "stt_final")?.text).toBe("I need you to");

    ws.close();
    await sidecar.close();
  });

  test("false-interruption backchannel emits tts_pause then tts_resume without interrupting", async () => {
    const sidecar = await startVoiceSidecar({
      token: "v-backchannel",
      fake: true,
      partialPauseWindows: 4,
      bargeInConsecutiveWindows: 3,
      bargeInConfirmWindows: 7,
      stt: {
        status: { ready: true, label: "bc-stt" },
        transcribe: async () => "uh-huh",
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(
          JSON.stringify({ type: "hello", token: "v-backchannel", client: "test", mode: "vad" }),
        );
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: () => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(t);
            reject(new Error(`timeout; frames=${JSON.stringify(frames)}`));
          }
        }, 5);
      });

    ws.send(
      JSON.stringify({
        type: "__speak__",
        id: "tts-bc",
        text: "This is a long continuous explanation so the assistant keeps speaking across backchannels.",
      }),
    );
    await waitFor(() => frames.some((f) => f.type === "tts_start"));

    // 4 loud windows (>=3 onset, <7 confirm) followed by silence
    const shortLoud = new Float32Array(512 * 4);
    for (let i = 0; i < shortLoud.length; i++) shortLoud[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(shortLoud), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 6)), { binary: true });

    await waitFor(() => frames.some((f) => f.type === "tts_pause"));
    await waitFor(() => frames.some((f) => f.type === "tts_resume"));
    expect(frames.some((f) => f.type === "tts_end" && f.interrupted === true)).toBe(false);
    expect(frames.some((f) => f.type === "stt_final")).toBe(false);

    ws.close();
    await sidecar.close();
  });

  test("real interruption emits tts_end(interrupted: true, spokenText) and Smart Turn adjusts wait", async () => {
    let smartTurnProb = 0.2;
    const sidecar = await startVoiceSidecar({
      token: "v-smart",
      fake: true,
      preRollWindows: 4,
      partialPauseWindows: 4,
      endOfTurnWindows: 8,
      incompleteTurnWindows: 18,
      shortReplyWindows: 6,
      smartTurn: async () => smartTurnProb,
      stt: {
        status: { ready: true, label: "smart-stt" },
        transcribe: async () => "Check the latest logs.",
      },
      synthesize: async (_text, signal, onChunk) => {
        for (let i = 0; i < 8; i++) {
          if (signal.aborted) return;
          onChunk(Buffer.alloc(4800));
          await Bun.sleep(60);
        }
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-smart", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: () => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(t);
            reject(new Error(`timeout; frames=${JSON.stringify(frames)}`));
          }
        }, 5);
      });

    ws.send(
      JSON.stringify({
        type: "__speak__",
        id: "tts-prefix",
        text: "In road-99 everything is clean and there are no active tasks running right now.",
      }),
    );
    await waitFor(() => frames.some((f) => f.type === "tts_start"));
    await Bun.sleep(220);

    // Sustained speech (8 windows >= confirm 7) -> instant interrupt with spokenText
    const loud = new Float32Array(512 * 8);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.2) * 0.5;
    ws.send(float32ToPcm16(loud), { binary: true });
    await waitFor(() => frames.some((f) => f.type === "tts_end" && f.interrupted === true));
    const endFrame = frames.find((f) => f.type === "tts_end" && f.interrupted === true);
    expect(typeof endFrame?.spokenText).toBe("string");
    expect((endFrame?.spokenText as string).startsWith("In road-99")).toBe(true);

    // Low Smart Turn prob (0.2) holds across 10 silence windows (< 18)
    ws.send(float32ToPcm16(new Float32Array(512 * 10)), { binary: true });
    await Bun.sleep(80);
    expect(frames.some((f) => f.type === "stt_final")).toBe(false);

    // High Smart Turn prob (0.9) on a follow-up phrase finishes quickly within 10 windows
    smartTurnProb = 0.9;
    ws.send(float32ToPcm16(new Float32Array(512 * 10)), { binary: true });
    await waitFor(() => frames.some((f) => f.type === "stt_final"));
    expect(frames.filter((f) => f.type === "stt_final").length).toBe(1);

    ws.close();
    await sidecar.close();
  });

  test("POST /transcribe filters STT silence/noise artifacts to empty string", async () => {
    const sidecar = await startVoiceSidecar({
      token: "v-noise",
      fake: true,
      stt: {
        status: { ready: true, label: "noise-stt" },
        transcribe: async () => "[BLANK_AUDIO]",
      },
    });
    try {
      const wavBuf = readFileSync(join(import.meta.dir, "fixtures/voice-sample.wav"));
      const resp = await fetch(`${sidecar.url}/transcribe`, {
        method: "POST",
        headers: { authorization: "Bearer v-noise", "content-type": "audio/wav" },
        body: wavBuf,
      });
      expect(resp.status).toBe(200);
      const data = (await resp.json()) as { ok: boolean; transcript: string };
      expect(data).toEqual({ ok: true, transcript: "" });
    } finally {
      await sidecar.close();
    }
  });

  test("intermittent 1-2 window noise claps during post-speech pause do not postpone sending", async () => {
    const sidecar = await startVoiceSidecar({
      token: "v-claps",
      fake: true,
      partialPauseWindows: 4,
      endOfTurnWindows: 12,
      incompleteTurnWindows: 24,
      shortReplyWindows: 8,
      resumeOnsetWindows: 3,
      resumeOnsetSpan: 5,
      stt: {
        status: { ready: true, label: "clap-stt" },
        transcribe: async () => "Check keel tests.",
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-claps", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: () => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(t);
            reject(new Error(`timeout; frames=${JSON.stringify(frames)}`));
          }
        }, 5);
      });

    const sine = (windows: number, amp = 0.5) => {
      const a = new Float32Array(512 * windows);
      for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.2) * amp;
      return float32ToPcm16(a);
    };

    // User speaks 6 windows, pauses 5 windows (enters waiting state)
    ws.send(sine(6), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 5)), { binary: true });
    await waitFor(() =>
      frames.some((f) => f.type === "stt_partial" && f.committed === "Check keel tests."),
    );

    // Send 2-window loud clap followed by 6 silent windows (< endOfTurn 12) + 2-window clap + 4 silent windows
    // Old single-threshold logic would reset silence on every clap; new 3/5 debounce commits right on time.
    ws.send(sine(2), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 6)), { binary: true });
    ws.send(sine(2), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 4)), { binary: true });

    await waitFor(() => frames.some((f) => f.type === "stt_final"));
    expect(frames.find((f) => f.type === "stt_final")?.text).toBe("Check keel tests.");

    ws.close();
    await sidecar.close();
  });

  test("false-alarm noise burst returning [BLANK_AUDIO] restores pre-burst silence", async () => {
    const responses = ["Check keel tests.", "[BLANK_AUDIO]"];
    let call = 0;
    const sidecar = await startVoiceSidecar({
      token: "v-restore",
      fake: true,
      partialPauseWindows: 4,
      endOfTurnWindows: 10,
      incompleteTurnWindows: 24,
      shortReplyWindows: 6,
      resumeOnsetWindows: 3,
      resumeOnsetSpan: 5,
      stt: {
        status: { ready: true, label: "restore-stt" },
        transcribe: async () => responses[call++] ?? "[BLANK_AUDIO]",
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-restore", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: () => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(t);
            reject(new Error(`timeout; frames=${JSON.stringify(frames)}`));
          }
        }, 5);
      });

    const sine = (windows: number, amp = 0.5) => {
      const a = new Float32Array(512 * windows);
      for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.2) * amp;
      return float32ToPcm16(a);
    };

    // Speak + pause 6 windows (4 triggers partial STT, 2 more waiting -> 6 < 10)
    ws.send(sine(6), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 6)), { binary: true });
    await waitFor(() =>
      frames.some((f) => f.type === "stt_partial" && f.committed === "Check keel tests."),
    );
    expect(frames.some((f) => f.type === "stt_final")).toBe(false);

    // 4-window noise burst triggers re-onset, followed by just 4 silent windows (enough to finish burst segment,
    // far fewer than endOfTurn 10). Restoring saved pre-burst silence commits immediately!
    ws.send(sine(4), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 4)), { binary: true });

    await waitFor(() => frames.some((f) => f.type === "stt_final"));
    expect(frames.find((f) => f.type === "stt_final")?.text).toBe("Check keel tests.");

    ws.close();
    await sidecar.close();
  });

  test("relentless noise bursts after committed words trigger completeNoNewWordsMs auto-commit", async () => {
    const responses = ["Check keel tests."];
    let call = 0;
    const sidecar = await startVoiceSidecar({
      token: "v-stale",
      fake: true,
      partialPauseWindows: 4,
      endOfTurnWindows: 80,
      incompleteTurnWindows: 120,
      shortReplyWindows: 60,
      completeNoNewWordsMs: 480, // 15 windows * 32ms
      incompleteNoNewWordsMs: 1600,
      maxTurnDurationMs: 30_000,
      stt: {
        status: { ready: true, label: "stale-stt" },
        transcribe: async () => responses[call++] ?? "",
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-stale", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: () => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(t);
            reject(new Error(`timeout; frames=${JSON.stringify(frames)}`));
          }
        }, 5);
      });

    const sine = (windows: number, amp = 0.5) => {
      const a = new Float32Array(512 * windows);
      for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.2) * amp;
      return float32ToPcm16(a);
    };

    ws.send(sine(5), { binary: true });
    ws.send(float32ToPcm16(new Float32Array(512 * 5)), { binary: true });
    await waitFor(() =>
      frames.some((f) => f.type === "stt_partial" && f.committed === "Check keel tests."),
    );

    // Feed repeated noise bursts returning "" totaling ~28 windows (> 15 windows, << 80 endOfTurn)
    for (let i = 0; i < 4; i++) {
      ws.send(sine(4), { binary: true });
      ws.send(float32ToPcm16(new Float32Array(512 * 4)), { binary: true });
      await Bun.sleep(20);
    }

    await waitFor(() => frames.some((f) => f.type === "stt_final"));
    expect(frames.find((f) => f.type === "stt_final")?.text).toBe("Check keel tests.");

    ws.close();
    await sidecar.close();
  });

  test("maxTurnDurationMs triggers cleanly under alternating voiced and silent noise", async () => {
    const sidecar = await startVoiceSidecar({
      token: "v-maxcap",
      fake: true,
      partialPauseWindows: 10,
      endOfTurnWindows: 40,
      incompleteTurnWindows: 80,
      maxTurnDurationMs: 1000, // 32 windows * 32ms = 1024ms
      stt: {
        status: { ready: true, label: "cap-stt" },
        transcribe: async () => "Long noisy turn.",
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "v-maxcap", client: "test", mode: "vad" }));
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const sine = (windows: number) => {
      const a = new Float32Array(512 * windows);
      for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.2) * 0.5;
      return float32ToPcm16(a);
    };

    // Alternate 4 voiced + 4 silent windows for 40 windows total -> must cap during silent branch too.
    for (let i = 0; i < 5; i++) {
      ws.send(sine(4), { binary: true });
      ws.send(float32ToPcm16(new Float32Array(512 * 4)), { binary: true });
    }

    await new Promise<void>((resolve, reject) => {
      const start = performance.now();
      const t = setInterval(() => {
        if (frames.some((f) => f.type === "stt_final")) {
          clearInterval(t);
          resolve();
        } else if (performance.now() - start > 1500) {
          clearInterval(t);
          reject(new Error("timed out waiting for maxTurnDurationMs commit"));
        }
      }, 5);
    });
    expect(frames.find((f) => f.type === "stt_final")?.text).toBe("Long noisy turn.");

    ws.close();
    await sidecar.close();
  });

  test("ambient steady noise during TTS does not trigger false barge-in while close speech interrupts", async () => {
    let fakeProb = 0.02;
    const sidecar = await startVoiceSidecar({
      token: "v-barge-noise",
      fake: true,
      bargeInThreshold: 0.65,
      bargeInMinRms: 0.03,
      bargeInConsecutiveWindows: 3,
      bargeInConfirmWindows: 7,
      vad: {
        prob: async () => fakeProb,
      },
      synthesize: async (_text, signal, onChunk) => {
        for (let i = 0; i < 20; i++) {
          if (signal.aborted) return;
          onChunk(Buffer.alloc(4800));
          await Bun.sleep(40);
        }
      },
    });
    const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
    const frames: Array<Record<string, any>> = [];
    await new Promise<void>((resolve) => {
      ws.once("open", () => {
        ws.send(
          JSON.stringify({ type: "hello", token: "v-barge-noise", client: "test", mode: "vad" }),
        );
      });
      ws.on("message", (d, isBin) => {
        if (isBin) return;
        const m = JSON.parse(d.toString());
        frames.push(m);
        if (m.type === "voice_hello_ok") resolve();
      });
    });

    const waitFor = (pred: () => boolean, timeoutMs = 1500) =>
      new Promise<void>((resolve, reject) => {
        const start = performance.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (performance.now() - start > timeoutMs) {
            clearInterval(t);
            reject(new Error(`timeout; frames=${JSON.stringify(frames)}`));
          }
        }, 5);
      });

    const makeRms = (windows: number, targetRms: number) => {
      const a = new Float32Array(512 * windows);
      const amp = targetRms * Math.SQRT2;
      for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * 0.25) * amp;
      return float32ToPcm16(a);
    };

    // Calibrate noise floor to ~0.04 RMS using non-speech ambient audio.
    fakeProb = 0.02;
    ws.send(makeRms(40, 0.04), { binary: true });
    await Bun.sleep(60);

    // Start TTS playback.
    ws.send(
      JSON.stringify({
        type: "__speak__",
        id: "tts-noise-guard",
        text: "This is a long continuous spoken reply to verify steady noise does not barge in.",
      }),
    );
    await waitFor(() => frames.some((f) => f.type === "tts_start"));

    // Send 0.045 RMS noise with high VAD probability (excessRms = sqrt(0.045^2 - 0.04^2) = 0.0206 < 0.03).
    fakeProb = 0.8;
    ws.send(makeRms(10, 0.045), { binary: true });
    await Bun.sleep(100);
    expect(frames.some((f) => f.type === "tts_pause")).toBe(false);
    expect(frames.some((f) => f.type === "tts_end" && f.interrupted === true)).toBe(false);

    // Now send louder close speech (0.25 RMS) -> interrupts in <150ms.
    const t0 = performance.now();
    ws.send(makeRms(10, 0.25), { binary: true });
    await waitFor(() => frames.some((f) => f.type === "tts_end" && f.interrupted === true), 500);
    expect(performance.now() - t0).toBeLessThan(150);

    ws.close();
    await sidecar.close();
  });
});
