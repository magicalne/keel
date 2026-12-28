import type {
  ApprovalDecision,
  BoardEntryKind,
  ClientCommand,
  ClientKind,
  ExecutionMode,
  LodLevel,
  MessageSource,
  ShipAction,
  VoiceClientFrame,
  VoiceMode,
} from "./types.ts";

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const CLIENT_KINDS = new Set<string>(["cli", "android", "test"]);
const MESSAGE_SOURCES = new Set<string>(["text", "voice"]);
const BOARD_KINDS = new Set<string>([
  "update",
  "finding",
  "artifact",
  "mention",
  "decision",
  "escalation",
]);
const APPROVAL_DECISIONS = new Set<string>(["approved", "denied"]);
const VOICE_MODES = new Set<string>(["vad", "ptt"]);
const EXECUTION_MODES = new Set<string>(["plan", "accept-edits", "auto"]);
const SHIP_ACTIONS = new Set<string>(["commit", "push", "pr"]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isString(v: unknown): v is string {
  return typeof v === "string";
}

function isOptionalString(v: unknown): v is string | undefined {
  return v === undefined || v === null || typeof v === "string";
}

function isLod(v: unknown): v is LodLevel {
  return v === 0 || v === 1 || v === 2;
}

export function parseClientCommand(raw: unknown): ValidationResult<ClientCommand> {
  if (!isObject(raw) || !isString(raw.type)) {
    return { ok: false, error: "expected JSON object with string 'type'" };
  }
  switch (raw.type) {
    case "hello":
      if (!isString(raw.token) || !isString(raw.client) || !CLIENT_KINDS.has(raw.client)) {
        return { ok: false, error: "invalid hello frame" };
      }
      return {
        ok: true,
        value: { type: "hello", token: raw.token, client: raw.client as ClientKind },
      };
    case "chat":
      if (
        !isString(raw.text) ||
        !isString(raw.source) ||
        !MESSAGE_SOURCES.has(raw.source) ||
        !isOptionalString(raw.targetTaskId) ||
        !isOptionalString(raw.sessionId)
      ) {
        return { ok: false, error: "invalid chat frame" };
      }
      return {
        ok: true,
        value: {
          type: "chat",
          text: raw.text,
          source: raw.source as MessageSource,
          ...(typeof raw.targetTaskId === "string" ? { targetTaskId: raw.targetTaskId } : {}),
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
        },
      };
    case "abort":
      if (!isOptionalString(raw.taskId) || !isOptionalString(raw.sessionId)) {
        return { ok: false, error: "invalid abort frame" };
      }
      return {
        ok: true,
        value: {
          type: "abort",
          ...(typeof raw.taskId === "string" ? { taskId: raw.taskId } : {}),
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
        },
      };
    case "task_inspect":
      if (!isString(raw.taskId) || !isLod(raw.lod)) {
        return { ok: false, error: "invalid task_inspect frame" };
      }
      return { ok: true, value: { type: "task_inspect", taskId: raw.taskId, lod: raw.lod } };
    case "task_cancel":
      if (!isString(raw.taskId) || !isOptionalString(raw.reason)) {
        return { ok: false, error: "invalid task_cancel frame" };
      }
      return {
        ok: true,
        value: {
          type: "task_cancel",
          taskId: raw.taskId,
          ...(typeof raw.reason === "string" ? { reason: raw.reason } : {}),
        },
      };
    case "agent_message":
      if (!isString(raw.rootTaskId) || !isString(raw.toId) || !isString(raw.text)) {
        return { ok: false, error: "invalid agent_message frame" };
      }
      return {
        ok: true,
        value: {
          type: "agent_message",
          rootTaskId: raw.rootTaskId,
          toId: raw.toId,
          text: raw.text,
        },
      };
    case "approval_decide":
      if (
        !isString(raw.approvalId) ||
        !isString(raw.decision) ||
        !APPROVAL_DECISIONS.has(raw.decision) ||
        !isOptionalString(raw.note)
      ) {
        return { ok: false, error: "invalid approval_decide frame" };
      }
      return {
        ok: true,
        value: {
          type: "approval_decide",
          approvalId: raw.approvalId,
          decision: raw.decision as ApprovalDecision,
          ...(typeof raw.note === "string" ? { note: raw.note } : {}),
        },
      };
    case "board_post":
      if (
        !isString(raw.rootTaskId) ||
        !isOptionalString(raw.taskId) ||
        !isString(raw.kind) ||
        !BOARD_KINDS.has(raw.kind) ||
        !isString(raw.text)
      ) {
        return { ok: false, error: "invalid board_post frame" };
      }
      if (
        raw.mentions !== undefined &&
        raw.mentions !== null &&
        (!Array.isArray(raw.mentions) || !raw.mentions.every((m) => typeof m === "string"))
      ) {
        return { ok: false, error: "invalid board_post mentions" };
      }
      return {
        ok: true,
        value: {
          type: "board_post",
          rootTaskId: raw.rootTaskId,
          ...(typeof raw.taskId === "string" ? { taskId: raw.taskId } : {}),
          kind: raw.kind as BoardEntryKind,
          text: raw.text,
          ...(Array.isArray(raw.mentions) ? { mentions: raw.mentions as string[] } : {}),
        },
      };
    case "profile_switch":
      if (!isString(raw.profileId)) return { ok: false, error: "invalid profile_switch frame" };
      return { ok: true, value: { type: "profile_switch", profileId: raw.profileId } };
    case "model_set":
      if (
        !isString(raw.provider) ||
        !isString(raw.modelId) ||
        !isOptionalString(raw.thinkingLevel) ||
        !isOptionalString(raw.sessionId) ||
        (raw.mode !== undefined &&
          raw.mode !== null &&
          (!isString(raw.mode) || !EXECUTION_MODES.has(raw.mode)))
      ) {
        return { ok: false, error: "invalid model_set frame" };
      }
      return {
        ok: true,
        value: {
          type: "model_set",
          provider: raw.provider,
          modelId: raw.modelId,
          ...(typeof raw.thinkingLevel === "string" ? { thinkingLevel: raw.thinkingLevel } : {}),
          ...(typeof raw.mode === "string" ? { mode: raw.mode as ExecutionMode } : {}),
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
        },
      };
    case "history_page":
      if (raw.before !== undefined && raw.before !== null && typeof raw.before !== "number") {
        return { ok: false, error: "invalid history_page.before" };
      }
      if (raw.limit !== undefined && raw.limit !== null && typeof raw.limit !== "number") {
        return { ok: false, error: "invalid history_page.limit" };
      }
      return {
        ok: true,
        value: {
          type: "history_page",
          ...(typeof raw.before === "number" ? { before: raw.before } : {}),
          ...(typeof raw.limit === "number" ? { limit: raw.limit } : {}),
        },
      };
    case "repo_import":
      if (
        !isString(raw.path) ||
        !raw.path.trim() ||
        !isOptionalString(raw.alias) ||
        (raw.activate !== undefined && raw.activate !== null && typeof raw.activate !== "boolean")
      ) {
        return { ok: false, error: "invalid repo_import frame" };
      }
      return {
        ok: true,
        value: {
          type: "repo_import",
          path: raw.path,
          ...(typeof raw.alias === "string" ? { alias: raw.alias } : {}),
          ...(typeof raw.activate === "boolean" ? { activate: raw.activate } : {}),
        },
      };
    case "repo_open":
      if (!isString(raw.idOrPath) || !raw.idOrPath.trim()) {
        return { ok: false, error: "invalid repo_open frame" };
      }
      return { ok: true, value: { type: "repo_open", idOrPath: raw.idOrPath } };
    case "repo_remove":
      if (!isString(raw.id) || !raw.id.trim()) {
        return { ok: false, error: "invalid repo_remove frame" };
      }
      return { ok: true, value: { type: "repo_remove", id: raw.id } };
    case "repo_update":
      if (
        !isString(raw.id) ||
        !raw.id.trim() ||
        !isOptionalString(raw.description) ||
        (raw.aliases !== undefined &&
          raw.aliases !== null &&
          (!Array.isArray(raw.aliases) || !raw.aliases.every((a) => typeof a === "string")))
      ) {
        return { ok: false, error: "invalid repo_update frame" };
      }
      return {
        ok: true,
        value: {
          type: "repo_update",
          id: raw.id,
          ...(Array.isArray(raw.aliases) ? { aliases: raw.aliases as string[] } : {}),
          ...(typeof raw.description === "string" ? { description: raw.description } : {}),
        },
      };
    case "voice_target_set":
      if (!isString(raw.target) || !raw.target.trim()) {
        return { ok: false, error: "invalid voice_target_set frame" };
      }
      return { ok: true, value: { type: "voice_target_set", target: raw.target.trim() } };
    case "session_create":
      if (
        !isString(raw.agentKind) ||
        !raw.agentKind.trim() ||
        !isOptionalString(raw.repoIdOrPath) ||
        !isOptionalString(raw.title) ||
        !isOptionalString(raw.modelId) ||
        !isOptionalString(raw.worktreeName) ||
        !isOptionalString(raw.prompt) ||
        (raw.useWorktree !== undefined &&
          raw.useWorktree !== null &&
          typeof raw.useWorktree !== "boolean")
      ) {
        return { ok: false, error: "invalid session_create frame" };
      }
      return {
        ok: true,
        value: {
          type: "session_create",
          agentKind: raw.agentKind,
          ...(typeof raw.repoIdOrPath === "string" ? { repoIdOrPath: raw.repoIdOrPath } : {}),
          ...(typeof raw.title === "string" ? { title: raw.title } : {}),
          ...(typeof raw.modelId === "string" ? { modelId: raw.modelId } : {}),
          ...(typeof raw.useWorktree === "boolean" ? { useWorktree: raw.useWorktree } : {}),
          ...(typeof raw.worktreeName === "string" ? { worktreeName: raw.worktreeName } : {}),
          ...(typeof raw.prompt === "string" ? { prompt: raw.prompt } : {}),
        },
      };
    case "session_select":
      if (!isString(raw.sessionId) || !raw.sessionId.trim()) {
        return { ok: false, error: "invalid session_select frame" };
      }
      return { ok: true, value: { type: "session_select", sessionId: raw.sessionId } };
    case "session_close":
      if (
        !isString(raw.sessionId) ||
        !raw.sessionId.trim() ||
        (raw.removeWorktree !== undefined &&
          raw.removeWorktree !== null &&
          typeof raw.removeWorktree !== "boolean") ||
        (raw.removeBranch !== undefined &&
          raw.removeBranch !== null &&
          typeof raw.removeBranch !== "boolean")
      ) {
        return { ok: false, error: "invalid session_close frame" };
      }
      return {
        ok: true,
        value: {
          type: "session_close",
          sessionId: raw.sessionId,
          ...(typeof raw.removeWorktree === "boolean"
            ? { removeWorktree: raw.removeWorktree }
            : {}),
          ...(typeof raw.removeBranch === "boolean" ? { removeBranch: raw.removeBranch } : {}),
        },
      };
    case "session_reset":
      if (!isOptionalString(raw.sessionId)) {
        return { ok: false, error: "invalid session_reset frame" };
      }
      return {
        ok: true,
        value: {
          type: "session_reset",
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
        },
      };
    case "session_compact":
      if (!isOptionalString(raw.sessionId)) {
        return { ok: false, error: "invalid session_compact frame" };
      }
      return {
        ok: true,
        value: {
          type: "session_compact",
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
        },
      };
    case "agent_set_default":
      if (!isString(raw.agentKind) || !raw.agentKind.trim() || !isOptionalString(raw.modelId)) {
        return { ok: false, error: "invalid agent_set_default frame" };
      }
      return {
        ok: true,
        value: {
          type: "agent_set_default",
          agentKind: raw.agentKind,
          ...(typeof raw.modelId === "string" ? { modelId: raw.modelId } : {}),
        },
      };
    case "worktree_diff":
      if (!isOptionalString(raw.sessionId) || !isOptionalString(raw.taskId)) {
        return { ok: false, error: "invalid worktree_diff frame" };
      }
      return {
        ok: true,
        value: {
          type: "worktree_diff",
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
          ...(typeof raw.taskId === "string" ? { taskId: raw.taskId } : {}),
        },
      };
    case "worktree_feedback":
      if (
        !isString(raw.comment) ||
        !raw.comment.trim() ||
        !isOptionalString(raw.sessionId) ||
        !isOptionalString(raw.taskId) ||
        !isOptionalString(raw.filePath)
      ) {
        return { ok: false, error: "invalid worktree_feedback frame" };
      }
      return {
        ok: true,
        value: {
          type: "worktree_feedback",
          comment: raw.comment,
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
          ...(typeof raw.taskId === "string" ? { taskId: raw.taskId } : {}),
          ...(typeof raw.filePath === "string" ? { filePath: raw.filePath } : {}),
        },
      };
    case "worktree_ship":
      if (
        !isString(raw.action) ||
        !SHIP_ACTIONS.has(raw.action) ||
        !isOptionalString(raw.sessionId) ||
        !isOptionalString(raw.taskId) ||
        !isOptionalString(raw.message) ||
        !isOptionalString(raw.title) ||
        !isOptionalString(raw.body)
      ) {
        return { ok: false, error: "invalid worktree_ship frame" };
      }
      return {
        ok: true,
        value: {
          type: "worktree_ship",
          action: raw.action as ShipAction,
          ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
          ...(typeof raw.taskId === "string" ? { taskId: raw.taskId } : {}),
          ...(typeof raw.message === "string" ? { message: raw.message } : {}),
          ...(typeof raw.title === "string" ? { title: raw.title } : {}),
          ...(typeof raw.body === "string" ? { body: raw.body } : {}),
        },
      };
    case "voice_config":
      if (
        !isOptionalString(raw.ttsProvider) ||
        (raw.muted !== undefined && raw.muted !== null && typeof raw.muted !== "boolean")
      ) {
        return { ok: false, error: "invalid voice_config frame" };
      }
      return {
        ok: true,
        value: {
          type: "voice_config",
          ...(typeof raw.ttsProvider === "string" ? { ttsProvider: raw.ttsProvider } : {}),
          ...(typeof raw.muted === "boolean" ? { muted: raw.muted } : {}),
        },
      };
    default:
      return { ok: false, error: `unknown client command type '${raw.type}'` };
  }
}

export function parseVoiceClientFrame(raw: unknown): ValidationResult<VoiceClientFrame> {
  if (!isObject(raw) || !isString(raw.type)) {
    return { ok: false, error: "expected JSON object with string 'type'" };
  }
  switch (raw.type) {
    case "hello":
      if (
        !isString(raw.token) ||
        !isString(raw.client) ||
        !CLIENT_KINDS.has(raw.client) ||
        !isString(raw.mode) ||
        !VOICE_MODES.has(raw.mode)
      ) {
        return { ok: false, error: "invalid voice hello frame" };
      }
      return {
        ok: true,
        value: {
          type: "hello",
          token: raw.token,
          client: raw.client as ClientKind,
          mode: raw.mode as VoiceMode,
        },
      };
    case "ptt_start":
      return { ok: true, value: { type: "ptt_start" } };
    case "ptt_end":
      return { ok: true, value: { type: "ptt_end" } };
    case "interrupt":
      if (
        raw.playedMs !== undefined &&
        raw.playedMs !== null &&
        (typeof raw.playedMs !== "number" || !Number.isFinite(raw.playedMs) || raw.playedMs < 0)
      ) {
        return { ok: false, error: "invalid interrupt.playedMs" };
      }
      return {
        ok: true,
        value: {
          type: "interrupt",
          ...(typeof raw.playedMs === "number" ? { playedMs: raw.playedMs } : {}),
        },
      };
    case "commit":
      return { ok: true, value: { type: "commit" } };
    case "playback_done":
      return { ok: true, value: { type: "playback_done" } };
    default:
      return { ok: false, error: `unknown voice client frame type '${raw.type}'` };
  }
}
