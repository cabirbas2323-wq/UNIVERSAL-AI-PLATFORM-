/**
 * A bounded, non-executing bridge from MCP tools/list metadata to room
 * recommendations. A name match is only a candidate, never proof of ability.
 */
import { createHash } from "node:crypto";
import type { McpToolDefinition } from "../adapters/mcp-stdio.js";
import { ValidationError } from "./models.js";
import { listRoomTemplates } from "./room-templates.js";
import type { RoomRecommendationInput } from "./room-recommendations.js";

export interface McpCapabilityDeclaration {
  readonly toolName: string;
  readonly capabilities: readonly string[];
}

export interface McpRoomClassificationInput {
  readonly serverId: string;
  readonly tools: readonly McpToolDefinition[];
  /** v1 remains the default for existing API consumers. v2 is explicit opt-in. */
  readonly rulesetVersion?: 1 | 2;
  /** Caller-supplied claims; name must refer to an advertised tool. */
  readonly declarations?: readonly McpCapabilityDeclaration[];
  readonly resources?: readonly string[];
}

export type CapabilityCandidateSource = "exact-canonical-name" | "exact-known-alias" | "caller-declaration";

export interface McpRoomCapabilityCandidate {
  readonly serverId: string;
  readonly toolName: string;
  readonly toolId: string;
  readonly capability: string;
  readonly source: CapabilityCandidateSource;
  readonly supportedByRoomCatalog: boolean;
  readonly verified: false;
}
export interface McpRoomClassification {
  readonly source: "mcp-tools-list-metadata";
  readonly rulesetVersion: 1 | 2;
  readonly serverId: string;
  readonly verified: false;
  readonly candidates: readonly McpRoomCapabilityCandidate[];
  readonly unclassifiedToolNames: readonly string[];
  readonly unknownDeclaredCapabilities: readonly string[];
  /** This payload is caller-declared metadata, not a permission object. */
  readonly recommendationInput: RoomRecommendationInput;
  readonly toolsExecuted: false;
  readonly permissionsGranted: false;
  readonly roomsCreated: false;
  readonly resourcesBound: false;
  readonly agentSessionsCreated: false;
}

const SERVER_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const CAPABILITY = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/;
const RESOURCE = /^[a-z][a-z0-9-]{0,63}$/;
// Current MCP stdio manager bound is 200. Recommendation API accepts at most
// 128 declared tools, so refuse an overly broad matching catalog explicitly.
const MAX_MCP_TOOLS = 200;
const MAX_MATCHED_TOOLS = 128;
const MAX_CAPABILITIES_PER_TOOL = 32;
const MAX_RESOURCES = 64;

/** Fixed v1 naming convention hints; no substring, fuzzy or semantic matching. */
const KNOWN_ALIASES = new Map<string, string>([
  ["read_repository", "repository.read"],
  ["write_repository", "repository.write"],
  ["run_tests", "test.run"],
  ["review_diff", "diff.review"],
  ["read_issue", "issue.read"],
  ["read_logs", "logs.read"],
  ["search_web", "web.search"],
  ["read_document", "document.read"],
  ["verify_citation", "citation.verify"],
  ["inspect_media", "media.inspect"],
  ["read_media", "media.read"],
  ["edit_video", "video.edit"],
  ["render_video", "video.render"],
  ["preview_video", "video.preview"],
  ["edit_audio", "audio.edit"],
  ["create_design", "design.create"],
  ["inspect_design", "design.inspect"],
  ["edit_image", "image.edit"],
  ["review_accessibility", "accessibility.review"],
  ["plan_tests", "test.plan"],
  ["report_tests", "test.report"],
  ["read_task", "task.read"],
  ["plan_task", "task.plan"],
  ["prepare_report", "report.prepare"],
]);

// v2 extends, rather than changes, the previously published v1 ruleset.
// These exact aliases are from the inspected Filesystem MCP interface; a
// tool's name is still only a candidate, never provenance or a grant.
const FILESYSTEM_ALIASES_V2 = new Map<string, string>([
  ["read_text_file", "document.read"],
  ["read_file", "document.read"], // upstream's deprecated text alias
  ["read_multiple_files", "document.read"],
  ["read_media_file", "media.read"],
]);

function plain(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new ValidationError(`${label} must be a plain object`);
  }
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new ValidationError(`${label} contains unsupported fields`);
  }
}
function boundedList(value: unknown, max: number, pattern: RegExp, label: string): string[] {
  if (!Array.isArray(value) || value.length > max) {
    throw new ValidationError(`${label} must be an array with at most ${max} entries`);
  }
  for (const item of value) {
    if (typeof item !== "string" || !pattern.test(item)) {
      throw new ValidationError(`${label} contains an invalid identifier`);
    }
  }
  return [...new Set(value as string[])].sort();
}
function toolName(value: unknown): string {
  // Match current MCP manager's 128-character limit. Reject controls to
  // prevent ambiguous records; preserve ordinary unknown names as data.
  if (typeof value !== "string" || !value || value.length > 128 ||
      value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new ValidationError("tool catalog contains an invalid tool name");
  }
  return value;
}
function recommendationToolId(serverId: string, name: string): string {
  // Avoid concatenation ambiguity and proposal-ID length overflow. This ID
  // is for recommendation evidence only, never an MCP call resource ID.
  return "mcp." + createHash("sha256").update(JSON.stringify([serverId, name])).digest("hex");
}

export function classifyMcpToolCatalog(raw: unknown): McpRoomClassification {
  const input = plain(raw, "MCP classification input");
  keys(input, ["serverId", "tools", "declarations", "resources", "rulesetVersion"], "MCP classification input");
  const rulesetVersion = input.rulesetVersion === undefined ? 1 : input.rulesetVersion;
  if (rulesetVersion !== 1 && rulesetVersion !== 2) throw new ValidationError("unsupported MCP classification ruleset version");
  if (typeof input.serverId !== "string" || !SERVER_ID.test(input.serverId)) {
    throw new ValidationError("serverId must be a bounded identifier");
  }
  const serverId = input.serverId;
  if (!Array.isArray(input.tools) || input.tools.length > MAX_MCP_TOOLS) {
    throw new ValidationError(`tools must be an array with at most ${MAX_MCP_TOOLS} entries`);
  }
  const resources = boundedList(input.resources === undefined ? [] : input.resources,
    MAX_RESOURCES, RESOURCE, "resources");
  const names = new Set<string>();
  for (const rawTool of input.tools) {
    const tool = plain(rawTool, "MCP tool");
    const name = toolName(tool.name);
    // The actual MCP manager validates inputSchema; require its shape here,
    // but never inspect or interpret its content, description or annotations.
    plain(tool.inputSchema, "MCP inputSchema");
    if (names.has(name)) throw new ValidationError("duplicate advertised MCP tool name");
    names.add(name);
  }
  const declarations = new Map<string, string[]>();
  const rawDeclarations = input.declarations === undefined ? [] : input.declarations;
  if (!Array.isArray(rawDeclarations) || rawDeclarations.length > MAX_MCP_TOOLS) {
    throw new ValidationError(`declarations must be an array with at most ${MAX_MCP_TOOLS} entries`);
  }
  for (const rawDeclaration of rawDeclarations) {
    const declaration = plain(rawDeclaration, "MCP capability declaration");
    keys(declaration, ["toolName", "capabilities"], "MCP capability declaration");
    const name = toolName(declaration.toolName);
    if (!names.has(name) || declarations.has(name)) {
      throw new ValidationError("declaration must refer to one unique advertised MCP tool");
    }
    declarations.set(name, boundedList(declaration.capabilities, MAX_CAPABILITIES_PER_TOOL, CAPABILITY, "capabilities"));
  }
  const supported = new Set(listRoomTemplates().flatMap(template =>
    template.rooms.flatMap(room => room.capabilityHints)));
  const candidates: McpRoomCapabilityCandidate[] = [];
  const unclassifiedToolNames: string[] = [];
  const unknownDeclaredCapabilities = new Set<string>();
  const recommendationTools: {toolId:string; capabilities:string[]}[] = [];
  for (const name of [...names].sort()) {
    const id = recommendationToolId(serverId, name);
    const hints = new Set<string>();
    const add = (capability:string, source:CapabilityCandidateSource) => {
      const supportedByRoomCatalog = supported.has(capability);
      candidates.push({serverId,toolName:name,toolId:id,capability,source,supportedByRoomCatalog,verified:false});
      if (source === "caller-declaration" && !supportedByRoomCatalog) unknownDeclaredCapabilities.add(capability);
      hints.add(capability);
    };
    if (supported.has(name)) add(name, "exact-canonical-name");
    const alias = KNOWN_ALIASES.get(name) ?? (rulesetVersion === 2 ? FILESYSTEM_ALIASES_V2.get(name) : undefined);
    if (alias && supported.has(alias)) add(alias, "exact-known-alias");
    for (const declared of declarations.get(name) ?? []) add(declared, "caller-declaration");
    if (hints.size > MAX_CAPABILITIES_PER_TOOL) {
      throw new ValidationError("combined candidate capabilities exceed recommendation per-tool limit");
    }
    if (!hints.size) unclassifiedToolNames.push(name);
    else recommendationTools.push({toolId:id,capabilities:[...hints].sort()});
  }
  if (recommendationTools.length > MAX_MATCHED_TOOLS) {
    throw new ValidationError("matching tools exceed recommendation input limit; provide a smaller catalog subset");
  }
  return {
    source:"mcp-tools-list-metadata", rulesetVersion, serverId, verified:false,
    candidates, unclassifiedToolNames, unknownDeclaredCapabilities:[...unknownDeclaredCapabilities].sort(),
    recommendationInput:{tools:recommendationTools,resources},
    toolsExecuted:false, permissionsGranted:false, roomsCreated:false,
    resourcesBound:false, agentSessionsCreated:false,
  };
}
