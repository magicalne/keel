# Keel UI Design System — "Keel Precision × Material 3 Expressive"

First-principles product design for a **multi-agent control plane and voice-first ADE**. Built to answer one question immediately: *"What needs me right now, what is running, and how do I steer it without reading terminal noise?"*

This system replaces chat-first messaging patterns entirely. Chat is one focused lane (`Talk`), never the container for decisions, task trees, or webhook streams.

## 1. Product Information Architecture

### Android (`apps/android`) — Material 3 Expressive

Built on `MaterialExpressiveTheme` (`MotionScheme.expressive()`, `androidx.compose.material3:material3:1.5.0-alpha12`, `compose-bom:2025.10.00`, `graphics-shapes:1.0.1`, edge-to-edge system bars).

| Surface | Role | Material 3 Expressive Craft |
| :--- | :--- | :--- |
| **`Now`** (Default Home) | Executive Triage Deck | Borderless tonal cards (`surfaceContainer` / `surfaceContainerHigh`), `NEEDS YOUR DECISION` with `Cookie7Sided` amber shield & connected `ButtonGroup` (`Approve` / `Deny` / `Inspect`), grouped `ACTIVE MISSIONS` with live morphing `LoadingIndicator`s on running workers, `Sunny` `All clear` banner, `Cookie9Sided` empty state |
| **`Talk`** | Unpolluted Meta Agent Thread | `primaryContainer` user capsules, full-height `primary` quote rail with `LinearWavyProgressIndicator` on streaming replies, `secondaryContainer` pill Mission Citation Chips linking to `Mission Workspace` |
| **`Feed`** | Live Event & Webhook Pulse | Shape-morphing `TonalToggleButton` filters (`All` \| `Webhooks` \| `Collab` \| `Approvals`) and `MaterialShapes` category badges (`SoftBurst` webhooks, `Cookie7Sided` approvals, `Clover4Leaf` collab) |
| **Floating Command Dock** | Always-on Primary Input | `HorizontalFloatingToolbar` holding pill nav items + keyboard toggle, paired with a detached high-contrast **Voice FAB** (`Tap to speak`); morphs via `AnimatedContent` into a floating pill text composer (`Command Keel…`) |
| **Mission Workspace** | Deep Drill-Down (`LOD 1 -> 2`) | Connected 3-way `TonalToggleButton` segment switcher (**`Workers`** with live `LoadingIndicator`s \| **`Board`** with shape-morphing `@worker-*` quick chips \| **`Changes`** clinical monospace unified diff with edge-to-edge add/del highlight bars) |
| **Ambient Voice Stage** | Dedicated Voice Focus Overlay | Animated `MorphPolygonShape` orb (`Cookie9Sided ↔ SoftBurst`) + `VerySunny` halo scaled by live RMS amplitude, `LinearWavyProgressIndicator`, `headlineSmallEmphasized` live captions, inline amber approval peek bar, `Cookie4Sided` End button |
| **Settings Sheet** | Connection & Appearance | Real M3 `ModalBottomSheet` opened from top-right tonal connection chip: connected 3-way Appearance switcher (**Obsidian** \| **Porcelain** \| **Dynamic**), local voice status card, paired LAN PCs |
| **Pairing** | First-Run LAN Setup | `Cookie9Sided` hero mark, `headlineMediumEmphasized` title, pill `Button` QR scan, recessed tonal pair-link input, `FilledTonalButton` Connect |

### PC CLI (`apps/cli`) — Tonal True-Color Split / Tabbed Workspace

Mirrors the Android app's **Material 3 Expressive** tonal philosophy in a terminal-native way using 24-bit ANSI foreground/background surface fills (`bgCanvas` → `bgHighest`) matching **Obsidian Dark** and **Porcelain Light** verbatim — zero ASCII box-drawing borders:

- **Wide terminals (`cols >= 110`, e.g. `140×40`)**: 2-column split workspace.
  - **Left (~58%)**: Header-switched `Talk` (quote rail + Mission Citation chips) | `Board` | `Feed` | `Inspect` (clinical edge-to-edge ANSI unified diff).
  - **Right (~42%)**: Always-live `Now Deck` with borderless tonal `NEEDS DECISION` card (connected `y Approve` / `n Deny` / `i Inspect` pills) or `All clear` banner → grouped `MISSIONS` cards (live braille spinner on running tasks + adapter pills + board digest strip) → compact `EVENT FEED`.
- **Compact terminals (`cols < 110`, e.g. `80×24`)**: Connected pill tab bar (`1 Now` | `2 Talk` | `3 Feed` | `4 Board`), switchable via `/now`, `/talk`, `/feed`, `/board`, `Ctrl+T`, or `Ctrl+B`.
- **Theme parity**: `/theme obsidian` / `/theme porcelain` fills every terminal cell edge-to-edge so Porcelain Light renders cleanly even inside a dark terminal emulator.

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

## 3. Shape, Motion & Typography Discipline

- **Motion**: Global `MotionScheme.expressive()` spring specs for floating dock morphs, tab/route transitions, and connected `ButtonGroup` selection feedback.
- **Shapes**: `KeelShapes` (`8 / 14 / 20 / 26 / 32 dp`) + `MaterialShapes` reserved for focal badges, live voice orb, and event-category icons — zero decorative shapes inside code blocks or diffs.
- **Typography**: 30-style M3 Expressive `Typography` pairing emphasized headings (`headlineMediumEmphasized`, `titleLargeEmphasized`, `titleMediumEmphasized`, `labelLargeEmphasized`) with calm body copy and strict monospace for branch refs, tool invocations, timestamps, and unified diffs.
- **Restraint**: Code diffs, shell approval payloads, and timestamps stay clinical and borderless without bouncy animations.
