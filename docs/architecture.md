# Keel Architecture

Keel is an **event-driven, durable multi-agent control-plane framework** (ADE-style kernel, runtime-agnostic, LAN-only in v1). It powers two reference surfaces—an interactive PC CLI (`apps/cli`) and a native Android companion (`apps/android`)—while remaining embeddable as a headless TypeScript library for enterprise FDE deliveries.

## 1. Five-Layer Architecture

```text
  [Surface Layer]      PC CLI (TUI)        Android App (Compose)     Webhooks / External Clients
                            \                      /                         |
                             \  Client Protocol   /   Voice WS (16kHz PCM)   | POST /hooks/:source
                              v                  v                           v
  +-----------------------------------------------------------------------------------+
  |                           Keel Daemon / Host Process                              |
  |                                                                                   |
  |  [Governance]     PolicyEngine · ApprovalGate · SecretVault · AuditLog            |
  |  [ProjectionHub]  LOD 0 / LOD 1 / LOD 2 snapshots & live deltas · HEAD builder    |
  |  [Collab Engine]  TaskTreeManager · CollaborationBoard · Peer Messaging           |
  |  [EventKernel]    Verify -> Persist -> Dedupe -> Order -> Coalesce -> 3-Tier      |
  |  [DurableRuntime] SPI (v1 default: @earendil-works/pi-durable@1.11.0)             |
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
| `DurableRuntime` | Checkpoint/resume, idempotent `submit(requestId)`, `signal(key, payload)`, `beforeTool` suspension hooks | `@keel/runtime-pi-durable` |
| `AgentAdapter` | Spawn, send, interrupt, terminate, inspect heterogeneous agent processes | `@keel/adapter-agy`, `@keel/adapter-pi` |
| `WorkspaceProvider` | Isolated task environments decoupled from agent implementation | `@keel/workspace-worktree` |
| `DomainTool` | yan5xu **Do / Store / Push**: actions with `<hint>`, LOD 0/1/2 records, event topics & synthetic probes | `@keel/tools-builtin`, custom TS/Rust tools |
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

## 6. First-Class State & LOD Disclosure

Tasks, approvals, board entries, artifacts, and events are **SQLite-backed kernel entities** mutated by typed tools and APIs—never parsed out of LLM markdown fences.

Both Meta Agent context and human UIs share the same **LOD 0 / 1 / 2** contract:
- **LOD 0**: One-line status summary / HEAD snapshot (spoken by TTS, shown in top bar, injected into Meta Agent wake context).
- **LOD 1**: Structured card fields (task badge, adapter, worktree, status, board summary, file diff stats).
- **LOD 2**: Full detail on demand (collaboration timeline, unified patch, full logs, direct worker chat).

## 7. Security & Deployment (v1)

- **LAN-only**: Daemon binds `127.0.0.1` by default; `--host 0.0.0.0` enables LAN access guarded by a 256-bit constant-time bearer pairing token (`~/.keel/pair.json`).
- **Secret isolation**: `SecretVault` injects per-profile secrets strictly into tool and source execution contexts—never into LLM prompts, projections, or client apps.
- **Isolated storage**: Keel control-plane state (`keel.sqlite`) and `pi-durable` checkpoint state (`durable.sqlite`) use separate WAL-mode SQLite files under the profile directory.
- **Isolated voice**: Native audio dependencies (`transcribe-cpp`, `onnxruntime-node`, and pluggable TTS) run solely inside the `voice-sidecar` child process.
