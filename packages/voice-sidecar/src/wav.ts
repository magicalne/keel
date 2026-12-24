/**
 * Minimal PCM16 mono 16 kHz WAV encoder/decoder with defensive resampling.
 */

export class WavError extends Error {}

export interface DecodedWav {
  sampleRate: number;
  channels: number;
  samples: Float32Array;
}

export function decodeWav(buf: Buffer): DecodedWav {
  if (
    buf.length < 44 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new WavError("invalid WAV header");
  }
  let offset = 12;
  let sampleRate = 16000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataLen = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (id === "fmt " && size >= 16) {
      channels = buf.readUInt16LE(offset + 2);
      sampleRate = buf.readUInt32LE(offset + 4);
      bitsPerSample = buf.readUInt16LE(offset + 14);
    } else if (id === "data") {
      dataStart = offset;
      dataLen = Math.min(size, buf.length - offset);
      break;
    }
    offset += size + (size % 2);
  }

  if (dataStart < 0 || bitsPerSample !== 16) {
    throw new WavError("unsupported WAV format (expected PCM16)");
  }

  const frames = Math.floor(dataLen / (2 * channels));
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      sum += buf.readInt16LE(dataStart + (i * channels + c) * 2) / 32768;
    }
    mono[i] = sum / channels;
  }
  return { sampleRate, channels, samples: mono };
}

export function toMono16k(wav: DecodedWav): Float32Array {
  if (wav.sampleRate === 16000) return wav.samples;
  const ratio = wav.sampleRate / 16000;
  const outLen = Math.max(1, Math.floor(wav.samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(wav.samples.length - 1, i0 + 1);
    const frac = src - i0;
    out[i] = (wav.samples[i0] ?? 0) * (1 - frac) + (wav.samples[i1] ?? 0) * frac;
  }
  return out;
}

export function pcm16ToFloat32(buf: Buffer): Float32Array {
  const count = Math.floor(buf.length / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = buf.readInt16LE(i * 2) / 32768;
  }
  return out;
}

export function float32ToPcm16(samples: Float32Array): Buffer {
  const out = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    out.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }
  return out;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  return Math.sqrt(sum / samples.length);
}
