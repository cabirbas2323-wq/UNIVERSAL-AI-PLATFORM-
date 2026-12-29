/** Local-only inventory fixture for the existing Context API. Each run owns its server and credentials. */
import { randomBytes } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { HostApplicationAdapter, type HostApplicationState } from "../../adapters/host-application.js";
import { localBearerFingerprint, loadLocalIdentity } from "../../platform/local-identity.js";
import { NotFoundError, PlatformError } from "../../platform/models.js";
import { registerStructuralContextRoutes } from "../context-api.js";
import { createStructuralContextClient } from "../context-client.js";
import { CoordinateUnit } from "../coordinates.js";
import { AdapterRegistry } from "../registry.js";

const owner = "fixture-owner";
const reader = "fixture-reader";
const secondOwner = "fixture-owner-2";

interface InventoryRow {
  readonly id: string;
  readonly label: string;
  readonly secret: string;
  readonly role: "button" | "status";
  x: number;
}

export async function startHostApplicationLoopbackFixture(options: { beforeRead?: () => Promise<void> } = {}) {
  const scope = Object.freeze({ adapterId: "fixture-inventory", environmentId: "shared-inventory" });
  const ownerToken = randomBytes(32).toString("base64url");
  const readerToken = randomBytes(32).toString("base64url");
  const secondOwnerToken = randomBytes(32).toString("base64url");
  const identity = loadLocalIdentity({ HOST: "127.0.0.1",
    UAP_LOCAL_AUTH_JSON: JSON.stringify([
      { actorId: owner, sha256: localBearerFingerprint(ownerToken) },
      { actorId: reader, sha256: localBearerFingerprint(readerToken) },
      { actorId: secondOwner, sha256: localBearerFingerprint(secondOwnerToken) },
    ]),
  });
  if (!identity) throw new Error("Fixture identity provider unavailable");

  const shared: InventoryRow = { id: "shared-item", role: "button", label: "private-inventory-label", secret: "private-inventory-secret", x: 20 };
  const privateRow: InventoryRow = { id: "private-item", role: "status", label: "unshared-row-label", secret: "unshared-row-secret", x: 100 };
  const rows = [shared, privateRow];
  const sharedIds = new Set([shared.id]);
  const owners = new Set([owner, secondOwner]);
  const hostReaders = new Set([owner, secondOwner]);
  let ownerSharingRevision = 0;
  let instanceId = "fixture-view-1";
  let revision = 1;
  let now = Date.now();
  let capturedAt = now;
  let reads = 0;

  function update() {
    revision++;
    capturedAt = ++now;
  }

  const adapter = new HostApplicationAdapter({
    ...scope,
    authorize: (actor, id) => id === scope.environmentId && hostReaders.has(actor),
    canShareEntity: (actor, id, entityId) => id === scope.environmentId &&
      (actor === owner ? sharedIds.has(entityId) : actor === secondOwner && entityId === privateRow.id),
    sharingRevision: actor => actor === owner ? ownerSharingRevision : 0,
    now: () => now,
    async readState(): Promise<HostApplicationState> {
      reads++;
      await options.beforeRead?.();
      return {
        schemaVersion: 1, environmentId: scope.environmentId, instanceId, revision,
        capturedAt: new Date(capturedAt).toISOString(),
        frame: { width: 400, height: 300, unit: CoordinateUnit.DIP },
        elements: rows.map(row => ({
          id: row.id, role: row.role, visible: true, enabled: null,
          bounds: { x: row.x, y: 10, width: 40, height: 25 },
        })),
        elementsTruncated: false, eventCoverage: "sample_only", events: [],
      };
    },
  });
  const registry = new AdapterRegistry();
  registry.register(adapter);

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "128kb" }));
  const routes = registerStructuralContextRoutes(app, {
    authorizeOwner(req) {
      const actor = identity.resolve(req);
      if (!owners.has(actor)) throw new PlatformError("Owner required", 403);
      return actor;
    },
    resolveAdapter(id, actor) {
      if (id !== scope.adapterId || !hostReaders.has(actor)) throw new NotFoundError("Host adapter unavailable");
      return registry.getAdapter(id);
    },
  });
  const safeError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent || res.destroyed) return;
    res.status(error instanceof PlatformError ? error.statusCode : 400).json({ error: "Context request failed" });
  };
  app.use(safeError);

  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
  } catch (error) {
    routes.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    routes.close();
    server.close();
    throw new Error("Fixture listener unavailable");
  }
  const origin = "http://127.0.0.1:" + address.port;
  const client = createStructuralContextClient({ origin, auth: { kind: "bearer", token: ownerToken } });
  const nonOwnerClient = createStructuralContextClient({ origin, auth: { kind: "bearer", token: readerToken } });
  const secondOwnerClient = createStructuralContextClient({ origin, auth: { kind: "bearer", token: secondOwnerToken } });

  return {
    scope, origin, client, nonOwnerClient, secondOwnerClient,
    reads: () => reads,
    /** Explicit, in-process target handoff from the trusted host. No discovery route. */
    async selectSharedElement(actor = owner) {
      const observation = await registry.getAdapter(scope.adapterId).observe({
        environmentId: scope.environmentId, requestedBy: actor,
      });
      if (observation.elements.length !== 1) throw new Error("Fixture shared selection unavailable");
      return observation.elements[0].elementId;
    },
    moveShared(x: number) { shared.x = x; update(); },
    movePrivate(x: number) { privateRow.x = x; update(); },
    shareShared(allowed: boolean) {
      if (allowed === sharedIds.has(shared.id)) return;
      if (allowed) sharedIds.add(shared.id);
      else sharedIds.delete(shared.id);
      ownerSharingRevision++;
    },
    allowOwner(allowed: boolean) {
      if (allowed === owners.has(owner)) return;
      if (allowed) owners.add(owner);
      else owners.delete(owner);
      ownerSharingRevision++;
    },
    allowHostReader(allowed: boolean) {
      if (allowed === hostReaders.has(owner)) return;
      if (allowed) hostReaders.add(owner);
      else hostReaders.delete(owner);
      ownerSharingRevision++;
    },
    replaceView() {
      instanceId = "fixture-view-" + randomBytes(8).toString("hex");
      capturedAt = ++now;
      revision = 0;
    },
    expireState() { now += 5_001; },
    async close() {
      routes.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
