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
  resolveSmartTurnModelPath,
  resolveVadModelPath,
  resolveVadWorkerCommand,
} from "./vad.ts";
export { resolveSmartTurnModelPath, resolveVadModelPath, resolveVadWorkerCommand };
import {
  computeTurnWaitWindows,
  estimateSpokenPrefix,
  isBackchannelOnly,
  isCompleteShortReply,
  isLikelyIncompleteUtterance,
  isLikelyNoiseOrEmpty,
  mergeTranscriptSegments,
} from "./turn-detector.ts";
export {
  computeTurnWaitWindows,
  estimateSpokenPrefix,
  isBackchannelOnly,
  isCompleteShortReply,
  isLikelyIncompleteUtterance,
  isLikelyNoiseOrEmpty,
  mergeTranscriptSegments,
};
import { SMART_TURN_SAMPLES } from "./mel.ts";
import {
  NoiseFloorTracker,
  SlidingWindowHitCounter,
  SpeakerEnergyTracker,
  computeExcessRms,
} from "./noise-gate.ts";
export { NoiseFloorTracker, SlidingWindowHitCounter, SpeakerEnergyTracker, computeExcessRms };
import { computeRms, decodeWav, float32ToPcm16, pcm16ToFloat32, toMono16k } from "./wav.ts";

const WINDOW_MS = 32;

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
  /** Rolling pre-roll window count preserved before speech onset (default 12 = 384ms). */
  preRollWindows?: number;
  /** VAD probability threshold required for hands-free barge-in while speaking (default 0.65). */
  bargeInThreshold?: number;
  /** Minimum window RMS required for hands-free barge-in while speaking (default 0.03). */
  bargeInMinRms?: number;
  /** Minimum voiced VAD windows within `bargeInWindowSpan` to trigger barge-in (default 3). */
  bargeInConsecutiveWindows?: number;
  /** Sliding window span for barge-in onset detection (default 6). */
  bargeInWindowSpan?: number;
  /** Total voiced windows that confirm a real interruption immediately while paused (default 7). */
  bargeInConfirmWindows?: number;
  /** Pause TTS on barge-in onset and resume if STT finds only noise/backchannel (default true). */
  falseInterruptionEnabled?: boolean;
  /** Silence windows before running partial segment STT without committing (default 14 real / 10 fake). */
  partialPauseWindows?: number;
  /** Silence windows before committing a complete normal utterance (default 40 real / 20 fake). */
  endOfTurnWindows?: number;
  /** Silence windows before committing an incomplete utterance or low Smart Turn prob (default 88 real / 36 fake). */
  incompleteTurnWindows?: number;
  /** Silence windows before committing an unambiguous short reply (default 26 real / 16 fake). */
  shortReplyWindows?: number;
  /** Max duration of a single accumulated hands-free turn in ms (default 30000). */
  maxTurnDurationMs?: number;
  /** Silero VAD probability threshold to start a new hands-free turn (default 0.5). */
  speechThreshold?: number;
  /** Silero VAD probability threshold to continue an active segment (default 0.35). */
  speechContinueThreshold?: number;
  /** Minimum excess RMS above ambient floor to start/resume speech (default 0.008). */
  speechMinRms?: number;
  /** Minimum excess RMS above ambient floor to continue active speech (default 0.004). */
  speechContinueMinRms?: number;
  /** Silero VAD probability threshold to resume after a pause (default 0.55). */
  resumeThreshold?: number;
  /** Minimum voiced hits within `resumeOnsetSpan` to resume after a pause (default 3). */
  resumeOnsetWindows?: number;
  /** Sliding window span for post-pause speech re-onset detection (default 5). */
  resumeOnsetSpan?: number;
  /** Force-commit a complete partial transcript after no new words for this long in ms. */
  completeNoNewWordsMs?: number;
  /** Force-commit an incomplete partial transcript after no new words for this long in ms. */
  incompleteNoNewWordsMs?: number;
  /** Optional prosodic end-of-turn probability hook (0..1, or null to fall back to heuristics). */
  smartTurn?: (samples16k: Float32Array) => Promise<number | null>;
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
  const preRollWindows = Math.max(0, opts.preRollWindows ?? 12);
  const bargeInThreshold = opts.bargeInThreshold ?? 0.65;
  const bargeInMinRms = opts.bargeInMinRms ?? 0.03;
  const bargeInConsecutiveWindows = Math.max(1, opts.bargeInConsecutiveWindows ?? 3);
  const bargeInWindowSpan = Math.max(bargeInConsecutiveWindows, opts.bargeInWindowSpan ?? 6);
  const bargeInConfirmWindows = Math.max(
    bargeInConsecutiveWindows,
    opts.bargeInConfirmWindows ?? 7,
  );
  const falseInterruptionEnabled = opts.falseInterruptionEnabled ?? true;
  const partialPauseWindows = Math.max(1, opts.partialPauseWindows ?? (fake ? 10 : 14));
  const endOfTurnWindows = Math.max(partialPauseWindows, opts.endOfTurnWindows ?? (fake ? 20 : 40));
  const incompleteTurnWindows = Math.max(
    endOfTurnWindows,
    opts.incompleteTurnWindows ?? (fake ? 36 : 88),
  );
  const shortReplyWindows = Math.max(
    partialPauseWindows,
    opts.shortReplyWindows ?? (fake ? 16 : 26),
  );
  const maxTurnDurationMs = Math.max(1000, opts.maxTurnDurationMs ?? 30_000);
  const speechThreshold = opts.speechThreshold ?? 0.5;
  const speechContinueThreshold = opts.speechContinueThreshold ?? 0.35;
  const speechMinRms = opts.speechMinRms ?? 0.008;
  const speechContinueMinRms = opts.speechContinueMinRms ?? 0.004;
  const resumeThreshold = opts.resumeThreshold ?? 0.55;
  const resumeOnsetWindows = Math.max(1, opts.resumeOnsetWindows ?? 3);
  const resumeOnsetSpan = Math.max(resumeOnsetWindows, opts.resumeOnsetSpan ?? 5);
  const completeNoNewWordsMs = Math.max(300, opts.completeNoNewWordsMs ?? (fake ? 2500 : 3500));
  const incompleteNoNewWordsMs = Math.max(
    completeNoNewWordsMs,
    opts.incompleteNoNewWordsMs ?? (fake ? 4000 : 5500),
  );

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

  const smartTurnFn: ((samples16k: Float32Array) => Promise<number | null>) | undefined =
    opts.smartTurn ??
    (!fake && vad?.predictTurnComplete ? (s) => vad!.predictTurnComplete!(s) : undefined);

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
          const rawText = await stt.transcribe(toMono16k(decoded));
          const transcript = isLikelyNoiseOrEmpty(rawText) ? "" : rawText.trim();
          json(res, 200, { ok: true, transcript });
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
      let preRollRing: Float32Array[] = [];
      const noiseFloor = new NoiseFloorTracker();
      const speakerEnergy = new SpeakerEnergyTracker();
      const bargeInHitCounter = new SlidingWindowHitCounter(
        bargeInWindowSpan,
        bargeInConsecutiveWindows,
      );
      const resumeHitCounter = new SlidingWindowHitCounter(resumeOnsetSpan, resumeOnsetWindows);
      let pendingBargeInVerify = false;

      // Multi-pause turn accumulation state (VAD mode)
      let turnActive = false;
      let turnStartedAtMs = 0;
      let turnTotalWindows = 0;
      let turnSilenceWindows = 0;
      let turnVoicedWindows = 0;
      let turnLastNewWordsAtMs = 0;
      let turnWindowsSinceNewWords = 0;
      let turnConsecutiveNoiseSegments = 0;
      let turnSilenceBeforeResume = 0;
      let turnResumeBurstVoicedWindows = 0;
      let turnWasResumeWithText = false;
      let turnSegmentSamples: Float32Array[] = [];
      let turnAudioChunks: Float32Array[] = [];
      let turnAudioTotalSamples = 0;
      let turnCommittedParts: string[] = [];
      let turnLatestText = "";
      let turnSmartTurnProb: number | null = null;
      let turnPendingSttCount = 0;
      let turnGeneration = 0;
      let turnSttQueue: Promise<void> = Promise.resolve();

      // TTS playback & pause/resume state
      let clientPlaybackActive = false;
      let lastTtsId: string | null = null;
      let currentTtsCleanText = "";
      let ttsStartWallMs = 0;
      let ttsTotalAudioMs = 0;
      let ttsPaused = false;
      let ttsPausedAtMs = 0;
      let ttsPausedAccumMs = 0;
      let ttsResumeWaiters: Array<() => void> = [];
      let playbackDoneTimer: ReturnType<typeof setTimeout> | null = null;
      let playbackDoneDeadlineMs = 0;
      let playbackRemainingMs = 0;

      // PTT state
      let pttActive = false;
      let pttSamples: Float32Array[] = [];

      let pcmRemainder = new Float32Array(0);
      let currentTtsAbort: AbortController | null = null;
      let currentTtsId: string | null = null;
      let vadChain: Promise<void> = Promise.resolve();

      const clearPlaybackTimer = () => {
        if (playbackDoneTimer) {
          clearTimeout(playbackDoneTimer);
          playbackDoneTimer = null;
        }
        playbackDoneDeadlineMs = 0;
      };

      const schedulePlaybackTimer = (waitMs: number) => {
        clearPlaybackTimer();
        const clamped = Math.max(200, Math.min(30_000, waitMs));
        playbackDoneDeadlineMs = Date.now() + clamped;
        playbackDoneTimer = setTimeout(() => {
          playbackDoneTimer = null;
          playbackDoneDeadlineMs = 0;
          clientPlaybackActive = false;
          lastTtsId = null;
          currentTtsCleanText = "";
          ttsPaused = false;
          ttsPausedAccumMs = 0;
          bargeInHitCounter.reset();
          pendingBargeInVerify = false;
          if (!currentTtsAbort && voiceState === "speaking") {
            setState("listening");
          }
        }, clamped);
      };

      const wakeResumeWaiters = () => {
        if (ttsResumeWaiters.length === 0) return;
        const waiters = ttsResumeWaiters;
        ttsResumeWaiters = [];
        for (const w of waiters) w();
      };

      const waitWhilePaused = async (signal: AbortSignal) => {
        while (ttsPaused && !signal.aborted && ws.readyState === WebSocket.OPEN) {
          await new Promise<void>((resolve) => {
            const onAbort = () => resolve();
            signal.addEventListener("abort", onAbort, { once: true });
            ttsResumeWaiters.push(() => {
              signal.removeEventListener("abort", onAbort);
              resolve();
            });
          });
        }
      };

      const mergeChunks = (chunks: Float32Array[]): Float32Array => {
        const total = chunks.reduce((acc, a) => acc + a.length, 0);
        const merged = new Float32Array(total);
        let off = 0;
        for (const a of chunks) {
          merged.set(a, off);
          off += a.length;
        }
        return merged;
      };

      const pushPreRoll = (win: Float32Array) => {
        if (preRollWindows <= 0) return;
        preRollRing.push(win);
        if (preRollRing.length > preRollWindows) {
          preRollRing.shift();
        }
      };

      const pushTurnAudio = (chunks: Float32Array[]) => {
        for (const c of chunks) {
          turnAudioChunks.push(c);
          turnAudioTotalSamples += c.length;
        }
        while (turnAudioTotalSamples > SMART_TURN_SAMPLES && turnAudioChunks.length > 1) {
          const drop = turnAudioChunks[0]!;
          if (turnAudioTotalSamples - drop.length >= SMART_TURN_SAMPLES) {
            turnAudioChunks.shift();
            turnAudioTotalSamples -= drop.length;
          } else {
            break;
          }
        }
      };

      const resetTurnState = () => {
        turnActive = false;
        turnStartedAtMs = 0;
        turnTotalWindows = 0;
        turnSilenceWindows = 0;
        turnVoicedWindows = 0;
        turnLastNewWordsAtMs = 0;
        turnWindowsSinceNewWords = 0;
        turnConsecutiveNoiseSegments = 0;
        turnSilenceBeforeResume = 0;
        turnResumeBurstVoicedWindows = 0;
        turnWasResumeWithText = false;
        turnSegmentSamples = [];
        turnAudioChunks = [];
        turnAudioTotalSamples = 0;
        turnCommittedParts = [];
        turnLatestText = "";
        turnSmartTurnProb = null;
        pendingBargeInVerify = false;
        speaking = false;
        speakerEnergy.reset();
        resumeHitCounter.reset();
        bargeInHitCounter.reset();
        turnGeneration += 1;
      };

      const turnElapsedMs = () =>
        turnActive ? Math.max(Date.now() - turnStartedAtMs, turnTotalWindows * WINDOW_MS) : 0;

      const noNewWordsElapsedMs = () =>
        turnLastNewWordsAtMs > 0
          ? Math.max(Date.now() - turnLastNewWordsAtMs, turnWindowsSinceNewWords * WINDOW_MS)
          : 0;

      const isStaleTurnReady = () => {
        if (turnLatestText.length === 0 || turnPendingSttCount > 0) return false;
        if (speaking && turnConsecutiveNoiseSegments < 2) return false;
        const limitMs = isLikelyIncompleteUtterance(turnLatestText)
          ? incompleteNoNewWordsMs
          : completeNoNewWordsMs;
        return noNewWordsElapsedMs() >= limitMs;
      };

      const sendFrame = (frame: VoiceServerFrame) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
      };
      const setState = (s: VoiceState) => {
        if (voiceState === s) return;
        voiceState = s;
        sendFrame({ type: "voice_state", state: s });
      };

      const pausePlayback = () => {
        const hasActiveTts =
          (currentTtsAbort && !currentTtsAbort.signal.aborted) || clientPlaybackActive;
        if (!hasActiveTts || ttsPaused) return;
        const id = currentTtsId ?? lastTtsId ?? "tts";
        ttsPaused = true;
        ttsPausedAtMs = Date.now();
        if (playbackDoneTimer && playbackDoneDeadlineMs > 0) {
          playbackRemainingMs = Math.max(250, playbackDoneDeadlineMs - Date.now());
          clearPlaybackTimer();
        }
        sendFrame({ type: "tts_pause", id });
      };

      const resumePlayback = () => {
        if (!ttsPaused) return;
        const hasActiveTts =
          (currentTtsAbort && !currentTtsAbort.signal.aborted) || clientPlaybackActive;
        ttsPausedAccumMs += Math.max(0, Date.now() - ttsPausedAtMs);
        ttsPaused = false;
        ttsPausedAtMs = 0;
        if (!hasActiveTts) {
          wakeResumeWaiters();
          return;
        }
        const id = currentTtsId ?? lastTtsId ?? "tts";
        sendFrame({ type: "tts_resume", id });
        wakeResumeWaiters();
        if (clientPlaybackActive && !currentTtsAbort && playbackRemainingMs > 0) {
          const waitMs = playbackRemainingMs;
          playbackRemainingMs = 0;
          schedulePlaybackTimer(waitMs);
        }
      };

      const interruptPlayback = (clientPlayedMs?: number) => {
        bargeInHitCounter.reset();
        pendingBargeInVerify = false;
        if ((currentTtsAbort && !currentTtsAbort.signal.aborted) || clientPlaybackActive) {
          const id = currentTtsId ?? lastTtsId ?? "tts";
          const elapsedMs =
            clientPlayedMs !== undefined && Number.isFinite(clientPlayedMs) && clientPlayedMs >= 0
              ? clientPlayedMs
              : Math.max(
                  0,
                  (ttsPaused ? ttsPausedAtMs : Date.now()) - ttsStartWallMs - ttsPausedAccumMs,
                );
          const spokenText = estimateSpokenPrefix(currentTtsCleanText, elapsedMs, ttsTotalAudioMs);
          clearPlaybackTimer();
          playbackRemainingMs = 0;
          clientPlaybackActive = false;
          ttsPaused = false;
          ttsPausedAtMs = 0;
          ttsPausedAccumMs = 0;
          wakeResumeWaiters();
          if (currentTtsAbort && !currentTtsAbort.signal.aborted) {
            currentTtsAbort.abort();
          }
          currentTtsAbort = null;
          currentTtsId = null;
          lastTtsId = null;
          currentTtsCleanText = "";
          ttsTotalAudioMs = 0;
          sendFrame({
            type: "tts_end",
            id,
            interrupted: true,
            ...(spokenText ? { spokenText } : {}),
          });
          setState("listening");
        }
      };

      const speakText = async (rawText: string, id = `tts-${randomUUID().slice(0, 8)}`) => {
        const clean = sanitizeForSpeech(rawText);
        if (!clean || !tts.status.ready) return;
        // Never clobber an active user turn with a stale assistant reply.
        if (
          turnActive &&
          (speaking ||
            pendingBargeInVerify ||
            turnCommittedParts.length > 0 ||
            turnPendingSttCount > 0)
        ) {
          return;
        }
        interruptPlayback();
        bargeInHitCounter.reset();
        pendingBargeInVerify = false;
        const ac = new AbortController();
        currentTtsAbort = ac;
        currentTtsId = id;
        lastTtsId = id;
        currentTtsCleanText = clean;
        ttsStartWallMs = Date.now();
        ttsTotalAudioMs = 0;
        ttsPaused = false;
        ttsPausedAtMs = 0;
        ttsPausedAccumMs = 0;
        playbackRemainingMs = 0;
        setState("speaking");
        let started = false;
        try {
          for await (const chunk of tts.synthesize(clean, ac.signal)) {
            if (ac.signal.aborted || ws.readyState !== WebSocket.OPEN) break;
            if (ttsPaused) {
              await waitWhilePaused(ac.signal);
              if (ac.signal.aborted || ws.readyState !== WebSocket.OPEN) break;
            }
            if (!started) {
              started = true;
              ttsStartWallMs = Date.now();
              sendFrame({ type: "tts_start", id, rate: chunk.rate });
            }
            ttsTotalAudioMs += (chunk.pcm.length / 2 / chunk.rate) * 1000;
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
              const elapsedMs = Math.max(0, Date.now() - ttsStartWallMs - ttsPausedAccumMs);
              const remainingTail = Math.max(
                500,
                Math.min(30_000, Math.ceil(ttsTotalAudioMs - elapsedMs) + 600),
              );
              if (ttsPaused) {
                playbackRemainingMs = remainingTail;
              } else {
                schedulePlaybackTimer(remainingTail);
              }
            } else {
              lastTtsId = null;
              currentTtsCleanText = "";
              ttsTotalAudioMs = 0;
              ttsPaused = false;
              setState("listening");
            }
          }
        }
      };

      const emitFinalTranscript = (text: string) => {
        const cleaned = text.trim();
        if (isLikelyNoiseOrEmpty(cleaned)) {
          sendFrame({ type: "stt_partial", committed: "", tentative: "" });
          if (!currentTtsAbort && !clientPlaybackActive) setState("listening");
          return;
        }
        setState("thinking");
        const id = `utt-${randomUUID().slice(0, 8)}`;
        sendFrame({ type: "stt_final", id, text: cleaned });
        opts.onUserUtterance?.(cleaned);
        setState("listening");
      };

      const finalizePttUtterance = async () => {
        if (pttSamples.length === 0) return;
        const merged = mergeChunks(pttSamples);
        pttSamples = [];
        setState("thinking");
        const transcript = (await stt.transcribe(merged)).trim();
        if (!isLikelyNoiseOrEmpty(transcript)) {
          const id = `utt-${randomUUID().slice(0, 8)}`;
          sendFrame({ type: "stt_final", id, text: transcript });
          opts.onUserUtterance?.(transcript);
        }
        setState("listening");
      };

      const maybeCommitTurnSync = () => {
        if (!turnActive || pendingBargeInVerify || speaking || turnPendingSttCount > 0) return;
        if (turnSegmentSamples.length > 0) return;
        const targetWindows = computeTurnWaitWindows({
          text: turnLatestText,
          smartTurnProb: turnSmartTurnProb,
          endOfTurnWindows,
          incompleteTurnWindows,
          shortReplyWindows,
        });
        if (turnSilenceWindows < targetWindows) return;
        const finalText = turnLatestText.trim();
        resetTurnState();
        emitFinalTranscript(finalText);
      };

      const enqueueSegmentStt = (
        segmentChunks: Float32Array[],
        wasBargeInVerify: boolean,
        savedSilenceWindows = 0,
      ) => {
        if (segmentChunks.length === 0) return;
        const gen = turnGeneration;
        const audio = mergeChunks(segmentChunks);
        const turnAudioSnap = smartTurnFn ? mergeChunks(turnAudioChunks) : null;
        turnPendingSttCount += 1;
        turnSttQueue = turnSttQueue
          .then(async () => {
            const rawText = (await stt.transcribe(audio)).trim();
            if (gen !== turnGeneration) return;

            if (wasBargeInVerify && pendingBargeInVerify) {
              const isFalse = isLikelyNoiseOrEmpty(rawText) || isBackchannelOnly(rawText);
              if (isFalse && !speaking && turnPendingSttCount === 1) {
                resetTurnState();
                resumePlayback();
                return;
              }
              if (!isFalse) {
                pendingBargeInVerify = false;
                interruptPlayback();
                turnCommittedParts.push(rawText);
                turnLatestText = mergeTranscriptSegments(turnLatestText, rawText);
                turnLastNewWordsAtMs = Date.now();
                turnWindowsSinceNewWords = 0;
                turnConsecutiveNoiseSegments = 0;
                sendFrame({ type: "stt_partial", committed: turnLatestText, tentative: "" });
                if (smartTurnFn && turnAudioSnap) {
                  turnSmartTurnProb = await smartTurnFn(turnAudioSnap).catch(() => null);
                }
                return;
              }
              // Otherwise keep verifying if user already resumed speaking or more STT is pending.
              return;
            }

            if (!isLikelyNoiseOrEmpty(rawText)) {
              turnCommittedParts.push(rawText);
              turnLatestText = mergeTranscriptSegments(turnLatestText, rawText);
              turnLastNewWordsAtMs = Date.now();
              turnWindowsSinceNewWords = 0;
              turnConsecutiveNoiseSegments = 0;
              sendFrame({
                type: "stt_partial",
                committed: turnLatestText,
                tentative: speaking ? "…" : "",
              });
            } else if (turnLatestText.length > 0) {
              turnConsecutiveNoiseSegments += 1;
              turnSilenceWindows += savedSilenceWindows;
              sendFrame({
                type: "stt_partial",
                committed: turnLatestText,
                tentative: speaking ? "…" : "",
              });
            } else if (!speaking && turnPendingSttCount === 1 && turnSegmentSamples.length === 0) {
              resetTurnState();
              sendFrame({ type: "stt_partial", committed: "", tentative: "" });
              return;
            }
            if (smartTurnFn && turnAudioSnap && !speaking) {
              turnSmartTurnProb = await smartTurnFn(turnAudioSnap).catch(() => null);
            }
          })
          .catch(() => {})
          .finally(() => {
            if (gen === turnGeneration) {
              turnPendingSttCount = Math.max(0, turnPendingSttCount - 1);
              maybeCommitTurnSync();
            }
          });
      };

      const commitTurnNow = async () => {
        if (!turnActive && turnPendingSttCount === 0 && turnSegmentSamples.length === 0) return;
        if (pendingBargeInVerify) {
          pendingBargeInVerify = false;
          interruptPlayback();
        }
        if (speaking) {
          speaking = false;
          sendFrame({ type: "vad", speaking: false });
        }
        if (turnSegmentSamples.length > 0) {
          const seg = turnSegmentSamples;
          turnSegmentSamples = [];
          enqueueSegmentStt(seg, false, 0);
        }
        const gen = turnGeneration;
        await turnSttQueue;
        if (gen !== turnGeneration) return;
        const finalText = turnLatestText.trim();
        resetTurnState();
        emitFinalTranscript(finalText);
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
            if (pendingBargeInVerify) resetTurnState();
            interruptPlayback(frame.playedMs);
          } else if (frame.type === "commit") {
            if (mode === "vad" && (turnActive || turnPendingSttCount > 0)) {
              void commitTurnNow();
            }
          } else if (frame.type === "playback_done") {
            clearPlaybackTimer();
            playbackRemainingMs = 0;
            clientPlaybackActive = false;
            lastTtsId = null;
            currentTtsCleanText = "";
            ttsTotalAudioMs = 0;
            ttsPaused = false;
            ttsPausedAccumMs = 0;
            bargeInHitCounter.reset();
            if (!currentTtsAbort && voiceState === "speaking" && !pendingBargeInVerify) {
              setState("listening");
            }
          } else if (frame.type === "ptt_start") {
            resetTurnState();
            interruptPlayback();
            pttActive = true;
            speaking = true;
            pttSamples = [];
            sendFrame({ type: "vad", speaking: true });
          } else if (frame.type === "ptt_end") {
            pttActive = false;
            speaking = false;
            sendFrame({ type: "vad", speaking: false });
            void finalizePttUtterance();
          }
          return;
        }

        if (!authed) return;
        const incoming = pcm16ToFloat32(data);
        if (mode === "ptt") {
          if (pttActive) pttSamples.push(incoming);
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
              const rms = computeRms(win);
              const excessRms = noiseFloor.observe(rms, p, speaking);

              // 1. False-interruption verification while TTS is paused
              if (pendingBargeInVerify) {
                turnTotalWindows += 1;
                const isVerifyVoiced = p >= speechThreshold && excessRms >= speechMinRms;
                if (isVerifyVoiced) {
                  turnSilenceWindows = 0;
                  turnVoicedWindows += 1;
                  speakerEnergy.observeVoiced(excessRms);
                  if (!speaking) {
                    speaking = true;
                    turnSegmentSamples.push(...preRollRing);
                    pushTurnAudio(preRollRing);
                    preRollRing = [];
                  }
                  turnSegmentSamples.push(win);
                  pushTurnAudio([win]);
                  if (turnVoicedWindows >= bargeInConfirmWindows) {
                    pendingBargeInVerify = false;
                    interruptPlayback();
                    sendFrame({ type: "vad", speaking: true });
                    sendFrame({ type: "stt_partial", committed: turnLatestText, tentative: "…" });
                  }
                } else if (speaking) {
                  turnSegmentSamples.push(win);
                  pushTurnAudio([win]);
                  turnSilenceWindows += 1;
                  if (turnSilenceWindows >= partialPauseWindows) {
                    speaking = false;
                    const seg = turnSegmentSamples;
                    turnSegmentSamples = [];
                    enqueueSegmentStt(seg, true, 0);
                  }
                } else {
                  pushPreRoll(win);
                  turnSilenceWindows += 1;
                }
                continue;
              }

              // 2. Active TTS playback: sliding-window barge-in onset + pre-roll preservation
              if (voiceState === "speaking" && !ttsPaused) {
                pushPreRoll(win);
                const voiced = p >= bargeInThreshold && excessRms >= bargeInMinRms;
                const hits = bargeInHitCounter.push(voiced);
                if (bargeInHitCounter.isTriggered()) {
                  bargeInHitCounter.reset();
                  const preRoll = preRollRing.slice();
                  preRollRing = [];
                  turnActive = true;
                  turnStartedAtMs = Date.now();
                  turnTotalWindows = 1;
                  speaking = true;
                  turnSilenceWindows = 0;
                  turnVoicedWindows = hits;
                  turnLastNewWordsAtMs = 0;
                  turnWindowsSinceNewWords = 0;
                  turnConsecutiveNoiseSegments = 0;
                  turnSilenceBeforeResume = 0;
                  turnResumeBurstVoicedWindows = 0;
                  turnWasResumeWithText = false;
                  turnCommittedParts = [];
                  turnLatestText = "";
                  turnSmartTurnProb = null;
                  turnAudioChunks = [];
                  turnAudioTotalSamples = 0;
                  turnSegmentSamples = preRoll;
                  speakerEnergy.reset();
                  speakerEnergy.observeVoiced(excessRms);
                  resumeHitCounter.reset();
                  pushTurnAudio(preRoll);
                  if (falseInterruptionEnabled) {
                    pendingBargeInVerify = true;
                    pausePlayback();
                  } else {
                    interruptPlayback();
                    sendFrame({ type: "vad", speaking: true });
                    sendFrame({ type: "stt_partial", committed: "", tentative: "…" });
                  }
                }
                continue;
              }

              // 3. Normal hands-free listening with adaptive noise floor, speaker energy ref, and re-onset debounce
              bargeInHitCounter.reset();
              if (!turnActive) {
                if (p >= speechThreshold && excessRms >= speechMinRms) {
                  turnActive = true;
                  turnStartedAtMs = Date.now();
                  turnTotalWindows = 1;
                  turnSilenceWindows = 0;
                  turnVoicedWindows = 1;
                  turnLastNewWordsAtMs = 0;
                  turnWindowsSinceNewWords = 0;
                  turnConsecutiveNoiseSegments = 0;
                  turnSilenceBeforeResume = 0;
                  turnResumeBurstVoicedWindows = 0;
                  turnWasResumeWithText = false;
                  turnCommittedParts = [];
                  turnLatestText = "";
                  turnSmartTurnProb = null;
                  turnAudioChunks = [];
                  turnAudioTotalSamples = 0;
                  speakerEnergy.reset();
                  speakerEnergy.observeVoiced(excessRms);
                  resumeHitCounter.reset();
                  const preRoll = preRollRing.slice();
                  preRollRing = [];
                  turnSegmentSamples = [...preRoll, win];
                  pushTurnAudio(turnSegmentSamples);
                  speaking = true;
                  sendFrame({ type: "vad", speaking: true });
                  sendFrame({ type: "stt_partial", committed: "", tentative: "…" });
                } else {
                  pushPreRoll(win);
                }
                continue;
              }

              turnTotalWindows += 1;
              if (turnLatestText.length > 0) {
                turnWindowsSinceNewWords += 1;
              }

              if (speaking) {
                if (p >= speechThreshold && excessRms >= speechMinRms) {
                  speakerEnergy.observeVoiced(excessRms);
                }
                const isVoiced =
                  p >= speechContinueThreshold &&
                  excessRms >= speakerEnergy.continuationFloor(speechContinueMinRms);
                turnSegmentSamples.push(win);
                pushTurnAudio([win]);
                if (isVoiced) {
                  turnSilenceWindows = 0;
                  turnVoicedWindows += 1;
                  if (turnWasResumeWithText) {
                    turnResumeBurstVoicedWindows += 1;
                  }
                } else {
                  turnSilenceWindows += 1;
                  if (turnSilenceWindows >= partialPauseWindows) {
                    speaking = false;
                    sendFrame({ type: "vad", speaking: false });
                    resumeHitCounter.reset();
                    const seg = turnSegmentSamples;
                    turnSegmentSamples = [];
                    const savedSilence = turnWasResumeWithText
                      ? turnSilenceBeforeResume + turnResumeBurstVoicedWindows
                      : 0;
                    turnSilenceBeforeResume = 0;
                    turnResumeBurstVoicedWindows = 0;
                    turnWasResumeWithText = false;
                    enqueueSegmentStt(seg, false, savedSilence);
                  }
                }
                if (turnElapsedMs() >= maxTurnDurationMs || isStaleTurnReady()) {
                  await commitTurnNow();
                }
              } else {
                pushPreRoll(win);
                const resumeHit =
                  p >= resumeThreshold && excessRms >= speakerEnergy.resumeFloor(speechMinRms);
                resumeHitCounter.push(resumeHit);
                if (resumeHitCounter.isTriggered()) {
                  turnSilenceBeforeResume = turnSilenceWindows;
                  turnResumeBurstVoicedWindows = 0;
                  turnWasResumeWithText = turnLatestText.length > 0;
                  speaking = true;
                  turnSilenceWindows = 0;
                  resumeHitCounter.reset();
                  const seed = preRollRing.slice();
                  preRollRing = [];
                  if (seed.length === 0 || seed[seed.length - 1] !== win) {
                    seed.push(win);
                  }
                  turnSegmentSamples.push(...seed);
                  pushTurnAudio(seed);
                  sendFrame({ type: "vad", speaking: true });
                  sendFrame({
                    type: "stt_partial",
                    committed: turnLatestText,
                    tentative: "…",
                  });
                  if (turnElapsedMs() >= maxTurnDurationMs || isStaleTurnReady()) {
                    await commitTurnNow();
                  }
                } else {
                  turnSilenceWindows += 1;
                  if (turnElapsedMs() >= maxTurnDurationMs || isStaleTurnReady()) {
                    await commitTurnNow();
                    continue;
                  }
                  maybeCommitTurnSync();
                }
              }
            }
          })
          .catch(() => {});
      });

      ws.on("close", () => {
        clearPlaybackTimer();
        clientPlaybackActive = false;
        ttsPaused = false;
        wakeResumeWaiters();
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
