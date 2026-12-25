# Keel Architecture

Keel is an **event-driven, durable multi-agent control-plane framework** (ADE-style kernel, runtime-agnostic, LAN-only in v1). It powers two reference surfaces—a uniform `pi`-style inline PC CLI with an embedded daemon and local voice (`apps/cli`), and a native Android companion (`apps/android`)—while remaining embeddable as a headless TypeScript library for enterprise FDE deliveries.

## 1. Five-Layer Architecture

```text
  [Surface Layer]   PC CLI (inline pi-tui)   Android App (Compose)   Webhooks / External Clients
                            \                      /                         |
                             \  Client Protocol   /   Voice WS (16kHz PCM)   | POST /hooks/:source
                              v                  v                           v
  +-----------------------------------------------------------------------------------+
  |                    Keel Daemon / Host Process (@keel/daemon)                      |
  |                                                                                   |
  |  [ADE Host]       SessionManager · RepoRegistry · Hybrid @repo & Voice Router     |
  |  [Governance]     PolicyEngine · ApprovalGate · SecretVault · AuditLog            |
  |  [ProjectionHub]  LOD 0 / LOD 1 / LOD 2 snapshots & live deltas · HEAD builder    |
  |  [Collab Engine]  TaskTreeManager · CollaborationBoard · Peer Messaging           |
  |  [EventKernel]    Verify -> Persist -> Dedupe -> Order -> Coalesce -> 3-Tier      |
  |  [DurableRuntime] SPI (v1 default: @earendil-works/pi-durable + ModelRuntime)     |
  +-----------------------------------------------------------------------------------+
        |                    |                      |                     |
        v                    v                      v                     v
  AgentAdapter        WorkspaceProvider        DomainTool           EventSource / Notifier
  (agy, pi, ...)      (git worktree, ...)      (Do / Store / Push)  (GitHub, Generic, ...)
```

## 2. The "Dual-Scenario" Framework Boundary

Every capability in `@keel/core` MUST be required by **both**:
1. **Personal ADE** (voice-first, PC CLI + Android, git worktrees, `agy` + `pi`).
2. **Enterprise FDE** (headless, zero git, zero voice, zero UI, webhooks, approval gates, ERP/ticket tools).

`@keel/core` therefore has **zero** imports or dependencies on UI, voice native libraries, `git`, `pi`, or `agy`. A headless contract suite (`profiles/enterprise-fde`) runs against `@keel/core` in every test run to guard this boundary.

## 3. Core SPIs

| SPI | Responsibility | Reference Plugins |
| :--- | :--- | :--- |
| `DurableRuntime` | Checkpoint/resume, idempotent `submit(requestId)`, `signal(key, payload)`, `beforeTool` suspension hooks | `@keel/runtime-pi-durable` (Meta Coordinator backed by `@earendil-works/pi-coding-agent`'s embedded `ModelRuntime`) |
| `AgentAdapter` | Spawn, send, interrupt, terminate, inspect heterogeneous agent processes | `@keel/adapter-agy`, `@keel/adapter-pi` |
| `WorkspaceProvider` | Isolated task environments decoupled from agent implementation | `@keel/workspace-worktree` |
| `DomainTool` | Action tools with `<hint>`, LOD 0/1/2 records, event topics & synthetic probes | `@keel/tools-builtin`, custom TS/Rust tools |
| `EventSource` | Verify & normalize incoming webhooks/streams into `KeelEventEnvelope` | GitHub webhook, generic HMAC webhook |
| `PolicyEngine` | Evaluate `allow` / `deny` / `require_approval` before sensitive calls or spawns | Built-in rule engine |

## 4. Eight-Stage Event Kernel Pipeline

All wakeups—user messages, external webhooks, synthetic probes, child task completions, board `@mention`s, and approval decisions—flow through the same pipeline:

1. **Ingress & Verify**: Signature verification (HMAC-SHA256, constant-time `timingSafeEqual`) + timestamp replay window check.
2. **Normalize**: `EventSource` translates raw payload into `KeelEventEnvelope`.
3. **Persist-Before-Ack**: Write event row to SQLite (WAL) with `UNIQUE (source, event_id)` **before** returning HTTP 200.
4. **Deduplicate**: Duplicate `(source, event_id)` returns `{ accepted: true, duplicate: true }` without re-dispatching.
5. **Per-Entity Ordering**: Events sharing `entityKey` execute strictly sequentially.
6. **Coalesce**: Rapid bursts on the same `entityKey` collapse into a single wakeup batch while keeping every raw event row persisted.
7. **Three-Tier Routing & Signal Delivery**:
   - **Tier 1 (`deterministic`)**: Code handler executes immediately (0 LLM tokens).
   - **Tier 2 (`snapshot`)**: Updates domain/projection state silently (0 LLM tokens).
   - **Tier 3 (`wake` / `signal`)**: Delivers `DurableRuntime.signal(signalKey, payload)` directly to a sleeping task/tool, or submits to the Meta Agent with `requestId = eventId` (or batch ID).
8. **Lifecycle-Bound Subscriptions**: Task-scoped subscriptions are deleted in the **same SQLite transaction** that moves a task to `done` / `failed` / `cancelled`.

## 5. Multi-Agent Collaboration Model

Built strictly on top of `EventKernel`—no untracked side-channel chats:

- **Task Tree**: Every task tracks `id`, `parentTaskId`, `rootTaskId`, `assignedAgentId`, `adapterKind`, `workspaceRef`, and `status`. Cancelling a parent cascades to all descendants, terminates running adapters, and cleans up subscriptions atomically.
- **Collaboration Board**: Each `rootTaskId` (mission) owns a structured timeline (`update`, `finding`, `artifact`, `mention`, `decision`, `escalation`).
- **Peer Messaging**: `@mention`s and direct messages emit `agent.message` events through `EventKernel`, waking sleeping agents via `signal` or forwarding to active `AgentAdapter.send()` with full audit logging.

## 6. Session Hierarchy & Hybrid `@repo` / Voice Routing

The daemon layer (`packages/daemon/src/session-manager.ts`, `repo-router.ts`) exposes a **3-level Orca-style session tree** to both UIs through a single normalized chat contract:

1. **Meta Coordinator (`meta`)**: In-process `pi-durable` session handling cross-repo coordination, approvals, and task spawning.
2. **Repo Main Bots (`bot-<repoId>`)**: Lazily synced persistent agent session bound to each imported git repository (`#main`).
3. **Worktree Worker Sessions (`sess-<taskId>`)**: Isolated git-worktree child sessions linked back to their parent `repoId` and `taskId` with live handle attachment (`attachWorkerHandle`) so clients can steer spawned workers directly in chat.

- **Activity & Return Sync**: `SessionManager` tracks `lastMessagePreview` (markdown-stripped), `lastMessageAt`, `unreadCount`, and `diffSummary` per session. Selecting `meta` after direct repo/worktree activity emits a one-shot passive `lastReturnedNote` banner (falling back to the most recent unconsumed direct activity if the user hopped through `#main` without messaging) and injects it once into Meta's next turn.
- **Hybrid `@repo` & Voice Target Routing (Option A)**:
  - **Text**: leading `@repo <msg>` routes directly to `bot-<repoId>`; `@meta <msg>` routes back to Meta; mid-sentence or multi-repo `@repo` mentions stay in Meta with pre-resolved target metadata.
  - **Voice**: sticky numbered repo slots (sorted alphabetically: `Meta`, `1 <repo>`, `2 <repo>`, ...) support explicit slot switches (`"Switch to project 2"`, `"Back to Meta"`), followed by a closed-set LLM classifier with phonetic key fallback, hallucination guard, and confidence-gated clarification prompts.

## 7. First-Class State & LOD Disclosure

Tasks, approvals, board entries, artifacts, and events are **SQLite-backed kernel entities** mutated by typed tools and APIs—never parsed out of LLM markdown fences.

Both Meta Agent context and human UIs share the same **LOD 0 / 1 / 2** contract:
- **LOD 0**: One-line status summary / HEAD snapshot (spoken by TTS, shown in top bar, injected into Meta Agent wake context).
- **LOD 1**: Structured card fields (task badge, adapter, worktree, status, board summary, file diff stats).
- **LOD 2**: Full detail on demand (collaboration timeline, file-by-file unified patch, full logs, direct worker chat).

## 8. Security & Deployment (v1)

- **LAN-only**: Unified `keel [workspace]` binds `0.0.0.0` by default for immediate LAN Android pairing (`--host 127.0.0.1` restricts to loopback). Headless `keel serve` binds `127.0.0.1` by default (`--host 0.0.0.0` enables LAN). All non-loopback requests are guarded by a 256-bit constant-time bearer pairing token (`~/.keel/pair.json`).
- **Secret isolation**: `SecretVault` injects per-profile secrets strictly into tool and source execution contexts—never into LLM prompts, projections, or client apps.
- **Isolated storage**: Keel control-plane state (`keel.sqlite`) and `pi-durable` checkpoint state (`durable.sqlite`) use separate WAL-mode SQLite files under the profile directory.
- **Isolated local voice**: Native audio dependencies run solely inside the `voice-sidecar` child process: Silero VAD (multi-window speech barge-in with pre-roll preservation), local Parakeet STT (`transcribe-cpp` `.gguf`), and streaming local TTS (Piper `vits-piper-en_US-amy-medium` via `sherpa-onnx-node` default, Kokoro-82M via `kokoro-js`, or OS fallback `say`/`espeak-ng`).
