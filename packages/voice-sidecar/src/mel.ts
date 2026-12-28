/**
 * Pure TypeScript WhisperFeatureExtractor (chunk_length=8) log-mel spectrogram
 * generator for Pipecat Smart Turn v3.2 (`smart-turn-v3.2-cpu.onnx`).
 *
 * Produces a row-major Float32Array shaped [1, 80, 800] (80 mel bins x 800 frames)
 * matching HuggingFace `WhisperFeatureExtractor(chunk_length=8)` numerically.
 */

export const SMART_TURN_SAMPLE_RATE = 16000;
export const SMART_TURN_MAX_SECONDS = 8;
export const SMART_TURN_SAMPLES = SMART_TURN_SAMPLE_RATE * SMART_TURN_MAX_SECONDS; // 128000
export const N_FFT = 400;
export const HOP_LENGTH = 160;
export const N_MELS = 80;
export const N_FRAMES = 800;
export const N_FREQ_BINS = N_FFT / 2 + 1; // 201

const PAD_HALF = N_FFT / 2; // 200
const MIN_LOG_HZ = 1000.0;
const MIN_LOG_MEL = 15.0;
const F_SP = 200.0 / 3.0;
const LOG_STEP = Math.log(6.4) / 27.0;

function hzToMelSlaney(freq: number): number {
  if (freq >= MIN_LOG_HZ) {
    return MIN_LOG_MEL + Math.log(freq / MIN_LOG_HZ) / LOG_STEP;
  }
  return freq / F_SP;
}

function melToHzSlaney(mel: number): number {
  if (mel >= MIN_LOG_MEL) {
    return MIN_LOG_HZ * Math.exp(LOG_STEP * (mel - MIN_LOG_MEL));
  }
  return F_SP * mel;
}

let cachedWindow: Float64Array | null = null;
let cachedMelBank: Float64Array | null = null;
let cachedTwiddle400Re: Float64Array | null = null;
let cachedTwiddle400Im: Float64Array | null = null;
let cachedTwiddle5Re: Float64Array | null = null;
let cachedTwiddle5Im: Float64Array | null = null;
let cachedTwiddle16Re: Float64Array | null = null;
let cachedTwiddle16Im: Float64Array | null = null;

function getPeriodicHannWindow(): Float64Array {
  if (cachedWindow) return cachedWindow;
  const w = new Float64Array(N_FFT);
  for (let n = 0; n < N_FFT; n++) {
    w[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / N_FFT));
  }
  cachedWindow = w;
  return w;
}

function getSlaneyMelFilterbank(): Float64Array {
  if (cachedMelBank) return cachedMelBank;
  const bank = new Float64Array(N_MELS * N_FREQ_BINS);
  const minMel = hzToMelSlaney(0);
  const maxMel = hzToMelSlaney(SMART_TURN_SAMPLE_RATE / 2);

  const hzPoints = new Float64Array(N_MELS + 2);
  for (let i = 0; i < N_MELS + 2; i++) {
    const mel = minMel + ((maxMel - minMel) * i) / (N_MELS + 1);
    hzPoints[i] = melToHzSlaney(mel);
  }

  for (let m = 0; m < N_MELS; m++) {
    const fLeft = hzPoints[m]!;
    const fCenter = hzPoints[m + 1]!;
    const fRight = hzPoints[m + 2]!;
    const lowerSlopeDenom = fCenter - fLeft;
    const upperSlopeDenom = fRight - fCenter;
    const enorm = 2.0 / (fRight - fLeft);
    const rowOff = m * N_FREQ_BINS;

    for (let k = 0; k < N_FREQ_BINS; k++) {
      const freq = (k * SMART_TURN_SAMPLE_RATE) / N_FFT;
      const lower = (freq - fLeft) / lowerSlopeDenom;
      const upper = (fRight - freq) / upperSlopeDenom;
      const tri = Math.min(lower, upper);
      if (tri > 0) {
        bank[rowOff + k] = tri * enorm;
      }
    }
  }

  cachedMelBank = bank;
  return bank;
}

function ensureFftTables(): void {
  if (cachedTwiddle400Re) return;

  cachedTwiddle400Re = new Float64Array(16 * 25);
  cachedTwiddle400Im = new Float64Array(16 * 25);
  for (let n1 = 0; n1 < 16; n1++) {
    for (let k2 = 0; k2 < 25; k2++) {
      const angle = (-2 * Math.PI * n1 * k2) / 400;
      const idx = n1 * 25 + k2;
      cachedTwiddle400Re[idx] = Math.cos(angle);
      cachedTwiddle400Im[idx] = Math.sin(angle);
    }
  }

  cachedTwiddle5Re = new Float64Array(5 * 5);
  cachedTwiddle5Im = new Float64Array(5 * 5);
  for (let a = 0; a < 5; a++) {
    for (let b = 0; b < 5; b++) {
      const angle = (-2 * Math.PI * a * b) / 25;
      const idx = a * 5 + b;
      cachedTwiddle5Re[idx] = Math.cos(angle);
      cachedTwiddle5Im[idx] = Math.sin(angle);
    }
  }

  cachedTwiddle16Re = new Float64Array(8);
  cachedTwiddle16Im = new Float64Array(8);
  for (let k = 0; k < 8; k++) {
    const angle = (-2 * Math.PI * k) / 16;
    cachedTwiddle16Re[k] = Math.cos(angle);
    cachedTwiddle16Im[k] = Math.sin(angle);
  }
}

const COS_5_1 = Math.cos((-2 * Math.PI) / 5);
const SIN_5_1 = Math.sin((-2 * Math.PI) / 5);
const COS_5_2 = Math.cos((-4 * Math.PI) / 5);
const SIN_5_2 = Math.sin((-4 * Math.PI) / 5);

const BITREV_16 = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];

function dft5Complex(
  inRe: Float64Array,
  inIm: Float64Array,
  stride: number,
  offset: number,
  outRe: Float64Array,
  outIm: Float64Array,
  outStride: number,
  outOffset: number,
): void {
  const x0r = inRe[offset]!;
  const x0i = inIm[offset]!;
  const x1r = inRe[offset + stride]!;
  const x1i = inIm[offset + stride]!;
  const x2r = inRe[offset + 2 * stride]!;
  const x2i = inIm[offset + 2 * stride]!;
  const x3r = inRe[offset + 3 * stride]!;
  const x3i = inIm[offset + 3 * stride]!;
  const x4r = inRe[offset + 4 * stride]!;
  const x4i = inIm[offset + 4 * stride]!;

  const s14r = x1r + x4r;
  const s14i = x1i + x4i;
  const d14r = x1r - x4r;
  const d14i = x1i - x4i;
  const s23r = x2r + x3r;
  const s23i = x2i + x3i;
  const d23r = x2r - x3r;
  const d23i = x2i - x3i;

  outRe[outOffset] = x0r + s14r + s23r;
  outIm[outOffset] = x0i + s14i + s23i;

  const t1r = x0r + COS_5_1 * s14r + COS_5_2 * s23r;
  const t1i = x0i + COS_5_1 * s14i + COS_5_2 * s23i;
  const u1r = -(SIN_5_1 * d14i + SIN_5_2 * d23i);
  const u1i = SIN_5_1 * d14r + SIN_5_2 * d23r;

  outRe[outOffset + outStride] = t1r + u1r;
  outIm[outOffset + outStride] = t1i + u1i;
  outRe[outOffset + 4 * outStride] = t1r - u1r;
  outIm[outOffset + 4 * outStride] = t1i - u1i;

  const t2r = x0r + COS_5_2 * s14r + COS_5_1 * s23r;
  const t2i = x0i + COS_5_2 * s14i + COS_5_1 * s23i;
  const u2r = -(SIN_5_2 * d14i - SIN_5_1 * d23i);
  const u2i = SIN_5_2 * d14r - SIN_5_1 * d23r;

  outRe[outOffset + 2 * outStride] = t2r + u2r;
  outIm[outOffset + 2 * outStride] = t2i + u2i;
  outRe[outOffset + 3 * outStride] = t2r - u2r;
  outIm[outOffset + 3 * outStride] = t2i - u2i;
}

/**
 * Exact 400-point complex FFT via mixed-radix Cooley-Tukey (400 = 16 * 25, 25 = 5 * 5).
 * Input is a 400-sample real array; outputs length-400 real/imag arrays.
 */
export function fft400Real(input: Float64Array, outRe: Float64Array, outIm: Float64Array): void {
  ensureFftTables();
  const tw400Re = cachedTwiddle400Re!;
  const tw400Im = cachedTwiddle400Im!;
  const tw5Re = cachedTwiddle5Re!;
  const tw5Im = cachedTwiddle5Im!;
  const tw16Re = cachedTwiddle16Re!;
  const tw16Im = cachedTwiddle16Im!;

  // Scratch buffers
  const tRe = new Float64Array(400);
  const tIm = new Float64Array(400);
  const sRe = new Float64Array(25);
  const sIm = new Float64Array(25);
  const zRe = new Float64Array(25);
  const zIm = new Float64Array(25);
  const rowRe = new Float64Array(25);
  const rowIm = new Float64Array(25);
  const colRe = new Float64Array(16);
  const colIm = new Float64Array(16);

  // Step 1: 16 independent 25-point DFTs (for each n1 = 0..15, stride 16)
  for (let n1 = 0; n1 < 16; n1++) {
    for (let n2 = 0; n2 < 25; n2++) {
      rowRe[n2] = input[n1 + 16 * n2]!;
      rowIm[n2] = 0;
    }
    // 25 = 5 * 5: first 5 DFTs of size 5 over stride 5 -> s[a * 5 + b]
    for (let a = 0; a < 5; a++) {
      dft5Complex(rowRe, rowIm, 5, a, sRe, sIm, 1, a * 5);
    }
    // Twiddle W_25^(a * b)
    for (let a = 0; a < 5; a++) {
      for (let b = 0; b < 5; b++) {
        const idx = a * 5 + b;
        const vr = sRe[idx]!;
        const vi = sIm[idx]!;
        const wr = tw5Re[idx]!;
        const wi = tw5Im[idx]!;
        zRe[idx] = vr * wr - vi * wi;
        zIm[idx] = vr * wi + vi * wr;
      }
    }
    // Second 5 DFTs of size 5 across b -> k2 = b + 5 * c
    for (let b = 0; b < 5; b++) {
      dft5Complex(zRe, zIm, 5, b, tRe, tIm, 5, n1 * 25 + b);
    }
    // Multiply by W_400^(n1 * k2)
    const rowOff = n1 * 25;
    for (let k2 = 0; k2 < 25; k2++) {
      const idx = rowOff + k2;
      const vr = tRe[idx]!;
      const vi = tIm[idx]!;
      const wr = tw400Re[idx]!;
      const wi = tw400Im[idx]!;
      tRe[idx] = vr * wr - vi * wi;
      tIm[idx] = vr * wi + vi * wr;
    }
  }

  // Step 2: 25 independent 16-point radix-2 FFTs (for each k2 = 0..24)
  for (let k2 = 0; k2 < 25; k2++) {
    for (let i = 0; i < 16; i++) {
      const src = BITREV_16[i]! * 25 + k2;
      colRe[i] = tRe[src]!;
      colIm[i] = tIm[src]!;
    }
    for (let size = 2; size <= 16; size <<= 1) {
      const half = size >> 1;
      const step = 16 / size;
      for (let start = 0; start < 16; start += size) {
        for (let j = 0; j < half; j++) {
          const wr = tw16Re[j * step]!;
          const wi = tw16Im[j * step]!;
          const i0 = start + j;
          const i1 = i0 + half;
          const vr = colRe[i1]! * wr - colIm[i1]! * wi;
          const vi = colRe[i1]! * wi + colIm[i1]! * wr;
          colRe[i1] = colRe[i0]! - vr;
          colIm[i1] = colIm[i0]! - vi;
          colRe[i0] = colRe[i0]! + vr;
          colIm[i0] = colIm[i0]! + vi;
        }
      }
    }
    for (let k1 = 0; k1 < 16; k1++) {
      const outIdx = k2 + 25 * k1;
      outRe[outIdx] = colRe[k1]!;
      outIm[outIdx] = colIm[k1]!;
    }
  }
}

export function truncateOrLeftPadTo8s(samples16k: Float32Array): Float32Array {
  if (samples16k.length >= SMART_TURN_SAMPLES) {
    return samples16k.subarray(samples16k.length - SMART_TURN_SAMPLES);
  }
  const padded = new Float32Array(SMART_TURN_SAMPLES);
  padded.set(samples16k, SMART_TURN_SAMPLES - samples16k.length);
  return padded;
}

/**
 * Extracts normalized 80-bin Whisper log-mel spectrogram shaped [1, 80, 800].
 */
export function extractWhisperLogMel80(samples16k: Float32Array): Float32Array {
  const signal = truncateOrLeftPadTo8s(samples16k);
  const win = getPeriodicHannWindow();
  const melBank = getSlaneyMelFilterbank();
  const out = new Float32Array(N_MELS * N_FRAMES);

  const frame = new Float64Array(N_FFT);
  const fftRe = new Float64Array(N_FFT);
  const fftIm = new Float64Array(N_FFT);
  const power = new Float64Array(N_FREQ_BINS);

  const sigLen = signal.length; // 128000
  let globalMax = Number.NEGATIVE_INFINITY;

  for (let f = 0; f < N_FRAMES; f++) {
    const start = f * HOP_LENGTH - PAD_HALF;
    for (let n = 0; n < N_FFT; n++) {
      let idx = start + n;
      if (idx < 0) idx = -idx;
      else if (idx >= sigLen) idx = 2 * sigLen - 2 - idx;
      frame[n] = signal[idx]! * win[n]!;
    }
    fft400Real(frame, fftRe, fftIm);
    for (let k = 0; k < N_FREQ_BINS; k++) {
      const re = fftRe[k]!;
      const im = fftIm[k]!;
      power[k] = re * re + im * im;
    }
    for (let m = 0; m < N_MELS; m++) {
      const rowOff = m * N_FREQ_BINS;
      let energy = 0;
      for (let k = 0; k < N_FREQ_BINS; k++) {
        energy += melBank[rowOff + k]! * power[k]!;
      }
      const logVal = Math.log10(energy > 1e-10 ? energy : 1e-10);
      if (logVal > globalMax) globalMax = logVal;
      out[m * N_FRAMES + f] = logVal;
    }
  }

  const floorVal = globalMax - 8.0;
  for (let i = 0; i < out.length; i++) {
    const clamped = out[i]! < floorVal ? floorVal : out[i]!;
    out[i] = (clamped + 4.0) / 4.0;
  }
  return out;
}
