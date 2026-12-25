# Keel Wire Protocol

Single source of truth: [`packages/protocol`](../packages/protocol).

Running `bun run codegen:protocol` emits:
1. `packages/protocol/golden/vectors.json` — canonical serialized JSON fixtures covering every message type.
2. `apps/android/app/src/main/java/dev/keel/app/protocol/GeneratedProtocol.kt` — `@Serializable` Kotlin DTOs consumed by the native Android client and verified against the Golden Vectors in JVM unit tests.

Never hand-edit `GeneratedProtocol.kt`.

## 1. HTTP Endpoints (Daemon)

| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/health` | none | Daemon readiness, profile ID, machine name, version, active task count, pending approvals, voice status |
| `GET /api/pair` | bearer (or local loopback) | Pairing metadata (`PairInfo`) for LAN onboarding |
| `GET /api/fs/complete?prefix=...` | bearer (or local loopback) | Live directory & `[git]` repository path autocomplete for CLI and Android |
| `POST /hooks/:source` | per-source HMAC + timestamp | Webhook ingress; returns `200 { accepted, duplicate, eventId }` **only after SQLite commit** |
| `POST /api/voice` | bearer | Batch WAV upload fallback (16 kHz mono PCM16) |

## 2. Control WebSocket (`WS /ws`)

JSON text frames discriminated by `type`.

### Client → Server (`ClientCommand`)

**Core, Tasks & Governance**
- `hello { token, client: "cli" | "android" | "test" }`
- `chat { text, source: "text" | "voice", targetTaskId?, sessionId? }`
- `abort { taskId?, sessionId? }`
- `task_inspect { taskId, lod: 0 | 1 | 2 }`
- `task_cancel { taskId, reason? }`
- `agent_message { rootTaskId, toId, text }`
- `approval_decide { approvalId, decision: "approved" | "denied", note? }`
- `board_post { rootTaskId, taskId?, kind, text, mentions? }`
- `profile_switch { profileId }`
- `history_page { before?, limit? }`

**Models & Agents**
- `model_set { provider, modelId, thinkingLevel?, mode?: "plan" | "accept-edits" | "auto", sessionId? }`
- `agent_set_default { agentKind, modelId? }`

**3-Level Session Tree**
- `session_create { agentKind, repoIdOrPath?, title?, modelId?, useWorktree?, worktreeName?, prompt? }`
- `session_select { sessionId }`
- `session_close { sessionId, removeWorktree?, removeBranch? }`
- `session_reset { sessionId? }`
- `session_compact { sessionId? }`

**Repositories & Voice Control**
- `repo_import { path, alias?, activate? }`
- `repo_open { idOrPath }`
- `repo_remove { id }`
- `repo_update { id, aliases?, description? }`
- `voice_target_set { target }` (`"meta"` or repo ID/name)
- `voice_config { ttsProvider?, muted? }`

**Worktree Review & Ship**
- `worktree_diff { sessionId?, taskId? }`
- `worktree_feedback { sessionId?, taskId?, filePath?, comment }`
- `worktree_ship { action: "commit" | "push" | "pr", sessionId?, taskId?, message?, title?, body? }`

### Server → Client (`ServerProjectionEvent`)
- `hello_ok { profileId, machine, version, voiceReady, snapshot }`
- `hello_fail { error }`
- `state_snapshot { snapshot: StateSnapshot }`
- `chat_delta { id, delta, role?, agentId?, sessionId? }`
- `chat_final { entry: ChatEntry }`
- `agent_status { state, statusText, activeTasks, pendingApprovals }`
- `task_upsert { task: TaskRecord }`
- `task_detail { projection: TaskCardProjection }`
- `board_append { entry: BoardEntry }`
- `approval_upsert { approval: ApprovalRequest }`
- `feed_append { event: FeedEvent }`
- `notification { level, title, body, taskId?, approvalId? }`
- `error { code, message }`
- `history_page { entries: ChatEntry[], hasMore }`
- `diff_result { sessionId, summary, files: DiffFileEntry[] }`
- `ship_result { sessionId, action, ok, output, url? }`

### Key Snapshot & Tree Records
- **`StateSnapshot`**: `profileId`, `agentState`, `statusText`, `tasks[]`, `boardEntries[]`, `approvals[]`, `chat[]`, `hasMoreChat`, `feedEvents?`, `workspaceDir?`, `repos?`, `voiceReady?`, `voiceTarget?`, `lastReturnedNote?`, `activeSessionId?`, `sessions?`, `models?`, `agents?`, `defaultAgent?`, `defaultModel?`, `defaultThinkingLevel?`, `defaultMode?`, `ttsMuted?`, `ttsProvider?`.
- **`SessionRecord`**: `id`, `title`, `agentKind`, `provider?`, `modelId`, `thinkingLevel`, `mode`, `repoId?`, `repoName?`, `cwd`, `worktreeBranch?`, `worktreePath?`, `taskId?`, `status`, `statusText`, `contextPercent?`, `lastMessagePreview?`, `lastMessageAt?`, `unreadCount?`, `diffSummary?`, `createdAt`, `updatedAt`.

### Reconnect Reconciliation
On reconnect, `hello_ok.snapshot` carries the authoritative snapshot. Clients replace active `tasks`, `approvals`, and merge `chat` by `id`—guaranteeing zero duplicate messages or stale approval banners after daemon restart.

## 3. Voice WebSocket (`WS /voice`)

Binary frames carry raw **16 kHz mono PCM16** (~100 ms chunks client → server, TTS PCM16 server → client at the engine's sample rate: 22.05 kHz Piper, 24 kHz Kokoro). Text frames carry JSON discriminated by `type`.

### Client → Server (`VoiceClientFrame`)
- `hello { token, client, mode: "vad" | "ptt" }`
- `ptt_start` / `ptt_end`
- `interrupt` (manual barge-in)
- `playback_done` (client speaker drained — releases post-synthesis tail-playback barge-in gate)

### Server → Client (`VoiceServerFrame`)
- `voice_hello_ok { stt, tts, vadReady }`
- `voice_hello_fail { error }`
- `voice_state { state: "idle" | "listening" | "thinking" | "speaking" }`
- `vad { speaking }`
- `stt_partial { committed, tentative }`
- `stt_final { id, text }`
- `tts_start { id, rate }`
- `tts_end { id, interrupted }`
- `voice_error { message }`

### Hands-Free Speech Barge-In
While TTS is synthesizing or playing on Android (until `playback_done` or a clamped fallback timer expires), the voice sidecar runs multi-window Silero VAD onset detection (`bargeInThreshold`, `bargeInMinRms`, `bargeInConsecutiveWindows`) with pre-roll preservation. Confirmed speech interrupts TTS immediately, emits `tts_end { id, interrupted: true }`, triggers daemon `sessionManager.abort()`, and forwards the captured utterance to STT without losing the opening syllable.

## 4. Spoken Prose Rule (LOD 0)
`voice-sidecar` strips fenced code blocks, raw diffs, URLs, and JSON blobs before TTS synthesis, speaking a concise prose summary instead ("Code diff is on your screen — 2 files updated"). The full output stays visible on the Talk and Mission Workspace screens.
