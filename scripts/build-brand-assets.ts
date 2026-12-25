#!/usr/bin/env bun
/**
 * Reproducible brand asset pipeline for Keel.
 *
 * Rasterizes the master SVGs in `assets/brand/` into multi-size PNGs,
 * a multi-frame `favicon.ico` (16/32/48), the GitHub social preview PNG,
 * and Android legacy mipmap fallbacks (`ic_launcher.png` + `ic_launcher_round.png`).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface SharpInstance {
  resize(
    width: number,
    height: number,
    options?: { fit?: "contain" | "cover" | "fill"; kernel?: "lanczos3" },
  ): SharpInstance;
  composite(
    overlays: Array<{
      input: Buffer;
      blend?: "dest-in" | "over";
    }>,
  ): SharpInstance;
  png(options?: { compressionLevel?: number; palette?: boolean }): SharpInstance;
  toBuffer(): Promise<Buffer>;
  toFile(path: string): Promise<unknown>;
}

type SharpFactory = (input: Buffer | string, options?: { density?: number }) => SharpInstance;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BRAND_DIR = join(ROOT, "assets", "brand");
const EXPORT_DIR = join(BRAND_DIR, "exports");
const ANDROID_RES_DIR = join(ROOT, "apps", "android", "app", "src", "main", "res");

function loadSharp(): SharpFactory {
  const candidates = [
    import.meta.url,
    join(ROOT, "node_modules", ".bun", "node_modules", "package.json"),
    join(ROOT, "packages", "voice-sidecar", "package.json"),
  ];
  for (const base of candidates) {
    try {
      const req = createRequire(base);
      const mod = req("sharp") as SharpFactory & { default?: SharpFactory };
      return mod.default ?? mod;
    } catch {
      // try next resolution root
    }
  }
  throw new Error(
    "Unable to load `sharp`. Run `bun install --frozen-lockfile` from the repo root first.",
  );
}

/**
 * Pure TypeScript PNG-in-ICO encoder (Vista+ / modern browsers & OSes).
 * Writes an ICONDIR header, ICONDIRENTRY table, and concatenated PNG payloads.
 */
function encodePngIco(frames: Array<{ size: number; png: Buffer }>): Buffer {
  const headerSize = 6;
  const entrySize = 16;
  const tableSize = headerSize + entrySize * frames.length;
  const totalBytes = tableSize + frames.reduce((sum, f) => sum + f.png.length, 0);
  const out = Buffer.alloc(totalBytes);

  // ICONDIR
  out.writeUInt16LE(0, 0); // reserved
  out.writeUInt16LE(1, 2); // type = 1 (icon)
  out.writeUInt16LE(frames.length, 4);

  let offset = tableSize;
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]!;
    const entryOffset = headerSize + i * entrySize;
    const dim = frame.size >= 256 ? 0 : frame.size;
    out.writeUInt8(dim, entryOffset); // width
    out.writeUInt8(dim, entryOffset + 1); // height
    out.writeUInt8(0, entryOffset + 2); // color palette count
    out.writeUInt8(0, entryOffset + 3); // reserved
    out.writeUInt16LE(1, entryOffset + 4); // color planes
    out.writeUInt16LE(32, entryOffset + 6); // bits per pixel
    out.writeUInt32LE(frame.png.length, entryOffset + 8); // image payload bytes
    out.writeUInt32LE(offset, entryOffset + 12); // payload offset

    frame.png.copy(out, offset);
    offset += frame.png.length;
  }

  return out;
}

/**
 * Builds a circular launcher SVG derived from `keel-icon.svg` so the subtle rim
 * follows the circular silhouette cleanly with zero clipped square edges.
 */
function buildRoundLauncherSvg(darkMasterSvg: string): Buffer {
  const withoutSquareRim = darkMasterSvg
    .replace(/rx="224" ry="224"/g, 'rx="512" ry="512"')
    .replace(
      /<rect x="3" y="3" width="1018" height="1018" rx="221" ry="221" stroke="url\(#tile-rim\)" stroke-width="6" \/>/,
      '<circle cx="512" cy="512" r="507" stroke="url(#tile-rim)" stroke-width="10" />',
    );
  return Buffer.from(withoutSquareRim, "utf8");
}

function circleMaskSvg(size: number): Buffer {
  const half = size / 2;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${half}" cy="${half}" r="${half}" fill="#FFFFFF"/></svg>`,
    "utf8",
  );
}

async function main(): Promise<void> {
  const sharp = loadSharp();
  mkdirSync(EXPORT_DIR, { recursive: true });

  const darkSvgPath = join(BRAND_DIR, "keel-icon.svg");
  const lightSvgPath = join(BRAND_DIR, "keel-icon-light.svg");
  const socialSvgPath = join(BRAND_DIR, "keel-social-preview.svg");

  for (const p of [darkSvgPath, lightSvgPath, socialSvgPath]) {
    if (!existsSync(p)) {
      throw new Error(`Missing master SVG: ${p}`);
    }
  }

  const darkSvgText = readFileSync(darkSvgPath, "utf8");
  const darkSvg = Buffer.from(darkSvgText, "utf8");
  const lightSvg = readFileSync(lightSvgPath);
  const socialSvg = readFileSync(socialSvgPath);
  const roundSvg = buildRoundLauncherSvg(darkSvgText);

  const exported: string[] = [];

  // 1. Multi-size dark PNG icons
  const iconSizes = [16, 32, 64, 128, 256, 512, 1024] as const;
  const pngBySize = new Map<number, Buffer>();
  for (const size of iconSizes) {
    const density = size <= 64 ? 144 : 72;
    const buf = await sharp(darkSvg, { density })
      .resize(size, size, { fit: "contain", kernel: "lanczos3" })
      .png({ compressionLevel: 9 })
      .toBuffer();
    pngBySize.set(size, buf);
    const outPath = join(EXPORT_DIR, `keel-icon-${size}.png`);
    writeFileSync(outPath, buf);
    exported.push(outPath);
  }

  // 2. Porcelain Light 512px PNG
  const lightOut = join(EXPORT_DIR, "keel-icon-light-512.png");
  await sharp(lightSvg, { density: 72 })
    .resize(512, 512, { fit: "contain", kernel: "lanczos3" })
    .png({ compressionLevel: 9 })
    .toFile(lightOut);
  exported.push(lightOut);

  // 3. Multi-frame favicon.ico (16, 32, 48)
  const png48 = await sharp(darkSvg, { density: 144 })
    .resize(48, 48, { fit: "contain", kernel: "lanczos3" })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const icoBuf = encodePngIco([
    { size: 16, png: pngBySize.get(16)! },
    { size: 32, png: pngBySize.get(32)! },
    { size: 48, png: png48 },
  ]);
  const icoOut = join(EXPORT_DIR, "favicon.ico");
  writeFileSync(icoOut, icoBuf);
  exported.push(icoOut);

  // 4. GitHub social preview (1280x640, supersampled at 2x density)
  const socialOut = join(EXPORT_DIR, "github-social-preview.png");
  await sharp(socialSvg, { density: 144 })
    .resize(1280, 640, { fit: "fill", kernel: "lanczos3" })
    .png({ compressionLevel: 9 })
    .toFile(socialOut);
  exported.push(socialOut);

  // 5. Android legacy raster mipmap fallbacks
  const androidDensities: Array<{ dir: string; size: number }> = [
    { dir: "mipmap-mdpi", size: 48 },
    { dir: "mipmap-hdpi", size: 72 },
    { dir: "mipmap-xhdpi", size: 96 },
    { dir: "mipmap-xxhdpi", size: 144 },
    { dir: "mipmap-xxxhdpi", size: 192 },
  ];

  for (const { dir, size } of androidDensities) {
    const outDir = join(ANDROID_RES_DIR, dir);
    mkdirSync(outDir, { recursive: true });

    const squareOut = join(outDir, "ic_launcher.png");
    await sharp(darkSvg, { density: 144 })
      .resize(size, size, { fit: "contain", kernel: "lanczos3" })
      .png({ compressionLevel: 9 })
      .toFile(squareOut);
    exported.push(squareOut);

    const roundOut = join(outDir, "ic_launcher_round.png");
    await sharp(roundSvg, { density: 144 })
      .resize(size, size, { fit: "contain", kernel: "lanczos3" })
      .composite([{ input: circleMaskSvg(size), blend: "dest-in" }])
      .png({ compressionLevel: 9 })
      .toFile(roundOut);
    exported.push(roundOut);
  }

  console.log(`Generated ${exported.length} brand assets:`);
  for (const file of exported) {
    console.log(`  - ${file.slice(ROOT.length + 1)}`);
  }
}

await main();
