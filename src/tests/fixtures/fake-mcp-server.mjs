#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";

let delayNextCatalog = false;
let changeDuringCatalog = process.argv.includes("--initial-catalog-change");
let churnCatalog = false;
let tools = [
  {
    name: "echo",
    description: "Returns the supplied text.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false
    }
  },
  {
    name: "fail",
    description: "Returns an MCP tool error for tests.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "add-tool",
    description: "Adds a tool and emits notifications/tools/list_changed.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  }
];

if (process.argv.includes("--duplicate-tools")) tools.push({ ...tools[0] });
// Test-only slow startup cleanup, bounded by the manager's process-group
// escalation. Independent safety timeout avoids a long-lived fixture.
if (process.argv.includes("--slow-failed-startup")) {
  tools.push({ ...tools[0] });
  const timer = setInterval(() => {}, 1000);
  process.on("SIGTERM", () => {});
  setTimeout(() => { clearInterval(timer); process.exit(0); }, 8000).unref();
}
if (process.argv.includes("--ambiguous-tool")) tools.push({ ...tools[0], name: " echo " });

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.exitCode = 1;
    return;
  }

  if (message.method === "initialize" && message.id !== undefined) {
    result(message.id, {
      protocolVersion: "2025-11-25",
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: "fake-mcp-server", version: "1.0.0" }
    });
    return;
  }

  if (message.method === "notifications/initialized") return;

  if (message.method === "tools/list" && message.id !== undefined) {
    if (process.argv.includes("--count-catalog-reads")) appendFileSync("catalog-reads.log", "read\n");
    if (changeDuringCatalog || churnCatalog) {
      const snapshot = tools;
      changeDuringCatalog = false;
      tools = tools.filter(tool => tool.name !== "fail");
      tools = [...tools.filter(tool => tool.name !== "fresh-tool"), {name:"fresh-tool", inputSchema:{type:"object"}}];
      send({jsonrpc:"2.0",method:"notifications/tools/list_changed"});
      result(message.id,{tools:snapshot});
      return;
    }
    if (delayNextCatalog) {
      delayNextCatalog = false;
      writeFileSync("catalog-refresh.started", "started");
      const stopAt = Date.now() + 5000;
      const timer = setInterval(() => {
        if (existsSync("catalog-refresh.release") || Date.now() >= stopAt) {
          clearInterval(timer);
          result(message.id, { tools });
        }
      }, 10);
      return;
    }
    result(message.id, { tools });
    return;
  }

  if (message.method === "tools/call" && message.id !== undefined) {
    const name = message.params?.name;
    const args = message.params?.arguments ?? {};
    if (name === "echo") {
      if (args.text === "malformed-rpc-null") { send(null);return; }
      if (args.text === "malformed-rpc-error") {send({jsonrpc:"2.0",id:message.id,error:{code:{toString:"bad"},message:"private malformed error"}});return;}
      if (args.text === "malformed-rpc-mixed") {send({jsonrpc:"2.0",id:message.id,result:{content:[]},error:{code:-1,message:"private malformed error"}});return;}
      if (args.text === "delayed-private-result") {
        appendFileSync("delayed-result.started", "started\n");
        const stopAt = Date.now() + 4000;
        const timer = setInterval(() => {
          if (existsSync("delayed-result.release") || Date.now() >= stopAt) {
            clearInterval(timer);
            result(message.id, { content: [{ type: "text", text: "private fixture result" }] });
          }
        }, 10);
        return;
      }
      // Test-only tool which deliberately receives but never responds.
      if (args.text === "hold-open") {
        appendFileSync("hold-open.started", "started\n");
        return;
      }
      result(message.id, {
        content: [{ type: "text", text: "echo: " + String(args.text ?? "") }]
      });
      return;
    }
    if (name === "fail") {
      result(message.id, {
        isError: true,
        content: [{ type: "text", text: "intentional tool failure" }]
      });
      return;
    }
    if (name === "add-tool") {
      if (args.delayCatalog === true) delayNextCatalog = true;
      if (args.changeDuringCatalog === true) changeDuringCatalog = true;
      if (args.churnCatalog === true) churnCatalog = true;
      if (!tools.some((tool) => tool.name === "new-tool")) {
        tools = [...tools, {
          name: "new-tool",
          description: "Added dynamically.",
          inputSchema: { type: "object", properties: {} }
        }];
      }
      const notifications = args.notifyBurst === true ? 25 : 1;
      for (let i = 0; i < notifications; i++) send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      result(message.id, {
        content: [{ type: "text", text: "tool added" }]
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: "Unknown test tool" }
    });
  }
});
