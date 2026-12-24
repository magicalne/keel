/**
 * Runtime-agnostic DurableRuntime SPI.
 * `@keel/core` never imports pi-durable directly — any durable engine
 * (pi-durable, custom SQLite FSM, Cloudflare DO, Temporal) implements this SPI.
 */

export type DurableEvent =
  | { type: "run_start"; sessionId: string }
  | { type: "text_delta"; sessionId: string; messageId: string; delta: string }
  | { type: "message_final"; sessionId: string; messageId: string; text: string }
  | {
      type: "tool_start";
      sessionId: string;
      callId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool_end";
      sessionId: string;
      callId: string;
      toolName: string;
      isError: boolean;
      summary?: string;
    }
  | {
      type: "waiting_signal";
      sessionId: string;
      callId: string;
      toolName: string;
      signalKey: string;
    }
  | { type: "run_end"; sessionId: string }
  | { type: "error"; sessionId: string; message: string };

export interface DurableSubmitInput {
  content: string;
  requestId: string;
  whenBusy?: "steer" | "followUp" | "reject";
  metadata?: Record<string, unknown>;
}

export interface DurableSubmitResult {
  submissionId: string;
  wait(): Promise<{ status: "done" | "unanswered"; reason?: string }>;
}

export type DurableSignalStatus = "delivered" | "duplicate" | "invalid" | "closed" | "not_found";

export type BeforeToolDecision =
  | { action: "allow"; args?: Record<string, unknown> }
  | { action: "deny"; reason: string }
  | { action: "sleep"; signalKey: string; timeoutMs?: number };

export type BeforeToolHook = (call: {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  sessionId: string;
  signalValue?: unknown;
}) => Promise<BeforeToolDecision>;

export interface DurableRuntime {
  open(): Promise<void>;
  resume(): void;
  close(): Promise<void>;
  submit(sessionId: string, input: DurableSubmitInput): Promise<DurableSubmitResult>;
  signal(key: string, payload: Record<string, unknown>): Promise<{ status: DurableSignalStatus }>;
  abort(sessionId: string): Promise<void>;
  compact?(sessionId: string): Promise<void>;
  reset(sessionId: string): Promise<void>;
  configure(
    sessionId: string,
    opts: {
      model?: { provider: string; modelId: string };
      thinkingLevel?: string;
      instructions?: string;
    },
  ): Promise<void>;
  watchEvents(sessionId: string, listener: (event: DurableEvent) => void): () => void;
  registerBeforeToolHook(hook: BeforeToolHook): void;
}
