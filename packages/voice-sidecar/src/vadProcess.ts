/**
 * Silero VAD v5 + optional Smart Turn v3.2 isolated worker process
 * (keeps ONNX runtime separate from STT/TTS).
 */

import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { N_FRAMES, N_MELS, extractWhisperLogMel80 } from "./mel.ts";

async function main() {
  const modelPath = process.argv[2];
  const smartTurnPath = process.argv[3];
  if (!modelPath) {
    process.stderr.write("missing silero_vad.onnx path\n");
    process.exit(1);
  }
  const ort = await import("onnxruntime-node");
  const session = await ort.InferenceSession.create(readFileSync(modelPath));

  let smartTurnSession: Awaited<ReturnType<typeof ort.InferenceSession.create>> | null = null;
  if (smartTurnPath && existsSync(smartTurnPath)) {
    try {
      smartTurnSession = await ort.InferenceSession.create(readFileSync(smartTurnPath), {
        executionMode: "sequential",
        interOpNumThreads: 1,
        intraOpNumThreads: 1,
      });
    } catch (err) {
      process.stderr.write(
        `smart-turn load failed (continuing without): ${(err as Error).message}\n`,
      );
      smartTurnSession = null;
    }
  }

  let state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
  const sr = new ort.Tensor("int64", BigInt64Array.from([16000n]), [1]);

  process.stdout.write(
    `${JSON.stringify({ ev: "ready", smartTurnReady: Boolean(smartTurnSession) })}\n`,
  );

  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on("line", async (line) => {
    let msg: { id?: number; type?: string; pcm?: number[]; pcmB64?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "reset") {
      state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
      return;
    }
    if (msg.type === "turn" && typeof msg.pcmB64 === "string" && typeof msg.id === "number") {
      if (!smartTurnSession) {
        process.stdout.write(`${JSON.stringify({ id: msg.id, prob: null })}\n`);
        return;
      }
      try {
        const raw = Buffer.from(msg.pcmB64, "base64");
        const floatCount = Math.floor(raw.byteLength / 4);
        const samples = new Float32Array(floatCount);
        for (let i = 0; i < floatCount; i++) {
          samples[i] = raw.readFloatLE(i * 4);
        }
        const mel = extractWhisperLogMel80(samples);
        const inputName = smartTurnSession.inputNames[0] ?? "input_features";
        const outputName = smartTurnSession.outputNames[0] ?? "logits";
        const inputTensor = new ort.Tensor("float32", mel, [1, N_MELS, N_FRAMES]);
        const out = await smartTurnSession.run({ [inputName]: inputTensor });
        let val = Number((out[outputName]?.data as Float32Array | undefined)?.[0] ?? Number.NaN);
        if (Number.isFinite(val)) {
          if (val < 0 || val > 1) {
            val = 1 / (1 + Math.exp(-val));
          }
          val = Math.max(0, Math.min(1, val));
          process.stdout.write(`${JSON.stringify({ id: msg.id, prob: val })}\n`);
        } else {
          process.stdout.write(`${JSON.stringify({ id: msg.id, prob: null })}\n`);
        }
      } catch {
        process.stdout.write(`${JSON.stringify({ id: msg.id, prob: null })}\n`);
      }
      return;
    }
    if (msg.type === "prob" && Array.isArray(msg.pcm) && typeof msg.id === "number") {
      try {
        const input = new ort.Tensor("float32", Float32Array.from(msg.pcm), [1, msg.pcm.length]);
        const out = await session.run({ input, state, sr });
        const prob = Number((out.output?.data as Float32Array | undefined)?.[0] ?? 0);
        if (out.stateN) state = out.stateN as typeof state;
        process.stdout.write(`${JSON.stringify({ id: msg.id, prob })}\n`);
      } catch {
        process.stdout.write(`${JSON.stringify({ id: msg.id, prob: 0 })}\n`);
      }
    }
  });
}

await main();
