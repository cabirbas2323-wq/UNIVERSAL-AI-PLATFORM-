export type PersistedHandoffExecutionStatus = "reserved" | "running" | "completed" | "cancelled" | "unverified" | "revoked";

/** Durable idempotency metadata only. Handoff body and provider response are never persisted here. */
export interface PersistedHandoffExecution {
  taskId: string;
  roomId: string;
  senderSessionId: string;
  recipientSessionId: string;
  recipientOwnerUserId: string;
  clientRequestId: string;
  status: PersistedHandoffExecutionStatus;
  promptRunId: string | null;
  cancelRequested: boolean;
  stopReason: string | null;
  expiresAt: number;
}

export interface HandoffExecutionLedger {
  reserveHandoffExecution(record: Omit<PersistedHandoffExecution, "status" | "promptRunId" | "cancelRequested" | "stopReason">): boolean;
  attachHandoffPromptRun(taskId: string, clientRequestId: string, promptRunId: string): void;
  markHandoffCancellationRequested(taskId: string, clientRequestId: string, promptRunId: string): void;
  finishHandoffExecution(taskId: string, clientRequestId: string, result: {
    status: "completed" | "cancelled"; promptRunId: string; stopReason: string; cancelRequested: boolean;
  }): void;
  failHandoffExecution(taskId: string, clientRequestId: string): void;
  revokeHandoffExecution(taskId: string): void;
  revokeHandoffExecutionsForSession(sessionId: string): void;
  readHandoffExecution(taskId: string): PersistedHandoffExecution | null;
}
