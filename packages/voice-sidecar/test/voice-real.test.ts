/**
 * Real local-model verification for @keel/voice-sidecar:
 *   - Real SileroVad (assets/silero_vad.onnx)
 *   - Real Parakeet STT (~/.keel/models/stt/*.gguf or $KEEL_MODELS_DIR/stt)
 * Skips cleanly if local models are absent on a fresh CI machine.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createLocalStt, resolveSttModelPath } from "../src/stt.ts";
import { SileroVad, VAD_WINDOW_SAMPLES } from "../src/vad.ts";
import { decodeWav, toMono16k } from "../src/wav.ts";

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
    if (!resolved) {
      return;
    }
    expect(resolved.id.toLowerCase()).toContain("parakeet");

    const stt = await createLocalStt();
    expect(stt.status.ready).toBe(true);
    const wav = toMono16k(
      decodeWav(readFileSync(join(import.meta.dir, "fixtures/voice-sample.wav"))),
    );
    const text = (await stt.transcribe(wav)).toLowerCase();
    expect(text).toContain("quick brown fox");
  }, 45_000);
});
