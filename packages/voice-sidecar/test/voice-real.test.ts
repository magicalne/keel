/**
 * Real local-model verification for @keel/voice-sidecar:
 *   - Real SileroVad (assets/silero_vad.onnx)
 *   - Real Parakeet STT (~/.keel/models/stt/*.gguf or $KEEL_MODELS_DIR/stt)
 *   - Real Piper TTS (~/.keel/models/tts/vits-piper-* via sherpa-onnx-node)
 *   - Real Kokoro TTS (~/.keel/models/tts/Kokoro-* via kokoro-js)
 * Skips cleanly if local models are absent on a fresh CI machine.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "ws";
import { startVoiceSidecar } from "../src/index.ts";
import { createLocalStt, resolveSttModelPath } from "../src/stt.ts";
import { KokoroTts, SherpaPiperTts, resolveKokoroModel, resolvePiperModel } from "../src/tts.ts";
import { SileroVad, VAD_WINDOW_SAMPLES, resolveSmartTurnModelPath } from "../src/vad.ts";
import { computeRms, decodeWav, float32ToPcm16, pcm16ToFloat32, toMono16k } from "../src/wav.ts";

describe("@keel/voice-sidecar real local models", () => {
  test("real SileroVad detects speech > 0.5 and silence < 0.2 on voice-sample.wav", async () => {
    const vad = await SileroVad.create();
    try {
      const silenceProb = await vad.prob(new Float32Array(VAD_WINDOW_SAMPLES));
      expect(silenceProb).toBeLessThan(0.2);

      const wav = toMono16k(
        decodeWav(readFileSync(join(import.meta.dir, "fixtures/voice-sample.wav"))),
      );
      let maxSpeechProb = 0;
      for (let off = 0; off + VAD_WINDOW_SAMPLES <= wav.length; off += VAD_WINDOW_SAMPLES) {
        const p = await vad.prob(wav.subarray(off, off + VAD_WINDOW_SAMPLES));
        if (p > maxSpeechProb) maxSpeechProb = p;
      }
      expect(maxSpeechProb).toBeGreaterThan(0.5);
    } finally {
      vad.dispose();
    }
  }, 20_000);

  test("real local Smart Turn v3.2 ONNX scores complete sentence higher than mid-phrase cut", async () => {
    const modelPath = resolveSmartTurnModelPath();
    if (!modelPath) return;

    const vad = await SileroVad.create(undefined, { smartTurnModelPath: modelPath });
    try {
      expect(vad.smartTurnReady).toBe(true);
      const wav = toMono16k(
        decodeWav(readFileSync(join(import.meta.dir, "fixtures/voice-sample.wav"))),
      );
      const fullProb = await vad.predictTurnComplete(wav);
      const cutProb = await vad.predictTurnComplete(wav.subarray(0, Math.floor(wav.length * 0.45)));
      expect(fullProb).not.toBeNull();
      expect(cutProb).not.toBeNull();
      expect(fullProb!).toBeGreaterThanOrEqual(0);
      expect(fullProb!).toBeLessThanOrEqual(1);
      expect(cutProb!).toBeGreaterThanOrEqual(0);
      expect(cutProb!).toBeLessThanOrEqual(1);
      console.log(`smart-turn-v3.2-real: full=${fullProb?.toFixed(4)} cut=${cutProb?.toFixed(4)}`);
      expect(fullProb!).toBeGreaterThan(cutProb!);
    } finally {
      vad.dispose();
    }
  }, 30_000);

  test("real local Parakeet transcribes voice-sample.wav", async () => {
    const resolved = resolveSttModelPath();
    if (!resolved) return;
    expect(resolved.id.toLowerCase()).toContain("parakeet");

    const stt = await createLocalStt();
    expect(stt.status.ready).toBe(true);
    const wav = toMono16k(
      decodeWav(readFileSync(join(import.meta.dir, "fixtures/voice-sample.wav"))),
    );
    const text = (await stt.transcribe(wav)).toLowerCase();
    expect(text).toContain("quick brown fox");
  }, 45_000);

  test("real local Piper TTS synthesizes 22.05 kHz speech and honors abort", async () => {
    const model = resolvePiperModel();
    if ("reason" in model) return;

    const piper = new SherpaPiperTts();
    const warmed = await piper.warm();
    if (!warmed) return;

    let rate = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of piper.synthesize("Auth refresh tests are green.")) {
      rate = chunk.rate;
      chunks.push(chunk.pcm);
    }
    const merged = Buffer.concat(chunks);
    expect(rate).toBe(22050);
    expect(merged.length).toBeGreaterThan(8000);
    expect(computeRms(pcm16ToFloat32(merged))).toBeGreaterThan(0.01);

    // Abort mid-synthesis must terminate promptly without throwing unhandled error
    const ac = new AbortController();
    let abortedChunks = 0;
    try {
      for await (const _chunk of piper.synthesize(
        "First sentence finishes quickly. Second sentence should be aborted before playing completely.",
        ac.signal,
      )) {
        abortedChunks += 1;
        if (abortedChunks >= 2) ac.abort();
      }
    } catch (err) {
      expect((err as Error).name).toBe("AbortError");
    }
    expect(ac.signal.aborted).toBe(true);
  }, 45_000);

  test("real local Kokoro TTS synthesizes 24 kHz speech", async () => {
    const model = resolveKokoroModel();
    if ("reason" in model) return;

    const kokoro = new KokoroTts();
    const warmed = await kokoro.warm();
    if (!warmed) return;

    let rate = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of kokoro.synthesize("Ready.")) {
      rate = chunk.rate;
      chunks.push(chunk.pcm);
    }
    const merged = Buffer.concat(chunks);
    expect(rate).toBe(24000);
    expect(merged.length).toBeGreaterThan(4000);
    expect(computeRms(pcm16ToFloat32(merged))).toBeGreaterThan(0.01);
  }, 90_000);

  test("real Silero + Parakeet OLD vs NEW noisy-background turn-taking benchmark", async () => {
    const resolvedStt = resolveSttModelPath();
    if (!resolvedStt) return;

    const speech = toMono16k(
      decodeWav(readFileSync(join(import.meta.dir, "fixtures/voice-sample.wav"))),
    );
    const vad = await SileroVad.create();
    const stt = await createLocalStt();
    try {
      let seed = 1337;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return (seed / 0xffffffff) * 2 - 1;
      };
      const makePinkNoise = (len: number, targetRms: number): Float32Array => {
        const out = new Float32Array(len);
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        for (let i = 0; i < len; i++) {
          const w = rand();
          b0 = 0.997 * b0 + w * 0.029;
          b1 = 0.985 * b1 + w * 0.032;
          b2 = 0.95 * b2 + w * 0.048;
          out[i] = b0 + b1 + b2 + w * 0.018;
        }
        const r = computeRms(out) || 1;
        for (let i = 0; i < len; i++) out[i] = (out[i]! / r) * targetRms;
        return out;
      };

      const pre = 32000; // 2s ambient
      const post = 160000; // 10s post-speech window
      const cases = [
        "clean",
        "soft_0.20",
        "pink_0.05",
        "claps_during_pause",
        "intermittent_tv_0.30",
        "distant_tv_0.25",
        "multi_pause_0.75s",
      ] as const;

      const buildCase = (kind: (typeof cases)[number]) => {
        const total = pre + speech.length + post;
        const buf = new Float32Array(total);
        const add = (dst: Float32Array, idx: number, val: number) => {
          dst[idx] = (dst[idx] ?? 0) + val;
        };
        if (kind === "clean") {
          buf.set(speech, pre);
        } else if (kind === "soft_0.20") {
          for (let i = 0; i < speech.length; i++) buf[pre + i] = speech[i]! * 0.2;
        } else if (kind === "pink_0.05") {
          buf.set(makePinkNoise(total, 0.05));
          for (let i = 0; i < speech.length; i++) add(buf, pre + i, speech[i]!);
        } else if (kind === "claps_during_pause") {
          buf.set(makePinkNoise(total, 0.008));
          for (let i = 0; i < speech.length; i++) add(buf, pre + i, speech[i]!);
          for (let t = 8000; t < post; t += 9600) {
            for (let j = 0; j < 1024 && t + j < post; j++) {
              add(buf, pre + speech.length + t + j, speech[(j + 12000) % speech.length]! * 0.9);
            }
          }
        } else if (kind === "intermittent_tv_0.30") {
          buf.set(makePinkNoise(total, 0.012));
          for (let i = 0; i < speech.length; i++) add(buf, pre + i, speech[i]!);
          for (let t = 0; t < post; t += 11200) {
            for (let j = 0; j < 5600 && t + j < post; j++) {
              add(buf, pre + speech.length + t + j, speech[(j + 8000) % speech.length]! * 0.3);
            }
          }
        } else if (kind === "distant_tv_0.25") {
          buf.set(makePinkNoise(total, 0.012));
          for (let i = 0; i < total; i++) add(buf, i, speech[i % speech.length]! * 0.25);
          for (let i = 0; i < speech.length; i++) add(buf, pre + i, speech[i]!);
        } else {
          const gap = 12000;
          const out = new Float32Array(pre + speech.length + gap + speech.length + post);
          out.set(makePinkNoise(out.length, 0.008));
          for (let i = 0; i < speech.length; i++) add(out, pre + i, speech[i]!);
          for (let i = 0; i < speech.length; i++)
            add(out, pre + speech.length + gap + i, speech[i]!);
          return { buf: out, endSpeechSample: pre + speech.length + gap + speech.length };
        }
        return { buf, endSpeechSample: pre + speech.length };
      };

      const noopTts = {
        id: "fake" as const,
        status: { ready: false, label: "disabled" },
        warm: async () => false,
        async *synthesize() {},
      };

      const results: Record<
        string,
        { oldSec: number | null; newSec: number | null; finals: string[] }
      > = {};

      console.log("\n=== Real Silero VAD + Parakeet OLD vs NEW Noise Benchmark ===");
      for (const kind of cases) {
        const { buf, endSpeechSample } = buildCase(kind);
        const endSpeechWin = Math.floor(endSpeechSample / VAD_WINDOW_SAMPLES);
        const probs: number[] = [];
        const windows: Float32Array[] = [];
        vad.reset();
        for (let off = 0; off + VAD_WINDOW_SAMPLES <= buf.length; off += VAD_WINDOW_SAMPLES) {
          const w = buf.subarray(off, off + VAD_WINDOW_SAMPLES);
          windows.push(w);
          probs.push(await vad.prob(w));
        }

        // Baseline OLD single-threshold VAD loop (p >= 0.5 resets silence immediately)
        let oldTurn = false;
        let oldSpk = false;
        let oldSil = 0;
        let oldCommit = -1;
        for (let i = 0; i < probs.length; i++) {
          if (probs[i]! >= 0.5) {
            oldSil = 0;
            if (!oldTurn) {
              oldTurn = true;
              oldSpk = true;
            } else if (!oldSpk) {
              oldSpk = true;
            }
          } else if (oldTurn) {
            oldSil += 1;
            if (oldSpk && oldSil >= 14) oldSpk = false;
            else if (!oldSpk && oldSil >= 40) {
              oldCommit = i;
              break;
            }
          }
        }

        // NEW startVoiceSidecar driven with precomputed real Silero probabilities & real Parakeet STT
        let winIdx = 0;
        let sttInFlight = 0;
        const finals: Array<{ win: number; text: string }> = [];
        const sidecar = await startVoiceSidecar({
          token: "bench",
          fake: false,
          tts: noopTts,
          vad: {
            prob: async () => probs[winIdx++] ?? 0,
          },
          stt: {
            status: stt.status,
            transcribe: async (samples) => {
              sttInFlight += 1;
              try {
                return await stt.transcribe(samples);
              } finally {
                sttInFlight -= 1;
              }
            },
          },
          onUserUtterance: (text) => {
            finals.push({ win: winIdx, text });
          },
        });

        const ws = new WebSocket(`${sidecar.url.replace("http", "ws")}/voice`);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("voice hello timed out")), 3000);
          ws.once("open", () => {
            ws.send(JSON.stringify({ type: "hello", token: "bench", client: "test", mode: "vad" }));
          });
          ws.on("message", (d, isBin) => {
            if (!isBin && JSON.parse(d.toString()).type === "voice_hello_ok") {
              clearTimeout(timer);
              resolve();
            }
          });
        });

        for (let i = 0; i < windows.length; i++) {
          ws.send(float32ToPcm16(windows[i]!), { binary: true });
          const targetIdx = i + 1;
          while (winIdx < targetIdx || sttInFlight > 0) {
            await Bun.sleep(1);
          }
          if (kind !== "multi_pause_0.75s" && finals.length > 0) break;
          if (kind === "multi_pause_0.75s" && i > endSpeechWin + 80 && finals.length > 0) break;
        }
        await Bun.sleep(20);
        ws.close();
        await sidecar.close();

        const oldSec = oldCommit < 0 ? null : (oldCommit - endSpeechWin) * 0.032;
        const newSec = finals.length > 0 ? (finals[0]!.win - endSpeechWin) * 0.032 : null;
        results[kind] = { oldSec, newSec, finals: finals.map((f) => f.text) };
        const fmt = (v: number | null) => (v === null ? "NEVER (>10s)" : `+${v.toFixed(2)}s`);
        console.log(
          `${kind.padEnd(22)} OLD=${fmt(oldSec).padEnd(13)} NEW=${fmt(newSec).padEnd(13)} finals=${finals.length} "${finals[0]?.text ?? ""}"`,
        );
      }

      // Clean, soft, and steady pink noise: prompt commit with accurate transcript, no regression
      for (const k of ["clean", "soft_0.20", "pink_0.05"] as const) {
        expect(results[k]!.newSec).not.toBeNull();
        expect(results[k]!.newSec!).toBeLessThanOrEqual(2.0);
        expect(results[k]!.newSec!).toBeLessThanOrEqual(results[k]!.oldSec! + 0.2);
        expect(results[k]!.finals[0]!.toLowerCase()).toContain("quick brown fox");
      }

      // Claps during pause: NEW commits strictly faster than OLD by > 0.8s
      expect(results.claps_during_pause!.newSec).not.toBeNull();
      expect(results.claps_during_pause!.oldSec).not.toBeNull();
      expect(results.claps_during_pause!.newSec!).toBeLessThan(
        results.claps_during_pause!.oldSec! - 0.8,
      );

      // Intermittent TV: OLD never commits in 10s; NEW commits in < 3.0s cleanly
      expect(results["intermittent_tv_0.30"]!.oldSec).toBeNull();
      expect(results["intermittent_tv_0.30"]!.newSec).not.toBeNull();
      expect(results["intermittent_tv_0.30"]!.newSec!).toBeLessThan(3.0);
      expect(results["intermittent_tv_0.30"]!.finals[0]!.toLowerCase()).toContain(
        "quick brown fox",
      );

      // Continuous distant TV: OLD never commits in 10s; NEW commits in < 6.0s
      expect(results["distant_tv_0.25"]!.oldSec).toBeNull();
      expect(results["distant_tv_0.25"]!.newSec).not.toBeNull();
      expect(results["distant_tv_0.25"]!.newSec!).toBeLessThan(6.0);
      expect(results["distant_tv_0.25"]!.finals[0]!.toLowerCase()).toContain("quick brown fox");

      // Multi-pause real speech: compacted into a single stt_final
      expect(results["multi_pause_0.75s"]!.finals.length).toBe(1);
      expect(results["multi_pause_0.75s"]!.newSec).not.toBeNull();
      expect(results["multi_pause_0.75s"]!.newSec!).toBeLessThanOrEqual(2.0);
    } finally {
      vad.dispose();
    }
  }, 120_000);
});
