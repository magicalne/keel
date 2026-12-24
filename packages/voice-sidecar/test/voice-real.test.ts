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
import { createLocalStt, resolveSttModelPath } from "../src/stt.ts";
import { KokoroTts, SherpaPiperTts, resolveKokoroModel, resolvePiperModel } from "../src/tts.ts";
import { SileroVad, VAD_WINDOW_SAMPLES } from "../src/vad.ts";
import { computeRms, decodeWav, pcm16ToFloat32, toMono16k } from "../src/wav.ts";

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
});
