export const DASHBOARD_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Universal AI Platform</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #172033; background: #f5f7fb; }
    * { box-sizing: border-box; }
    body { margin: 0; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 1rem 1.5rem; background: #fff; border-bottom: 1px solid #e2e8f0; position: sticky; top: 0; z-index: 2; }
    h1 { font-size: 1.15rem; margin: 0; } h2 { font-size: 1rem; margin: 0 0 .8rem; }
    main { max-width: 1180px; margin: 1.3rem auto; padding: 0 1rem 2rem; }
    .row { display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
    .layout { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; margin-top: 1rem; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 1rem; min-width: 0; }
    label { display: grid; gap: .3rem; color: #526078; font-size: .82rem; }
    input, select, textarea, button { font: inherit; border: 1px solid #cbd5e1; border-radius: 7px; padding: .5rem .65rem; background: #fff; color: inherit; }
    input, select, textarea { min-width: 0; } button { cursor: pointer; font-weight: 600; } button:hover { background: #eef3ff; }
    .primary { color: #fff; background: #3159c9; border-color: #3159c9; } .primary:hover { background: #2448ac; }
    .muted { color: #64748b; font-size: .85rem; } .notice { padding: .7rem .8rem; border-radius: 8px; background: #fff8e6; color: #6c4b00; margin: 0 0 1rem; }
    .stack { display: grid; gap: .65rem; } .item { border: 1px solid #e6ebf2; border-radius: 8px; padding: .7rem; }
    .item-title { font-weight: 650; } .item-meta { color: #64748b; font-size: .8rem; margin-top: .2rem; overflow-wrap: anywhere; }
    .item-actions { display: flex; gap: .4rem; margin-top: .6rem; flex-wrap: wrap; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 230px; overflow: auto; color: #dbeafe; background: #101827; padding: .75rem; border-radius: 8px; margin: .5rem 0 0; }
    textarea { width: 100%; min-height: 72px; resize: vertical; } .wide { grid-column: 1 / -1; }
    #status { min-height: 1.2rem; } .error { color: #b42318; }
    @media (max-width: 760px) { header { align-items: flex-start; flex-direction: column; } .layout { grid-template-columns: 1fr; } .wide { grid-column: auto; } }
  </style>
</head>
<body>
  <header>
    <div><h1>Universal AI Platform</h1><div class="muted">Workspaces, rooms, sessions and local integrations</div></div>
    <div class="row">
      <label>Local actor ID <input id="actor" value="user_owner" autocomplete="off" /></label>
      <button id="refresh" class="primary">Refresh</button>
    </div>
  </header>
  <main>
    <p class="notice">This dashboard uses the local development identity mode. Keep the server on localhost and enable UAP_ENABLE_INSECURE_DEV_AUTH only for development. It is unavailable in production.</p>
    <div id="status" class="muted" role="status" aria-live="polite"></div>
    <section class="card">
      <div class="row">
        <label>Workspace <select id="workspace"></select></label>
        <form id="new-workspace" class="row"><label>New workspace name <input id="workspace-name" maxlength="120" required /></label><button>Create workspace</button></form>
        <label>Room <select id="room"></select></label>
        <form id="new-room" class="row"><label>New room name <input id="room-name" maxlength="120" required /></label><button>Create room</button></form>
      </div>
    </section>
    <div class="layout">
      <section class="card">
        <h2>Agent sessions</h2>
        <form id="start-session" class="row">
          <label>Provider <select id="provider"></select></label>
          <label>Label <input id="session-label" maxlength="120" value="Agent session" /></label>
          <button class="primary">Start session</button>
        </form>
        <p class="muted">Starting a session launches the selected provider CLI on this host.</p>
        <div id="sessions" class="stack"></div>
      </section>
      <section class="card">
        <h2>Shared tasks</h2>
        <form id="new-task" class="stack">
          <label>Title <input id="task-title" maxlength="160" required /></label>
          <label>Description <textarea id="task-description" maxlength="4000"></textarea></label>
          <label>Assign session <select id="task-session"><option value="">Unassigned</option></select></label>
          <button class="primary">Create task</button>
        </form>
        <div id="tasks" class="stack" style="margin-top:.8rem"></div>
      </section>
      <section class="card">
        <h2>Shared artifacts</h2>
        <form id="new-artifact" class="stack">
          <label>Title <input id="artifact-title" maxlength="160" required /></label>
          <label>Linked task <select id="artifact-task"><option value="">No task</option></select></label>
          <label>Text <textarea id="artifact-content" maxlength="65536" required></textarea></label>
          <button class="primary">Save artifact</button>
        </form>
        <div id="artifacts" class="stack" style="margin-top:.8rem"></div>
      </section>
      <section class="card">
        <h2>Environment adapters</h2>
        <p class="muted">Health checks contact the local adapter without returning page or desktop contents.</p>
        <div id="adapters" class="stack"></div>
      </section>
      <section class="card">
        <h2>Room integrations</h2>
        <p class="muted">Only register local commands you trust. Processes run with this server’s OS account; this dashboard does not sandbox them.</p>
        <form id="new-mcp-server" class="stack">
          <label>Server name <input id="mcp-name" maxlength="120" required /></label>
          <label>Executable path or command <input id="mcp-command" maxlength="512" required /></label>
          <label>Arguments (JSON string array) <textarea id="mcp-args" placeholder='["--stdio"]'></textarea></label>
          <label>Working directory under the workspace root <input id="mcp-working-directory" maxlength="512" /></label>
          <label>Inherited environment variable names (JSON string array) <textarea id="mcp-env-keys" placeholder='["GITHUB_TOKEN"]'></textarea></label>
          <button class="primary">Register local MCP server</button>
        </form>
        <div id="servers" class="stack" style="margin-top:.8rem"></div>
        <h2 style="margin-top:1rem">Permission grants</h2>
        <div id="grants" class="stack"></div>
      </section>
      <section class="card wide">
        <h2>Room audit</h2>
        <div id="audit" class="stack"></div>
      </section>
      <section class="card wide">
        <h2>Session events</h2>
        <div id="events-empty" class="muted">Choose “Watch events” on a session to follow its event updates.</div>
        <pre id="events" aria-live="polite"></pre>
      </section>
    </div>
  </main>
<script>
(() => {
  const byId = (id) => document.getElementById(id);
  const state = { workspaces: [], rooms: [], eventTimer: null, eventCursor: 0, watchSessionId: "", pollingEvents: false, permissionTimer: null, permissionBusy: false, activeRoomId: "", lastResponses: new Map() };
  function setStatus(message, isError) {
    byId("status").textContent = message;
    byId("status").className = isError ? "error" : "muted";
  }
  async function request(path, options) {
    const actorId = byId("actor").value.trim();
    if (!actorId) throw new Error("Enter a local actor ID before using the dashboard.");
    const headers = Object.assign({ "x-actor-user-id": actorId, "content-type": "application/json" }, options && options.headers);
    const response = await fetch(path, Object.assign({}, options, { headers }));
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || response.status + " " + response.statusText);
    return data;
  }
  function clear(node) { node.replaceChildren(); }
  function textNode(tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value == null ? "" : String(value);
    if (className) node.className = className;
    return node;
  }
  function item(title, details) {
    const node = document.createElement("div");
    node.className = "item";
    node.append(textNode("div", title, "item-title"));
    if (details) node.append(textNode("div", details, "item-meta"));
    return node;
  }
  async function loadWorkspaces() {
    const data = await request("/api/workspaces");
    state.workspaces = data.workspaces || [];
    const select = byId("workspace");
    const previous = select.value;
    clear(select);
    for (const workspace of state.workspaces) {
      const option = document.createElement("option");
      option.value = workspace.workspaceId;
      option.textContent = workspace.name;
      select.append(option);
    }
    if (state.workspaces.some((workspace) => workspace.workspaceId === previous)) select.value = previous;
    if (select.value) await loadRooms();
    else { clear(byId("room")); await renderRoom(); }
  }
  async function loadRooms() {
    const data = await request("/api/workspaces/" + encodeURIComponent(byId("workspace").value) + "/rooms");
    state.rooms = data.rooms || [];
    const select = byId("room");
    const previous = select.value;
    clear(select);
    for (const room of state.rooms) {
      const option = document.createElement("option");
      option.value = room.roomId;
      option.textContent = room.name;
      select.append(option);
    }
    if (state.rooms.some((room) => room.roomId === previous)) select.value = previous;
    await renderRoom();
  }
  async function loadProviders() {
    const data = await request("/api/acp/providers");
    const select = byId("provider");
    clear(select);
    for (const provider of data.providers || []) {
      const option = document.createElement("option");
      option.value = provider.providerId;
      option.textContent = provider.providerId;
      select.append(option);
    }
  }
  async function loadAdapters() {
    const data = await request("/api/adapters");
    clear(byId("adapters"));
    for (const registration of data.adapters || []) {
      const descriptor = registration.descriptor;
      const card = item(
        descriptor.displayName,
        descriptor.adapterId + " · v" + descriptor.version + " · " + registration.health +
          (registration.lastHealthCheckAt ? " · checked " + registration.lastHealthCheckAt : " · not checked")
      );
      card.append(textNode("div", "Capabilities: " + descriptor.capabilities.join(", "), "item-meta"));
      if (registration.healthMessage) card.append(textNode("div", registration.healthMessage, "item-meta"));
      const check = document.createElement("button");
      check.textContent = "Check availability";
      check.addEventListener("click", async () => {
        check.disabled = true;
        try {
          await request("/api/adapters/" + encodeURIComponent(descriptor.adapterId) + "/health/check", { method: "POST", body: "{}" });
          await loadAdapters();
          setStatus("Adapter health check completed.", false);
        } catch (error) {
          setStatus(error.message, true);
          check.disabled = false;
        }
      });
      card.append(check);
      byId("adapters").append(card);
    }
    if (!(data.adapters || []).length) byId("adapters").append(item("No environment adapters registered", "Enable an adapter in server configuration to inspect availability."));
  }
  async function renderRoom() {
    const roomId = byId("room").value;
    const previousRoomId = state.activeRoomId;
    if (previousRoomId !== roomId && state.eventTimer) {
      clearInterval(state.eventTimer);
      state.eventTimer = null;
      state.watchSessionId = "";
      clear(byId("events"));
      byId("events-empty").textContent = "Choose “Watch events” on a session to follow its event updates.";
    }
    if (state.permissionTimer) clearInterval(state.permissionTimer);
    state.permissionTimer = null;
    state.activeRoomId = roomId;
    clear(byId("sessions")); clear(byId("servers")); clear(byId("grants")); clear(byId("audit")); clear(byId("tasks")); clear(byId("artifacts"));
    if (!roomId) return;
    const roomPath = "/api/rooms/" + encodeURIComponent(roomId);
    const results = await Promise.all([
      request(roomPath + "/sessions"),
      request(roomPath + "/mcp/servers"),
      request(roomPath + "/grants").catch((error) => ({ grants: [], error: error.message })),
      request(roomPath + "/audit?limit=100").catch((error) => ({ events: [], error: error.message })),
      request(roomPath + "/tasks"),
      request(roomPath + "/artifacts")
    ]);
    if (state.activeRoomId !== roomId || byId("room").value !== roomId) return;
    const sessions = results[0].sessions || [];
    const tasks = results[4].tasks || [];
    const permissionPanels = [];
    const canManageGrants = !results[2].error;
    for (const session of sessions) {
      const card = item(session.label || session.sessionId, session.provider + " · " + session.status + " · " + session.sessionId);
      const isSessionOwner = session.ownerUserId === byId("actor").value.trim();
      if (isSessionOwner) {
        const actions = document.createElement("div");
        actions.className = "item-actions";
        const watch = document.createElement("button");
        watch.textContent = "Watch events";
        watch.addEventListener("click", () => watchEvents(session.sessionId));
        actions.append(watch);
        if (session.status !== "stopped" && session.status !== "failed") {
          const stop = document.createElement("button");
          stop.textContent = "Stop";
          stop.addEventListener("click", async () => {
            try { await request("/api/acp/sessions/" + encodeURIComponent(session.sessionId) + "/stop", { method: "POST", body: "{}" }); await refresh(); }
            catch (error) { setStatus(error.message, true); }
          });
          actions.append(stop);
        }
        const promptForm = document.createElement("form");
        promptForm.className = "row";
        const prompt = document.createElement("input");
        prompt.placeholder = "Send a prompt to this session";
        prompt.setAttribute("aria-label", "Prompt for " + (session.label || session.sessionId));
        prompt.required = true;
        prompt.style.flex = "1";
        const send = document.createElement("button");
        send.textContent = "Send";
        promptForm.append(prompt, send);
        promptForm.addEventListener("submit", async (event) => {
          event.preventDefault();
          send.disabled = true;
          try {
            const outcome = await request("/api/acp/sessions/" + encodeURIComponent(session.sessionId) + "/prompt", { method: "POST", body: JSON.stringify({ text: prompt.value }) });
            prompt.value = "";
            state.lastResponses.set(byId("actor").value.trim() + ":" + session.sessionId, outcome.response || "(No text response · " + (outcome.stopReason || "finished") + ")");
            await refresh();
            setStatus("Prompt finished: " + (outcome.stopReason || "completed"), false);
          } catch (error) { setStatus(error.message, true); }
          finally { send.disabled = false; }
        });
        actions.append(promptForm);
        card.append(actions);
      } else {
        card.append(textNode("div", "Session prompts, events, and controls are private to the session owner.", "item-meta"));
      }
      const permissions = document.createElement("div");
      permissions.className = "stack";
      permissions.setAttribute("aria-live", "polite");
      const responseText = isSessionOwner ? state.lastResponses.get(byId("actor").value.trim() + ":" + session.sessionId) : undefined;
      if (typeof responseText === "string") {
        const responseCard = item("Last ACP response", responseText.length > 12000 ? "Showing the first 12,000 characters" : "Session response");
        const response = document.createElement("pre");
        response.textContent = responseText.slice(0, 12000);
        const saveResponse = document.createElement("button");
        saveResponse.textContent = "Save response as room artifact";
        saveResponse.disabled = responseText.length > 65536;
        if (saveResponse.disabled) responseCard.append(textNode("div", "Response exceeds the 65,536-character artifact limit.", "item-meta"));
        saveResponse.addEventListener("click", async () => {
          saveResponse.disabled = true;
          try {
            await request(roomPath + "/artifacts", {
              method: "POST",
              body: JSON.stringify({ title: "ACP response: " + (session.label || session.sessionId), content: responseText })
            });
            setStatus("ACP response saved as a room artifact.", false);
            await renderRoom();
          } catch (error) {
            setStatus(error.message, true);
            saveResponse.disabled = responseText.length > 65536;
          }
        });
        responseCard.append(response, saveResponse);
        card.append(responseCard);
      }
      appendMessagingControls(card, session, sessions);
      if (isSessionOwner) {
        card.append(textNode("div", "Pending permission requests", "item-title"), permissions);
        permissionPanels.push({ sessionId: session.sessionId, node: permissions });
      }
      byId("sessions").append(card);
    }
    if (!sessions.length) byId("sessions").append(item("No sessions in this room", "Start a provider session to begin."));
    if (permissionPanels.length) {
      const pollPermissions = async () => {
        if (state.permissionBusy || state.activeRoomId !== roomId) return;
        state.permissionBusy = true;
        try {
          await Promise.all(permissionPanels.map((entry) => renderPermissionRequests(entry.sessionId, entry.node)));
        } finally {
          state.permissionBusy = false;
        }
      };
      pollPermissions();
      state.permissionTimer = setInterval(pollPermissions, 5000);
    }
    const sessionSelect = byId("task-session");
    clear(sessionSelect);
    const unassignedSession = document.createElement("option");
    unassignedSession.value = "";
    unassignedSession.textContent = "Unassigned";
    sessionSelect.append(unassignedSession);
    for (const session of sessions) {
      const option = document.createElement("option");
      option.value = session.sessionId;
      option.textContent = session.label + " · " + session.status;
      sessionSelect.append(option);
    }
    const taskSelect = byId("artifact-task");
    clear(taskSelect);
    const noTask = document.createElement("option");
    noTask.value = "";
    noTask.textContent = "No task";
    taskSelect.append(noTask);
    for (const task of tasks) {
      const option = document.createElement("option");
      option.value = task.taskId;
      option.textContent = task.title + " · " + task.status;
      taskSelect.append(option);
      const card = item(task.title, task.description || "No description");
      const status = document.createElement("select");
      status.setAttribute("aria-label", "Task status for " + task.title);
      for (const value of ["todo", "in_progress", "blocked", "completed", "cancelled"]) {
        const statusOption = document.createElement("option");
        statusOption.value = value;
        statusOption.textContent = value.replaceAll("_", " ");
        status.append(statusOption);
      }
      status.value = task.status;
      const assignment = document.createElement("select");
      assignment.setAttribute("aria-label", "Assigned session for " + task.title);
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "Unassigned";
      assignment.append(none);
      for (const session of sessions) {
        const option = document.createElement("option");
        option.value = session.sessionId;
        option.textContent = session.label;
        assignment.append(option);
      }
      assignment.value = task.assignedSessionId || "";
      assignment.addEventListener("change", async () => {
        assignment.disabled = true;
        try {
          await request(roomPath + "/tasks/" + encodeURIComponent(task.taskId), { method: "PATCH", body: JSON.stringify({ assignedSessionId: assignment.value || null }) });
          await renderRoom();
        } catch (error) { setStatus(error.message, true); assignment.value = task.assignedSessionId || ""; }
        finally { assignment.disabled = false; }
      });
      status.addEventListener("change", async () => {
        status.disabled = true;
        try {
          await request(roomPath + "/tasks/" + encodeURIComponent(task.taskId), { method: "PATCH", body: JSON.stringify({ status: status.value }) });
          await renderRoom();
        } catch (error) { setStatus(error.message, true); status.value = task.status; }
        finally { status.disabled = false; }
      });
      card.append(status, assignment);
      byId("tasks").append(card);
    }
    if (!tasks.length) byId("tasks").append(item("No shared tasks", "Create a task to coordinate work in this room."));
    for (const artifact of results[5].artifacts || []) {
      const card = item(artifact.title, (artifact.taskId ? "Task " + artifact.taskId + " · " : "") + artifact.createdAt);
      const content = document.createElement("pre");
      content.textContent = artifact.content;
      card.append(content);
      byId("artifacts").append(card);
    }
    if (!(results[5].artifacts || []).length) byId("artifacts").append(item("No shared artifacts", "Text outputs saved for this room will appear here."));
    for (const server of results[1].servers || []) {
      const serverCard = item(server.name || server.serverId, server.state + " · " + server.toolCount + " tools · " + server.command + " " + (server.args || []).join(" "));
      const actions = document.createElement("div");
      actions.className = "item-actions";
      const discover = document.createElement("button");
      discover.textContent = "Discover tools";
      const toolsPanel = document.createElement("div");
      toolsPanel.className = "stack";
      discover.addEventListener("click", async () => {
        discover.disabled = true;
        clear(toolsPanel);
        try {
          const data = await request(roomPath + "/mcp/servers/" + encodeURIComponent(server.serverId) + "/tools");
          for (const tool of data.tools || []) {
            const toolCard = item(tool.name, tool.description || "No description");
            const sessionSelect = document.createElement("select");
            sessionSelect.setAttribute("aria-label", "Session allowed to call " + tool.name);
            const placeholder = document.createElement("option");
            placeholder.value = "";
            placeholder.textContent = "Choose session";
            sessionSelect.append(placeholder);
            for (const session of sessions) {
              const option = document.createElement("option");
              option.value = session.sessionId;
              option.textContent = (session.label || session.sessionId) + " · " + session.status;
              sessionSelect.append(option);
            }
            const duration = document.createElement("select");
            duration.setAttribute("aria-label", "Permission duration for " + tool.name);
            for (const [value, label] of [["3600000", "1 hour (default)"], ["28800000", "8 hours"], ["86400000", "24 hours"], ["never", "No expiry"]]) {
              const option = document.createElement("option");
              option.value = value;
              option.textContent = label;
              duration.append(option);
            }
            const grant = document.createElement("button");
            grant.textContent = canManageGrants ? "Grant this tool" : "Owner permission required";
            grant.disabled = !canManageGrants;
            grant.addEventListener("click", async () => {
              if (!sessionSelect.value) {
                setStatus("Choose a session before granting this tool.", true);
                return;
              }
              grant.disabled = true;
              try {
                const expiresAt = duration.value === "never" ? null : new Date(Date.now() + Number(duration.value)).toISOString();
                await request(roomPath + "/grants", {
                  method: "POST",
                  body: JSON.stringify({
                    principalType: "session",
                    principalId: sessionSelect.value,
                    resourceType: "mcp_tool",
                    resourceId: server.serverId + ":" + tool.name,
                    operation: "call",
                    effect: "allow",
                    expiresAt
                  })
                });
                setStatus("Tool permission granted to the selected session.", false);
                await renderRoom();
              } catch (error) {
                setStatus(error.message, true);
                grant.disabled = false;
              }
            });
            const toolActions = document.createElement("div");
            toolActions.className = "row";
            toolActions.append(sessionSelect, duration, grant);
            toolCard.append(toolActions);
            toolsPanel.append(toolCard);
          }
          if (!(data.tools || []).length) toolsPanel.append(textNode("div", "This server exposes no tools.", "item-meta"));
          discover.textContent = "Refresh discovered tools";
        } catch (error) {
          toolsPanel.append(textNode("div", "Unable to discover tools: " + error.message, "item-meta"));
        } finally {
          discover.disabled = false;
        }
      });
      if (server.state === "connected") {
        actions.append(discover);
        if (canManageGrants) {
          const stop = document.createElement("button");
          stop.textContent = "Stop (keep config)";
          stop.addEventListener("click", async () => {
            stop.disabled = true;
            try {
              await request(roomPath + "/mcp/servers/" + encodeURIComponent(server.serverId) + "/stop", { method: "POST", body: "{}" });
              setStatus("MCP server stopped; its configuration was retained.", false);
              await renderRoom();
            } catch (error) {
              setStatus(error.message, true);
              stop.disabled = false;
            }
          });
          actions.append(stop);
        }
      } else if (server.state === "stopped" || server.state === "failed") {
        const start = document.createElement("button");
        start.textContent = canManageGrants ? "Start server" : "Owner must start server";
        start.disabled = !canManageGrants;
        start.addEventListener("click", async () => {
          start.disabled = true;
          try {
            await request(roomPath + "/mcp/servers/" + encodeURIComponent(server.serverId) + "/start", { method: "POST", body: "{}" });
            setStatus("MCP server started.", false);
            await renderRoom();
          } catch (error) {
            setStatus(error.message, true);
            start.disabled = false;
          }
        });
        actions.append(start);
      } else {
        actions.append(textNode("span", "Server is starting", "item-meta"));
      }
      if (canManageGrants) {
        const remove = document.createElement("button");
        remove.textContent = "Remove server";
        remove.addEventListener("click", async () => {
          remove.disabled = true;
          try {
            await request(roomPath + "/mcp/servers/" + encodeURIComponent(server.serverId), { method: "DELETE" });
            setStatus("MCP server removed.", false);
            await renderRoom();
          } catch (error) {
            setStatus(error.message, true);
            remove.disabled = false;
          }
        });
        actions.append(remove);
      }
      serverCard.append(actions, toolsPanel);
      byId("servers").append(serverCard);
    }
    if (!(results[1].servers || []).length) byId("servers").append(item("No MCP servers", "Register a trusted local stdio server above."));
    for (const grant of results[2].grants || []) {
      const grantCard = item(grant.operation, grant.effect + " · " + grant.resourceType + " " + grant.resourceId + " · " + grant.principalType + " " + grant.principalId + " · " + (grant.revokedAt ? "revoked" : "active"));
      if (!grant.revokedAt && canManageGrants) {
        const revoke = document.createElement("button");
        revoke.textContent = "Revoke permission";
        revoke.addEventListener("click", async () => {
          revoke.disabled = true;
          try {
            await request("/api/grants/" + encodeURIComponent(grant.grantId), { method: "DELETE" });
            setStatus("Permission revoked.", false);
            await renderRoom();
          } catch (error) {
            setStatus(error.message, true);
            revoke.disabled = false;
          }
        });
        grantCard.append(revoke);
      }
      byId("grants").append(grantCard);
    }
    if (results[2].error) byId("grants").append(item("Permission grants", "Visible to room owners only."));
    else if (!(results[2].grants || []).length) byId("grants").append(item("No permission grants", "Tool discovery does not grant execution permission."));
    for (const event of (results[3].events || []).slice().reverse()) {
      byId("audit").append(item(event.eventType || event.action || "Audit event", event.createdAt || event.timestamp || event.actorUserId || ""));
    }
    if (results[3].error) byId("audit").append(item("Room audit", "Visible to room owners only."));
    else if (!(results[3].events || []).length) byId("audit").append(item("No audit events", "Room activity will appear here."));
  }
  function appendMessagingControls(card, session, sessions) {
    const section = document.createElement("div");
    section.className = "stack";
    section.append(textNode("div", "Recorded room messages", "item-title"));
    section.append(textNode("div", "Messages are stored in the room history; sending one does not automatically prompt a provider.", "item-meta"));
    if (session.ownerUserId !== byId("actor").value.trim()) {
      section.append(textNode("div", "Only this session’s owner can change its messaging consent or read its private history.", "item-meta"));
      card.append(section);
      return;
    }

    const consentLabel = document.createElement("label");
    const consent = document.createElement("input");
    consent.type = "checkbox";
    consent.checked = session.messagingEnabled;
    consent.disabled = !session.messagingEnabled && session.status !== "ready" && session.status !== "busy";
    consentLabel.append(consent, document.createTextNode(" Allow this session to exchange room messages"));
    consent.addEventListener("change", async () => {
      consent.disabled = true;
      try {
        await request("/api/sessions/" + encodeURIComponent(session.sessionId) + "/messaging", {
          method: "PATCH",
          body: JSON.stringify({ enabled: consent.checked })
        });
        await refresh();
      } catch (error) {
        consent.checked = session.messagingEnabled;
        consent.disabled = false;
        setStatus(error.message, true);
      }
    });
    section.append(consentLabel);

    const messageForm = document.createElement("form");
    messageForm.className = "stack";
    const recipientLabel = document.createElement("label");
    recipientLabel.textContent = "Recipient session";
    const recipient = document.createElement("select");
    recipient.required = true;
    let availableRecipients = 0;
    const peers = sessions.filter((candidate) => candidate.sessionId !== session.sessionId);
    if (!peers.length) {
      const option = document.createElement("option");
      option.textContent = "No other sessions in this room";
      option.value = "";
      option.disabled = true;
      recipient.append(option);
    }
    for (const peer of peers) {
      const option = document.createElement("option");
      option.value = peer.sessionId;
      const ready = peer.status === "ready" || peer.status === "busy";
      const enabled = peer.messagingEnabled && ready;
      option.textContent = peer.label + " · " + peer.status + " · " + (peer.messagingEnabled ? "messages on" : "messages off");
      option.disabled = !enabled;
      if (enabled) availableRecipients++;
      recipient.append(option);
    }
    recipientLabel.append(recipient);
    const message = document.createElement("textarea");
    message.maxLength = 4000;
    message.required = true;
    message.placeholder = "Message (saved to platform history)";
    const send = document.createElement("button");
    send.textContent = "Save message";
    send.disabled = !session.messagingEnabled || availableRecipients === 0;
    messageForm.append(recipientLabel, message, send);
    messageForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      send.disabled = true;
      try {
        await request("/api/messages", {
          method: "POST",
          body: JSON.stringify({
            senderSessionId: session.sessionId,
            recipientSessionId: recipient.value,
            body: message.value
          })
        });
        message.value = "";
        setStatus("Message saved to the room history.", false);
        await renderMessages(session.sessionId, history);
      } catch (error) { setStatus(error.message, true); }
      finally { send.disabled = !session.messagingEnabled || availableRecipients === 0; }
    });
    section.append(messageForm);

    const historyButton = document.createElement("button");
    historyButton.textContent = "Load private message history";
    const history = document.createElement("div");
    history.className = "stack";
    historyButton.addEventListener("click", () => renderMessages(session.sessionId, history));
    section.append(historyButton, history);
    card.append(section);
  }

  async function renderMessages(sessionId, panel) {
    try {
      const data = await request("/api/sessions/" + encodeURIComponent(sessionId) + "/messages");
      clear(panel);
      const messages = (data.messages || []).slice(-20);
      if (!messages.length) {
        panel.append(textNode("div", "No room messages", "item-meta"));
        return;
      }
      for (const message of messages) {
        const row = item(message.createdAt, message.senderSessionId + " → " + message.recipientSessionId);
        const body = document.createElement("pre");
        body.textContent = message.body;
        row.append(body);
        panel.append(row);
      }
    } catch (error) {
      clear(panel);
      panel.append(textNode("div", "Unable to load message history: " + error.message, "item-meta"));
    }
  }

  async function renderPermissionRequests(sessionId, panel) {
    try {
      const data = await request("/api/acp/sessions/" + encodeURIComponent(sessionId) + "/permissions");
      clear(panel);
      const requests = data.requests || [];
      if (!requests.length) {
        panel.append(textNode("div", "No pending permission requests", "item-meta"));
        return;
      }
      for (const permission of requests) {
        const call = permission.toolCall || {};
        const heading = call.title || call.name || call.kind || "Provider permission request";
        const details = call.rawInput === undefined ? "Review the requested operation before responding." : JSON.stringify(call.rawInput, null, 2).slice(0, 1500);
        const requestCard = item(heading, details);
        const actions = document.createElement("div");
        actions.className = "item-actions";
        for (const option of permission.options || []) {
          const button = document.createElement("button");
          button.textContent = option.name || option.optionId;
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              await request("/api/acp/sessions/" + encodeURIComponent(sessionId) + "/permissions/" + encodeURIComponent(permission.permissionId), { method: "POST", body: JSON.stringify({ optionId: option.optionId }) });
              await renderPermissionRequests(sessionId, panel);
              setStatus("Permission response submitted: " + (option.name || option.optionId), false);
            } catch (error) {
              setStatus(error.message, true);
              await renderPermissionRequests(sessionId, panel);
            }
          });
          actions.append(button);
        }
        requestCard.append(actions);
        panel.append(requestCard);
      }
    } catch (error) {
      clear(panel);
      panel.append(textNode("div", "Unable to load permission requests: " + error.message, "item-meta"));
    }
  }
  function watchEvents(sessionId) {
    if (state.eventTimer) clearInterval(state.eventTimer);
    state.eventCursor = 0;
    state.watchSessionId = sessionId;
    state.pollingEvents = false;
    clear(byId("events"));
    byId("events-empty").textContent = "Loading events for " + sessionId;
    async function poll() {
      if (state.pollingEvents || state.watchSessionId !== sessionId) return;
      state.pollingEvents = true;
      try {
        const path = "/api/acp/sessions/" + encodeURIComponent(sessionId) + "/events?sinceSequence=" + state.eventCursor;
        const data = await request(path);
        for (const event of data.events || []) {
          state.eventCursor = Math.max(state.eventCursor, event.sequence || 0);
          const line = document.createElement("div");
          line.textContent = (event.occurredAt || "") + " · #" + event.sequence + "\\n" + JSON.stringify(event.update, null, 2);
          byId("events").append(line);
          while (byId("events").childElementCount > 200) byId("events").firstElementChild.remove();
        }
        byId("events-empty").textContent = "Following " + sessionId + " · sequence " + state.eventCursor;
      } catch (error) {
        byId("events-empty").textContent = "Unable to load events: " + error.message;
      } finally {
        state.pollingEvents = false;
      }
    }
    poll();
    state.eventTimer = setInterval(poll, 1500);
  }
  async function refresh() {
    setStatus("Loading…", false);
    try { await loadProviders(); await loadAdapters(); await loadWorkspaces(); setStatus("Updated", false); }
    catch (error) { setStatus(error.message, true); }
  }
  byId("actor").addEventListener("input", () => {
    state.lastResponses.clear();
    if (state.eventTimer) clearInterval(state.eventTimer);
    if (state.permissionTimer) clearInterval(state.permissionTimer);
    state.eventTimer = null;
    state.permissionTimer = null;
    state.watchSessionId = "";
    state.activeRoomId = "";
    for (const id of ["workspace", "room", "sessions", "servers", "grants", "audit", "tasks", "artifacts", "events", "adapters"]) clear(byId(id));
    byId("events-empty").textContent = "Choose “Watch events” on a session to follow its event updates.";
    setStatus("Actor changed. Refresh to reload accessible data.", false);
  });
  byId("refresh").addEventListener("click", refresh);
  byId("workspace").addEventListener("change", () => loadRooms().catch((error) => setStatus(error.message, true)));
  byId("room").addEventListener("change", () => renderRoom().catch((error) => setStatus(error.message, true)));
  byId("new-workspace").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await request("/api/workspaces", { method: "POST", body: JSON.stringify({ name: byId("workspace-name").value }) });
      byId("workspace-name").value = "";
      await loadWorkspaces();
    } catch (error) { setStatus(error.message, true); }
  });
  byId("new-task").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await request("/api/rooms/" + encodeURIComponent(byId("room").value) + "/tasks", {
        method: "POST",
        body: JSON.stringify({ title: byId("task-title").value, description: byId("task-description").value, assignedSessionId: byId("task-session").value || null })
      });
      byId("task-title").value = "";
      byId("task-description").value = "";
      await renderRoom();
    } catch (error) { setStatus(error.message, true); }
  });
  byId("new-artifact").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await request("/api/rooms/" + encodeURIComponent(byId("room").value) + "/artifacts", {
        method: "POST",
        body: JSON.stringify({
          title: byId("artifact-title").value,
          content: byId("artifact-content").value,
          taskId: byId("artifact-task").value || null
        })
      });
      byId("artifact-title").value = "";
      byId("artifact-content").value = "";
      await renderRoom();
    } catch (error) { setStatus(error.message, true); }
  });
  byId("new-mcp-server").addEventListener("submit", async (event) => {
    event.preventDefault();
    let args;
    let envKeys;
    try {
      args = byId("mcp-args").value.trim() ? JSON.parse(byId("mcp-args").value) : [];
      envKeys = byId("mcp-env-keys").value.trim() ? JSON.parse(byId("mcp-env-keys").value) : [];
      if (!Array.isArray(args) || args.some((value) => typeof value !== "string")) throw new Error("Arguments must be a JSON array of strings.");
      if (!Array.isArray(envKeys) || envKeys.some((value) => typeof value !== "string")) throw new Error("Environment keys must be a JSON array of strings.");
      await request("/api/rooms/" + encodeURIComponent(byId("room").value) + "/mcp/servers", {
        method: "POST",
        body: JSON.stringify({
          name: byId("mcp-name").value,
          command: byId("mcp-command").value,
          args,
          workingDirectory: byId("mcp-working-directory").value || undefined,
          envKeys
        })
      });
      byId("mcp-name").value = "";
      byId("mcp-command").value = "";
      byId("mcp-args").value = "";
      byId("mcp-working-directory").value = "";
      byId("mcp-env-keys").value = "";
      setStatus("Local MCP server connected.", false);
      await renderRoom();
    } catch (error) { setStatus(error.message, true); }
  });
  byId("new-room").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await request("/api/workspaces/" + encodeURIComponent(byId("workspace").value) + "/rooms", { method: "POST", body: JSON.stringify({ name: byId("room-name").value }) });
      byId("room-name").value = "";
      await loadRooms();
    } catch (error) { setStatus(error.message, true); }
  });
  byId("start-session").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await request("/api/acp/sessions", { method: "POST", body: JSON.stringify({ roomId: byId("room").value, provider: byId("provider").value, label: byId("session-label").value }) });
      await refresh();
    } catch (error) { setStatus(error.message, true); }
  });
  refresh();
})();
</script>
</body>
</html>`;
