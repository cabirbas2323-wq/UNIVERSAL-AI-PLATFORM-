/** Explicit local actor registry. This contract contains no account provisioning data. */
// Exact end-of-input, not JS $ which can match before a final line break.
export const LOCAL_MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}(?![\s\S])/u;
export const MAX_MEMBER_PAGE = 50;
export type LocalMembershipRole = "owner" | "editor" | "viewer";
export type LocalAssignableRole = Exclude<LocalMembershipRole, "owner">;
export type LocalMembershipScope =
  | { kind: "workspace"; id: string }
  | { kind: "room"; id: string };

export interface LocalMembershipQuery {
  limit?: number;
  offset?: number;
  actorId?: string;
}
export interface LocalMembership {
  actorId: string;
  role: LocalMembershipRole;
}
export interface LocalMembershipPage {
  scope: LocalMembershipScope;
  members: LocalMembership[];
  nextOffset: number | null;
}
export interface LocalRoleChangeReceipt {
  scope: LocalMembershipScope;
  actorId: string;
  requestedRole: LocalAssignableRole;
  observedRole: LocalMembershipRole | null;
  status: "verified" | "role_unverified" | "cleanup_unverified";
}

/** Membership readback and cleanup receipt; not account or history deletion. */
export interface LocalRoomRemovalReceipt {
  roomId: string;
  actorId: string;
  observedRole: LocalMembershipRole | null;
  status: "verified" | "membership_unverified" | "cleanup_unverified";
}
