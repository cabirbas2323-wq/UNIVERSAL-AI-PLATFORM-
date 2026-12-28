import { randomUUID } from "node:crypto";
import { AccessDeniedError, ConflictError, NotFoundError, PlatformError, ValidationError } from "./models.js";
import { requiredText, type InMemoryPlatformStore } from "./store.js";

type TaskState = "offered" | "accepted" | "completed" | "declined" | "withdrawn";
type Decision = "accept" | "decline" | "complete" | "withdraw";

interface TaskHandoff {
  taskId: string;
  roomId: string;
  senderSessionId: string;
  recipientSessionId: string;
  body: string;
  result?: string;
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

  constructor(
    private readonly store: InMemoryPlatformStore,
    private readonly assertAvailable: (sessionId: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  revoke(sessionId: string): void {
    for (const [id, { task }] of this.#tasks) if (this.#other(task, sessionId)) this.#tasks.delete(id);
  }

  #expire(): void {
    const now = this.now();
    for (const [id, { task, authorityRevision }] of this.#tasks) {
      // An asynchronous provider failure or direct store mutation may bypass
      // HTTP revocation hooks. Never resurrect body/result after re-opt-in.
      if (task.expiresAt <= now ||
          this.store.captureHandoffAuthorityRevision(task.senderSessionId, task.recipientSessionId) !== authorityRevision) {
        this.#tasks.delete(id);
      }
    }
    for (const [key, record] of this.#requestKeys) {
      if (record.expiresAt <= now) this.#requestKeys.delete(key);
    }
  }

  #check(senderId: string, recipientId: string, actor: string, body: string) {
    const scope = this.store.validateAgentMessage(senderId, recipientId, actor, body);
    this.assertAvailable(scope.senderSessionId);
    this.assertAvailable(scope.recipientSessionId);
    return scope;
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
        return { task: { ...prior }, created: false };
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
    return { task: { ...task }, created: true };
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
        tasks.push({ ...task });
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
    const session = this.store.getAgentSession(sessionId, actor);
    if (session.ownerUserId !== actor) throw new AccessDeniedError("Only the session owner can act on a handoff.");
    this.#expire();
    const stored = this.#tasks.get(requiredText("task_id", rawId, 128));
    const task = stored?.task;
    const other = task && this.#other(task, session.sessionId);
    if (!other || !task || !stored) throw new NotFoundError("Task handoff is unavailable.");
    this.#check(session.sessionId, other, actor, task.body);

    let state: TaskState;
    if (decision === "withdraw") {
      if (session.sessionId !== task.senderSessionId) throw new AccessDeniedError("Only the sender can withdraw a task.");
      if (task.state !== "offered" && task.state !== "accepted") throw new ConflictError("The task cannot be withdrawn.");
      state = "withdrawn";
    } else if (decision === "accept" || decision === "decline" || decision === "complete") {
      if (session.sessionId !== task.recipientSessionId) throw new AccessDeniedError("Only the recipient can respond to a task.");
      if (decision === "complete") {
        if (task.state !== "accepted") throw new ConflictError("The task must be accepted before completion.");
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
    return { ...updated };
  }
}
