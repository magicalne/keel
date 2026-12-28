import { describe, expect, test } from "bun:test";
import {
  N_FRAMES,
  N_MELS,
  SMART_TURN_SAMPLES,
  extractWhisperLogMel80,
  fft400Real,
  truncateOrLeftPadTo8s,
} from "../src/mel.ts";
import {
  computeTurnWaitWindows,
  estimateSpokenPrefix,
  isBackchannelOnly,
  isCompleteShortReply,
  isLikelyIncompleteUtterance,
  isLikelyNoiseOrEmpty,
  mergeTranscriptSegments,
} from "../src/turn-detector.ts";

describe("turn-detector pure helpers", () => {
  test("isLikelyNoiseOrEmpty flags blanks, punctuation, and STT silence tokens", () => {
    expect(isLikelyNoiseOrEmpty("")).toBe(true);
    expect(isLikelyNoiseOrEmpty("   ")).toBe(true);
    expect(isLikelyNoiseOrEmpty("...")).toBe(true);
    expect(isLikelyNoiseOrEmpty("[BLANK_AUDIO]")).toBe(true);
    expect(isLikelyNoiseOrEmpty("(silence)")).toBe(true);
    expect(isLikelyNoiseOrEmpty("[music]")).toBe(true);
    expect(isLikelyNoiseOrEmpty("check keel")).toBe(false);
    expect(isLikelyNoiseOrEmpty("Yeah.")).toBe(false);
  });

  test("isCompleteShortReply identifies unambiguous short answers and controls", () => {
    expect(isCompleteShortReply("Yes.")).toBe(true);
    expect(isCompleteShortReply("Yeah")).toBe(true);
    expect(isCompleteShortReply("cancel")).toBe(true);
    expect(isCompleteShortReply("back to Meta")).toBe(true);
    expect(isCompleteShortReply("project 2")).toBe(true);
    expect(isCompleteShortReply("project two")).toBe(true);
    expect(isCompleteShortReply("I need you to")).toBe(false);
    expect(isCompleteShortReply("actually")).toBe(false);
  });

  test("isBackchannelOnly matches brief listener acknowledgments only", () => {
    expect(isBackchannelOnly("uh-huh")).toBe(true);
    expect(isBackchannelOnly("uh huh.")).toBe(true);
    expect(isBackchannelOnly("mhm")).toBe(true);
    expect(isBackchannelOnly("yeah")).toBe(true);
    expect(isBackchannelOnly("got it")).toBe(true);
    expect(isBackchannelOnly("stop")).toBe(false);
    expect(isBackchannelOnly("no wait")).toBe(false);
    expect(isBackchannelOnly("yeah check the logs")).toBe(false);
  });

  test("isLikelyIncompleteUtterance detects trailing clauses, fillers, and stems", () => {
    expect(isLikelyIncompleteUtterance("I need you to")).toBe(true);
    expect(isLikelyIncompleteUtterance("I need you to.")).toBe(true);
    expect(isLikelyIncompleteUtterance("Wait, actually...")).toBe(true);
    expect(isLikelyIncompleteUtterance("The repo name is")).toBe(true);
    expect(isLikelyIncompleteUtterance("Can you")).toBe(true);
    expect(isLikelyIncompleteUtterance("Open keel,")).toBe(true);
    expect(isLikelyIncompleteUtterance("Check the tests in keel.")).toBe(false);
    expect(isLikelyIncompleteUtterance("Yeah.")).toBe(false);
  });

  test("mergeTranscriptSegments strips spurious trailing period on incomplete segment", () => {
    expect(mergeTranscriptSegments("I need you to.", "check keel")).toBe(
      "I need you to check keel",
    );
    expect(mergeTranscriptSegments("Check keel.", "Run the tests.")).toBe(
      "Check keel. Run the tests.",
    );
    expect(mergeTranscriptSegments("", "hello")).toBe("hello");
    expect(mergeTranscriptSegments("hello", "")).toBe("hello");
  });

  test("estimateSpokenPrefix returns word-aligned prefix proportional to playback", () => {
    expect(estimateSpokenPrefix("Hello world from Keel", 100, 2000)).toBe("");
    const mid = estimateSpokenPrefix(
      "In road-99 nothing is pending and all tests are green right now.",
      1000,
      2000,
    );
    expect(mid.endsWith("…")).toBe(true);
    expect(mid.startsWith("In road-99")).toBe(true);
    expect(mid.length).toBeLessThan(65);

    const full = estimateSpokenPrefix("Short reply.", 1500, 1000);
    expect(full).toBe("Short reply.");
  });

  test("computeTurnWaitWindows fuses Smart Turn probability and linguistic cues", () => {
    const base = {
      endOfTurnWindows: 40,
      incompleteTurnWindows: 88,
      shortReplyWindows: 26,
    };
    expect(computeTurnWaitWindows({ ...base, text: "Yeah.", smartTurnProb: null })).toBe(26);
    expect(computeTurnWaitWindows({ ...base, text: "Yeah.", smartTurnProb: 0.2 })).toBe(88);
    expect(computeTurnWaitWindows({ ...base, text: "I need you to", smartTurnProb: 0.9 })).toBe(88);
    expect(computeTurnWaitWindows({ ...base, text: "Check keel tests.", smartTurnProb: 0.3 })).toBe(
      88,
    );
    expect(
      computeTurnWaitWindows({ ...base, text: "Check keel tests.", smartTurnProb: 0.85 }),
    ).toBe(34);
    expect(
      computeTurnWaitWindows({ ...base, text: "Check keel tests.", smartTurnProb: null }),
    ).toBe(40);
  });
});

describe("Whisper 80-mel extractor", () => {
  test("fft400Real matches naive 400-point DFT to <1e-4", () => {
    const input = new Float64Array(400);
    for (let n = 0; n < 400; n++) {
      input[n] =
        0.5 * Math.sin((2 * Math.PI * 17 * n) / 400) +
        0.3 * Math.cos((2 * Math.PI * 53 * n) / 400) +
        0.1 * Math.sin(n * 0.73);
    }
    const gotRe = new Float64Array(400);
    const gotIm = new Float64Array(400);
    fft400Real(input, gotRe, gotIm);

    let maxErr = 0;
    for (let k = 0; k < 201; k++) {
      let refRe = 0;
      let refIm = 0;
      for (let n = 0; n < 400; n++) {
        const angle = (-2 * Math.PI * k * n) / 400;
        refRe += input[n]! * Math.cos(angle);
        refIm += input[n]! * Math.sin(angle);
      }
      const err = Math.hypot(gotRe[k]! - refRe, gotIm[k]! - refIm);
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(1e-4);
  });

  test("truncateOrLeftPadTo8s left-pads short clips and keeps trailing 8s of long clips", () => {
    const short = new Float32Array([0.1, 0.2, 0.3]);
    const padded = truncateOrLeftPadTo8s(short);
    expect(padded.length).toBe(SMART_TURN_SAMPLES);
    expect(padded[0]).toBe(0);
    expect(padded[SMART_TURN_SAMPLES - 4]).toBe(0);
    expect(padded[SMART_TURN_SAMPLES - 3]).toBeCloseTo(0.1, 6);
    expect(padded[SMART_TURN_SAMPLES - 1]).toBeCloseTo(0.3, 6);

    const long = new Float32Array(SMART_TURN_SAMPLES + 50);
    long[49] = -1;
    long[50] = 0.75;
    long[long.length - 1] = -0.5;
    const trimmed = truncateOrLeftPadTo8s(long);
    expect(trimmed.length).toBe(SMART_TURN_SAMPLES);
    expect(trimmed[0]).toBeCloseTo(0.75, 6);
    expect(trimmed[trimmed.length - 1]).toBeCloseTo(-0.5, 6);
  });

  test("extractWhisperLogMel80 produces finite [1, 80, 800] features with speech energy at the tail", () => {
    const samples = new Float32Array(16000); // 1s sine wave right-aligned at tail
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.4;
    }
    const mel = extractWhisperLogMel80(samples);
    expect(mel.length).toBe(N_MELS * N_FRAMES);
    for (let i = 0; i < mel.length; i++) {
      expect(Number.isFinite(mel[i]!)).toBe(true);
    }
    // Tail frame (750) must have noticeably higher energy than left-padded silence frame (10)
    // (a pure 440 Hz sine concentrates power in a few mel bins while 78 bins stay at the floor).
    let headSum = 0;
    let tailSum = 0;
    let maxBinDiff = Number.NEGATIVE_INFINITY;
    for (let m = 0; m < N_MELS; m++) {
      const h = mel[m * N_FRAMES + 10]!;
      const t = mel[m * N_FRAMES + 750]!;
      headSum += h;
      tailSum += t;
      if (t - h > maxBinDiff) maxBinDiff = t - h;
    }
    expect(tailSum).toBeGreaterThan(headSum + 5);
    expect(maxBinDiff).toBeGreaterThan(1.5);
  });
});
