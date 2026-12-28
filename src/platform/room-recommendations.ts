import { ValidationError } from "./models.js";
import { listRoomTemplates } from "./room-templates.js";

/**
 * Caller-declared metadata only. Discovery is intentionally not inferred
 * from tool names, descriptions, schema content or natural-language prompts.
 * Claims cannot authorize calls nor prove that a tool/resource exists.
 */
export interface DeclaredToolCapabilities {
  readonly toolId: string;
  readonly capabilities: readonly string[];
}

export interface RoomRecommendationInput {
  readonly tools: readonly DeclaredToolCapabilities[];
  readonly resources?: readonly string[];
}

export interface CapabilityEvidence {
  readonly capability: string;
  readonly declaredToolIds: readonly string[];
}

export interface RoomRecommendation {
  readonly templateId: string;
  readonly templateVersion: number;
  readonly templateVersionId: string;
  readonly templateName: string;
  readonly matches: readonly CapabilityEvidence[];
  readonly matchedCapabilityCount: number;
  readonly totalCapabilityHints: number;
  readonly missingCapabilityHints: readonly string[];
  readonly missingDeclaredResources: readonly string[];
  readonly rooms: readonly {
    readonly roomKey: string;
    readonly name: string;
    readonly purpose: string;
    readonly recommendedAgentRole: string;
    readonly matches: readonly CapabilityEvidence[];
    readonly missingCapabilityHints: readonly string[];
  }[];
}

export interface RoomRecommendations {
  readonly source: "caller-declared-metadata";
  readonly verified: false;
  readonly recommendations: readonly RoomRecommendation[];
  readonly unmatchedDeclaredCapabilities: readonly string[];
  readonly permissionsGranted: false;
  readonly resourcesBound: false;
  readonly agentSessionsCreated: false;
  readonly roomsCreated: false;
  readonly toolsExecuted: false;
}

const MAX_TOOLS = 128;
const MAX_CAPABILITIES_PER_TOOL = 32;
const MAX_RESOURCES = 64;
// Tool IDs are opaque identifiers, not executable paths or natural language.
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const CAPABILITY = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/;
const RESOURCE = /^[a-z][a-z0-9-]{0,63}$/;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new ValidationError(`${label} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], label: string) {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new ValidationError(`${label} contains unsupported fields`);
  }
}

function idList(value: unknown, maximum: number, pattern: RegExp, label: string): string[] {
  if (!Array.isArray(value) || value.length > maximum) {
    throw new ValidationError(`${label} must be an array with at most ${maximum} entries`);
  }
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || !pattern.test(entry)) {
      throw new ValidationError(`${label} contains an invalid identifier`);
    }
    unique.add(entry);
  }
  return [...unique].sort();
}

export function recommendRoomTemplates(input: unknown): RoomRecommendations {
  const request = record(input, "recommendation input");
  onlyKeys(request, ["tools", "resources"], "recommendation input");
  if (!Array.isArray(request.tools) || request.tools.length > MAX_TOOLS) {
    throw new ValidationError(`tools must be an array with at most ${MAX_TOOLS} entries`);
  }
  const declaredResources = new Set(idList(request.resources === undefined ? [] : request.resources, MAX_RESOURCES, RESOURCE, "resources"));
  const declaredToolIds = new Set<string>();
  const declarations = new Map<string, Set<string>>();

  for (const item of request.tools) {
    const tool = record(item, "tool declaration");
    onlyKeys(tool, ["toolId", "capabilities"], "tool declaration");
    if (typeof tool.toolId !== "string" || !ID.test(tool.toolId)) {
      throw new ValidationError("toolId must be a bounded, opaque identifier");
    }
    if (declaredToolIds.has(tool.toolId)) {
      throw new ValidationError("duplicate toolId");
    }
    declaredToolIds.add(tool.toolId);
    for (const hint of idList(tool.capabilities, MAX_CAPABILITIES_PER_TOOL, CAPABILITY, "capabilities")) {
      const tools = declarations.get(hint) ?? new Set<string>();
      tools.add(tool.toolId);
      declarations.set(hint, tools);
    }
  }

  const allTemplates = listRoomTemplates();
  // Only recommend the latest revision of each catalog item.
  const templates = allTemplates.filter(
    (candidate) => !allTemplates.some((other) => other.templateId === candidate.templateId && other.version > candidate.version)
  );
  const supportedHints = new Set(allTemplates.flatMap((template) =>
    template.rooms.flatMap((room) => room.capabilityHints)
  ));
  const evidence = (hints: readonly string[]): CapabilityEvidence[] =>
    [...new Set(hints)].sort().filter((hint) => declarations.has(hint)).map(
      (capability) => ({ capability, declaredToolIds: [...declarations.get(capability)!].sort() })
    );
  const missing = (hints: readonly string[]) => [...new Set(hints)].sort().filter((hint) => !declarations.has(hint));

  const recommendations: RoomRecommendation[] = templates.flatMap((template) => {
    const hints = [...new Set(template.rooms.flatMap((room) => room.capabilityHints))];
    const matches = evidence(hints);
    if (!matches.length) return []; // Never guess on absent metadata.
    return [{
      templateId: template.templateId,
      templateVersion: template.version,
      templateVersionId: `${template.templateId}@${template.version}`,
      templateName: template.name,
      matches,
      matchedCapabilityCount: matches.length,
      totalCapabilityHints: hints.length,
      missingCapabilityHints: missing(hints),
      missingDeclaredResources: template.requiredResources.filter((resource) => !declaredResources.has(resource)),
      rooms: template.rooms.map((room) => ({
        roomKey: room.key,
        name: room.name,
        purpose: room.purpose,
        recommendedAgentRole: room.recommendedAgentRole,
        matches: evidence(room.capabilityHints),
        missingCapabilityHints: missing(room.capabilityHints),
      })),
    }];
  });

  // Prefer coverage across unique hints, then number of matched hints,
  // then stable template IDs. This is not statistical confidence.
  recommendations.sort((a, b) =>
    b.matchedCapabilityCount * a.totalCapabilityHints - a.matchedCapabilityCount * b.totalCapabilityHints ||
    b.matchedCapabilityCount - a.matchedCapabilityCount ||
    (a.templateId < b.templateId ? -1 : a.templateId > b.templateId ? 1 : 0)
  );
  return {
    source: "caller-declared-metadata",
    verified: false,
    recommendations,
    unmatchedDeclaredCapabilities: [...declarations.keys()].filter((hint) => !supportedHints.has(hint)).sort(),
    permissionsGranted: false,
    resourcesBound: false,
    agentSessionsCreated: false,
    roomsCreated: false,
    toolsExecuted: false,
  };
}
