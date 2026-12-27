import assert from "node:assert/strict";
import { after, test } from "node:test";
import { runInNewContext } from "node:vm";
import { WorkspaceRole } from "../platform/models.js";

process.env.NODE_ENV = "test";
const { app, store, policy, mcpManager } = await import("../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
if (!address || typeof address === "string") throw new Error("catalog UI listener failed");
const base = `http://127.0.0.1:${address.port}`;
after(async () => {
  await mcpManager.stopAll();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

class Element {
  value = "";
  textContent = "";
  disabled = false;
  children: Element[] = [];
  listeners = new Map<string, () => unknown>();
  constructor(readonly select = false) {}
  addEventListener(event: string, listener: () => unknown) { this.listeners.set(event, listener); }
  replaceChildren(...children: Element[]) { this.children = children; if (this.select) this.value = ""; }
  add(child: Element) { this.children.push(child); if (this.children.length === 1) this.value = child.value; }
  append(child: Element) { this.children.push(child); }
  querySelectorAll(_query: string) { return []; }
  async fire(event: string) { await this.listeners.get(event)?.(); }
}
class Option extends Element {
  constructor(label: string, value: string) { super(); this.textContent = label; this.value = value; }
}

async function dashboard(actor: string) {
  const elements = new Map<string, Element>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element([
      "workspace","room","session","recipient","provider","catalog-template",
    ].includes(id)));
    return elements.get(id)!;
  };
  get("actor").value = actor;
  const requests: {url:string;method:string;body:unknown}[] = [];
  const script = await (await fetch(base + "/ui/dashboard.js")).text();
  runInNewContext(script, {
    document:{getElementById:get,createElement:()=>new Element()},
    Option,
    fetch: (url:string, options: RequestInit) => {
      requests.push({url,method:String(options.method),body: options.body ? JSON.parse(String(options.body)) : null});
      return fetch(base + url, options);
    },
  });
  return {get, requests};
}

test("catalog UI controls have labels, live recommendation status and no inline script", async () => {
  const response = await fetch(base + "/",{headers:{accept:"text/html"}});
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<label for="catalog-template">/);
  assert.match(html, /<label for="recommend-input">/);
  assert.match(html, /id="recommend-status" role="status" aria-live="polite"/);
  assert.match(html, /id="catalog-create" type="button"/);
  assert.match(html, /<pre id="catalog-detail" [^>]*tabindex="0"/);
  assert.match(html, /<pre id="recommend-output" [^>]*tabindex="0"/);
  assert.doesNotMatch(html, /onclick=|<script>/);
});

test("dashboard shows versioned catalogue and declared recommendation, creates exactly selected version only on click", async () => {
  const actor = "catalog_ui_owner";
  const workspace = store.createWorkspace("Catalog UI", actor);
  const {get,requests} = await dashboard(actor);
  assert.equal(get("catalog-create").disabled,true);
  await get("connect").fire("click");
  assert.equal(get("workspace").value,workspace.workspaceId);
  assert.equal(get("catalog-load").disabled,false);
  await get("catalog-load").fire("click");
  assert.equal(get("catalog-template").children.length,8);
  assert.equal(get("catalog-template").value,"");
  assert.equal(get("catalog-create").disabled,true);
  assert.ok(get("catalog-template").children.some(option=>option.value==="video-editing@1"));
  get("catalog-template").value = "video-editing@1";
  await get("catalog-template").fire("change");
  assert.match(get("catalog-detail").textContent,/Video düzenleme/);
  assert.match(get("catalog-detail").textContent,/media-files/);
  get("recommend-input").value = JSON.stringify({tools:[
    {toolId:"editor:render",capabilities:["video.edit","video.render"]},
    {toolId:"editor:inspect",capabilities:["media.inspect","media.read"]},
  ],resources:["editing-brief"]});
  await get("catalog-recommend").fire("click");
  assert.match(get("recommend-output").textContent,/Doğrulanmamış beyanlara dayalıdır/);
  assert.match(get("recommend-output").textContent,/video-editing@1/);
  assert.match(get("recommend-output").textContent,/editor:render/);
  assert.match(get("recommend-output").textContent,/media-files/);
  assert.equal(store.listRooms(workspace.workspaceId,actor).length,0);
  assert.equal(requests.filter(request=>request.url.endsWith("/instantiate")).length,0);

  // A tampered selection cannot trigger an arbitrary instantiation.
  get("catalog-template").value = "video-editing@999";
  await get("catalog-template").fire("change");
  assert.equal(get("catalog-create").disabled,true);
  await get("catalog-create").fire("click");
  assert.equal(requests.filter(request=>request.url.endsWith("/instantiate")).length,0);
  get("catalog-template").value = "video-editing@1";
  await get("catalog-template").fire("change");
  await get("catalog-create").fire("click");
  assert.ok(requests.some(request=>request.url.endsWith("/video-editing%401/instantiate")));
  const rooms = store.listRooms(workspace.workspaceId,actor);
  assert.equal(rooms.length,3);
  for (const room of rooms) {
    assert.equal(room.templateId,"video-editing@1");
    assert.deepEqual(store.listRoomSessions(room.roomId,actor),[]);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId,actor),[]);
  }
});

test("invalid declarations are not sent; changed identity clears data and prevents stale actions", async () => {
  const actor = "catalog_ui_second";
  store.createWorkspace("Catalog UI second",actor);
  const {get,requests} = await dashboard(actor);
  await get("connect").fire("click");
  await get("catalog-load").fire("click");
  get("recommend-input").value = JSON.stringify({tools:[{toolId:"tool",capabilities:["override permission"]}]});
  await get("catalog-recommend").fire("click");
  assert.equal(requests.filter(request=>request.url.endsWith("/room-template-recommendations")).length,0);
  assert.match(get("recommend-status").textContent,/Geçersiz/);
  get("recommend-input").value = JSON.stringify({tools:[{toolId:"doc",capabilities:["document.read"]}]});
  await get("catalog-recommend").fire("click");
  assert.match(get("recommend-output").textContent,/research@1/);
  get("recommend-input").value = "";
  await get("recommend-input").fire("input");
  assert.match(get("recommend-output").textContent,/Öneriler burada/);
  get("actor").value="different-actor";
  await get("actor").fire("input");
  assert.equal(get("recommend-input").value,"");
  assert.match(get("recommend-output").textContent,/Öneriler burada/);
  assert.equal(get("catalog-template").children.length,1);
  assert.equal(get("catalog-create").disabled,true);
  assert.equal(get("catalog-recommend").disabled,true);
  const n = requests.length;
  await get("catalog-create").fire("click");
  await get("catalog-recommend").fire("click");
  assert.equal(requests.length,n);
});

test("viewer may see recommendations but cannot create rooms; server permission check remains authoritative", async () => {
  const owner = "catalog_view_owner", viewer = "catalog_viewer";
  const workspace = store.createWorkspace("Viewer workspace",owner);
  store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
  const {get} = await dashboard(viewer);
  await get("connect").fire("click");
  await get("catalog-load").fire("click");
  get("recommend-input").value = JSON.stringify({tools:[{toolId:"docs",capabilities:["document.read"]}]});
  await get("catalog-recommend").fire("click");
  assert.match(get("recommend-output").textContent,/research@1/);
  get("catalog-template").value="research@1";
  await get("catalog-template").fire("change");
  await get("catalog-create").fire("click");
  assert.match(get("status").textContent,/403/);
  assert.equal(store.listRooms(workspace.workspaceId,owner).length,0);
});
