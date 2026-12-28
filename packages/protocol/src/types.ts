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

export type ExecutionMode = "plan" | "accept-edits" | "auto";

export type ThinkingEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ShipAction = "commit" | "push" | "pr";

export interface ModelInfo {
  provider: string;
  id: string;
  label: string;
  agentKind: string;
  thinking?: boolean;
}

export interface AgentRuntimeInfo {
  kind: string;
  label: string;
  available: boolean;
  defaultModel: string;
}

export interface SessionRecord {
  id: string;
  title: string;
  agentKind: string;
  provider?: string;
  modelId: string;
  thinkingLevel: ThinkingEffort;
  mode: ExecutionMode;
  repoId?: string;
  repoName?: string;
  cwd: string;
  worktreeBranch?: string;
  worktreePath?: string;
  taskId?: string;
  status: AgentRunState;
  statusText: string;
  contextPercent?: number;
  lastMessagePreview?: string;
  lastMessageAt?: number;
  unreadCount?: number;
  diffSummary?: string;
  createdAt: number;
  updatedAt: number;
}

export interface DiffFileEntry {
  path: string;
  status: string;
  added: number;
  removed: number;
  patch: string;
}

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
  sessionId?: string;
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
  aliases?: string[];
  description?: string;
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
  voiceTarget?: string;
  lastReturnedNote?: string;
  activeSessionId?: string;
  sessions?: SessionRecord[];
  models?: ModelInfo[];
  agents?: AgentRuntimeInfo[];
  defaultAgent?: string;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingEffort;
  defaultMode?: ExecutionMode;
  ttsMuted?: boolean;
  ttsProvider?: string;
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
  | {
      type: "chat";
      text: string;
      source: MessageSource;
      targetTaskId?: string;
      sessionId?: string;
    }
  | { type: "abort"; taskId?: string; sessionId?: string }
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
  | {
      type: "model_set";
      provider: string;
      modelId: string;
      thinkingLevel?: string;
      mode?: ExecutionMode;
      sessionId?: string;
    }
  | { type: "history_page"; before?: number; limit?: number }
  | { type: "repo_import"; path: string; alias?: string; activate?: boolean }
  | { type: "repo_open"; idOrPath: string }
  | { type: "repo_remove"; id: string }
  | { type: "repo_update"; id: string; aliases?: string[]; description?: string }
  | { type: "voice_target_set"; target: string }
  | {
      type: "session_create";
      agentKind: string;
      repoIdOrPath?: string;
      title?: string;
      modelId?: string;
      useWorktree?: boolean;
      worktreeName?: string;
      prompt?: string;
    }
  | { type: "session_select"; sessionId: string }
  | {
      type: "session_close";
      sessionId: string;
      removeWorktree?: boolean;
      removeBranch?: boolean;
    }
  | { type: "session_reset"; sessionId?: string }
  | { type: "session_compact"; sessionId?: string }
  | { type: "agent_set_default"; agentKind: string; modelId?: string }
  | { type: "worktree_diff"; sessionId?: string; taskId?: string }
  | {
      type: "worktree_feedback";
      sessionId?: string;
      taskId?: string;
      filePath?: string;
      comment: string;
    }
  | {
      type: "worktree_ship";
      action: ShipAction;
      sessionId?: string;
      taskId?: string;
      message?: string;
      title?: string;
      body?: string;
    }
  | { type: "voice_config"; ttsProvider?: string; muted?: boolean };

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
  | {
      type: "chat_delta";
      id: string;
      delta: string;
      role?: "assistant";
      agentId?: string;
      sessionId?: string;
    }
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
  | { type: "history_page"; entries: ChatEntry[]; hasMore: boolean }
  | { type: "diff_result"; sessionId: string; summary: string; files: DiffFileEntry[] }
  | {
      type: "ship_result";
      sessionId: string;
      action: ShipAction;
      ok: boolean;
      output: string;
      url?: string;
    };

// ------------------------------------------------------------ voice websocket

export type VoiceClientFrame =
  | { type: "hello"; token: string; client: ClientKind; mode: VoiceMode }
  | { type: "ptt_start" }
  | { type: "ptt_end" }
  | { type: "interrupt"; playedMs?: number }
  | { type: "commit" }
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
  | { type: "tts_pause"; id: string }
  | { type: "tts_resume"; id: string }
  | { type: "tts_end"; id: string; interrupted: boolean; spokenText?: string }
  | { type: "voice_error"; message: string };
