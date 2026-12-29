/**
 * Opt-in generic plugin metadata capability, independent of MCP.
 *
 * Trusted host-owned declarations only. No discovery by loading a plugin,
 * invoking a tool, querying a service, collecting credentials or granting access.
 * A host may give an AI the read-only reader without giving it mutation methods.
 */
import { types } from "node:util";
import { createHash } from "node:crypto";
// Pure bounded JSON duplicate-key checker; no MCP transport/runtime dependency.
import { parseStrictJson } from "../mcp-host/strict-json.js";
import { ConflictError, NotFoundError, PlatformError, ValidationError } from "./models.js";
import { recommendRoomTemplates, type RoomRecommendation } from "./room-recommendations.js";
import { listRoomTemplates } from "./room-templates.js";

export interface PluginToolDescriptorInput {
  readonly toolId: string;
  readonly capabilities: readonly string[];
}
export interface PluginDescriptorInput {
  readonly pluginId: string;
  readonly tools: readonly PluginToolDescriptorInput[];
  readonly resources?: readonly string[];
}
export interface PluginDescriptor extends PluginDescriptorInput {
  readonly resources: readonly string[];
}
export interface PluginMetadataOnly {
  readonly verified: false;
  readonly permissionsGranted: false;
  readonly resourcesBound: false;
  readonly agentSessionsCreated: false;
  readonly roomsCreated: false;
  readonly toolsExecuted: false;
}
export interface PluginDescriptorCatalog extends PluginMetadataOnly {
  readonly source: "host-declared-plugin-metadata";
  readonly catalogRevision: number;
  readonly plugins: readonly PluginDescriptor[];
}
export interface PluginCapabilityCandidate {
  readonly pluginId: string;
  readonly toolId: string;
  /** Namespaced evidence alias for room recommendations, not an execution ID. */
  readonly evidenceToolId: string;
  readonly capability: string;
  readonly source: "host-declaration";
  readonly supportedByRoomCatalog: boolean;
  readonly verified: false;
}
export type PluginEffectHint = "possible_write_or_execution" | "read_like_unverified" | "unknown";
export interface PluginPermissionReview {
  readonly pluginId: string;
  readonly toolId: string;
  readonly evidenceToolId: string;
  readonly capabilities: readonly string[];
  readonly effectHint: PluginEffectHint;
  readonly requiresSeparateAuthorization: true;
  readonly verified: false;
}
export interface PluginRecommendationOptions {
  /** Omit to use all declarations; supply [] for no plugins. */
  readonly pluginIds?: readonly string[];
  readonly expectedCatalogRevision?: number;
}
export interface PluginRoomRecommendations extends PluginMetadataOnly {
  readonly source: "host-declared-plugin-metadata";
  readonly catalogRevision: number;
  readonly candidates: readonly PluginCapabilityCandidate[];
  readonly recommendations: readonly RoomRecommendation[];
  readonly permissionReview: readonly PluginPermissionReview[];
  readonly unknownDeclaredCapabilities: readonly string[];
  readonly unknownDeclaredResources: readonly string[];
  readonly declaredResources: readonly string[];
  readonly unclassifiedToolCount: number;
}
export interface PluginDescriptorReader {
  catalog(): PluginDescriptorCatalog;
  recommend(options?: PluginRecommendationOptions): PluginRoomRecommendations;
}
export interface PluginDescriptorManifestReview extends PluginMetadataOnly {
  readonly source: "explicit-host-provided-manifest";
  readonly format: "uap-plugin-descriptor";
  readonly schemaVersion: 1;
  readonly manifestSha256: string;
  readonly manifestSizeBytes: number;
  readonly descriptor: PluginDescriptor;
}
export interface PluginManifestRegistrationOptions {
  /** Catalog revision read by the reviewing host, required for import. */
  readonly expectedCatalogRevision: number;
  /** Exact UTF-8 byte hash from parsePluginDescriptorManifest, not a signature. */
  readonly expectedManifestSha256: string;
}
export interface PluginManifestImportReceipt extends PluginMetadataOnly {
  readonly source: "explicit-host-provided-manifest";
  readonly format: "uap-plugin-descriptor";
  readonly schemaVersion: 1;
  readonly manifestSha256: string;
  readonly manifestSizeBytes: number;
  readonly pluginId: string;
  readonly previousCatalogRevision: number;
  readonly catalogRevision: number;
}
export interface PluginDescriptorRegistry {
  readonly reader: PluginDescriptorReader;
  register(descriptor: PluginDescriptorInput, expectedCatalogRevision?: number): number;
  unregister(pluginId: string, expectedCatalogRevision?: number): number;
}
export interface PluginDescriptorManifestRegistry extends PluginDescriptorRegistry {
  registerManifest(bytes: Uint8Array, options: PluginManifestRegistrationOptions): PluginManifestImportReceipt;
}

// Explicit limits fit the generic room recommender; no implicit clipping.
const MAX_PLUGINS = 32;
const MAX_TOOLS = 128;
const MAX_TOOLS_PER_PLUGIN = 32;
const MAX_CAPABILITIES = 32;
const MAX_RESOURCES = 64;
// IDs are host-generated aliases, lowercase and unambiguous. Disallow path,
// URI, dot-segment and wildcard syntax. Two 48-character aliases plus prefix
// fit the existing recommender's 128-character opaque tool ID limit.
const ALIAS = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const CAPABILITY = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){1,3}$/;
const RESOURCE = /^[a-z][a-z0-9-]{0,63}$/;
const SOURCE = "host-declared-plugin-metadata" as const;
const MANIFEST_FORMAT = "uap-plugin-descriptor" as const;
const MANIFEST_SOURCE = "explicit-host-provided-manifest" as const;
/** Fits a compact manifest containing the registry's maximal single-plugin
 * descriptor (32 tools × 32 bounded capabilities) without implicit clipping. */
export const MAX_PLUGIN_MANIFEST_BYTES = 192 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
const typedArrayPrototype=Object.getPrototypeOf(Uint8Array.prototype);
const intrinsicByteLength=Object.getOwnPropertyDescriptor(typedArrayPrototype,"byteLength")!.get!;
const intrinsicBuffer=Object.getOwnPropertyDescriptor(typedArrayPrototype,"buffer")!.get!;
const NO_EFFECTS = {
  verified: false, permissionsGranted: false, resourcesBound: false,
  agentSessionsCreated: false, roomsCreated: false, toolsExecuted: false,
} as const;

// Same conservative hint vocabulary used by the MCP review layer. These are
// fixed declaration categories (not tool-name/description inference). Even a
// read-like declaration requires independent authorization for actual use.
const READ_LIKE = new Set(["repository.read","diff.review","issue.read","diagnostics.read","logs.read","web.search","document.read","citation.verify","media.read","media.inspect","video.preview","design.inspect","accessibility.review","task.read"]);
const EFFECTFUL = new Set(["repository.write","test.run","video.edit","video.render","audio.edit","design.create","image.edit","test.plan","test.report","task.plan","report.prepare"]);

function effectHint(capabilities: readonly string[]): PluginEffectHint {
  if (capabilities.some(hint => EFFECTFUL.has(hint))) return "possible_write_or_execution";
  if (capabilities.length && capabilities.every(hint => READ_LIKE.has(hint))) return "read_like_unverified";
  return "unknown";
}

function invalid(): never { throw new ValidationError("Invalid plugin descriptor metadata."); }

/** Accept only plain own-data records; never read a getter or a Proxy trap. */
function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || types.isProxy(value) ||
      Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const copy: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.includes(key)) invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) invalid();
    copy[key] = descriptor.value;
  }
  return copy;
}

function array(value: unknown, maximum: number): unknown[] {
  if (!value || typeof value !== "object" || types.isProxy(value) ||
      !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maximum ||
      Reflect.ownKeys(value).length !== value.length + 1) invalid();
  const copy = [];
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) invalid();
    copy.push(descriptor.value);
  }
  return copy;
}
function identifier(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || value.trim() !== value || !pattern.test(value)) invalid();
  return value;
}
function identifiers(value: unknown, maximum: number, pattern: RegExp): string[] {
  const result = array(value, maximum).map(item => identifier(item, pattern));
  if (new Set(result).size !== result.length) invalid();
  return result.sort();
}
function byAlias(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function evidenceToolId(pluginId: string, toolId: string): string { return `plugin.${pluginId}.${toolId}`; }

function frozen<T>(value: T): T {
  // Only called on internally constructed data (never host objects).
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
}

function normalize(value: unknown): PluginDescriptor {
  const raw = record(value, ["pluginId", "tools", "resources"]);
  const pluginId = identifier(raw.pluginId, ALIAS);
  const resources = identifiers(raw.resources === undefined ? [] : raw.resources, MAX_RESOURCES, RESOURCE);
  const tools = array(raw.tools, MAX_TOOLS_PER_PLUGIN).map(value => {
    const tool = record(value, ["toolId", "capabilities"]);
    return { toolId: identifier(tool.toolId, ALIAS), capabilities: identifiers(tool.capabilities, MAX_CAPABILITIES, CAPABILITY) };
  });
  if (new Set(tools.map(tool => tool.toolId)).size !== tools.length) invalid();
  tools.sort((a, b) => byAlias(a.toolId, b.toolId));
  return frozen({ pluginId, tools, resources });
}
function invalidManifest(): never { throw new ValidationError("Invalid plugin descriptor manifest."); }

/** Pure local data admission. The caller must explicitly supply the selected
 * manifest bytes. This never opens a file, reads a path, or loads plugin code. */
export function parsePluginDescriptorManifest(input: Uint8Array): PluginDescriptorManifestReview {
  try {
    // Read only genuine typed-array internals. No getters, proxy traps,
    // array-like iterators, subclass code or shared concurrent backing memory.
    if (types.isProxy(input) || !types.isUint8Array(input) ||
        ![Uint8Array.prototype,Buffer.prototype].includes(Object.getPrototypeOf(input))) invalidManifest();
    const length=intrinsicByteLength.call(input) as number;
    if (!Number.isSafeInteger(length) || length < 1 || length > MAX_PLUGIN_MANIFEST_BYTES ||
        types.isSharedArrayBuffer(intrinsicBuffer.call(input))) invalidManifest();
    const snapshot=new Uint8Array(length);
    Uint8Array.prototype.set.call(snapshot,input);
    // A strict UTF-8 decoder, with BOM preserved so JSON rejects it. Hash the
    // exact detached snapshot (not reserialized/normalized JSON).
    const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(snapshot);
    const raw=record(parseStrictJson(text),["format","schemaVersion","descriptor"]);
    if(raw.format!==MANIFEST_FORMAT || raw.schemaVersion!==1 || !Object.hasOwn(raw,"descriptor"))invalidManifest();
    const descriptor=normalize(raw.descriptor);
    return frozen({source:MANIFEST_SOURCE,format:MANIFEST_FORMAT,schemaVersion:1,
      manifestSha256:createHash("sha256").update(snapshot).digest("hex"),manifestSizeBytes:length,descriptor,...NO_EFFECTS});
  } catch { return invalidManifest(); } // Never echo raw JSON, paths or credential-like input.
}

function copyDescriptor(descriptor: PluginDescriptor): PluginDescriptor {
  return {
    pluginId: descriptor.pluginId,
    resources: [...descriptor.resources],
    tools: descriptor.tools.map(tool => ({ toolId: tool.toolId, capabilities: [...tool.capabilities] })),
  };
}

/** Independent, disposable registry; state is local to this returned capability. */
export function createPluginDescriptorRegistry(): PluginDescriptorManifestRegistry {
  const descriptors = new Map<string, PluginDescriptor>();
  let revision = 0;
  function checkRevision(expected: unknown): void {
    if (expected === undefined) return;
    if (!Number.isSafeInteger(expected) || (expected as number) < 0) invalid();
    if (expected !== revision) throw new ConflictError("Plugin descriptor catalog changed; review its current revision.");
  }
  function nextRevision(): number {
    if (revision === Number.MAX_SAFE_INTEGER) throw new PlatformError("Plugin descriptor revision capacity is full.", 429);
    return revision + 1;
  }
  function allDescriptors(): PluginDescriptor[] {
    return [...descriptors.values()].sort((a,b) => byAlias(a.pluginId,b.pluginId));
  }

  const reader: PluginDescriptorReader = Object.freeze({
    catalog(): PluginDescriptorCatalog {
      return frozen({ source: SOURCE, catalogRevision: revision, plugins: allDescriptors().map(copyDescriptor), ...NO_EFFECTS });
    },
    recommend(options: PluginRecommendationOptions = {}): PluginRoomRecommendations {
      const input = record(options, ["pluginIds", "expectedCatalogRevision"]);
      checkRevision(input.expectedCatalogRevision);
      const requested = input.pluginIds === undefined ? undefined : identifiers(input.pluginIds, MAX_PLUGINS, ALIAS);
      const selected = requested === undefined ? allDescriptors() : requested.map(id => {
        const descriptor = descriptors.get(id);
        if (!descriptor) throw new NotFoundError("Plugin descriptor is not registered.");
        return descriptor;
      });
      const templates = listRoomTemplates();
      const knownCapabilities = new Set(templates.flatMap(template => template.rooms.flatMap(room => room.capabilityHints)));
      const knownResources = new Set(templates.flatMap(template => template.requiredResources));
      const declaredResources = [...new Set(selected.flatMap(plugin => plugin.resources))].sort();
      const declarationTools = selected.flatMap(plugin => plugin.tools.map(tool => ({
        toolId: evidenceToolId(plugin.pluginId, tool.toolId), capabilities: [...tool.capabilities],
      })));
      const generic = recommendRoomTemplates({ tools: declarationTools, resources: declaredResources });
      const candidates: PluginCapabilityCandidate[] = [];
      const permissionReview: PluginPermissionReview[] = [];
      let unclassifiedToolCount = 0;
      for (const plugin of selected) {
        for (const tool of plugin.tools) {
          const evidenceId = evidenceToolId(plugin.pluginId, tool.toolId);
          if (!tool.capabilities.length) unclassifiedToolCount++;
          permissionReview.push({
            pluginId: plugin.pluginId, toolId: tool.toolId, evidenceToolId: evidenceId,
            capabilities: [...tool.capabilities], effectHint: effectHint(tool.capabilities),
            requiresSeparateAuthorization: true, verified: false,
          });
          for (const capability of tool.capabilities) candidates.push({
            pluginId: plugin.pluginId, toolId: tool.toolId, evidenceToolId: evidenceId,
            capability, source: "host-declaration", supportedByRoomCatalog: knownCapabilities.has(capability), verified: false,
          });
        }
      }
      return frozen({
        source: SOURCE, catalogRevision: revision, candidates, permissionReview,
        recommendations: generic.recommendations,
        unknownDeclaredCapabilities: generic.unmatchedDeclaredCapabilities,
        declaredResources, unknownDeclaredResources: declaredResources.filter(resource => !knownResources.has(resource)),
        unclassifiedToolCount, ...NO_EFFECTS,
      });
    },
  });

  function registerNormalized(descriptor: PluginDescriptor): number {
    if (descriptors.has(descriptor.pluginId)) throw new ConflictError("Plugin descriptor is already registered; explicitly unregister first.");
    const proposed = [...descriptors.values(), descriptor];
    const resourceCount = new Set(proposed.flatMap(plugin => plugin.resources)).size;
    if (proposed.length > MAX_PLUGINS || proposed.reduce((sum, item) => sum + item.tools.length, 0) > MAX_TOOLS || resourceCount > MAX_RESOURCES) {
      throw new PlatformError("Plugin descriptor catalog capacity is full.", 429);
    }
    const next = nextRevision();
    descriptors.set(descriptor.pluginId, descriptor);
    revision = next;
    return revision;
  }
  return Object.freeze({
    reader,
    register(input: PluginDescriptorInput, expectedCatalogRevision?: number): number {
      checkRevision(expectedCatalogRevision);
      return registerNormalized(normalize(input));
    },
    registerManifest(bytes: Uint8Array, options: PluginManifestRegistrationOptions): PluginManifestImportReceipt {
      const reviewed=record(options,["expectedCatalogRevision","expectedManifestSha256"]);
      if(!Object.hasOwn(reviewed,"expectedCatalogRevision") || reviewed.expectedCatalogRevision===undefined ||
        typeof reviewed.expectedManifestSha256!=="string" || reviewed.expectedManifestSha256.length!==64 ||
        !SHA256.test(reviewed.expectedManifestSha256))invalidManifest();
      checkRevision(reviewed.expectedCatalogRevision);
      const manifest=parsePluginDescriptorManifest(bytes);
      if(manifest.manifestSha256!==reviewed.expectedManifestSha256)
        throw new ConflictError("Plugin manifest changed; review the current bytes before importing.");
      const previousCatalogRevision=revision;
      // Same atomic registry limits and duplicate behavior; only after both
      // explicit review fences. No replacement or side-effectful execution.
      const catalogRevision=registerNormalized(manifest.descriptor);
      return frozen({source:manifest.source,format:manifest.format,schemaVersion:manifest.schemaVersion,
        manifestSha256:manifest.manifestSha256,manifestSizeBytes:manifest.manifestSizeBytes,
        pluginId:manifest.descriptor.pluginId,previousCatalogRevision,catalogRevision,...NO_EFFECTS});
    },
    unregister(value: string, expectedCatalogRevision?: number): number {
      checkRevision(expectedCatalogRevision);
      const pluginId = identifier(value, ALIAS);
      if (!descriptors.has(pluginId)) throw new NotFoundError("Plugin descriptor is not registered.");
      const next = nextRevision();
      descriptors.delete(pluginId);
      revision = next;
      return revision;
    },
  });
}
