#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";

const pendingPermissions = new Map();
let heldPrompt = null;
let sessionId = "";
const completionPermissionOutcomes = [];

// Synthetic adversarial shutdown fixture: stay alive after stdin EOF and
// ignore a graceful POSIX termination signal until a real force kill.
if (process.argv.includes("--stubborn-stop") && process.platform !== "win32") {
  setInterval(() => undefined, 1_000);
  process.on("SIGTERM", () => undefined);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  if (message.id !== undefined && message.method === "initialize") {
    if (process.argv.includes("--startup-no-response")) return;
    if (process.argv.includes("--startup-initialize-rejected")) {
      send({jsonrpc:"2.0",id:message.id,error:{code:1001,message:"synthetic-private-secret /synthetic/private/workspace"}});
      return;
    }
    if (process.argv.includes("--startup-early-exit")) {
      process.stderr.write("synthetic-private-secret /synthetic/private/workspace");
      process.exit(42);
    }
    if (process.argv.includes("--startup-malformed")) {
      process.stdout.write("not-json synthetic-private-secret\n");
      return;
    }
    if (process.argv.includes("--slow-initialize")) await new Promise(resolve=>setTimeout(resolve,200));
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: process.argv.includes("--startup-protocol-mismatch") ? 2 : 1,
        agentCapabilities: { loadSession: process.argv.includes("--load-session") },
        agentInfo: { name: "fake-test-agent", version: "1.0.0" },
      },
    });
    return;
  }

  if (message.id !== undefined && message.method === "session/new") {
    if (process.argv.includes("--mark-session-new")) writeFileSync("session-new-marker","fixture");
    if (process.argv.includes("--slow-session-new")) await new Promise(resolve=>setTimeout(resolve,200));
    if (process.argv.includes("--auth-fail")) {
      send({jsonrpc:"2.0",id:message.id,error:{code:-32001,message:"Invalid API key; account=synthetic-private-secret",data:"/synthetic/private/workspace"}});
      return;
    }
    if (process.argv.includes("--fail-session-new")) {
      send({jsonrpc:"2.0",id:message.id,error:{code:-32001,message:"private fixture diagnostics"}});
      return;
    }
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

    if (prompt === "invalid-stop-reason") {
      send({jsonrpc:"2.0",id:message.id,result:{stopReason:"synthetic-private-provider-secret"}});
      return;
    }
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
    if (prompt.startsWith("permission-shape-")) {
      const valid = { optionId: "allow-once", name: "Allow once", kind: "allow_once" };
      const options = prompt.endsWith("duplicate")
        ? [valid, { ...valid, kind: "allow_always" }]
        : prompt.endsWith("long-id")
          ? [{ ...valid, optionId: "x".repeat(129) }]
          : prompt.endsWith("many-options")
            ? Array.from({length:33}, (_, index) => ({ ...valid, optionId: "id-"+index }))
            : prompt.endsWith("empty-id") ? [{...valid,optionId:" "}] : [valid];
      const id = "shape-"+prompt;
      const decision = await new Promise(resolve => {
        pendingPermissions.set(id, resolve);
        send({jsonrpc:"2.0",id,method:"session/request_permission",params:{sessionId,options,
          toolCall:{title:"fixture",rawInput:{command:"synthetic fixture"},locations:prompt.endsWith("large-locations") ? [{path:"x".repeat(30000)}] : []}}});
      });
      reply = JSON.stringify(decision);
    }
    if (prompt === "permission-burst" || prompt === "permission-rpc-duplicate") {
      const count = prompt === "permission-burst" ? 20 : 2;
      const requests = [];
      const pending = Array.from({length:count},(_,index) => new Promise(resolve => {
        const id = prompt === "permission-burst" ? "burst-"+index : "repeated-rpc-id";
        pendingPermissions.set(id,resolve);
        requests.push({jsonrpc:"2.0",id,method:"session/request_permission",params:{
          sessionId,options:[{optionId:"allow-once",name:"Allow once",kind:"allow_once"}],toolCall:{title:"fixture"}
        }});
      }));
      process.stdout.write(requests.map(item=>JSON.stringify(item)+"\n").join(""));
      const outcomes=await Promise.all(pending);
      reply=JSON.stringify(outcomes.map(result=>result?.outcome?.outcome));
    }
    if (prompt === "large-session-event") {
      send({jsonrpc:"2.0",method:"session/update",params:{sessionId,update:{sessionUpdate:"tool_call",rawInput:{data:"x".repeat(40_000)}}}});
    }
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
