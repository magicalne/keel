<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/exports/keel-icon-512.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/exports/keel-icon-light-512.png" />
    <img src="assets/brand/exports/keel-icon-512.png" alt="Keel" width="88" height="88" />
  </picture>
</p>

# Keel

Event-driven, durable multi-agent control-plane framework with a tonal PC CLI and a native Android **Material 3 Expressive** companion app.

Keel separates **durable orchestration** (`@keel/core` + `@keel/runtime-pi-durable`), **pluggable agent runtimes** (`agy` and `pi`), **isolated workspaces** (`git worktree`), and **local voice I/O** (`@keel/voice-sidecar`) behind a single LAN-only daemon and versioned wire protocol (`@keel/protocol`).

## Highlights

- **Pure Kernel (`@keel/core`)**: SQLite WAL event log, HMAC-verified webhooks, 3-tier routing, synthetic probes, approval governance, Task Tree + Collaboration Board + `@mention` waking. Zero UI, voice, git, or runtime imports.
- **Durable Execution (`@keel/runtime-pi-durable`)**: Survives mid-turn restarts and suspends tool approvals durably on signals.
- **Multi-Agent Adapters**: `@keel/adapter-pi` (`pi --mode rpc`, strict LF-only JSONL framing) and `@keel/adapter-agy` (Gemini/Claude via `agy` CLI) as heterogeneous worker runtimes, plus isolated `@keel/workspace-worktree`. The Meta Coordinator runs in-process on `@earendil-works/pi-durable` backed by `@earendil-works/pi-coding-agent`'s embedded `ModelRuntime` (reusing `~/.pi/agent` auth, `models.json`, `settings.json` `defaultProvider`/`defaultModel`/`enabledModels`, and API key env vars).
- **PC CLI (`apps/cli`)**: Uniform **`pi`-style inline scrollback ADE** built on `@earendil-works/pi-tui` — normal terminal scrollback, rich streaming Markdown, multi-line `Editor` with live `/` command, repo path, and `@` Repo Bot + file autocomplete (`@repo <msg>` direct routing, `@meta <msg>` coordinator routing, mid-sentence/multi-repo pre-resolution), scannable `/pair` QR overlay (`Ctrl+Q`), fuzzy pickers for `/switch` (`Ctrl+K`), `/model` (`Ctrl+P`), `/agent`, `/repo` (`Ctrl+R`, live path autocomplete + `/repo alias`), `/review`, `/ship`, `/voice` (`Ctrl+T`, `/voice target`), and `/approvals` (`Ctrl+Y`/`Ctrl+N`). One chat UI reloads seamlessly across Meta, persistent repo bots, repo-bound `agy`/`pi` sessions, and isolated git worktrees.
- **Android App (`apps/android`)**: Native Jetpack Compose built on **Material 3 Expressive** (`Now` / `Talk` / `Feed`, `HorizontalFloatingToolbar` + Voice FAB, 1-tap horizontal `@repo` composer chips, connected `ButtonGroup` segments/actions, 1-tap **Workspace & Sessions** and **Model & Agent Controls** sheets, file-by-file diff review with feedback + Commit/Push/PR/Archive, Hands-Free VAD / Push-to-Talk Voice Stage with sticky numbered target pills (`Meta`, `1 <repo>`, ...), mute toggle, screen-off foreground microphone service (`KeelVoiceService` with WakeLock/WifiLock, auto-reconnect, and battery exemption helper in Settings), and local approval notifications).
- **Local PC Voice Sidecar (`@keel/voice-sidecar`)**: Runs Silero VAD, local **Parakeet** STT (`transcribe-cpp` `.gguf`), and local streaming TTS (**Piper** `vits-piper-en_US-amy-medium` via `sherpa-onnx-node` default, **Kokoro-82M** via `kokoro-js`, or OS fallback `say`/`espeak-ng`) on your PC with hardware AEC/`NoiseSuppressor`, non-blocking Android TTS playback queue, and hands-free speech barge-in (multi-window VAD onset with pre-roll preservation).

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
- `/` — live slash command autocomplete (`Tab`/`Enter`), `@` — Repo Bots, worktrees, `@meta`, and workspace file completion
- `@repo <msg>` — route directly to that repo's persistent agent session; mid-sentence or multi-repo `@repo` routes through Meta with pre-resolved target metadata
- `/pair` (`Ctrl+Q`) — scannable QR pairing code overlay for the Android app
- `/switch` (`Ctrl+K`) — reload the uniform chat UI onto Meta, any repo agent (`agy`/`pi`), or worktree session
- `/model` (`Ctrl+P`), `/effort`, `/mode`, `/agent` — live model picker (embedded `pi-durable` `ModelRuntime` models for Meta, `agy models` / `pi` models for workers), reasoning effort, execution mode, and default worker agent
- `/repo` (`Ctrl+R`), `/open <alias-or-path>`, `/import <path> [alias]` — switch or import any git repository with live directory & `[git]` path autocomplete (synced live with Android)
- `/worktree new <name>` / `/review` (`/diff`) / `/ship` — isolated worktrees, file-by-file diff review with inline feedback, and Commit / Push / PR
- `/voice` (`Ctrl+T`), `/new`, `/compact`, `/theme`, `/help` (full keyboard shortcuts + voice mode guide), `/quit` (`Ctrl+Y`/`Ctrl+N` for pending approvals)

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
2. The **Android app** pairs directly to that PC daemon over LAN, streams 16 kHz PCM16 with hardware `AcousticEchoCanceler` and `NoiseSuppressor` enabled (`mode="vad"`), sends finalized transcripts through the voice target router (1-tap numbered sticky target pills, `"Switch to project 2"` / `"Back to Meta"`, closed-set LLM repo resolver + phonetic fallback with confidence-gated clarification), and automatically plays back LOD 0-sanitized spoken replies via a non-blocking TTS queue at the engine's exact sample rate (22.05 kHz for Piper, 24 kHz for Kokoro) with hands-free speech barge-in (multi-window VAD onset with pre-roll preservation).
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
