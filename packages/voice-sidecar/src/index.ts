/**
 * Streaming Voice Sidecar Session + Server.
 * Supports:
 *   - `vad` (continuous hands-free) and `ptt` (push-to-talk) modes
 *   - Real local Silero VAD + Parakeet STT + Piper/Kokoro/OS TTS
 *   - LOD 0 spoken prose sanitization before TTS
 *   - <100ms barge-in interruption (instant `tts_end(interrupted: true)` + queue flush)
 *   - `KEEL_AUDIO_FAKE=1` deterministic CI mode (no native deps required)
 */

import { randomUUID, timingSafeEqual } from "node:crypto";
import { type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type VoiceReadyInfo,
  type VoiceServerFrame,
  type VoiceState,
  parseVoiceClientFrame,
} from "@keel/protocol";
import { WebSocket, WebSocketServer } from "ws";
import { sanitizeForSpeech } from "./sanitizer.ts";
export { sanitizeForSpeech };
import { type SttEngine, createLocalStt } from "./stt.ts";
import {
  type TtsEngine,
  createLocalTts,
  resolveKokoroModel,
  resolvePiperModel,
  streamSegments,
} from "./tts.ts";
export { createLocalTts, resolveKokoroModel, resolvePiperModel, streamSegments };
import {
  SileroVad,
  VAD_WINDOW_SAMPLES,
  type VadEngine,
  resolveVadModelPath,
  resolveVadWorkerCommand,
} from "./vad.ts";
export { resolveVadModelPath, resolveVadWorkerCommand };
import { computeRms, decodeWav, float32ToPcm16, pcm16ToFloat32, toMono16k } from "./wav.ts";

export interface VoiceSidecarOptions {
  token: string;
  fake?: boolean;
  stt?: SttEngine;
  vad?: VadEngine;
  tts?: TtsEngine;
  /** Optional synthetic TTS PCM generator (24 kHz mono PCM16 chunks). */
  synthesize?: (
    text: string,
    signal: AbortSignal,
    onChunk: (pcm16: Buffer) => void,
  ) => Promise<void>;
  onUserUtterance?: (text: string) => void;
  /** VAD probability threshold required for hands-free barge-in while speaking (default 0.65). */
  bargeInThreshold?: number;
  /** Minimum window RMS required for hands-free barge-in while speaking (default 0.03). */
  bargeInMinRms?: number;
  /** Consecutive voiced VAD windows required to barge in while speaking (default 3). */
  bargeInConsecutiveWindows?: number;
}

function fakeSynthesize(
  text: string,
  signal: AbortSignal,
  onChunk: (pcm16: Buffer) => void,
): Promise<void> {
  // Stream ~0.4-1.2s of gentle low-amplitude sine chunks so barge-in tests can interrupt mid-stream.
  return new Promise((resolve) => {
    const rate = 24000;
    const chunkSamples = 2400; // 100ms
    let sent = 0;
    const maxChunks = Math.max(4, Math.min(20, Math.ceil(text.length / 2)));
    const timer = setInterval(() => {
      if (signal.aborted || sent >= maxChunks) {
        clearInterval(timer);
        resolve();
        return;
      }
      const f32 = new Float32Array(chunkSamples);
      for (let i = 0; i < chunkSamples; i++) {
        f32[i] = Math.sin(((sent * chunkSamples + i) * 2 * Math.PI * 220) / rate) * 0.08;
      }
      onChunk(float32ToPcm16(f32));
      sent += 1;
    }, 40);
    signal.addEventListener(
      "abort",
      () => {
        clearInterval(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function wrapCallbackSynthesizer(
  label: string,
  fn: (text: string, signal: AbortSignal, onChunk: (pcm16: Buffer) => void) => Promise<void>,
): TtsEngine {
  return {
    id: "fake",
    status: { ready: true, label },
    warm: async () => true,
    async *synthesize(text: string, signal?: AbortSignal) {
      const ac = new AbortController();
      const onAbort = () => ac.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const queue: Buffer[] = [];
      let done = false;
      let notify: (() => void) | null = null;
      const wake = () => {
        const fnWake = notify;
        notify = null;
        fnWake?.();
      };
      const task = fn(text, ac.signal, (chunk) => {
        queue.push(chunk);
        wake();
      }).finally(() => {
        done = true;
        wake();
      });
      try {
        while (!done || queue.length > 0) {
          if (signal?.aborted) break;
          if (queue.length > 0) {
            yield { pcm: queue.shift()!, rate: 24000 };
          } else {
            await new Promise<void>((r) => {
              notify = r;
            });
          }
        }
      } finally {
        ac.abort();
        signal?.removeEventListener("abort", onAbort);
        await task.catch(() => {});
      }
    },
  };
}

export async function startVoiceSidecar(opts: VoiceSidecarOptions): Promise<{
  port: number;
  url: string;
  sttStatus: VoiceReadyInfo;
  ttsStatus: VoiceReadyInfo;
  vadReady: boolean;
  close: () => Promise<void>;
}> {
  const fake = opts.fake ?? process.env.KEEL_AUDIO_FAKE === "1";
  const bargeInThreshold = opts.bargeInThreshold ?? 0.65;
  const bargeInMinRms = opts.bargeInMinRms ?? 0.03;
  const bargeInConsecutiveWindows = Math.max(1, opts.bargeInConsecutiveWindows ?? 3);

  const stt: SttEngine =
    opts.stt ??
    (fake
      ? {
          status: { ready: true, label: "fake-stt" },
          transcribe: async (samples) =>
            samples.length > 0 ? (process.env.MOCK_PHRASE ?? "quick brown fox") : "",
        }
      : await createLocalStt());

  let vad: VadEngine | null = opts.vad ?? null;
  if (!vad) {
    if (fake) {
      vad = {
        prob: async (w) => (computeRms(w) > 0.08 ? 0.95 : 0.02),
      };
    } else {
      vad = await SileroVad.create().catch(() => null);
    }
  }

  const tts: TtsEngine =
    opts.tts ??
    (opts.synthesize
      ? wrapCallbackSynthesizer("custom-tts", opts.synthesize)
      : fake
        ? wrapCallbackSynthesizer("pcm-synth", fakeSynthesize)
        : createLocalTts());

  if (!fake && !opts.synthesize && !opts.tts) {
    void tts.warm().catch(() => {});
  }

  const json = (res: ServerResponse, status: number, body: unknown) => {
    const line = JSON.stringify(body);
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(line),
    });
    res.end(line);
  };

  const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
  const tokensMatch = (a: string | undefined, b: string): boolean => {
    if (!a) return false;
    const ba = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  };
  const parsePathname = (rawUrl: string | undefined): string | null => {
    try {
      return new URL(rawUrl ?? "/", "http://local").pathname;
    } catch {
      return null;
    }
  };

  const server = createServer((req, res) => {
    const pathname = parsePathname(req.url);
    if (!pathname) {
      return json(res, 400, { ok: false, error: "invalid request URL" });
    }
    if (req.method === "POST" && pathname === "/transcribe") {
      if (!tokensMatch(req.headers.authorization?.replace(/^Bearer\s+/i, ""), opts.token)) {
        return json(res, 401, { ok: false, error: "unauthorized" });
      }
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let tooLarge = false;
      req.on("data", (c: Buffer) => {
        if (tooLarge) return;
        totalBytes += c.length;
        if (totalBytes > MAX_UPLOAD_BYTES) {
          tooLarge = true;
          json(res, 413, { ok: false, error: "audio payload too large" });
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", async () => {
        if (tooLarge) return;
        try {
          const decoded = decodeWav(Buffer.concat(chunks));
          const text = await stt.transcribe(toMono16k(decoded));
          json(res, 200, { ok: true, transcript: text });
        } catch (err) {
          json(res, 400, { ok: false, error: (err as Error).message });
        }
      });
      return;
    }
    json(res, 404, { ok: false, error: "not found" });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  server.on("upgrade", (req, socket, head) => {
    if (parsePathname(req.url) !== "/voice") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      let authed = false;
      let mode: "vad" | "ptt" = "vad";
      let voiceState: VoiceState = "idle";
      let speaking = false;
      let silenceWindows = 0;
      let bargeInStreak = 0;
      let bargeInPreRoll: Float32Array[] = [];
      let clientPlaybackActive = false;
      let lastTtsId: string | null = null;
      let playbackDoneTimer: ReturnType<typeof setTimeout> | null = null;
      let pttActive = false;
      let pcmRemainder = new Float32Array(0);
      let utteranceSamples: Float32Array[] = [];
      let currentTtsAbort: AbortController | null = null;
      let currentTtsId: string | null = null;
      let vadChain: Promise<void> = Promise.resolve();

      const clearPlaybackTimer = () => {
        if (playbackDoneTimer) {
          clearTimeout(playbackDoneTimer);
          playbackDoneTimer = null;
        }
      };

      const sendFrame = (frame: VoiceServerFrame) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
      };
      const setState = (s: VoiceState) => {
        if (voiceState === s) return;
        voiceState = s;
        sendFrame({ type: "voice_state", state: s });
      };

      const interruptPlayback = () => {
        bargeInStreak = 0;
        bargeInPreRoll = [];
        if ((currentTtsAbort && !currentTtsAbort.signal.aborted) || clientPlaybackActive) {
          const id = currentTtsId ?? lastTtsId ?? "tts";
          clearPlaybackTimer();
          clientPlaybackActive = false;
          if (currentTtsAbort && !currentTtsAbort.signal.aborted) {
            currentTtsAbort.abort();
          }
          currentTtsAbort = null;
          currentTtsId = null;
          lastTtsId = null;
          sendFrame({ type: "tts_end", id, interrupted: true });
          setState("listening");
        }
      };

      const speakText = async (rawText: string, id = `tts-${randomUUID().slice(0, 8)}`) => {
        const clean = sanitizeForSpeech(rawText);
        if (!clean || !tts.status.ready) return;
        interruptPlayback();
        bargeInStreak = 0;
        bargeInPreRoll = [];
        const ac = new AbortController();
        currentTtsAbort = ac;
        currentTtsId = id;
        lastTtsId = id;
        setState("speaking");
        let started = false;
        let totalAudioMs = 0;
        try {
          for await (const chunk of tts.synthesize(clean, ac.signal)) {
            if (ac.signal.aborted || ws.readyState !== WebSocket.OPEN) break;
            if (!started) {
              started = true;
              sendFrame({ type: "tts_start", id, rate: chunk.rate });
            }
            totalAudioMs += (chunk.pcm.length / 2 / chunk.rate) * 1000;
            ws.send(chunk.pcm, { binary: true });
          }
        } catch (err) {
          const e = err as Error;
          if (!ac.signal.aborted && e?.name !== "AbortError") {
            sendFrame({ type: "voice_error", message: e?.message || "TTS synthesis failed" });
          }
        } finally {
          if (!ac.signal.aborted && currentTtsAbort === ac) {
            currentTtsAbort = null;
            currentTtsId = null;
            if (started) {
              sendFrame({ type: "tts_end", id, interrupted: false });
              clientPlaybackActive = true;
              clearPlaybackTimer();
              const waitMs = Math.max(500, Math.min(30_000, Math.ceil(totalAudioMs) + 600));
              playbackDoneTimer = setTimeout(() => {
                playbackDoneTimer = null;
                clientPlaybackActive = false;
                lastTtsId = null;
                bargeInStreak = 0;
                bargeInPreRoll = [];
                if (!currentTtsAbort && voiceState === "speaking") {
                  setState("listening");
                }
              }, waitMs);
            } else {
              lastTtsId = null;
              setState("listening");
            }
          }
        }
      };

      const finalizeUtterance = async () => {
        if (utteranceSamples.length === 0) return;
        const total = utteranceSamples.reduce((acc, a) => acc + a.length, 0);
        const merged = new Float32Array(total);
        let off = 0;
        for (const a of utteranceSamples) {
          merged.set(a, off);
          off += a.length;
        }
        utteranceSamples = [];
        setState("thinking");
        const transcript = await stt.transcribe(merged);
        if (transcript) {
          const id = `utt-${randomUUID().slice(0, 8)}`;
          sendFrame({ type: "stt_final", id, text: transcript });
          opts.onUserUtterance?.(transcript);
        }
        setState("listening");
      };

      ws.on("message", (data: Buffer, isBinary: boolean) => {
        if (!isBinary) {
          let parsedJson: Record<string, unknown>;
          try {
            parsedJson = JSON.parse(data.toString("utf8"));
          } catch {
            return;
          }
          // Authenticated control hook: synthesize an assistant reply (LOD 0 sanitized).
          if (parsedJson.type === "__speak__" && typeof parsedJson.text === "string") {
            if (!authed) return;
            void speakText(
              parsedJson.text,
              typeof parsedJson.id === "string" ? parsedJson.id : undefined,
            );
            return;
          }
          const parsed = parseVoiceClientFrame(parsedJson);
          if (!parsed.ok) return;
          const frame = parsed.value;
          if (frame.type === "hello") {
            if (!tokensMatch(frame.token, opts.token)) {
              sendFrame({ type: "voice_hello_fail", error: "unauthorized" });
              ws.close(4001, "unauthorized");
              return;
            }
            authed = true;
            mode = frame.mode;
            sendFrame({
              type: "voice_hello_ok",
              stt: stt.status,
              tts: tts.status,
              vadReady: vad !== null,
            });
            setState("listening");
          } else if (!authed) {
            return;
          } else if (frame.type === "interrupt") {
            interruptPlayback();
          } else if (frame.type === "playback_done") {
            clearPlaybackTimer();
            clientPlaybackActive = false;
            lastTtsId = null;
            bargeInStreak = 0;
            bargeInPreRoll = [];
            if (!currentTtsAbort && voiceState === "speaking") {
              setState("listening");
            }
          } else if (frame.type === "ptt_start") {
            interruptPlayback();
            pttActive = true;
            speaking = true;
            utteranceSamples = [];
            sendFrame({ type: "vad", speaking: true });
          } else if (frame.type === "ptt_end") {
            pttActive = false;
            speaking = false;
            sendFrame({ type: "vad", speaking: false });
            void finalizeUtterance();
          }
          return;
        }

        if (!authed) return;
        const incoming = pcm16ToFloat32(data);
        if (mode === "ptt") {
          if (pttActive) utteranceSamples.push(incoming);
          return;
        }

        if (!vad) return;
        const combined = new Float32Array(pcmRemainder.length + incoming.length);
        combined.set(pcmRemainder);
        combined.set(incoming, pcmRemainder.length);

        let pos = 0;
        const windows: Float32Array[] = [];
        while (pos + VAD_WINDOW_SAMPLES <= combined.length) {
          windows.push(combined.slice(pos, pos + VAD_WINDOW_SAMPLES));
          pos += VAD_WINDOW_SAMPLES;
        }
        pcmRemainder = combined.slice(pos);

        // Serialize VAD window processing so concurrent binary frames never interleave.
        vadChain = vadChain
          .then(async () => {
            for (const win of windows) {
              const p = await vad!.prob(win);
              if (voiceState === "speaking") {
                if (p >= bargeInThreshold && computeRms(win) >= bargeInMinRms) {
                  bargeInStreak += 1;
                  bargeInPreRoll.push(win);
                  if (bargeInStreak >= bargeInConsecutiveWindows) {
                    const preRoll = bargeInPreRoll;
                    const wasSpeaking = speaking;
                    interruptPlayback();
                    silenceWindows = 0;
                    speaking = true;
                    utteranceSamples.push(...preRoll);
                    if (!wasSpeaking) {
                      sendFrame({ type: "vad", speaking: true });
                    }
                  }
                } else {
                  bargeInStreak = 0;
                  bargeInPreRoll = [];
                }
                continue;
              }
              bargeInStreak = 0;
              bargeInPreRoll = [];
              if (p >= 0.5) {
                silenceWindows = 0;
                if (!speaking) {
                  speaking = true;
                  sendFrame({ type: "vad", speaking: true });
                }
                utteranceSamples.push(win);
              } else if (speaking) {
                utteranceSamples.push(win);
                silenceWindows += 1;
                if (silenceWindows >= 12) {
                  speaking = false;
                  silenceWindows = 0;
                  sendFrame({ type: "vad", speaking: false });
                  await finalizeUtterance();
                }
              }
            }
          })
          .catch(() => {});
      });

      ws.on("close", () => {
        clearPlaybackTimer();
        clientPlaybackActive = false;
        currentTtsAbort?.abort();
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${addr.port}`;

  return {
    port: addr.port,
    url,
    sttStatus: stt.status,
    ttsStatus: tts.status,
    vadReady: vad !== null,
    async close() {
      vad?.dispose?.();
      for (const client of wss.clients) client.close();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
