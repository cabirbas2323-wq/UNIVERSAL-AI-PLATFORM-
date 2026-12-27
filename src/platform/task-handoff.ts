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

const MAX_TASKS = 256;
const TTL_MS = 30 * 60_000;

/** Local, temporary handoff queue. Operations are synchronous and never invoke an agent. */
export class TaskHandoffQueue {
  readonly #tasks = new Map<string, TaskHandoff>();

  constructor(
    private readonly store: InMemoryPlatformStore,
    private readonly assertAvailable: (sessionId: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  revoke(sessionId: string): void {
    for (const [id, task] of this.#tasks) if (this.#other(task, sessionId)) this.#tasks.delete(id);
  }

  #expire(): void {
    const now = this.now();
    for (const [id, task] of this.#tasks) if (task.expiresAt <= now) this.#tasks.delete(id);
  }

  #check(senderId: string, recipientId: string, actor: string, body: string) {
    const scope = this.store.validateAgentMessage(senderId, recipientId, actor, body);
    this.assertAvailable(scope.senderSessionId);
    this.assertAvailable(scope.recipientSessionId);
    return scope;
  }

  offer(senderId: string, recipientId: string, actor: string, body: string) {
    const scope = this.#check(senderId, recipientId, actor, body);
    this.#expire();
    if (this.#tasks.size >= MAX_TASKS) throw new PlatformError("Local task handoff queue is full.", 429);
    const task: TaskHandoff = { ...scope, taskId: randomUUID(), state: "offered", expiresAt: this.now() + TTL_MS };
    this.#tasks.set(task.taskId, task);
    return { ...task };
  }

  list(sessionId: string, actor: string) {
    const session = this.store.getAgentSession(sessionId, actor);
    if (session.ownerUserId !== actor) throw new AccessDeniedError("Task handoffs are private to session owners.");
    this.#expire();
    const tasks: TaskHandoff[] = [];
    for (const task of this.#tasks.values()) {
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
    const task = this.#tasks.get(requiredText("task_id", rawId, 128));
    const other = task && this.#other(task, session.sessionId);
    if (!other || !task) throw new NotFoundError("Task handoff is unavailable.");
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
    this.#tasks.set(task.taskId, updated);
    return { ...updated };
  }
}
