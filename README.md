# Keel

Event-driven, durable multi-agent control-plane framework with a tonal PC CLI and a native Android **Material 3 Expressive** companion app.

Keel separates **durable orchestration** (`@keel/core` + `@keel/runtime-pi-durable`), **pluggable agent runtimes** (`agy` and `pi`), **isolated workspaces** (`git worktree`), and **local voice I/O** (`@keel/voice-sidecar`) behind a single LAN-only daemon and versioned wire protocol (`@keel/protocol`).

## Highlights

- **Pure Kernel (`@keel/core`)**: SQLite WAL event log, HMAC-verified webhooks, 3-tier routing, synthetic probes, approval governance, Task Tree + Collaboration Board + `@mention` waking. Zero UI, voice, git, or runtime imports.
- **Durable Execution (`@keel/runtime-pi-durable`)**: Survives mid-turn restarts and suspends tool approvals durably on signals.
- **Multi-Agent Adapters**: `@keel/adapter-agy` (Gemini Helium via `agy` CLI) and `@keel/adapter-pi` (`pi --mode rpc`, strict LF-only JSONL framing), plus isolated `@keel/workspace-worktree`.
- **PC CLI (`apps/cli`)**: 5-tier true-color tonal TUI (**Obsidian Dark** & **Porcelain Light**), wide 2-column split (`Talk | Board | Feed | Inspect` + live `Now Deck`) and compact tabbed layout, live braille spinner, and edge-to-edge syntax-colored unified diff.
- **Android App (`apps/android`)**: Native Jetpack Compose built on **Material 3 Expressive** (`Now` / `Talk` / `Feed`, `HorizontalFloatingToolbar` + Voice FAB, connected `ButtonGroup` segments/actions, morphing Voice Stage orb, Obsidian / Porcelain / Dynamic Color with fixed semantic colors).
- **Local PC Voice Sidecar (`@keel/voice-sidecar`)**: Runs Silero VAD, local **Parakeet** STT (`transcribe-cpp` `.gguf`), and local streaming TTS (**Piper** `vits-piper-en_US-amy-medium` via `sherpa-onnx-node` default, **Kokoro-82M** via `kokoro-js`, or OS fallback `say`/`espeak-ng`) on your PC with hardware AEC and instant barge-in on Android.

## Documentation

- [Architecture](docs/architecture.md)
- [Wire Protocol](docs/protocol.md)
- [UI Design System](docs/ui-design.md)

## Quickstart (Linux x64 & macOS Apple Silicon)

Requires **Bun >= 1.4.0** (recommended) or **Node.js >= 22.13.0**. Global installation from the local package keeps native voice addons (`transcribe-cpp`, `sherpa-onnx-node`, `onnxruntime-node`) on real disk so the unified Keel ADE works directly from `PATH`. Prebuilt Android APKs (`keel-android-debug.apk`) are published on [GitHub Releases](https://github.com/magicalne/keel/releases/latest).

```bash
# 1. Build and install the PC CLI globally (shorthand: `bun run install:cli`, or `npm install -g "$PWD/dist/keel.tgz"`)
bun install --frozen-lockfile
bun run build:pkg
bun add -g "$PWD/dist/keel.tgz"

# 2. Download default local voice models (Parakeet STT + Piper TTS; add --tts=kokoro or --all for Kokoro-82M)
keel setup-voice
keel setup-voice --check

# 3. Launch Keel ADE (one terminal: embedded LAN daemon + local voice + tonal TUI)
#    Optionally pass a default workspace folder; otherwise uses the current directory.
keel ~/Workspace
```

Inside the ADE:
- `/open <alias-or-path>` — switch to or import any git repository
- `/import <path> [alias]` — import an external git repo into the persistent registry
- `/repos` (or `/repos remove <id>`) — inspect or manage registered repos (synced live with Android)
- `/pair` — display the LAN pairing URL for the Android app (or run `keel pair` from another shell for a QR code)

### Secondary / Headless Commands

```bash
keel attach   # attach another TUI terminal to an already-running Keel ADE
keel serve --host 0.0.0.0 --workspace ~/Workspace   # headless daemon only (--no-voice to disable voice)
keel pair     # print LAN pairing QR code
keel status   # check daemon health JSON
```

*(Optional)* Set `KEEL_RUNTIME=node` or `KEEL_RUNTIME=bun` to override the launcher's runtime selection (defaults to `bun`, falling back to `node`).

### Developing from Source

Requires **Bun >= 1.4.0** (pinned to `1.4.2` in CI) and **JDK 21 + Android SDK 35** for Android builds.

```bash
bun install --frozen-lockfile
bun run setup:voice -- --check
bun run cli -- ~/Workspace
bun run install:cli   # builds dist/keel.tgz and installs globally
```

### Hands-Free Auto Voice Flow

1. All heavy work (`pi-durable`, `agy`/`pi` workers, git worktrees, Silero VAD, Parakeet STT, Piper/Kokoro TTS) runs on your **PC daemon** (`keel serve --voice`).
2. The **Android app** pairs directly to that PC daemon over LAN, streams 16 kHz PCM16 with hardware `AcousticEchoCanceler` enabled (`mode="vad"`), sends finalized transcripts to the Meta Agent, and automatically plays back LOD 0-sanitized spoken replies at the TTS engine's exact sample rate (22.05 kHz for Piper, 24 kHz for Kokoro) with instant barge-in.
3. Optional overrides: `KEEL_MODELS_DIR`, `KEEL_STT_MODEL`, `KEEL_TTS_PROVIDER=auto|piper|kokoro|macos-say|espeak-ng`, `KEEL_TTS_MODEL`, `KEEL_KOKORO_VOICE`, `KEEL_VOICE_SIDECAR_CMD`, `KEEL_VAD_MODEL`, `KEEL_VAD_WORKER_CMD`.

### Android Build

```bash
cd apps/android
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

*(Optional)* Users behind restricted networks can opt into the Aliyun Maven mirror by exporting `KEEL_MAVEN_MIRROR=aliyun`. Official `google()` and `mavenCentral()` are used by default.

## Verification Scripts

```bash
bun run lint              # Biome lint & format check
bun run typecheck         # TypeScript project check
bun run codegen:protocol  # Regenerate Kotlin DTOs + golden vectors
bun run test              # Core, protocol, runtime, adapters, daemon, enterprise-fde
bun run test:voice        # Voice sidecar unit + Silero VAD (skips STT if no local model)
bun run test:cli          # Automated tmux E2E at 80x24 and 140x40
```

## Security Posture (v1)

- **LAN-only**: The daemon binds `127.0.0.1` by default. Passing `--host 0.0.0.0` exposes it on your local network protected by a constant-time bearer pairing token (`~/.keel/pair.json`). Do not expose the daemon directly to the public internet without a TLS reverse proxy or VPN.
- **Cleartext LAN HTTP**: The Android app enables `usesCleartextTraffic="true"` solely to connect to dynamic RFC1918 LAN daemon addresses in v1; `android:allowBackup="false"` prevents cloud backup of stored pairing tokens.
- **Webhooks**: `POST /hooks/:source` fails closed (`401`) without a configured secret and verifies HMAC-SHA256 signatures with constant-time comparison and timestamp replay protection before returning `200`.

## Third-Party Notices

- `packages/voice-sidecar/assets/silero_vad.onnx` — [Silero VAD](https://github.com/snakers4/silero-vad), licensed under the MIT License.

## License

[MIT](LICENSE)
