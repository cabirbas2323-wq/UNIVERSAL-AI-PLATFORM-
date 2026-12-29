/** Public local AI-facing SDK; importing it starts no processes or listeners. */
export * from "./local-room-client.js";
export { createStructuralContextClient, StructuralContextClientError } from "../environment/context-client.js";
export type { ContextClientAuth, ContextClientOptions, ContextScope, ContextObserveRequest, ContextCallOptions, ContextResetResult, ContextWatchOptions, ContextWatchItem, ContextWatchUpdateReason } from "../environment/context-client.js";
export { guideStructuralContext } from "../environment/context-guidance.js";
export type { ContextGuidance, ContextGuidanceTarget, ContextGuidanceGoal, ContextGuidanceOptions } from "../environment/context-guidance.js";
export type { DiscoverableEnvironmentAdapterId, DiscoverableEnvironmentCapability, DiscoveredEnvironmentAdapter } from "../environment/adapter-discovery.js";
export { createPluginDescriptorRegistry } from "../platform/plugin-descriptors.js";
export type { PluginToolDescriptorInput, PluginDescriptorInput, PluginDescriptor, PluginMetadataOnly,
  PluginDescriptorCatalog, PluginCapabilityCandidate, PluginEffectHint, PluginPermissionReview,
  PluginRecommendationOptions, PluginRoomRecommendations, PluginDescriptorReader, PluginDescriptorRegistry } from "../platform/plugin-descriptors.js";
export { createAcpProviderPreflight } from "../platform/acp-provider-preflight.js";
export type { AcpPreflightProviderId, AcpPreflightPlatform, AcpCandidateMetadata, AcpCandidateStatus,
  AcpPreflightRequest, AcpPreflightCandidate, AcpProviderPreflightHost,
  AcpProviderPreflightResult, AcpProviderPreflight } from "../platform/acp-provider-preflight.js";

export type { RoomRepositoryKind, RoomRepositoryInput, RoomRepositoryLink, RoomRepositoryList,
  RoomRepositoryAddResult, RoomRepositoryRemoveResult } from "../platform/room-repository-contract.js";
