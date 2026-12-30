/** Public local AI-facing SDK; importing it starts no processes or listeners. */
export * from "./local-room-client.js";
export { createStructuralContextClient, StructuralContextClientError } from "../environment/context-client.js";
export type { ContextClientAuth, ContextClientOptions, ContextScope, ContextObserveRequest, ContextCallOptions, ContextResetResult, LocalStructuralAdapterId, LocalStructuralTarget, ContextWatchOptions, ContextWatchItem, ContextWatchUpdateReason } from "../environment/context-client.js";
export { guideStructuralContext } from "../environment/context-guidance.js";
export type { ContextGuidance, ContextGuidanceTarget, ContextGuidanceGoal, ContextGuidanceOptions } from "../environment/context-guidance.js";
export type { DiscoverableEnvironmentAdapterId, DiscoverableEnvironmentCapability, DiscoveredEnvironmentAdapter } from "../environment/adapter-discovery.js";
export { createPluginDescriptorRegistry, parsePluginDescriptorManifest, MAX_PLUGIN_MANIFEST_BYTES } from "../platform/plugin-descriptors.js";
export type { PluginToolDescriptorInput, PluginDescriptorInput, PluginDescriptor, PluginMetadataOnly,
  PluginDescriptorCatalog, PluginCapabilityCandidate, PluginEffectHint, PluginPermissionReview,
  PluginRecommendationOptions, PluginRoomRecommendations, PluginDescriptorReader, PluginDescriptorRegistry,
  PluginDescriptorManifestRegistry, PluginDescriptorManifestReview, PluginManifestRegistrationOptions, PluginManifestImportReceipt } from "../platform/plugin-descriptors.js";
export { createAcpProviderPreflight } from "../platform/acp-provider-preflight.js";
export type { AcpPreflightProviderId, AcpPreflightPlatform, AcpCandidateMetadata, AcpCandidateStatus,
  AcpPreflightRequest, AcpPreflightCandidate, AcpProviderPreflightHost,
  AcpProviderPreflightResult, AcpProviderPreflight } from "../platform/acp-provider-preflight.js";

export type { RoomRepositoryKind, RoomRepositoryInput, RoomRepositoryLink, RoomRepositoryList,
  RoomRepositoryAddResult, RoomRepositoryRemoveResult } from "../platform/room-repository-contract.js";

export type {RoomReferenceInput, RoomReferenceLink, RoomReferenceList, RoomReferenceAddResult, RoomReferenceRemoveResult} from "../platform/room-reference-contract.js";
