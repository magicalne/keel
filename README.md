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
- **PC CLI (`apps/cli`)**: Uniform **`pi`-style inline scrollback ADE** built on `@earendil-works/pi-tui` — normal terminal scrollback, compact 3-line geometric welcome emblem, rich streaming Markdown, multi-line `Editor` with live `/` command, repo path, and `@` Repo Bot + file autocomplete (`@repo <msg>` direct routing, `@meta <msg>` coordinator routing, mid-sentence/multi-repo pre-resolution), tabbed `Ctrl+K` (`/switch`, `/chats`) **`Active` \| `Repos`** switcher (`Tab` switches views, typing fuzzy-searches all catalog repos, `Ctrl+W` new worktree under `~/.keel/worktrees/`, `Ctrl+X` dismiss/archive; `/hide` and `/tidy` keep quiet `#main` chats out of `Active` without losing history), `Ctrl+G` (`/in [target]`) cut-in, `Ctrl+B` (`/back`) back-stack pop with passive return-sync divider, `Alt+↑/↓` (`/prev`, `/next`) tree cycling, scannable `/pair` QR overlay (`Ctrl+Q`), fuzzy pickers for `/model` (`Ctrl+P`), `/agent`, `/repo` (`Ctrl+R`, live path autocomplete + `/repo alias`), `/review`, `/ship`, `/voice` (`Ctrl+T`, `/voice target`), and `/approvals` (`Ctrl+Y`/`Ctrl+N`). One chat UI reloads seamlessly across Meta, persistent repo bots, repo-bound `agy`/`pi` sessions, and isolated git worktrees.
- **Android App (`apps/android`)**: Native Jetpack Compose built on **Material 3 Expressive** with adaptive/Material You brand icons (`KeelMark` synced with the split-keel launcher & status-bar mark). **Chat-First Mobile ADE**: opens directly into your active chat (`◆ Meta Coordinator`, repo `#main`, or `↳ worktree`) with an always-visible composer (`+` quick actions menu, dynamic `@repo` & `/` chips, inline Markdown rendering, live thinking/tool status + `Stop`, inline **Hold-to-Dictate** in every chat composer — hold the inline mic or anywhere on the empty input pill, slide left to cancel, editable transcript lands straight in the input box — and adaptive Meta Live Voice / `↑` Send / `■` Stop button), sticky approval banner and live mission strip across every chat, consistent `☰` Orca-inspired **`Active` \| `Repos`** `ChatTreeDrawer` everywhere (status-first `NEEDS YOU` / `WORKING` / `DONE / READY` with `Tidy quiet (N)` vs compact `☾` dormant repos + collapsible indented `N worktrees ▾` guide rails, bottom thumb-zone `[Filter] [Search] [+]` bar with zero IME hijack), `repo ▾` sibling dropdown, 1-tap `◆ Meta` return with passive return-sync pill, `⋮` actions including standalone `SessionDiffSheet` (`Diff & Ship` with inline post-ship `Archive worktree`) and `Model & Effort` on every chat, `Missions & Activity` hub in the drawer, simplified **Meta-Only Live Voice** stage (`VoiceStageOverlay` dedicated to the fast Meta coordinator — `LISTENING` / `CAPTURING…` / `WAITING FOR MORE · TAP SEND`, contextual `Send now` / `Stop speaking`, no mode toggles or repo target pills), screen-off `KeelVoiceService`, global `SnackbarHost` error/notice feedback, and local approval notifications.
- **Local PC Voice Sidecar (`@keel/voice-sidecar`)**: Runs Silero VAD v5 + Pipecat **Smart Turn v3.2** prosodic turn detection, adaptive ambient noise floor & primary-speaker energy gating, multi-pause message compaction, local **Parakeet** STT (`transcribe-cpp` `.gguf`), and local streaming TTS (**Piper** `vits-piper-en_US-amy-medium` via `sherpa-onnx-node` default, **Kokoro-82M** via `kokoro-js`, or OS fallback `say`/`espeak-ng`) on your PC with hardware AEC (`MODE_IN_COMMUNICATION` + `USAGE_VOICE_COMMUNICATION`)/`NoiseSuppressor`, pause-aware non-blocking Android TTS playback queue, LiveKit-style `tts_pause`/`tts_resume` backchannel recovery, and context-aware hands-free barge-in (multi-window VAD onset with pre-roll preservation).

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

# 2. Download default local voice models (Parakeet STT + Piper TTS + Smart Turn v3.2; add --tts=kokoro, --all, or --no-turn)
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
- `/switch` / `/chats` (`Ctrl+K`) — open the tabbed **`Active` \| `Repos`** switcher (`Tab` switches tabs, typing searches all catalog repos, `Ctrl+W` new worktree, `Ctrl+X` dismiss/archive); `/hide` & `/tidy` dismiss quiet idle `#main` chats without deleting history
- `/in [target]` (`Ctrl+G`) / `/back` (`Ctrl+B`) / `Alt+↑/↓` (`/prev`, `/next`) — cut into a repo or worktree chat, pop back to the previous chat or Meta with a passive return-sync divider, and cycle sessions in tree order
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

1. All heavy work (`pi-durable`, `agy`/`pi` workers, git worktrees, Silero VAD, Parakeet STT, Piper/Kokoro TTS) runs on your **PC daemon** (`keel` enables voice by default; headless `keel serve --host 0.0.0.0` also enables voice unless `--no-voice` is passed).
2. The **Android app** pairs directly to that PC daemon over LAN. In Meta chat, **Meta-Only Live Voice** streams 16 kHz PCM16 with hardware `AcousticEchoCanceler` (`MODE_IN_COMMUNICATION` + `USAGE_VOICE_COMMUNICATION`) and `NoiseSuppressor` (`mode="vad"`), routes straight to Meta with 0 ms classifier hop (injecting `[Voice Barge-In Context]` on interruptions while keeping running tools alive), uses Smart Turn v3.2 + linguistics + adaptive noise gating for multi-pause message compaction, handles `tts_pause`/`tts_resume` backchannel recovery, and plays back LOD 0-sanitized spoken replies via a pause-aware non-blocking TTS queue at the engine's exact sample rate (22.05 kHz for Piper, 24 kHz for Kokoro). On any chat, inline **Hold-to-Dictate** records locally and posts to `POST /api/voice` so the editable transcript lands straight in the composer input box.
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
bun run test:cli                           # Automated tmux E2E at 80x24, 140x40 & unified ADE
bun run test:android                       # Headless KVM emulator E2E + 18 screenshots + reconnect/logcat checks
bun run scripts/build-brand-assets.ts      # Regenerate multi-format brand icons from assets/brand/*.svg
```

## Security Posture (v1)

- **LAN-only**: Unified `keel [workspace]` binds `0.0.0.0` by default for immediate LAN Android pairing (`--host 127.0.0.1` restricts to loopback). Headless `keel serve` binds `127.0.0.1` by default (`--host 0.0.0.0` exposes it on your local network). All non-loopback control/voice connections require a constant-time bearer pairing token (`~/.keel/pair.json`). Do not expose the daemon directly to the public internet without a TLS reverse proxy or VPN.
- **Cleartext LAN HTTP**: The Android app enables `usesCleartextTraffic="true"` solely to connect to dynamic RFC1918 LAN daemon addresses in v1; `android:allowBackup="false"` prevents cloud backup of stored pairing tokens.
- **Webhooks**: `POST /hooks/:source` fails closed (`401`) without a configured secret and verifies HMAC-SHA256 signatures with constant-time comparison and timestamp replay protection before returning `200`.

## Third-Party Notices

- `packages/voice-sidecar/assets/silero_vad.onnx` — [Silero VAD](https://github.com/snakers4/silero-vad), licensed under the MIT License.
- `smart-turn-v3.2-cpu.onnx` (downloaded on demand via `keel setup-voice`) — [Pipecat Smart Turn v3](https://github.com/pipecat-ai/smart-turn), licensed under the BSD-2-Clause License.

## License

[MIT](LICENSE)
