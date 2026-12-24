# Keel Wire Protocol

Single source of truth: [`packages/protocol`](../packages/protocol).

Running `bun run codegen:protocol` emits:
1. `packages/protocol/golden/vectors.json` — canonical serialized JSON fixtures covering every message type.
2. `apps/android/app/src/main/java/dev/keel/app/protocol/GeneratedProtocol.kt` — `@Serializable` Kotlin DTOs consumed by the native Android client and verified against the Golden Vectors in JVM unit tests.

Never hand-edit `GeneratedProtocol.kt`.

## 1. HTTP Endpoints (Daemon)

| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/health` | none | Daemon readiness, profile name, active task count, voice status |
| `GET /api/pair` | bearer (or local loopback) | Pairing metadata (`PairInfo`) for LAN onboarding |
| `POST /hooks/:source` | per-source HMAC + timestamp | Webhook ingress; returns `200 { accepted, duplicate, eventId }` **only after SQLite commit** |
| `POST /api/voice` | bearer | Batch WAV upload fallback (16 kHz mono PCM16) |

## 2. Control WebSocket (`WS /ws`)

JSON text frames discriminated by `type`.

### Client → Server (`ClientCommand`)
- `hello { token, client: "cli" | "android" | "test" }`
- `chat { text, source: "text" | "voice", targetTaskId? }`
- `abort { taskId? }`
- `task_inspect { taskId, lod: 0 | 1 | 2 }`
- `task_cancel { taskId, reason? }`
- `agent_message { rootTaskId, toId, text }`
- `approval_decide { approvalId, decision: "approved" | "denied", note? }`
- `board_post { rootTaskId, taskId?, kind, text, mentions? }`
- `profile_switch { profileId }`
- `model_set { provider, modelId, thinkingLevel? }`
- `history_page { before?, limit? }`

### Server → Client (`ServerProjectionEvent`)
- `hello_ok { profileId, machine, version, voiceReady, snapshot }`
- `hello_fail { error }`
- `state_snapshot { profileId, agentState, statusText, tasks[], boardEntries[], approvals[], chat[], hasMoreChat, feedEvents? }`
- `chat_delta { id, delta, role?, agentId? }`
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

### Reconnect Reconciliation
On reconnect, `hello_ok.snapshot` carries the authoritative snapshot. Clients replace active `tasks`, `approvals`, and merge `chat` by `id`—guaranteeing zero duplicate messages or stale approval banners after daemon restart.

## 3. Voice WebSocket (`WS /voice`)

Binary frames carry raw **16 kHz mono PCM16** (~100 ms chunks client → server, TTS PCM16 server → client). Text frames carry JSON discriminated by `type`.

### Client → Server (`VoiceClientFrame`)
- `hello { token, client, mode: "vad" | "ptt" }`
- `ptt_start` / `ptt_end`
- `interrupt` (manual barge-in)
- `playback_done` (client speaker drained — echo-aware barge-in relaxes)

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

## 4. Spoken Prose Rule (LOD 0)
`voice-sidecar` strips fenced code blocks, raw diffs, URLs, and JSON blobs before TTS synthesis, speaking a concise prose summary instead ("Code diff is on your screen — 2 files updated"). The full output stays visible on the Conversation and Task Detail screens.
