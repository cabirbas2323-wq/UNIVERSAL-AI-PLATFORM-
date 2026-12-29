import { randomUUID } from "node:crypto";
import { AccessDeniedError, ConflictError, NotFoundError, PlatformError, RoomRole, ValidationError } from "./models.js";
import { requiredText, type InMemoryPlatformStore } from "./store.js";
import type { HandoffExecutionLedger, PersistedHandoffExecution } from "./handoff-execution-ledger.js";
import { isAcpStopReason } from "../adapters/acp-stop-reason.js";

type TaskState = "offered" | "accepted" | "completed" | "declined" | "withdrawn" | "cancelled" | "unverified";
type Decision = "accept" | "decline" | "complete" | "withdraw";
type ExecutionState = "running" | "completed" | "cancelled" | "unverified";

interface HandoffExecution {
  clientRequestId: string;
  status: ExecutionState;
  promptRunId?: string;
  cancelRequested?: boolean;
  stopReason?: string;
  resultTruncated?: true;
}

interface TaskHandoff {
  taskId: string;
  roomId: string;
  senderSessionId: string;
  recipientSessionId: string;
  body: string;
  result?: string;
  execution?: HandoffExecution;
  state: TaskState;
  expiresAt: number;
}

interface CapacityScope {
  senderOwnerUserId: string;
  roomId: string;
}

interface StoredHandoff extends CapacityScope {
  task: TaskHandoff;
  authorityRevision: string;
}

const MAX_TASKS = 256;
const TTL_MS = 30 * 60_000;
const MAX_REQUEST_KEYS = MAX_TASKS;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isUuidV4(value: unknown): value is string {
  return typeof value === "string" && UUID_V4.test(value);
}
// Scope limits protect unrelated users/rooms without evicting existing proof.
// They apply separately to retained tasks and retry markers (including revoked
// markers) and are deliberately charged to the originating owner, not receiver.
const MAX_PER_SENDER_OWNER = 64;
const MAX_PER_ROOM = 128;

interface RequestKeyRecord extends CapacityScope {
  taskId: string;
  expiresAt: number;
}

/** Local, temporary handoff queue. Operations are synchronous and never invoke an agent. */
export class TaskHandoffQueue {
  readonly #tasks = new Map<string, StoredHandoff>();
  // Separate, bounded retry markers survive a revocation until their original
  // expiry. A revoked offer must not silently reappear on a delayed retry.
  // Markers contain no body, result, recipient data, or credentials. They keep
  // only local originating scope, task identity and expiry for bounded fairness.
  readonly #requestKeys = new Map<string, RequestKeyRecord>();
  // Storage errors must not undo process-local revocation. Mark pending
  // durable revocations without retaining task text, and never evict a live
  // marker just to regain capacity. A session-wide retry blocks new handoffs
  // in that scope so it cannot accidentally revoke newly authorized work.
  readonly #pendingTaskRevocations = new Map<string, number>();
  readonly #pendingSessionRevocations = new Map<string, number>();
  #revocationOverflowUntil = 0;

  constructor(
    private readonly store: InMemoryPlatformStore,
    private readonly assertAvailable: (sessionId: string) => void,
    private readonly now: () => number = Date.now,
    private readonly cancelExecution?: (task: Readonly<TaskHandoff>) => void,
    private readonly executionLedger?: HandoffExecutionLedger,
  ) {}

  revoke(sessionId: string): void {
    // Install the receipt fence before calling any reentrant cancel callback.
    if (this.executionLedger) {
      this.#rememberRevocation(this.#pendingSessionRevocations, sessionId, this.now() + TTL_MS, MAX_TASKS * 2);
    }
    // Hide the task and close its active prompt before storage can fail.
    this.#suppressSessionTasks(sessionId);
    try {
      this.executionLedger?.revokeHandoffExecutionsForSession(sessionId);
      this.#pendingSessionRevocations.delete(sessionId);
    } catch {
      this.#rememberRevocation(this.#pendingSessionRevocations, sessionId, this.now() + TTL_MS, MAX_TASKS * 2);
      throw new PlatformError("Handoff revocation cleanup is unresolved; retry revoking consent.", 503);
    }
  }

  /** Explicit consent transaction already committed or left a store-local
   * withdrawal fence. Do not issue a separate durable write after rollback. */
  suppressConsentWithdrawal(sessionId: string, committed: boolean): void {
    this.#suppressSessionTasks(sessionId);
    if (committed) this.#pendingSessionRevocations.delete(sessionId);
  }

  #suppressSessionTasks(sessionId: string): void {
    for (const [id, { task }] of this.#tasks) if (this.#other(task, sessionId)) {
      this.#tasks.delete(id);
      if (task.execution?.status === "running") this.#cancelExecution(task);
    }
  }

  #rememberRevocation(markers: Map<string, number>, id: string, expiresAt: number, limit: number): void {
    const now = this.now();
    if (expiresAt <= now) return;
    if (markers.size >= limit) {
      for (const [key, expiry] of markers) if (expiry <= now) markers.delete(key);
    }
    const previous = markers.get(id);
    if (previous !== undefined || markers.size < limit) {
      markers.set(id, Math.max(previous ?? 0, expiresAt));
    } else {
      // All affected durable tickets have bounded lifetimes. If a storage
      // outage exhausts marker capacity, deny receipt access and new work
      // instead of dropping proof of an outstanding revocation.
      this.#revocationOverflowUntil = Math.max(this.#revocationOverflowUntil, expiresAt);
    }
  }

  #pendingSessionRevocation(sessionId: string): boolean {
    return (this.#pendingSessionRevocations.get(sessionId) ?? 0) > this.now();
  }

  #cancelExecution(task: Readonly<TaskHandoff>): void {
    try { this.cancelExecution?.(task); } catch {
      // Consent and task revocation must commit even if provider cancellation
      // is no longer possible. The in-flight result is still suppressed below.
    }
  }

  #expire(): void {
    const now = this.now();
    for (const [id, { task, authorityRevision }] of this.#tasks) {
      if (this.store.hasPendingMessagingWithdrawal(task.senderSessionId) ||
          this.store.hasPendingMessagingWithdrawal(task.recipientSessionId)) {
        // A direct store caller may not have invoked route cleanup. Hide and
        // cancel locally, but preserve the explicit transaction's rollback.
        this.#tasks.delete(id);
        if (task.execution?.status === "running") this.#cancelExecution(task);
        continue;
      }
      // An asynchronous provider failure or direct store mutation may bypass
      // HTTP revocation hooks. Never resurrect body/result after re-opt-in.
      if (task.expiresAt <= now ||
          this.store.captureHandoffAuthorityRevision(task.senderSessionId, task.recipientSessionId) !== authorityRevision) {
        if (this.executionLedger) this.#rememberRevocation(this.#pendingTaskRevocations, id, task.expiresAt, MAX_TASKS);
        this.#tasks.delete(id);
        if (task.execution?.status === "running") this.#cancelExecution(task);
        try {
          this.executionLedger?.revokeHandoffExecution(task.taskId);
          this.#pendingTaskRevocations.delete(id);
        } catch {
          // Unrelated tasks must remain usable during a targeted ledger
          // failure. The exact revoked receipt stays inaccessible and its
          // durable tombstone may be retried on a later receipt read.
          this.#rememberRevocation(this.#pendingTaskRevocations, id, task.expiresAt, MAX_TASKS);
        }
      }
    }
    for (const [key, record] of this.#requestKeys) {
      if (record.expiresAt <= now) this.#requestKeys.delete(key);
    }
    for (const markers of [this.#pendingTaskRevocations, this.#pendingSessionRevocations]) {
      for (const [id, expiry] of markers) if (expiry <= now) markers.delete(id);
    }
  }

  #check(senderId: string, recipientId: string, actor: string, body: string) {
    const scope = this.store.validateAgentMessage(senderId, recipientId, actor, body);
    this.assertAvailable(scope.senderSessionId);
    this.assertAvailable(scope.recipientSessionId);
    if (this.#revocationOverflowUntil > this.now() || this.#pendingSessionRevocation(scope.senderSessionId) ||
        this.#pendingSessionRevocation(scope.recipientSessionId)) {
      throw new PlatformError("Handoff revocation cleanup is unresolved; retry revoking consent.", 503);
    }
    return scope;
  }

  #copy(task: TaskHandoff): TaskHandoff {
    return { ...task, ...(task.execution ? { execution: { ...task.execution } } : {}) };
  }

  #publicExecution(record: PersistedHandoffExecution, local?: HandoffExecution): { taskId: string; status: "running" | "completed" | "cancelled" | "unverified";
    clientRequestId: string; promptRunId?: string; cancelRequested: boolean; stopReason?: string; expiresAt: number } {
    if (!isUuidV4(record.clientRequestId)) throw new NotFoundError("Handoff execution is unavailable.");
    const promptRunId = isUuidV4(record.promptRunId) ? record.promptRunId : undefined;
    let status: "running" | "completed" | "cancelled" | "unverified" =
      record.status === "reserved" || record.status === "revoked" ? "unverified" : record.status;
    const terminal = status === "completed" || status === "cancelled";
    if (local?.status === "unverified" ||
        (status === "running" && !promptRunId) ||
        (terminal && (!promptRunId || !isAcpStopReason(record.stopReason) ||
          (status === "cancelled") !== (record.stopReason === "cancelled")))) status = "unverified";
    // Older versions could store arbitrary provider reason text. Do not
    // project it, or a false completed/cancelled outcome, on read.
    const stopReason = (status === "completed" || status === "cancelled") && isAcpStopReason(record.stopReason)
      ? record.stopReason : undefined;
    return { taskId: record.taskId, status,
      clientRequestId: record.clientRequestId, promptRunId,
      cancelRequested: record.cancelRequested || local?.cancelRequested === true, stopReason, expiresAt: record.expiresAt };
  }

  readExecutionRecord(sessionId: string, actor: string, rawId: string) {
    const session = this.store.getAgentSession(sessionId, actor);
    if (session.ownerUserId !== actor) throw new AccessDeniedError("Only the session owner can read a handoff execution.");
    const id = requiredText("task_id", rawId, 128);
    this.#expire();
    if (this.#revocationOverflowUntil > this.now() || this.#pendingSessionRevocation(session.sessionId) ||
        this.store.hasPendingMessagingWithdrawal(session.sessionId)) {
      throw new NotFoundError("Handoff execution is unavailable.");
    }
    if ((this.#pendingTaskRevocations.get(id) ?? 0) > this.now()) {
      // Retry only this exact tombstone. Never reveal the stale record,
      // even if durable revocation fails again or finally succeeds.
      try {
        this.executionLedger?.revokeHandoffExecution(id);
        this.#pendingTaskRevocations.delete(id);
      } catch {}
      throw new NotFoundError("Handoff execution is unavailable.");
    }
    const record = this.executionLedger?.readHandoffExecution(id);
    if (!record || record.status === "revoked" || record.expiresAt <= this.now() ||
        record.recipientSessionId !== session.sessionId || record.recipientOwnerUserId !== actor ||
        record.roomId !== session.roomId || this.#pendingSessionRevocation(record.senderSessionId) ||
        this.store.hasPendingMessagingWithdrawal(record.senderSessionId)) {
      throw new NotFoundError("Handoff execution is unavailable.");
    }
    const sender = this.store.getSessionInternal(record.senderSessionId);
    if (!sender || sender.roomId !== session.roomId) throw new NotFoundError("Handoff execution is unavailable.");
    this.store.requireRoomRole(session.roomId, actor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    this.store.requireRoomRole(session.roomId, sender.ownerUserId, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    const live = this.#tasks.get(id)?.task;
    if (live) {
      // A receipt for a live local task has the same consent and stop fences
      // as its body/result. An authorized prior-process receipt may still be
      // recovered as metadata when the temporary local queue is absent.
      try { this.#check(session.sessionId, sender.sessionId, actor, live.body); }
      catch { throw new NotFoundError("Handoff execution is unavailable."); }
      if (live.execution && live.execution.clientRequestId !== record.clientRequestId) {
        throw new NotFoundError("Handoff execution is unavailable.");
      }
      if (live.execution?.status === "unverified" && (record.status === "reserved" || record.status === "running")) {
        // The local outcome is already unverified even though its first
        // terminal ledger write failed. Retry idempotently without exposing
        // a stale running state or starting another provider call.
        try { this.executionLedger?.failHandoffExecution(id, record.clientRequestId); } catch {}
      }
    }
    return this.#publicExecution(record, live?.execution);
  }

  #ownedTask(sessionId: string, actor: string, rawId: string): { task: TaskHandoff; stored: StoredHandoff; other: string } {
    const session = this.store.getAgentSession(sessionId, actor);
    if (session.ownerUserId !== actor) throw new AccessDeniedError("Only the session owner can act on a handoff.");
    this.#expire();
    const stored = this.#tasks.get(requiredText("task_id", rawId, 128));
    const task = stored?.task;
    const other = task && this.#other(task, session.sessionId);
    if (!task || !stored || !other) throw new NotFoundError("Task handoff is unavailable.");
    this.#check(session.sessionId, other, actor, task.body);
    return { task, stored, other };
  }

  #assertCapacity(entries: ReadonlyMap<string, CapacityScope>, globalLimit: number, scope: CapacityScope, error: string): void {
    if (entries.size >= globalLimit) throw new PlatformError(error, 429);
    let ownerCount = 0;
    let roomCount = 0;
    for (const entry of entries.values()) {
      if (entry.senderOwnerUserId === scope.senderOwnerUserId) ownerCount++;
      if (entry.roomId === scope.roomId) roomCount++;
      if (ownerCount >= MAX_PER_SENDER_OWNER || roomCount >= MAX_PER_ROOM) {
        // Identical error regardless of global, owner or room limit; never expose
        // private identifiers, counts, task state or peer existence here.
        throw new PlatformError(error, 429);
      }
    }
  }

  offer(senderId: string, recipientId: string, actor: string, body: string, rawKey?: unknown) {
    // Always revalidate ownership, current room role, opt-in and session state
    // even for a retry. A key must never replay data after consent is lost.
    const scope = this.#check(senderId, recipientId, actor, body);
    this.#expire();
    const key = rawKey === undefined ? undefined : requiredText("idempotency_key", rawKey, 128);
    const capacityScope = { senderOwnerUserId: actor.trim(), roomId: scope.roomId };
    const scopedKey = key === undefined ? undefined : JSON.stringify([scope.senderSessionId, key]);
    if (scopedKey !== undefined) {
      const record = this.#requestKeys.get(scopedKey);
      if (record) {
        const prior = this.#tasks.get(record.taskId)?.task;
        if (!prior) throw new ConflictError("This task request is no longer available; use a new key for a deliberate new offer.");
        if (prior.recipientSessionId !== scope.recipientSessionId || prior.roomId !== scope.roomId || prior.body !== scope.body) {
          throw new ConflictError("The idempotency key was already used for a different task.");
        }
        return { task: this.#copy(prior), created: false };
      }
      this.#assertCapacity(this.#requestKeys, MAX_REQUEST_KEYS, capacityScope, "Local task retry key capacity is full.");
    }
    this.#assertCapacity(this.#tasks, MAX_TASKS, capacityScope, "Local task handoff queue is full.");
    const task: TaskHandoff = { ...scope, taskId: randomUUID(), state: "offered", expiresAt: this.now() + TTL_MS };
    const authorityRevision = this.store.captureHandoffAuthorityRevision(task.senderSessionId, task.recipientSessionId);
    if (authorityRevision === null) throw new NotFoundError("Task handoff is unavailable.");
    this.#tasks.set(task.taskId, { ...capacityScope, task, authorityRevision });
    if (scopedKey !== undefined) {
      this.#requestKeys.set(scopedKey, { ...capacityScope, taskId: task.taskId, expiresAt: task.expiresAt });
    }
    return { task: this.#copy(task), created: true };
  }

  list(sessionId: string, actor: string) {
    const session = this.store.getAgentSession(sessionId, actor);
    if (session.ownerUserId !== actor) throw new AccessDeniedError("Task handoffs are private to session owners.");
    this.#expire();
    const tasks: TaskHandoff[] = [];
    for (const { task } of this.#tasks.values()) {
      const other = this.#other(task, session.sessionId);
      if (!other) continue;
      try {
        this.#check(session.sessionId, other, actor, task.body);
        tasks.push(this.#copy(task));
      } catch (error) {
        if (!(error instanceof PlatformError) || ![403, 404, 409].includes(error.statusCode)) throw error;
      }
    }
    return tasks;
  }

  #other(task: TaskHandoff, sessionId: string) {
    if (task.senderSessionId === sessionId) return task.recipientSessionId;
    if (task.recipientSessionId === sessionId) return task.senderSessionId;
    return undefined;
  }

  decide(sessionId: string, actor: string, rawId: string, decision: Decision, result?: string) {
    const { task, stored, other } = this.#ownedTask(sessionId, actor, rawId);
    const session = this.store.getAgentSession(sessionId, actor);

    let state: TaskState;
    if (decision === "withdraw") {
      if (session.sessionId !== task.senderSessionId) throw new AccessDeniedError("Only the sender can withdraw a task.");
      if (task.state !== "offered" && task.state !== "accepted" || task.execution) throw new ConflictError("The task cannot be withdrawn.");
      state = "withdrawn";
    } else if (decision === "accept" || decision === "decline" || decision === "complete") {
      if (session.sessionId !== task.recipientSessionId) throw new AccessDeniedError("Only the recipient can respond to a task.");
      if (decision === "complete") {
        if (task.state !== "accepted" || task.execution) throw new ConflictError("The task must be accepted and not running before completion.");
        state = "completed";
      } else {
        if (task.state !== "offered") throw new ConflictError("The task is no longer awaiting acceptance.");
        state = decision === "accept" ? "accepted" : "declined";
      }
    } else {
      throw new ValidationError("Unknown task decision.");
    }
    if (decision !== "complete" && result !== undefined) throw new ValidationError("Results are valid only on completion.");
    const updated = {
      ...task, state,
      ...(decision === "complete" ? { result: requiredText("result", result, 4000) } : {}),
    };
    this.#tasks.set(task.taskId, { ...stored, task: updated });
    return this.#copy(updated);
  }

  beginExecution(sessionId: string, actor: string, rawId: string, expectedBody: string, clientRequestId: string) {
    let task: TaskHandoff;
    try {
      task = this.#ownedTask(sessionId, actor, rawId).task;
    } catch (error) {
      if (error instanceof NotFoundError && this.executionLedger) {
        try {
          const prior = this.readExecutionRecord(sessionId, actor, rawId);
          throw new ConflictError(`Prior handoff execution is ${prior.status}; automatic retry is blocked.`);
        } catch (recordError) {
          if (recordError instanceof ConflictError) throw recordError;
        }
      }
      throw error;
    }
    if (sessionId.trim() !== task.recipientSessionId) throw new AccessDeniedError("Only the recipient can execute a handoff.");
    const body = requiredText("expected_body", expectedBody, 4_000);
    if (body !== task.body) throw new ConflictError("The selected handoff content no longer matches the accepted task.");
    const requestId = requiredText("client_request_id", clientRequestId, 64);
    if (!isUuidV4(requestId)) {
      throw new ValidationError("client_request_id must be a UUID v4.");
    }
    if (task.execution) {
      if (task.execution.clientRequestId !== requestId) throw new ConflictError("This handoff already has an execution request.");
      return { task: this.#copy(task), created: false };
    }
    if (task.state !== "accepted") throw new ConflictError("Only an accepted handoff can be executed.");
    if (this.executionLedger) {
      const recipient = this.store.getSessionInternal(task.recipientSessionId);
      if (!recipient) throw new NotFoundError("Task handoff is unavailable.");
      const created = this.executionLedger.reserveHandoffExecution({ taskId: task.taskId, roomId: task.roomId,
        senderSessionId: task.senderSessionId, recipientSessionId: task.recipientSessionId,
        recipientOwnerUserId: recipient.ownerUserId, clientRequestId: requestId, expiresAt: task.expiresAt });
      if (!created) throw new ConflictError("A prior durable execution record prevents another ACP prompt.");
    }
    task.execution = { clientRequestId: requestId, status: "running", cancelRequested: false };
    return { task: this.#copy(task), created: true };
  }

  attachPromptRun(sessionId: string, actor: string, rawId: string, clientRequestId: string, promptRunId: string): TaskHandoff {
    const { task } = this.#ownedTask(sessionId, actor, rawId);
    if (sessionId.trim() !== task.recipientSessionId) throw new AccessDeniedError("Only the recipient can attach a handoff execution.");
    if (task.state !== "accepted" || task.execution?.status !== "running" || task.execution.clientRequestId !== clientRequestId) {
      throw new ConflictError("The handoff execution is no longer current.");
    }
    if (!isUuidV4(promptRunId)) throw new ValidationError("prompt_run_id must be a UUID v4.");
    if (task.execution.promptRunId && task.execution.promptRunId !== promptRunId) throw new ConflictError("The handoff prompt is already attached.");
    try {
      this.executionLedger?.attachHandoffPromptRun(task.taskId, clientRequestId, promptRunId);
    } catch {
      // The ACP call may already have been dispatched. Do not leave a
      // falsely live or retryable queue entry merely because attachment
      // persistence failed. Suppress any later outcome and cancel if possible.
      try { this.#markUnverified(task); } catch {}
      throw new PlatformError("The handoff prompt could not be durably correlated; outcome is unverified.", 503);
    }
    task.execution.promptRunId = promptRunId;
    return this.#copy(task);
  }

  executionCancellationTarget(sessionId: string, actor: string, rawId: string): { task: TaskHandoff; promptRunId: string; clientRequestId: string } {
    const { task } = this.#ownedTask(sessionId, actor, rawId);
    if (sessionId.trim() !== task.recipientSessionId) throw new AccessDeniedError("Only the recipient can cancel a handoff execution.");
    const execution = task.execution;
    if (task.state !== "accepted" || execution?.status !== "running" || !execution.promptRunId) {
      throw new ConflictError("The handoff has no matching active execution.");
    }
    return { task: this.#copy(task), promptRunId: execution.promptRunId, clientRequestId: execution.clientRequestId };
  }

  markExecutionCancellationRequested(sessionId: string, actor: string, rawId: string,
    clientRequestId: string, promptRunId: string): TaskHandoff {
    const { task } = this.#ownedTask(sessionId, actor, rawId);
    const execution = task.execution;
    if (sessionId.trim() !== task.recipientSessionId || task.state !== "accepted" || execution?.status !== "running" ||
        execution.clientRequestId !== clientRequestId || execution.promptRunId !== promptRunId) {
      throw new ConflictError("The handoff execution is no longer current.");
    }
    execution.cancelRequested = true;
    this.executionLedger?.markHandoffCancellationRequested(task.taskId, clientRequestId, promptRunId);
    return this.#copy(task);
  }

  finishExecution(sessionId: string, actor: string, rawId: string, clientRequestId: string,
    outcome: { promptRunId: string; stopReason: string; response: string; cancelRequested: boolean }): TaskHandoff {
    const { task } = this.#ownedTask(sessionId, actor, rawId);
    const execution = task.execution;
    if (sessionId.trim() !== task.recipientSessionId || task.state !== "accepted" || execution?.status !== "running" ||
        execution.clientRequestId !== clientRequestId) throw new ConflictError("The handoff execution is no longer current.");
    // Validate every provider outcome field before writing terminal metadata.
    // A stop reason is an enum, not an arbitrary model-supplied text field.
    if (!outcome || !isUuidV4(execution.promptRunId) || outcome.promptRunId !== execution.promptRunId ||
        !isAcpStopReason(outcome.stopReason) || typeof outcome.response !== "string" || typeof outcome.cancelRequested !== "boolean") {
      throw new ConflictError("The handoff execution outcome is not verified.");
    }
    this.executionLedger?.finishHandoffExecution(task.taskId, clientRequestId, {
      status: outcome.stopReason === "cancelled" ? "cancelled" : "completed",
      promptRunId: execution.promptRunId, stopReason: outcome.stopReason,
      cancelRequested: outcome.cancelRequested || execution.cancelRequested === true,
    });
    execution.stopReason = outcome.stopReason;
    execution.cancelRequested = outcome.cancelRequested || execution.cancelRequested === true;
    if (execution.stopReason === "cancelled") {
      execution.status = "cancelled";
      task.state = "cancelled";
    } else {
      execution.status = "completed";
      task.state = "completed";
      if (outcome.response.length > 4_000) execution.resultTruncated = true;
      task.result = outcome.response.slice(0, 4_000);
    }
    return this.#copy(task);
  }

  failExecution(sessionId: string, actor: string, rawId: string, clientRequestId: string): TaskHandoff | null {
    try {
      const { task } = this.#ownedTask(sessionId, actor, rawId);
      if (sessionId.trim() !== task.recipientSessionId || task.state !== "accepted" || task.execution?.status !== "running" ||
          task.execution.clientRequestId !== clientRequestId) return null;
      this.#markUnverified(task);
      return this.#copy(task);
    } catch (error) {
      if (error instanceof PlatformError && [403, 404, 409].includes(error.statusCode)) return null;
      throw error;
    }
  }

  #markUnverified(task: TaskHandoff): void {
    const execution = task.execution;
    if (!execution || execution.status !== "running") return;
    const active = this.#copy(task);
    // Retire the task locally and attempt cancellation before persisting an
    // uncertainty marker. Retrying storage cannot restart the ACP call.
    execution.status = "unverified";
    task.state = "unverified";
    this.#cancelExecution(active);
    try { this.executionLedger?.failHandoffExecution(task.taskId, execution.clientRequestId); }
    catch { throw new PlatformError("Handoff outcome is unverified; durable cleanup is unresolved.", 503); }
  }

}
