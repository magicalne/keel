# Keel UI Design System — "Design A × Material 3 Expressive"

First-principles product design for a **multi-agent control plane and voice-first ADE**. Combines a calm executive triage deck (`Now`) and event pulse (`Feed`) with **Design A (Chat-First + Orca 3-Level Hierarchy)** so switching smoothly between **`◆ Meta`**, **`Repo #main`**, and **`Repo ↳ worktree`** feels like a crisp modern chat app rather than a complex desktop IDE.

## 1. Product Information Architecture

### Android (`apps/android`) — Material 3 Expressive

Built on `MaterialExpressiveTheme` (`MotionScheme.expressive()`, `androidx.compose.material3:material3:1.5.0-alpha12`, `compose-bom:2025.10.00`, `graphics-shapes:1.0.1`, edge-to-edge system bars with nav/IME insets).

| Surface | Role | Design & Interactions |
| :--- | :--- | :--- |
| **`Now`** (Default Home) | Executive Triage Deck | Borderless tonal cards (`surfaceContainer` / `surfaceContainerHigh`), `NEEDS YOUR DECISION` with `Cookie7Sided` amber shield & connected `ButtonGroup` (`Approve` / `Deny` / `Inspect`), grouped `ACTIVE MISSIONS` with live morphing `LoadingIndicator`s on running workers, `Sunny` `All clear` banner, `Cookie9Sided` empty state |
| **`Talk`** (Design A Chat) | Uniform 3-Level Chat | **In Meta**: Chat-App header with `☰` drawer trigger + unread badge, `Meta Coordinator` (repo/wt counts + model), and connection pill. **In Repo/Worktree**: `‹` Back, clickable `repo ▾` sibling `DropdownMenu` (`#main`, sibling worktrees, `+ New worktree`), `Diff`, and amber `◆ Meta` home pill. Passive emerald `Synced from ...` return-sync pill on returning to Meta; Telegram-style `LinkedChatCard`s linking Meta replies directly to live worktree chats |
| **`ChatTreeDrawer`** | Orca 3-Level Tree Drawer | `ModalNavigationDrawer` sheet with live search, pinned `◆ Meta Coordinator`, collapsible repos, `#main` bot rows, indented `↳ worktree` rows with full-height vertical tree connectors, unread pills, `+A -R` diff stats, `+ wt` quick-create dialog, and bottom `"Manage repos & workspaces"` button padded above the system nav bar |
| **`Feed`** | Live Event & Webhook Pulse | Shape-morphing `TonalToggleButton` filters (`All` \| `Webhooks` \| `Collab` \| `Approvals`) and `MaterialShapes` category badges (`SoftBurst` webhooks, `Cookie7Sided` approvals, `Clover4Leaf` collab) |
| **`KeelFloatingDock`** | Always-On Primary Input | `HorizontalFloatingToolbar` holding pill nav items + keyboard toggle, paired with a detached **Voice FAB** (`Tap to speak`); morphs via `AnimatedContent` into a floating pill composer (`Command Keel…`) with quick `/` command chips and horizontal 1-tap `@repo` / `@meta` mention chips |
| **`MissionWorkspaceScreen`** | Deep Drill-Down (`LOD 1 -> 2`) | Connected 3-way segment switcher: **`Workers`** (live `LoadingIndicator`s, `Chat` / `Stop` / `Cancel`), **`Board`** (shape-morphing `@worker-*` quick chips), and **`Changes`** (syntax-colored file-by-file unified diff, review feedback bar, single-line `Commit` / `Push` / `PR` / `Archive` actions) |
| **`VoiceStageOverlay`** | Ambient Voice Focus | Sticky numbered repo target pills (`Meta`, `1 <repo>`, `2 <repo>`, ...), morphing `Cookie9Sided ↔ SoftBurst` orb + `VerySunny` RMS halo, `LinearWavyProgressIndicator`, live captions, inline amber approval peek bar, `Hands-Free` \| `Push-to-Talk` toggle, mute pill, and `Cookie4Sided` End button; backed by screen-off `KeelVoiceService` (WakeLock/WifiLock + auto-reconnect) |
| **`SettingsSheet`** | Connection & Appearance | M3 `ModalBottomSheet`: connected 3-way Appearance switcher (**Obsidian** \| **Porcelain** \| **Dynamic**), local voice status card, Background Voice (Battery) exemption card, Workspace & Repos with live path autocomplete, and Paired PCs |
| **`WorkspaceSessionSheet` & `ModelConfigSheet`** | Quick Management | Switch/create/archive sessions & worktrees, import repos with path autocomplete, change active model/effort/mode/default agent, and reset/compact sessions |
| **`PairingScreen`** | First-Run LAN Setup | `Cookie9Sided` mark with synced split-keel `KeelIcons.KeelMark`, QR scanner button, recessed tonal pair-link input, `Connect` |

### PC CLI (`apps/cli`) — Uniform `pi`-Style Inline Scrollback ADE

Built on `@earendil-works/pi-tui` (`TuiMainScreen`) — normal terminal scrollback, zero split-pane TUI chrome. One uniform chat UI reloads seamlessly across `◆ Meta`, persistent `#main` repo bots, and `↳ worktree` agents (`agy` / `pi`):

- **Welcome banner**: compact 3-line geometric Keel emblem (`◢ ◣` / `◀ ◆ ▶` / `◥ ◤`) alongside machine, workspace, active repo/branch, and session metadata — crisp at `80×24` and `140×40`.
- **Live autocomplete**: `/` slash commands & arguments, `@` Repo Bots & worktrees ranked ahead of workspace files (`@meta` included), and live directory + `[git]` path autocomplete for `/import` and `/open`.
- **3-level navigation & dividers**:
  - `Ctrl+K` / `Ctrl+L` (`/switch`, `/chats`): hierarchical Orca tree picker (`◆ Meta Coordinator`, repo `#main`, indented `↳ worktrees` with status, unread counts, and diff stats prioritized so they stay visible at `80×24`, plus `+ New worktree in <repo>…`).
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
