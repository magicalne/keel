#!/usr/bin/env bun
/**
 * Builds the cross-platform @magicalne/keel npm/bun package tarball (`dist/keel.tgz`).
 *
 * Workspace `@keel/*` packages are bundled inline into three ESM `.mjs` files while
 * third-party runtime deps and native voice optionalDeps stay external so they live
 * on real disk inside `node_modules/` after `bun add -g` or `npm install -g`.
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(root, "dist", "pkg");
const pkgBinDir = join(pkgDir, "bin");
const pkgDistDir = join(pkgDir, "dist");
const pkgAssetsDir = join(pkgDir, "assets");
const tarballPath = join(root, "dist", "keel.tgz");

interface PackageJson {
  version: string;
  description?: string;
  license?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function readJson(relPath: string): PackageJson {
  return JSON.parse(readFileSync(join(root, relPath), "utf8")) as PackageJson;
}

function requireDep(pkg: PackageJson, name: string, source: string, optional = false): string {
  const table = optional ? pkg.optionalDependencies : pkg.dependencies;
  const ver = table?.[name];
  if (!ver) {
    throw new Error(
      `Missing ${optional ? "optionalDependency" : "dependency"} '${name}' in ${source}`,
    );
  }
  return ver;
}

function runBun(args: string[], cwd: string): void {
  const res = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`bun ${args.join(" ")} exited with status ${res.status}`);
  }
}

const rootPkg = readJson("package.json");
const cliPkg = readJson("apps/cli/package.json");
const daemonPkg = readJson("packages/daemon/package.json");
const runtimePkg = readJson("packages/runtime-pi-durable/package.json");
const voicePkg = readJson("packages/voice-sidecar/package.json");

const dependencies: Record<string, string> = {
  "@earendil-works/chord": requireDep(
    runtimePkg,
    "@earendil-works/chord",
    "packages/runtime-pi-durable/package.json",
  ),
  "@earendil-works/pi-ai": requireDep(
    daemonPkg,
    "@earendil-works/pi-ai",
    "packages/daemon/package.json",
  ),
  "@earendil-works/pi-coding-agent": requireDep(
    runtimePkg,
    "@earendil-works/pi-coding-agent",
    "packages/runtime-pi-durable/package.json",
  ),
  "@earendil-works/pi-durable": requireDep(
    runtimePkg,
    "@earendil-works/pi-durable",
    "packages/runtime-pi-durable/package.json",
  ),
  "@earendil-works/pi-schema": requireDep(
    runtimePkg,
    "@earendil-works/pi-schema",
    "packages/runtime-pi-durable/package.json",
  ),
  "@earendil-works/pi-tui": requireDep(cliPkg, "@earendil-works/pi-tui", "apps/cli/package.json"),
  qrcode: requireDep(cliPkg, "qrcode", "apps/cli/package.json"),
  ws: requireDep(cliPkg, "ws", "apps/cli/package.json"),
};

const optionalDependencies: Record<string, string> = {
  "kokoro-js": requireDep(voicePkg, "kokoro-js", "packages/voice-sidecar/package.json", true),
  "onnxruntime-node": requireDep(
    voicePkg,
    "onnxruntime-node",
    "packages/voice-sidecar/package.json",
    true,
  ),
  "sherpa-onnx-node": requireDep(
    voicePkg,
    "sherpa-onnx-node",
    "packages/voice-sidecar/package.json",
    true,
  ),
  "transcribe-cpp": requireDep(
    voicePkg,
    "transcribe-cpp",
    "packages/voice-sidecar/package.json",
    true,
  ),
};

rmSync(pkgDir, { recursive: true, force: true });
rmSync(tarballPath, { force: true });
mkdirSync(pkgBinDir, { recursive: true });
mkdirSync(pkgDistDir, { recursive: true });
mkdirSync(pkgAssetsDir, { recursive: true });

const bundles: Array<{ entry: string; out: string; externals: string[] }> = [
  {
    entry: "apps/cli/src/bin.ts",
    out: "dist/pkg/dist/keel.mjs",
    externals: [
      "@earendil-works/chord",
      "@earendil-works/chord/*",
      "@earendil-works/pi-ai",
      "@earendil-works/pi-ai/*",
      "@earendil-works/pi-coding-agent",
      "@earendil-works/pi-coding-agent/*",
      "@earendil-works/pi-durable",
      "@earendil-works/pi-durable/*",
      "@earendil-works/pi-schema",
      "@earendil-works/pi-schema/*",
      "@earendil-works/pi-tui",
      "@earendil-works/pi-tui/*",
      "qrcode",
      "ws",
    ],
  },
  {
    entry: "packages/voice-sidecar/src/server-cli.ts",
    out: "dist/pkg/dist/voice-sidecar.mjs",
    externals: ["ws", "transcribe-cpp", "sherpa-onnx-node", "onnxruntime-node", "kokoro-js"],
  },
  {
    entry: "packages/voice-sidecar/src/vadProcess.ts",
    out: "dist/pkg/dist/vad-worker.mjs",
    externals: ["onnxruntime-node"],
  },
];

for (const bundle of bundles) {
  const args = [
    "build",
    bundle.entry,
    "--target=node",
    "--format=esm",
    `--outfile=${bundle.out}`,
    ...bundle.externals.flatMap((ext) => ["--external", ext]),
  ];
  runBun(args, root);
}

for (const bundle of bundles) {
  const outPath = join(root, bundle.out);
  const content = readFileSync(outPath, "utf8");
  if (content.includes('"@keel/') || content.includes("'@keel/")) {
    throw new Error(`Bundled output ${bundle.out} still contains a private @keel/ import`);
  }
}

copyFileSync(
  join(root, "packages", "voice-sidecar", "assets", "silero_vad.onnx"),
  join(pkgAssetsDir, "silero_vad.onnx"),
);
copyFileSync(join(root, "README.md"), join(pkgDir, "README.md"));
copyFileSync(join(root, "LICENSE"), join(pkgDir, "LICENSE"));

const launcher = `#!/usr/bin/env sh
set -eu

SOURCE="$0"
while [ -L "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
  TARGET="$(readlink "$SOURCE")"
  case "$TARGET" in
    /*) SOURCE="$TARGET" ;;
    *) SOURCE="$DIR/$TARGET" ;;
  esac
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
ENTRY="$SCRIPT_DIR/../dist/keel.mjs"

case "\${KEEL_RUNTIME:-auto}" in
  bun)
    exec bun "$ENTRY" "$@"
    ;;
  node)
    exec node --no-warnings=ExperimentalWarning "$ENTRY" "$@"
    ;;
  auto)
    if command -v bun >/dev/null 2>&1; then
      exec bun "$ENTRY" "$@"
    fi
    if command -v node >/dev/null 2>&1; then
      exec node --no-warnings=ExperimentalWarning "$ENTRY" "$@"
    fi
    echo "keel requires Bun >= 1.4.0 or Node.js >= 22.13.0 on PATH." >&2
    exit 1
    ;;
  *)
    echo "Invalid KEEL_RUNTIME=\${KEEL_RUNTIME}. Expected auto, bun, or node." >&2
    exit 1
    ;;
esac
`;

const binPath = join(pkgBinDir, "keel");
writeFileSync(binPath, launcher, "utf8");
chmodSync(binPath, 0o755);

const outPkg = {
  name: "@magicalne/keel",
  version: rootPkg.version,
  description: rootPkg.description ?? "Event-driven, durable multi-agent control-plane framework.",
  license: rootPkg.license ?? "MIT",
  type: "module",
  repository: {
    type: "git",
    url: "git+https://github.com/magicalne/keel.git",
  },
  homepage: "https://github.com/magicalne/keel#readme",
  publishConfig: {
    access: "public",
  },
  bin: {
    keel: "./bin/keel",
  },
  files: ["bin", "dist", "assets", "README.md", "LICENSE"],
  engines: {
    node: ">=22.13.0",
    bun: ">=1.4.0",
  },
  dependencies,
  optionalDependencies,
};

writeFileSync(join(pkgDir, "package.json"), `${JSON.stringify(outPkg, null, 2)}\n`, "utf8");

runBun(["pm", "pack", "--filename", tarballPath], pkgDir);

if (!existsSync(tarballPath)) {
  throw new Error(`Expected packed tarball at ${tarballPath}`);
}
console.log(`Built ${tarballPath} (@magicalne/keel@${rootPkg.version})`);
