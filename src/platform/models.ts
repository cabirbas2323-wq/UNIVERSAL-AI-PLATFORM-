/** Domain records for independent AI sessions and collaborative rooms. */

export enum WorkspaceRole {
  OWNER = "owner",
  EDITOR = "editor",
  VIEWER = "viewer",
}

export enum RoomRole {
  OWNER = "owner",
  EDITOR = "editor",
  VIEWER = "viewer",
}

export enum SessionStatus {
  CREATED = "created",
  CONNECTING = "connecting",
  READY = "ready",
  BUSY = "busy",
  FAILED = "failed",
  STOPPED = "stopped",
}

export class PlatformError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
  }
}

export class NotFoundError extends PlatformError {
  constructor(message: string) {
    super(message, 404);
  }
}

export class ConflictError extends PlatformError {
  constructor(message: string) {
    super(message, 409);
  }
}

export class AccessDeniedError extends PlatformError {
  constructor(message: string) {
    super(message, 403);
  }
}

export class InvalidTransitionError extends PlatformError {
  constructor(message: string) {
    super(message, 409);
  }
}

export class ValidationError extends PlatformError {
  constructor(message: string) {
    super(message, 400);
  }
}

export interface Workspace {
  readonly workspaceId: string;
  readonly name: string;
  readonly ownerUserId: string;
  readonly createdAt: string;
}

export interface Room {
  readonly roomId: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly ownerUserId: string;
  readonly templateId: string | null;
  readonly createdAt: string;
}

export interface AgentSession {
  readonly sessionId: string;
  readonly roomId: string;
  readonly ownerUserId: string;
  readonly provider: string;
  readonly label: string;
  readonly status: SessionStatus;
  readonly messagingEnabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AgentMessage {
  readonly messageId: string;
  readonly roomId: string;
  readonly senderSessionId: string;
  readonly recipientSessionId: string;
  readonly body: string;
  readonly createdAt: string;
}

export enum RoomTaskStatus {
  TODO = "todo",
  IN_PROGRESS = "in_progress",
  BLOCKED = "blocked",
  COMPLETED = "completed",
  CANCELLED = "cancelled",
}

export interface RoomTask {
  readonly taskId: string;
  readonly roomId: string;
  readonly title: string;
  readonly description: string;
  readonly status: RoomTaskStatus;
  readonly assignedSessionId: string | null;
  readonly createdByUserId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RoomArtifact {
  readonly artifactId: string;
  readonly roomId: string;
  readonly taskId: string | null;
  readonly title: string;
  readonly content: string;
  readonly contentType: "text/plain";
  readonly createdByUserId: string;
  readonly createdAt: string;
}
