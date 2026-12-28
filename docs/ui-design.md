# Keel UI Design System — "Design A × Material 3 Expressive"

First-principles product design for a **multi-agent control plane and voice-first ADE**. Combines a calm executive triage deck (`Now`) and event pulse (`Feed`) with **Design A (Chat-First + Orca 3-Level Hierarchy)** so switching smoothly between **`◆ Meta`**, **`Repo #main`**, and **`Repo ↳ worktree`** feels like a crisp modern chat app rather than a complex desktop IDE.

## 1. Product Information Architecture

### Android (`apps/android`) — Material 3 Expressive

Built on `MaterialExpressiveTheme` (`MotionScheme.expressive()`, `androidx.compose.material3:material3:1.5.0-alpha12`, `compose-bom:2025.10.00`, `graphics-shapes:1.0.1`, edge-to-edge system bars with nav/IME insets).

| Surface | Role | Design & Interactions |
| :--- | :--- | :--- |
| **Chat Home (`TalkScreen`)** | Default Home & Uniform 3-Level Chat | Opens straight into active chat (no bottom `Now \| Talk \| Feed` bar). **Consistent `☰` + unread badge** on left everywhere (edge-swipe enabled on Home). **In Meta**: `Meta Coordinator ▾` (opens Model controls) + connection pill. **In Repo/Worktree**: `repo ▾` / `↳ worktree` sibling `DropdownMenu` (zero duplicate title/subtitle), amber `◆ Meta` home chip, and `⋮` menu (`Diff & Ship`, `Model & Effort`, `Settings`, `Archive worktree`). Includes sticky pending Approval banner, compact live Mission strip, passive emerald `Synced from ...` pill, inline `KeelMarkdownText`, live thinking/tool status + `Stop`, and Telegram-style `LinkedChatCard`s |
| **`KeelChatComposer`** | Always-Visible Input Bar | Stays open after sending, dynamically prompts `Message Meta… (or hold)` / `Message <repo>… (or hold)` / `Message <branch>… (or hold)`. Left `+` menu (`Model & Effort`, `Diff & Ship`, `Mention @repo`, `Missions & Activity`, `Compact`, `New`), conditional `/` and prioritized `@repo` chips (active/recent first, capped at 12). **Option A inline Hold-to-Dictate** in every chat: press & hold the inline `🎤` (or anywhere on the empty input pill) to record locally in the background with live RMS waveform and slide-left-to-cancel; releasing transcribes via `POST /api/voice` straight into the editable input box (never auto-sends or triggers TTS, never breaks Android selection/paste when editing). Right button shows **`LiveVoice` waveform** (Meta chat only, idle/empty), **`↑` Send** (with draft), or **`■` Stop** (busy) |
| **`ChatTreeDrawer`** | `Active \| Repos` Switcher & Worktree Tree | `ModalNavigationDrawer` that never hijacks keyboard focus on open. Segmented **`Active` \| `Repos`** toggle at top: **`Active`** (default) pins `Meta Coordinator` then groups live chats by **`NEEDS YOU`** → **`WORKING`** → **`DONE / READY`** (with `Tidy quiet (N)` sweep and calm empty state — dormant repos never appear here); **`Repos`** lists all catalog repos collapsed as compact single-line rows with `☾` glyphs, expanding active/worktree repos into indented `# main` + collapsible `N worktrees ▾` vertical guide rails. Bottom thumb-zone bar hosts **`[Filter]`** (`All` / `Unread` / `Has diff`) · **`[Search]`** (unified live search across active chats and all catalog repos) · **`[+]`** (new worktree with repo selector). Footer links to **Missions & Feed** and **Settings** |
| **`SessionDiffSheet`** | Standalone Diff & Ship Sheet | Works on ANY `#main` or worktree chat with 0 multi-worker Missions required: expandable file-by-file syntax-colored unified diff, review feedback bar, single-line `Commit` / `Push` / `PR` (+ `Archive` for worktrees), and an inline **`Archive worktree`** action inside the success banner after `Push` / `PR` |
| **`MissionsHubScreen`** | Missions & Activity Hub | Connected 2-way toggle: **`Missions`** (executive triage cards & completed missions via `NowScreen`) \| **`Activity`** (webhook/collab/approval pulse via `FeedScreen`) |
| **`MissionWorkspaceScreen`** | Deep Drill-Down (`LOD 1 -> 2`) | Connected 3-way segment switcher: **`Workers`** (live `LoadingIndicator`s, `Chat` / `Stop` / `Cancel`), **`Board`** (shape-morphing `@worker-*` quick chips), and **`Changes`** (syntax-colored diff, feedback, single-line ship bar) |
| **`VoiceStageOverlay`** | Meta-Only Live Voice | Single full-duplex hands-free voice experience dedicated exclusively to the fast Meta coordinator (zero mode toggles, zero repo target chips, zero hidden classifier hop). Shows morphing `Cookie9Sided ↔ SoftBurst` orb + `VerySunny` RMS halo, Smart Turn v3.2 state label (`LISTENING` / `CAPTURING…` / `WAITING FOR MORE · TAP SEND`), live captions, quick approval bar, mute pill, contextual **Send now** / **Stop speaking** button, and `Cookie4Sided` End button; backed by screen-off `KeelVoiceService` |
| **`SettingsSheet` & `ModelConfigSheet`** | Config & Pairing | `SettingsSheet` surfaces **Appearance** (`Obsidian` \| `Porcelain` \| `Dynamic`), **Local Voice / Battery**, and **Paired PCs (LAN)** above the fold, with collapsible **Workspace & Repos** + path autocomplete below. `ModelConfigSheet` controls thinking effort, execution mode, default agent, and model filtering from any chat |
| **`PairingScreen`** | First-Run LAN Setup | `Cookie9Sided` mark with synced split-keel `KeelIcons.KeelMark`, QR scanner button, recessed tonal pair-link input, `Connect` |

### PC CLI (`apps/cli`) — Uniform `pi`-Style Inline Scrollback ADE

Built on `@earendil-works/pi-tui` (`TuiMainScreen`) — normal terminal scrollback, zero split-pane TUI chrome. One uniform chat UI reloads seamlessly across `◆ Meta`, persistent `#main` repo bots, and `↳ worktree` agents (`agy` / `pi`):

- **Welcome banner**: compact 3-line geometric Keel emblem (`◢ ◣` / `◀ ◆ ▶` / `◥ ◤`) alongside machine, workspace, active repo/branch, and session metadata — crisp at `80×24` and `140×40`.
- **Live autocomplete**: `/` slash commands & arguments, `@` Repo Bots & worktrees ranked ahead of workspace files (`@meta` included), and live directory + `[git]` path autocomplete for `/import` and `/open`.
- **3-level navigation & dividers**:
  - `Ctrl+K` / `Ctrl+L` (`/switch`, `/chats`): tabbed **`Active` \| `Repos`** switcher (`Tab` switches tabs; typing immediately fuzzy-searches across all catalog repos and chats). `Active` shows `◆ Meta Coordinator` plus urgency-ordered live sessions (`!`, `◐`, `●`, `○`, relative timestamps, diff/unread counts); `Repos` shows all catalog repos with `☾` for dormant `#main` chats and indented `↳ worktrees`. `Ctrl+W` spawns a worktree in the highlighted repo; `Ctrl+X` dismisses an idle `#main` chat back to `Repos` (keeping history) or archives a worktree (worktrees live externally under `~/.keel/worktrees/` so `#main` stays clean).
  - `/hide` (`/dismiss`) & `/tidy`: dismiss the active idle `#main` chat or sweep all quiet idle repo chats back to `Repos` without deleting SQLite history.
  - `Ctrl+G` (`/in [target]`): 1-keystroke cut into the latest running/unread worktree or named repo/branch.
  - `Ctrl+B` (`/back`): deduplicated back-stack pop to the previous chat or Meta, preserving the `─── Cut into ... ───` or `─── Returned to Meta · Synced from ... ───` divider across snapshots.
  - `Alt+↑/↓` (`/prev`, `/next`): cycle chats & worktrees in tree order.
- **Centered modal overlays**: `/pair` QR (`Ctrl+Q`, falling back to inline terminal QR when `rows < 28`), `/model` (`Ctrl+P`), `/agent`, `/repo` (`Ctrl+R`), `/review` file-by-file diff with inline feedback, `/ship`, `/voice` (`Ctrl+T`), `/approvals`, `/import` `PathPromptOverlay`, and scrollable `/help` (shortcuts + voice mode guide).
- **Adaptive single-line footer**: fits strictly within `cols - 2` padding at both `80×24` (compact lineage + unread count + `Ctrl+K tree` / `Ctrl+B back` + host) and `140×40` (full lineage + model/effort/mode + voice state + host, omitting redundant `repo:branch` inside worktree chats).
- **Theme parity**: `/theme obsidian` and `/theme porcelain` switch cleanly between dark and light palettes.

## 2. Color System — Tonal Surface Ladder + Fixed Semantics

Android supports **3 appearance modes**:
- **Obsidian Dark (Default)**: Matte blue-black 5-tier tonal ladder (`surfaceContainerLowest #090C11` → `surfaceContainerHighest #283141`) with luminous cobalt primary (`#90B8FF` / `#193D7A`).
- **Porcelain Light**: Cool crisp paper 5-tier tonal ladder (`#FFFFFF` → `#D8E0EE`) with deep cobalt primary (`#1F5BD6` / `#D8E5FF`).
- **Dynamic Color (Android 12+)**: Pulls Material You wallpaper colors via `dynamicDarkColorScheme` / `dynamicLightColorScheme` while keeping all safety/status semantics fixed.

**Fixed Semantic Tokens (`LocalKeelSemantics`)** — never overridden by Dynamic Color:
- Approval amber (`#F59E0B` dark / `#B45309` light)
- Success/running emerald (`#4ADE80` dark / `#15803D` light)
- Destructive danger (`#F87171` dark / `#B91C1C` light)
- Cyan code/preview accent (`#38BDF8` dark / `#0369A1` light)
- Unified diff add/delete backgrounds and foregrounds

Status-bar and navigation-bar icons automatically match theme polarity (`isAppearanceLightStatusBars` / `isAppearanceLightNavigationBars`).

## 3. Brand Identity & Multi-Format Assets

Master SVGs live in [`assets/brand/`](../assets/brand) and export cleanly via `bun run scripts/build-brand-assets.ts`:
- **Mark**: split-keel wings wrapping a faceted copper control-plane diamond (`keel-icon.svg`, `keel-icon-light.svg`, `keel-mark-mono.svg`, `keel-social-preview.svg`).
- **Exports**: `16`–`1024px` PNGs, light `512px` PNG, multi-res `favicon.ico` (`16/32/48`), and `1280×640` `github-social-preview.png`.
- **Surfaces**: Android adaptive/monochrome launcher drawables, `mdpi`–`xxxhdpi` mipmaps, monochrome status-bar icon (`ic_stat_keel.xml`), synced in-app `KeelIcons.KeelMark`, light/dark `README.md` `<picture>` header, and the compact 3-line CLI emblem.

## 4. Shape, Motion & Typography Discipline

- **Motion**: Global `MotionScheme.expressive()` spring specs for floating dock morphs, tab/route transitions, and connected `ButtonGroup` selection feedback.
- **Shapes**: `KeelShapes` (`8 / 14 / 20 / 26 / 32 dp`) + `MaterialShapes` reserved for focal badges, live voice orb, and event-category icons — zero decorative shapes inside code blocks or diffs.
- **Typography**: 30-style M3 Expressive `Typography` pairing emphasized headings (`headlineMediumEmphasized`, `titleLargeEmphasized`, `titleMediumEmphasized`, `labelLargeEmphasized`) with calm body copy and strict monospace for branch refs, tool invocations, timestamps, and unified diffs.
- **Restraint**: Code diffs, shell approval payloads, and timestamps stay clinical and borderless without bouncy animations.
