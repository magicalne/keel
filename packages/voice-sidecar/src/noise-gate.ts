/**
 * Pure adaptive noise-floor, primary-speaker energy reference, and
 * sliding-window debounce helpers for @keel/voice-sidecar.
 * Zero native dependencies so they can be unit-tested deterministically.
 */

export interface NoiseFloorTrackerOptions {
  initialFloor?: number;
  minFloor?: number;
  maxFloor?: number;
  alphaUp?: number;
  alphaDown?: number;
  nonSpeechVadMax?: number;
}

export interface SpeakerEnergyTrackerOptions {
  windowSize?: number;
  minSamplesForRef?: number;
  minRefTrigger?: number;
  continueRatio?: number;
  resumeRatio?: number;
  quantile?: number;
}

/**
 * Exact energy above an uncorrelated additive ambient noise floor:
 * sqrt(max(0, rms^2 - noiseFloorRms^2)).
 */
export function computeExcessRms(rms: number, noiseFloorRms: number): number {
  const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;
  const safeFloor = Number.isFinite(noiseFloorRms) && noiseFloorRms > 0 ? noiseFloorRms : 0;
  const diff = safeRms * safeRms - safeFloor * safeFloor;
  return diff > 0 ? Math.sqrt(diff) : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function percentile(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
}

/**
 * Tracks a slow-rising, fast-falling ambient noise floor during non-speech
 * windows and returns excess signal RMS above that floor.
 */
export class NoiseFloorTracker {
  private readonly initialFloor: number;
  private readonly minFloor: number;
  private readonly maxFloor: number;
  private readonly alphaUp: number;
  private readonly alphaDown: number;
  private readonly nonSpeechVadMax: number;

  private floor: number;
  private initialized = false;

  constructor(opts: NoiseFloorTrackerOptions = {}) {
    this.minFloor = opts.minFloor ?? 0.001;
    this.maxFloor = opts.maxFloor ?? 0.08;
    this.initialFloor = clamp(opts.initialFloor ?? 0.003, this.minFloor, this.maxFloor);
    this.alphaUp = opts.alphaUp ?? 0.04;
    this.alphaDown = opts.alphaDown ?? 0.15;
    this.nonSpeechVadMax = opts.nonSpeechVadMax ?? 0.35;
    this.floor = this.initialFloor;
  }

  observe(rms: number, vadProb: number, speaking: boolean): number {
    const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;
    if (vadProb < this.nonSpeechVadMax) {
      if (!this.initialized) {
        this.floor = clamp(safeRms, this.minFloor, this.maxFloor);
        this.initialized = true;
      } else {
        const alpha = safeRms > this.floor ? this.alphaUp : this.alphaDown;
        this.floor = clamp(
          this.floor + alpha * (safeRms - this.floor),
          this.minFloor,
          this.maxFloor,
        );
      }
    } else if (!speaking && safeRms < this.floor) {
      this.floor = Math.max(this.minFloor, this.floor + 0.1 * (safeRms - this.floor));
    }
    return computeExcessRms(safeRms, this.floor);
  }

  getFloor(): number {
    return this.floor;
  }

  reset(): void {
    this.floor = this.initialFloor;
    this.initialized = false;
  }
}

/**
 * Estimates the active primary speaker's excess RMS using a rolling median
 * with a monotonic high-water mark per turn so distant quiet chatter cannot
 * pull the threshold down after the user speaks.
 */
export class SpeakerEnergyTracker {
  private readonly windowSize: number;
  private readonly minSamplesForRef: number;
  private readonly minRefTrigger: number;
  private readonly continueRatio: number;
  private readonly resumeRatio: number;
  private readonly quantile: number;

  private recentVoiced: number[] = [];
  private referenceRms = 0;

  constructor(opts: SpeakerEnergyTrackerOptions = {}) {
    this.windowSize = Math.max(1, opts.windowSize ?? 48);
    this.minSamplesForRef = Math.max(1, opts.minSamplesForRef ?? 24);
    this.minRefTrigger = opts.minRefTrigger ?? 0.04;
    this.continueRatio = opts.continueRatio ?? 0.34;
    this.resumeRatio = opts.resumeRatio ?? 0.5;
    this.quantile = clamp(opts.quantile ?? 0.55, 0.1, 0.9);
  }

  observeVoiced(excessRms: number): void {
    if (!Number.isFinite(excessRms) || excessRms <= 0) return;
    this.recentVoiced.push(excessRms);
    if (this.recentVoiced.length > this.windowSize) {
      this.recentVoiced.shift();
    }
    if (this.recentVoiced.length >= this.minSamplesForRef) {
      const ref = percentile(this.recentVoiced, this.quantile);
      if (ref > this.referenceRms) {
        this.referenceRms = ref;
      }
    }
  }

  continuationFloor(baseMinRms = 0.004): number {
    const rel = this.referenceRms > this.minRefTrigger ? this.referenceRms * this.continueRatio : 0;
    return Math.max(baseMinRms, rel);
  }

  resumeFloor(baseMinRms = 0.008): number {
    const rel = this.referenceRms > this.minRefTrigger ? this.referenceRms * this.resumeRatio : 0;
    return Math.max(baseMinRms, rel);
  }

  getReference(): number {
    return this.referenceRms;
  }

  reset(): void {
    this.recentVoiced = [];
    this.referenceRms = 0;
  }
}

/**
 * Counts positive detections inside a fixed-size sliding boolean window.
 */
export class SlidingWindowHitCounter {
  private readonly span: number;
  private readonly requiredHits: number;
  private window: boolean[] = [];
  private hitCount = 0;

  constructor(span: number, requiredHits: number) {
    this.span = Math.max(1, Math.floor(span));
    this.requiredHits = Math.max(1, Math.min(this.span, Math.floor(requiredHits)));
  }

  push(hit: boolean): number {
    this.window.push(hit);
    if (hit) this.hitCount += 1;
    if (this.window.length > this.span) {
      if (this.window.shift()) {
        this.hitCount -= 1;
      }
    }
    return this.hitCount;
  }

  isTriggered(): boolean {
    return this.hitCount >= this.requiredHits;
  }

  reset(): void {
    this.window = [];
    this.hitCount = 0;
  }
}
