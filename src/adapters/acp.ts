/** ACP provider profiles and in-memory managed session runtime.
 *
 * Local OS subprocess launching for native provider CLIs (gemini, codex-acp,
 * claude-agent-acp) is stubbed in this containerized web runtime while
 * preserving persistent room/session lifecycle state transitions.
 */

import {
  AccessDeniedError,
  AgentSession,
  InvalidTransitionError,
  NotFoundError,
  SessionStatus,
  ValidationError,
} from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";

export interface ProviderCommand {
  readonly providerId: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly installHint: string;
}

const PROVIDER_COMMANDS: Record<string, ProviderCommand> = {
  gemini: {
    providerId: "gemini",
    executable: "gemini",
    args: ["--acp"],
    installHint:
      "Install Google Gemini CLI and authenticate it for the current OS user.",
  },
  codex: {
    providerId: "codex",
    executable: "codex-acp",
    args: [],
    installHint:
      "Install the Agent Client Protocol Codex bridge using npm install -g @agentclientprotocol/codex-acp.",
  },
  claude: {
    providerId: "claude",
    executable: "claude-agent-acp",
    args: [],
    installHint:
      "Install the Agent Client Protocol Claude bridge from agentclientprotocol/claude-agent-acp or use its standalone release.",
  },
};

export function getProviderCommand(providerId: string): ProviderCommand {
  if (typeof providerId !== "string" || !providerId.trim()) {
    throw new ValidationError("provider_id must be a non-empty string");
  }
  const normalized = providerId.trim().toLowerCase();
  const profile = PROVIDER_COMMANDS[normalized];
  if (!profile) {
    throw new ValidationError(`no built-in ACP command is defined for '${normalized}'`);
  }
  return profile;
}

export function supportedProviderIds(): string[] {
  return Object.keys(PROVIDER_COMMANDS).sort();
}

export function listProviderCommands(): ProviderCommand[] {
  return supportedProviderIds().map((id) => PROVIDER_COMMANDS[id]);
}

interface ManagedSession {
  readonly ownerUserId: string;
  readonly provider: ProviderCommand;
  readonly acpSessionId: string;
  readonly prompts: Array<{ prompt: string; reply: string; at: string }>;
}

export class ACPPlatformSessionManager {
  private readonly managed = new Map<string, ManagedSession>();

  constructor(private readonly store: InMemoryPlatformStore) {}

  startSession(params: {
    roomId: string;
    actorUserId: string;
    provider: string;
    label: string;
  }): AgentSession {
    const profile = getProviderCommand(params.provider);
    const session = this.store.createAgentSession(
      params.roomId,
      params.actorUserId,
      profile.providerId,
      params.label
    );
    this.store.updateAgentSessionStatus(
      session.sessionId,
      params.actorUserId,
      SessionStatus.CONNECTING
    );
    const ready = this.store.updateAgentSessionStatus(
      session.sessionId,
      params.actorUserId,
      SessionStatus.READY
    );
    this.managed.set(session.sessionId, {
      ownerUserId: params.actorUserId,
      provider: profile,
      acpSessionId: `acp_${session.sessionId}`,
      prompts: [],
    });
    return ready;
  }

  prompt(
    sessionId: string,
    actorUserId: string,
    text: string
  ): { session: AgentSession; acpSessionId: string; response: string; simulated: true } {
    if (typeof text !== "string" || !text.trim()) {
      throw new ValidationError("prompt must not be empty");
    }
    if (text.length > 100_000) {
      throw new ValidationError("prompt must be at most 100000 characters");
    }
    const current = this.store.getAgentSession(sessionId, actorUserId);
    const managed = this.managed.get(sessionId);
    if (!managed) {
      throw new NotFoundError(
        `session '${sessionId}' has no live ACP runtime in this manager`
      );
    }
    if (managed.ownerUserId !== actorUserId) {
      throw new AccessDeniedError("ACP process is private to its session owner");
    }
    if (current.status !== SessionStatus.READY) {
      throw new InvalidTransitionError(
        `session '${sessionId}' is not ready to receive a prompt`
      );
    }

    this.store.updateAgentSessionStatus(sessionId, actorUserId, SessionStatus.BUSY);
    const reply = `[Stubbed ${managed.provider.providerId} ACP runtime (${managed.provider.executable})] Received prompt (${text.trim().length} chars) in session ${managed.acpSessionId}.`;
    managed.prompts.push({
      prompt: text.trim(),
      reply,
      at: new Date().toISOString(),
    });
    const ready = this.store.updateAgentSessionStatus(
      sessionId,
      actorUserId,
      SessionStatus.READY
    );
    return {
      session: ready,
      acpSessionId: managed.acpSessionId,
      response: reply,
      simulated: true,
    };
  }

  stopSession(sessionId: string, actorUserId: string): AgentSession {
    const current = this.store.getAgentSession(sessionId, actorUserId);
    const managed = this.managed.get(sessionId);
    if (managed && managed.ownerUserId !== actorUserId) {
      throw new AccessDeniedError("ACP process is private to its session owner");
    }
    this.managed.delete(sessionId);
    if (current.status !== SessionStatus.STOPPED) {
      return this.store.updateAgentSessionStatus(
        sessionId,
        actorUserId,
        SessionStatus.STOPPED
      );
    }
    return current;
  }

  managedSessionIds(actorUserId: string): string[] {
    return Array.from(this.managed.entries())
      .filter(([, entry]) => entry.ownerUserId === actorUserId)
      .map(([id]) => id)
      .sort();
  }
}
