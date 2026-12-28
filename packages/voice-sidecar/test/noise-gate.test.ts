import { describe, expect, test } from "bun:test";
import {
  NoiseFloorTracker,
  SlidingWindowHitCounter,
  SpeakerEnergyTracker,
  computeExcessRms,
} from "../src/noise-gate.ts";

describe("noise-gate pure helpers", () => {
  test("computeExcessRms computes orthogonal excess energy above ambient noise", () => {
    expect(computeExcessRms(0.02, 0.04)).toBe(0);
    expect(computeExcessRms(0.04, 0.04)).toBe(0);
    expect(computeExcessRms(0.05, 0.03)).toBeCloseTo(0.04, 6);
    expect(computeExcessRms(0.1, 0)).toBeCloseTo(0.1, 6);
    expect(computeExcessRms(Number.NaN, 0.01)).toBe(0);
  });

  test("NoiseFloorTracker adapts up slowly, drops faster, ignores active speech, and clamps", () => {
    const tracker = new NoiseFloorTracker();
    // Initial non-speech frame seeds the floor directly (clamped to [0.001, 0.08]).
    expect(tracker.observe(0.02, 0.05, false)).toBeCloseTo(0, 6);
    expect(tracker.getFloor()).toBeCloseTo(0.02, 6);

    // Steady 0.05 ambient noise raises the floor gradually.
    for (let i = 0; i < 80; i++) {
      tracker.observe(0.05, 0.1, false);
    }
    expect(tracker.getFloor()).toBeGreaterThan(0.045);
    expect(tracker.getFloor()).toBeLessThanOrEqual(0.051);

    // Active speech (vadProb >= 0.35) must NOT drift the floor upward.
    const floorBeforeSpeech = tracker.getFloor();
    for (let i = 0; i < 40; i++) {
      const excess = tracker.observe(0.25, 0.9, true);
      expect(excess).toBeGreaterThan(0.2);
    }
    expect(tracker.getFloor()).toBeCloseTo(floorBeforeSpeech, 6);

    // When room quiets down, floor drops faster than it rose.
    const prevFloor = tracker.getFloor();
    tracker.observe(0.005, 0.05, false);
    const drop = prevFloor - tracker.getFloor();
    tracker.reset();
    tracker.observe(0.005, 0.05, false);
    const beforeRise = tracker.getFloor();
    tracker.observe(0.05, 0.05, false);
    const rise = tracker.getFloor() - beforeRise;
    expect(drop).toBeGreaterThan(rise);

    // Extreme noise clamps at maxFloor = 0.08.
    for (let i = 0; i < 100; i++) {
      tracker.observe(0.5, 0.02, false);
    }
    expect(tracker.getFloor()).toBeCloseTo(0.08, 6);
  });

  test("SpeakerEnergyTracker locks median after minSamples, never decays down, and protects soft speech", () => {
    const tracker = new SpeakerEnergyTracker();

    // Short bursts (< 24 frames) do not trigger relative gating.
    for (let i = 0; i < 20; i++) {
      tracker.observeVoiced(0.2);
    }
    expect(tracker.getReference()).toBe(0);
    expect(tracker.resumeFloor(0.008)).toBe(0.008);

    // Once >= 24 frames of normal speech (~0.12) arrive, reference locks at P50.
    for (let i = 0; i < 10; i++) {
      tracker.observeVoiced(0.12);
    }
    expect(tracker.getReference()).toBeGreaterThanOrEqual(0.11);
    const lockedRef = tracker.getReference();
    const resumeThresh = tracker.resumeFloor(0.008);
    expect(resumeThresh).toBeGreaterThan(0.045); // rejects 0.25x distant TV (~0.025-0.03)
    expect(resumeThresh).toBeLessThan(0.11); // accepts normal speaker (~0.12)

    // Quiet distant chatter afterwards cannot pull reference downward.
    for (let i = 0; i < 60; i++) {
      tracker.observeVoiced(0.02);
    }
    expect(tracker.getReference()).toBeCloseTo(lockedRef, 6);

    // Soft-spoken user (< 0.04 RMS) is never penalized by relative gating.
    tracker.reset();
    for (let i = 0; i < 30; i++) {
      tracker.observeVoiced(0.025);
    }
    expect(tracker.resumeFloor(0.008)).toBe(0.008);
    expect(tracker.continuationFloor(0.004)).toBe(0.004);
  });

  test("SlidingWindowHitCounter supports 3/5 and 3/6 windows and resets cleanly", () => {
    const c5 = new SlidingWindowHitCounter(5, 3);
    expect(c5.push(true)).toBe(1);
    expect(c5.isTriggered()).toBe(false);
    expect(c5.push(false)).toBe(1);
    expect(c5.push(true)).toBe(2);
    expect(c5.isTriggered()).toBe(false);
    expect(c5.push(false)).toBe(2);
    expect(c5.push(true)).toBe(3);
    expect(c5.isTriggered()).toBe(true);
    // Next miss evicts the earliest true -> count drops to 2.
    expect(c5.push(false)).toBe(2);
    expect(c5.isTriggered()).toBe(false);
    c5.reset();
    expect(c5.isTriggered()).toBe(false);

    const c6 = new SlidingWindowHitCounter(6, 3);
    expect(c6.push(true)).toBe(1);
    expect(c6.push(false)).toBe(1);
    expect(c6.push(false)).toBe(1);
    expect(c6.push(true)).toBe(2);
    expect(c6.push(false)).toBe(2);
    expect(c6.push(true)).toBe(3);
    expect(c6.isTriggered()).toBe(true);
  });
});
