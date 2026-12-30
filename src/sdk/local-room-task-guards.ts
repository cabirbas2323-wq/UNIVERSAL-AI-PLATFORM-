import {
  parseRoomTaskCreate, parseRoomTaskUpdate, roomTaskId, roomTaskRoomId,
  validateRoomTaskRecords, ROOM_TASK_LIMIT,
  type RoomTask, type RoomTaskCreate, type RoomTaskUpdate, type RoomTaskList,
} from "../platform/room-task-contract.js";
import { LocalRoomClientError } from "./local-room-errors.js";
import { localId, only } from "./local-room-validation.js";

function input<T>(parse: (value: unknown) => T, value: unknown): T {
  try { return parse(value); }
  catch { throw new LocalRoomClientError("input"); }
}
export const taskCreateInput = (value: unknown): RoomTaskCreate => input(parseRoomTaskCreate, value);
export const taskUpdateInput = (value: unknown): RoomTaskUpdate => input(parseRoomTaskUpdate, value);
export const taskIdInput = (value: unknown): string => input(roomTaskId, value);
export const taskRoomPath = (value: unknown): string => "/api/rooms/" + localId(input(roomTaskRoomId, value)) + "/tasks";

export function isTaskList(value: unknown, roomId: string): value is RoomTaskList {
  if (!only(value, "roomId", "tasks") || value.roomId !== roomId ||
      !Array.isArray(value.tasks) || value.tasks.length > ROOM_TASK_LIMIT) return false;
  try { validateRoomTaskRecords(value.tasks, new Set([roomId])); return true; }
  catch { return false; }
}
export function isTaskReply(value: unknown, roomId: string): value is { task: RoomTask } {
  if (!only(value, "task")) return false;
  try { validateRoomTaskRecords([value.task], new Set([roomId])); return true; }
  catch { return false; }
}
export function sameTask(a: RoomTask, b: RoomTask): boolean {
  return a.taskId === b.taskId && a.roomId === b.roomId && a.title === b.title &&
    a.completed === b.completed && a.revision === b.revision && a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt;
}
export function isCreatedTask(task: RoomTask, selected: RoomTaskCreate): boolean {
  return task.title === selected.title && task.completed === false && task.revision === 1 &&
    task.createdAt === task.updatedAt;
}
export function isUpdatedTask(task: RoomTask, previous: RoomTask, selected: RoomTaskUpdate): boolean {
  const title = selected.title ?? previous.title, completed = selected.completed ?? previous.completed;
  const changed = title !== previous.title || completed !== previous.completed;
  if (!changed) return sameTask(task, previous);
  return task.taskId === previous.taskId && task.roomId === previous.roomId && task.title === title &&
    task.completed === completed && task.createdAt === previous.createdAt &&
    task.revision === previous.revision + 1 && task.updatedAt >= previous.updatedAt;
}
