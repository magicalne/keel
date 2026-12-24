# Keel

Event-driven, durable multi-agent control-plane framework with a tonal PC CLI and a native Android **Material 3 Expressive** companion app.

Keel separates **durable orchestration** (`@keel/core` + `@keel/runtime-pi-durable`), **pluggable agent runtimes** (`agy` and `pi`), **isolated workspaces** (`git worktree`), and **local voice I/O** (`@keel/voice-sidecar`) behind a single LAN-only daemon and versioned wire protocol (`@keel/protocol`).

## Highlights

- **Pure Kernel (`@keel/core`)**: SQLite WAL event log, HMAC-verified webhooks, 3-tier routing, synthetic probes, approval governance, Task Tree + Collaboration Board + `@mention` waking. Zero UI, voice, git, or runtime imports.
- **Durable Execution (`@keel/runtime-pi-durable`)**: Survives mid-turn restarts and suspends tool approvals durably on signals.
- **Multi-Agent Adapters**: `@keel/adapter-agy` (Gemini Helium via `agy` CLI) and `@keel/adapter-pi` (`pi --mode rpc`, strict LF-only JSONL framing), plus isolated `@keel/workspace-worktree`.
- **PC CLI (`apps/cli`)**: 5-tier true-color tonal TUI (**Obsidian Dark** & **Porcelain Light**), wide 2-column split (`Talk | Board | Feed | Inspect` + live `Now Deck`) and compact tabbed layout, live braille spinner, and edge-to-edge syntax-colored unified diff.
- **Android App (`apps/android`)**: Native Jetpack Compose built on **Material 3 Expressive** (`Now` / `Talk` / `Feed`, `HorizontalFloatingToolbar` + Voice FAB, connected `ButtonGroup` segments/actions, morphing Voice Stage orb, Obsidian / Porcelain / Dynamic Color with fixed semantic colors).
- **Local PC Voice Sidecar (`@keel/voice-sidecar`)**: Runs Silero VAD and local STT (`transcribe-cpp` `.gguf` models from `$KEEL_MODELS_DIR` or `~/.keel/models/stt`) on your PC; TTS is pluggable (currently uses a deterministic stub synthesizer when no external TTS backend is supplied).

## Documentation

- [Architecture](docs/architecture.md)
- [Wire Protocol](docs/protocol.md)
- [UI Design System](docs/ui-design.md)

## Quickstart (Linux x64 & macOS Apple Silicon)

Requires **Bun >= 1.4.0** (pinned to `1.4.2` in CI) and **JDK 21 + Android SDK 35** for Android builds.

```bash
bun install --frozen-lockfile

# Start the local control-plane daemon (loopback by default; pass --host 0.0.0.0 for LAN)
bun run serve -- --repo /path/to/repo

# In another terminal: attach the tonal PC CLI
bun run cli

# Print LAN pairing QR code for the Android app
bun run cli -- pair

# Build a standalone native CLI binary (Linux x64 or macOS arm64)
bun run build:cli
./dist/keel --help
```

When running the standalone compiled binary with `keel serve --voice`, set `KEEL_VOICE_SIDECAR_CMD` (and optionally `KEEL_VAD_MODEL` / `KEEL_VAD_WORKER_CMD`) or run from the repository checkout with `bun`.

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
