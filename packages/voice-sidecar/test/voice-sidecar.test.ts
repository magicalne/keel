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
});
