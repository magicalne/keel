/**
 * Canonical Keel wire protocol types — SINGLE SOURCE OF TRUTH.
 * Kotlin DTOs in apps/android are generated from this contract by
 * `bun run codegen:protocol` and verified against `golden/vectors.json`.
 */

export type LodLevel = 0 | 1 | 2;

export type MessageSource = "text" | "voice";

export type ClientKind = "cli" | "android" | "test";

export type AgentRunState =
  | "starting"
  | "idle"
  | "thinking"
  | "dispatching"
  | "working"
  | "waiting_approval"
  | "compacting"
  | "error";

export type TaskStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_signal"
  | "done"
  | "failed"
  | "cancelled";

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  "done",
  "failed",
  "cancelled",
]);

export type BoardEntryKind =
  | "update"
  | "finding"
  | "artifact"
  | "mention"
  | "decision"
  | "escalation";

export type AuthorKind = "meta" | "agent" | "human" | "system";

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired";

export type ApprovalDecision = "approved" | "denied";

export type NotificationLevel = "info" | "warning" | "error";

export type VoiceState = "idle" | "listening" | "thinking" | "speaking";

export type VoiceMode = "vad" | "ptt";

export type FeedEventCategory = "webhook" | "collab" | "approval" | "task" | "system";

export interface FeedEvent {
  id: string;
  category: FeedEventCategory;
  source: string;
  title: string;
  detail: string;
  ts: number;
  taskId?: string;
}

export interface KeelEventEnvelope {
  eventId: string;
  source: string;
  type: string;
  entityKey: string;
  timestamp: number;
  cursor?: string;
  payload: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export interface TaskRecord {
  id: string;
  parentTaskId?: string;
  rootTaskId: string;
  profileId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  assignedAgentId?: string;
  adapterKind?: string;
  workspaceRef?: string;
  lod0Summary: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export interface TaskTreeNode {
  task: TaskRecord;
  children: TaskTreeNode[];
}

export interface BoardEntry {
  id: string;
  rootTaskId: string;
  taskId?: string;
  authorId: string;
  authorKind: AuthorKind;
  kind: BoardEntryKind;
  mentions?: string[];
  text: string;
  artifactRef?: string;
  createdAt: number;
}

export interface ApprovalRequest {
  id: string;
  profileId: string;
  taskId?: string;
  agentId?: string;
  toolName: string;
  actionSummary: string;
  payloadPreview: string;
  status: ApprovalStatus;
  decisionBy?: string;
  decisionNote?: string;
  createdAt: number;
  resolvedAt?: number;
}

export interface TaskCardProjection {
  task: TaskRecord;
  lod: LodLevel;
  boardEntries?: BoardEntry[];
  diffSummary?: string;
  diffPatch?: string;
  logs?: string[];
  pendingApprovals?: ApprovalRequest[];
}

export interface ChatEntry {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  source: MessageSource;
  ts: number;
  agentId?: string;
  agentColor?: string;
  taskIds?: string[];
  status?: "streaming" | "final" | "error";
}

export interface RepoRecord {
  id: string;
  name: string;
  path: string;
  branch?: string;
  active: boolean;
  addedAt: number;
}

export interface StateSnapshot {
  profileId: string;
  agentState: AgentRunState;
  statusText: string;
  tasks: TaskRecord[];
  boardEntries: BoardEntry[];
  approvals: ApprovalRequest[];
  chat: ChatEntry[];
  hasMoreChat: boolean;
  feedEvents?: FeedEvent[];
  workspaceDir?: string;
  repos?: RepoRecord[];
  voiceReady?: boolean;
}

export interface PairInfo {
  machine: string;
  host: string;
  port: number;
  token: string;
  urls: string[];
  fingerprint: string;
  profileId: string;
}

export interface VoiceReadyInfo {
  ready: boolean;
  label?: string;
  reason?: string;
}

// ------------------------------------------------------------ client -> server

export type ClientCommand =
  | { type: "hello"; token: string; client: ClientKind }
  | { type: "chat"; text: string; source: MessageSource; targetTaskId?: string }
  | { type: "abort"; taskId?: string }
  | { type: "task_inspect"; taskId: string; lod: LodLevel }
  | { type: "task_cancel"; taskId: string; reason?: string }
  | { type: "agent_message"; rootTaskId: string; toId: string; text: string }
  | {
      type: "approval_decide";
      approvalId: string;
      decision: ApprovalDecision;
      note?: string;
    }
  | {
      type: "board_post";
      rootTaskId: string;
      taskId?: string;
      kind: BoardEntryKind;
      text: string;
      mentions?: string[];
    }
  | { type: "profile_switch"; profileId: string }
  | { type: "model_set"; provider: string; modelId: string; thinkingLevel?: string }
  | { type: "history_page"; before?: number; limit?: number }
  | { type: "repo_import"; path: string; alias?: string; activate?: boolean }
  | { type: "repo_open"; idOrPath: string }
  | { type: "repo_remove"; id: string };

// ------------------------------------------------------------ server -> client

export type ServerProjectionEvent =
  | {
      type: "hello_ok";
      profileId: string;
      machine: string;
      version: string;
      voiceReady: boolean;
      snapshot: StateSnapshot;
    }
  | { type: "hello_fail"; error: string }
  | { type: "state_snapshot"; snapshot: StateSnapshot }
  | { type: "chat_delta"; id: string; delta: string; role?: "assistant"; agentId?: string }
  | { type: "chat_final"; entry: ChatEntry }
  | {
      type: "agent_status";
      state: AgentRunState;
      statusText: string;
      activeTasks: number;
      pendingApprovals: number;
    }
  | { type: "task_upsert"; task: TaskRecord }
  | { type: "task_detail"; projection: TaskCardProjection }
  | { type: "board_append"; entry: BoardEntry }
  | { type: "approval_upsert"; approval: ApprovalRequest }
  | { type: "feed_append"; event: FeedEvent }
  | {
      type: "notification";
      level: NotificationLevel;
      title: string;
      body: string;
      taskId?: string;
      approvalId?: string;
    }
  | { type: "error"; code: string; message: string }
  | { type: "history_page"; entries: ChatEntry[]; hasMore: boolean };

// ------------------------------------------------------------ voice websocket

export type VoiceClientFrame =
  | { type: "hello"; token: string; client: ClientKind; mode: VoiceMode }
  | { type: "ptt_start" }
  | { type: "ptt_end" }
  | { type: "interrupt" }
  | { type: "playback_done" };

export type VoiceServerFrame =
  | {
      type: "voice_hello_ok";
      stt: VoiceReadyInfo;
      tts: VoiceReadyInfo;
      vadReady: boolean;
    }
  | { type: "voice_hello_fail"; error: string }
  | { type: "voice_state"; state: VoiceState }
  | { type: "vad"; speaking: boolean }
  | { type: "stt_partial"; committed: string; tentative: string }
  | { type: "stt_final"; id: string; text: string }
  | { type: "tts_start"; id: string; rate: number }
  | { type: "tts_end"; id: string; interrupted: boolean }
  | { type: "voice_error"; message: string };
