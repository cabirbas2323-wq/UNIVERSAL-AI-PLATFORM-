/**
 * Explicit, host-owned ACP candidate metadata preflight.
 *
 * This pure SDK capability never searches the filesystem, reads environment
 * variables or starts a process. A trusted local host must supply an already
 * confined metadata-only inspector and a host-bound operator authorization.
 * The result is a coarse, unverified report of host-returned metadata, not
 * installed/launchable/authenticated-provider validation.
 */
import { types } from "node:util";
import { AccessDeniedError, ValidationError } from "./models.js";

export type AcpPreflightProviderId = "codex" | "claude" | "gemini" | "antigravity";
export type AcpPreflightPlatform = "posix" | "windows";
export type AcpCandidateMetadata = "present" | "not_found" | "indeterminate";
export type AcpCandidateStatus = "candidate_present" | "not_found" | "indeterminate";
export interface AcpPreflightRequest {
  readonly providerId: AcpPreflightProviderId;
}
export interface AcpPreflightCandidate {
  readonly providerId: AcpPreflightProviderId;
  /** A fixed allowlisted basename, never a path or launch command. */
  readonly basename: string;
}
export interface AcpProviderPreflightHost {
  /**
   * Explicit host attestation. The callback must be restricted to trusted
   * local metadata; the SDK cannot independently establish OS path/mount
   * locality, permissions, or confinement of code in the same process.
   */
  readonly metadataBoundary: "host-attested-local-allowlist";
  /** Host's own configured platform; never inferred from untrusted input. */
  readonly platform: AcpPreflightPlatform;
  /** A synchronous, current host-bound local-process-operator decision. */
  readonly authorize: (providerId: AcpPreflightProviderId) => boolean;
  /**
   * Synchronous, metadata-only callback. Inspect exactly this named candidate
   * in bounded, already approved local directories, not PATH/user paths.
   * No directory listing, file contents, process launch, credential or network
   * access. A missing, unsafe or uncertain metadata check is indeterminate.
   */
  readonly inspectCandidate: (candidate: AcpPreflightCandidate) => AcpCandidateMetadata;
}
export interface AcpProviderPreflightResult {
  readonly source: "host-attested-local-candidate-metadata";
  readonly providerId: AcpPreflightProviderId;
  readonly candidateStatus: AcpCandidateStatus;
  readonly verified: false;
  readonly launchChecked: false;
  readonly authenticationChecked: false;
  readonly installGuidance: string;
}
export interface AcpProviderPreflight {
  check(request: AcpPreflightRequest): AcpProviderPreflightResult;
}

// Fixed built-in provider profiles, aligned by regression test with the
// existing launcher. No launcher import, process environment or PATH lookup.
// Text guidance is static; the SDK never applies it automatically.
const PROFILES = {
  codex: {
    basename: "codex-acp",
    installGuidance: "Install the official ACP bridge with 'npm install -g @agentclientprotocol/codex-acp' and authenticate Codex.",
  },
  claude: {
    basename: "claude-agent-acp",
    installGuidance: "Install the official ACP bridge with 'npm install -g @agentclientprotocol/claude-agent-acp' and configure Claude credentials.",
  },
  antigravity: {
    basename: "agy",
    installGuidance: "Optional: install Antigravity CLI yourself from Google, verify account and usage terms permit this integration, and ensure 'agy' is on PATH. UAP does not verify live account or plan eligibility.",
  },
  gemini: {
    basename: "gemini",
    installGuidance: "Install Google Gemini CLI for a supported enterprise or API-key account; individual free/Google AI Pro/Ultra accounts no longer receive Gemini CLI service. Ensure 'gemini' is available on PATH.",
  },
} as const;
// Fixed conventional Windows suffixes, not an implementation of cmd/PATHEXT
// resolution. Do not probe arbitrary extensions or parse/execute npm shims.
const WINDOWS_SUFFIXES = [".com", ".exe", ".bat", ".cmd"] as const;

function invalid(): never { throw new ValidationError("Invalid ACP provider preflight input."); }
function denied(): never { throw new AccessDeniedError("ACP provider preflight requires the local process operator."); }

/** Only inspect own enumerable data descriptors; never invoke getters/Proxies. */
function dataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !keys.includes(key)) invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) invalid();
    result[key] = descriptor.value;
  }
  return result;
}
function providerId(value: unknown): AcpPreflightProviderId {
  if (typeof value !== "string" || !Object.hasOwn(PROFILES, value)) invalid();
  return value as AcpPreflightProviderId;
}
function callback(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === "function" && !types.isProxy(value) &&
    !types.isAsyncFunction(value) && !types.isGeneratorFunction(value);
}

/** An invalid, unexpectedly asynchronous host result never grants access or
 * returns raw data. Attach rejection handling only to a genuine native promise
 * to avoid unhandled rejections from a miswired synchronous host callback;
 * never inspect arbitrary thenable objects. No async result is awaited or used. */
function discardUnexpectedPromise(value: unknown): void {
  if (types.isProxy(value) || !types.isPromise(value) || Object.getPrototypeOf(value) !== Promise.prototype || Object.hasOwn(value, "constructor")) return;
  try { void Promise.prototype.then.call(value, undefined, () => undefined); } catch {}
}

export function createAcpProviderPreflight(host: AcpProviderPreflightHost): AcpProviderPreflight {
  const config = dataRecord(host, ["metadataBoundary", "platform", "authorize", "inspectCandidate"]);
  if (config.metadataBoundary !== "host-attested-local-allowlist" ||
      (config.platform !== "posix" && config.platform !== "windows") ||
      !callback(config.authorize) || !callback(config.inspectCandidate)) invalid();
  // Capture the explicitly supplied host capabilities, never the mutable
  // incoming object. Do not invoke either callback until an explicit check.
  const platform = config.platform;
  const authorize = config.authorize as AcpProviderPreflightHost["authorize"];
  const inspectCandidate = config.inspectCandidate as AcpProviderPreflightHost["inspectCandidate"];

  function assertOperator(id: AcpPreflightProviderId): void {
    let current: unknown;
    try { current = authorize(id); } catch { denied(); }
    if (current !== true) {
      discardUnexpectedPromise(current);
      denied();
    }
  }

  return Object.freeze({
    check(raw: AcpPreflightRequest): AcpProviderPreflightResult {
      const request = dataRecord(raw, ["providerId"]);
      const id = providerId(request.providerId);
      const profile = PROFILES[id];
      const candidates = platform === "windows"
        ? WINDOWS_SUFFIXES.map(suffix => profile.basename + suffix)
        : [profile.basename];
      let candidateStatus: AcpCandidateStatus = "not_found";
      for (const basename of candidates) {
        assertOperator(id);
        let metadata: unknown = "indeterminate";
        try {
          metadata = inspectCandidate(Object.freeze({ providerId: id, basename }));
        } catch {
          // Never return callback errors, paths or other raw host values.
        }
        discardUnexpectedPromise(metadata);
        // Current host role is required again before using each observation.
        assertOperator(id);
        if (metadata === "present") {
          candidateStatus = "candidate_present";
          break;
        }
        if (metadata !== "not_found") candidateStatus = "indeterminate";
      }
      return Object.freeze({
        source: "host-attested-local-candidate-metadata",
        providerId: id, candidateStatus, verified: false,
        launchChecked: false, authenticationChecked: false,
        installGuidance: profile.installGuidance,
      });
    },
  });
}
