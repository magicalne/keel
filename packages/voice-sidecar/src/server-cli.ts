/**
 * Isolated voice-sidecar child process entry point.
 * Spawned by KeelDaemon (`--voice`) so native ONNX / transcribe-cpp deps never
 * enter @keel/core or @keel/daemon.
 */

import { startVoiceSidecar } from "./index.ts";

const token = process.env.KEEL_VOICE_TOKEN ?? "";
if (!token) {
  process.stderr.write("KEEL_VOICE_TOKEN is required\n");
  process.exit(1);
}

const sidecar = await startVoiceSidecar({ token });
process.stdout.write(
  `${JSON.stringify({
    ev: "ready",
    port: sidecar.port,
    url: sidecar.url,
    stt: sidecar.sttStatus,
    tts: sidecar.ttsStatus,
    vadReady: sidecar.vadReady,
  })}\n`,
);

const shutdown = () => {
  void sidecar.close().then(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
