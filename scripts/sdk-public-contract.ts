/** Compile-only consumer contract. Use package exports rather than internal
 * source imports. This file never runs and makes no host/API requests. */
import type { LocalRoomClient, LocalAcpModelSelector, LocalAcpPlanCounts, LocalProcessResources, RoomReferenceLink } from "universal-ai-platform/sdk";
import type {
  deriveStructuralRelationship, EnvironmentObservation, StructuralRelationshipResult,
  StructuralRelationshipScope, GodotViewport2DReader, GodotViewport3DReader,
  createStructuralContextClient, LocalStructuralTarget,
} from "universal-ai-platform/environment-sdk";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;

export type ProviderSelectorContract = Assert<Equal<
  Awaited<ReturnType<LocalRoomClient["getAcpModelSelector"]>>, LocalAcpModelSelector
>>;
export type ProviderPlanCountsContract = Assert<Equal<
  Awaited<ReturnType<LocalRoomClient["getAcpPlanCounts"]>>, LocalAcpPlanCounts
>>;
export type LocalProcessResourceContract = Assert<Equal<
  Awaited<ReturnType<LocalRoomClient["getLocalProcessResources"]>>, LocalProcessResources
>>;
export type RoomReferenceContract = Assert<Equal<
  Awaited<ReturnType<LocalRoomClient["listRoomReferences"]>>, RoomReferenceLink[]
>>;
export type RelationshipObservationContract = Assert<Equal<
  Parameters<typeof deriveStructuralRelationship>[0], EnvironmentObservation
>>;
export type RelationshipScopeContract = Assert<Equal<
  Parameters<typeof deriveStructuralRelationship>[1], StructuralRelationshipScope
>>;
export type RelationshipResultContract = Assert<Equal<
  ReturnType<typeof deriveStructuralRelationship>, StructuralRelationshipResult
>>;
export type LocalTargetContract = Assert<Equal<
  Awaited<ReturnType<ReturnType<typeof createStructuralContextClient>["listLocalTargets"]>>,
  readonly LocalStructuralTarget[]
>>;
export type ViewportReaders = { readonly twoD: GodotViewport2DReader; readonly threeD: GodotViewport3DReader };
