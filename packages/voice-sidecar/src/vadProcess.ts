/**
 * Silero VAD v5 isolated worker process (keeps ONNX runtime separate from STT/TTS).
 */

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

async function main() {
  const modelPath = process.argv[2];
  if (!modelPath) {
    process.stderr.write("missing silero_vad.onnx path\n");
    process.exit(1);
  }
  const ort = await import("onnxruntime-node");
  const session = await ort.InferenceSession.create(readFileSync(modelPath));

  let state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
  const sr = new ort.Tensor("int64", BigInt64Array.from([16000n]), [1]);

  process.stdout.write(`${JSON.stringify({ ev: "ready" })}\n`);

  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on("line", async (line) => {
    let msg: { id?: number; type?: string; pcm?: number[] };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "reset") {
      state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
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
