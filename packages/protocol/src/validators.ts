import type {
  ApprovalDecision,
  BoardEntryKind,
  ClientCommand,
  ClientKind,
  LodLevel,
  MessageSource,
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
        !isOptionalString(raw.targetTaskId)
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
        },
      };
    case "abort":
      if (!isOptionalString(raw.taskId)) return { ok: false, error: "invalid abort frame" };
      return {
        ok: true,
        value: { type: "abort", ...(typeof raw.taskId === "string" ? { taskId: raw.taskId } : {}) },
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
        !isOptionalString(raw.thinkingLevel)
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
      return { ok: true, value: { type: "interrupt" } };
    case "playback_done":
      return { ok: true, value: { type: "playback_done" } };
    default:
      return { ok: false, error: `unknown voice client frame type '${raw.type}'` };
  }
}
