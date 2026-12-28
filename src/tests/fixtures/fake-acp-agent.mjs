#!/usr/bin/env node
import { createInterface } from "node:readline";

const pendingPermissions = new Map();
let heldPrompt = null;
let sessionId = "";
const completionPermissionOutcomes = [];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  if (message.id !== undefined && message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: process.argv.includes("--load-session") },
        agentInfo: { name: "fake-test-agent", version: "1.0.0" },
      },
    });
    return;
  }

  if (message.id !== undefined && message.method === "session/new") {
    sessionId = `fake-session-${process.pid}`;
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { sessionId },
    });
    return;
  }

  if (message.id !== undefined && message.method === "session/load") {
    if (!process.argv.includes("--load-session") || !/^fake-session-\d+$/.test(message.params?.sessionId) ||
        message.params.cwd !== process.cwd() || message.params.mcpServers?.length !== 0) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Invalid load request" } });
      return;
    }
    sessionId = message.params.sessionId;
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }

  if (message.id !== undefined && message.method === "session/prompt") {
    const prompt = Array.isArray(message.params?.prompt)
      ? message.params.prompt.map((block) => block.text ?? "").join("")
      : "";

    if (prompt === "malformed-rpc-null") { send(null); return; }
    if (prompt === "malformed-rpc-error") { send({jsonrpc:"2.0",id:message.id,error:{code:{toString:"bad"},message:"private malformed error"}});return; }
    if (prompt === "malformed-rpc-mixed") { send({jsonrpc:"2.0",id:message.id,result:{stopReason:"end_turn"},error:{code:-1,message:"private malformed error"}});return; }
    if (prompt === "crash-now") {
      process.exit(42);
    }
    if (prompt === "stdout-flood") {
      process.stdout.write("x".repeat(1_000_001));
      return;
    }

    if (prompt === "hold-cancel") {
      heldPrompt = message.id;
      send({jsonrpc:"2.0",method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"waiting"}}}});
      return;
    }
    if (prompt === "hold-ignore-cancel") {
      send({jsonrpc:"2.0",method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"ignoring"}}}});
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    let reply = `fake reply: ${prompt}`;
    if (prompt === "permission-across-completion") {
      // A provider can return a prompt result while a permission request is
      // outstanding, then send another request in the same stdout write.
      const request = (id) => {
        pendingPermissions.set(id, result => completionPermissionOutcomes.push(result?.outcome?.outcome));
        return { jsonrpc: "2.0", id, method: "session/request_permission", params: {
          sessionId, toolCall: { toolCallId: id, title: "fixture" },
          options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
        }};
      };
      process.stdout.write([request("before-result"), { jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } }, request("after-result")]
        .map(item => JSON.stringify(item) + "\n").join(""));
      return;
    }
    if (prompt === "permission-completion-audit") reply = JSON.stringify(completionPermissionOutcomes);
    if (prompt.includes("ask-permission")) {
      const permissionId = `permission-${Date.now()}`;
      const decision = await new Promise((resolve) => {
        pendingPermissions.set(permissionId, resolve);
        send({
          jsonrpc: "2.0",
          id: permissionId,
          method: "session/request_permission",
          params: {
            sessionId,
            toolCall: {
              toolCallId: "tool-1",
              title: "Run the requested test",
              name: "terminal",
              kind: "execute",
              status: "pending",
              rawInput: { command: "npm test" },
            },
            options: [
              { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
              { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
            ],
          },
        });
      });
      reply =
        decision?.outcome?.outcome === "selected" &&
        decision.outcome.optionId === "allow-once"
          ? "permission granted"
          : "permission rejected";
    }

    if (prompt === "wrong-session-update") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "unrelated-session",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "misattributed message" },
          },
        },
      });
    }

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: `message-${Date.now()}`,
          content: { type: "text", text: reply },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { stopReason: "end_turn" },
    });
    return;
  }

  if (message.id !== undefined && pendingPermissions.has(String(message.id))) {
    const resolveDecision = pendingPermissions.get(String(message.id));
    pendingPermissions.delete(String(message.id));
    resolveDecision(message.result);
    return;
  }

  if (message.method === "session/cancel") {
    if (message.params?.sessionId === sessionId && heldPrompt !== null) {
      const id = heldPrompt; heldPrompt = null;
      send({jsonrpc:"2.0",id,result:{stopReason:"cancelled"}});
    }
    return;
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  try {
    const message = JSON.parse(line);
    void handle(message);
  } catch {
    process.exitCode = 1;
  }
});
