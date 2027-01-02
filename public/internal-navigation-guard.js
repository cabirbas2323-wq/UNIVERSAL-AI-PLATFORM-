/** Confirm before a same-tab UAP route change can discard transient page state. */
export function installInternalNavigationGuard({ shouldWarn, message }) {
  const onClick = (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!anchor || anchor.hasAttribute("download") || (anchor.target && anchor.target.toLowerCase() !== "_self")) return;
    let target;
    try { target = new URL(anchor.href, location.href); } catch { return; }
    if (target.origin !== location.origin || (target.pathname === location.pathname && target.search === location.search)) return;
    if (!shouldWarn()) return;
    if (!window.confirm(message)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

/**
 * Keep the live messaging document mounted while the same local application's
 * dashboard is displayed. No RTC controller, grant, draft or transcript is
 * copied, serialized, or sent to another document. Only route names and a
 * bounded unread count cross the same-origin frame boundary.
 *
 * Android's packaged messaging-only WebView and non-local deployments do not
 * expose this dashboard endpoint, so leave their existing navigation alone.
 */
export function installPersistentMessagingNavigation({ shouldKeep, onReturn = () => {} }) {
  const supported = window.top === window && location.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  let frame, ready = false, hidden = false, currentView = "messages", unread = 0, timer;
  const originalPath = location.pathname;
  let originalTitle = document.title;
  const routeNames = new Set(["home", "rooms", "settings"]);
  const origin = location.origin;
  const ui = [document.querySelector(".skip-link"), document.getElementById("rail"), document.getElementById("stage")];
  function destination(view) { return view === "messages" ? originalPath : "/" + (view === "home" ? "" : "#" + view); }
  function routeFromURL() {
    if (location.pathname === originalPath) return "messages";
    if (location.pathname !== "/") return null;
    return location.hash === "#rooms" ? "rooms" : location.hash === "#settings" ? "settings" : "home";
  }
  function writeRoute(view, replace = false) {
    if (location.pathname + location.hash !== destination(view))
      history[replace ? "replaceState" : "pushState"]({ uapMessagingView: view }, "", destination(view));
  }
  function send(type, fields = {}) {
    if (ready) frame.contentWindow.postMessage({ type, ...fields }, origin);
  }
  function updateUnread(count) {
    unread = Number.isSafeInteger(count) ? Math.max(0, Math.min(999, count)) : 0;
    send("uap-local-dashboard-unread", { count: unread });
  }
  function returnToMessages(write = true) {
    clearTimeout(timer);
    currentView = "messages";
    if (write) writeRoute("messages");
    if (frame) frame.hidden = true;
    if (hidden) {
      hidden = false;
      document.body.classList.remove("uap-dashboard-visible");
      for (const element of ui) if (element) element.hidden = false;
      document.title = originalTitle;
      onReturn();
      window.dispatchEvent(new Event("uap-local-dashboard-return"));
      document.getElementById("chat")?.focus({ preventScroll: true });
    }
  }
  function frameFailure() {
    if (currentView === "messages") return;
    returnToMessages(false);
    writeRoute("messages", true);
    frame?.remove(); frame = undefined; ready = false;
    const status = document.getElementById("status");
    if (status) status.textContent = "Yönetim ekranı açılamadı. Mesajlaşma ve açık odalar korundu; yeniden deneyebilirsiniz.";
  }
  function revealDashboard(view) {
    if (!frame || !ready || currentView !== view) return;
    clearTimeout(timer);
    hidden = true;
    for (const element of ui) if (element) element.hidden = true;
    document.body.classList.add("uap-dashboard-visible");
    frame.hidden = false;
    document.title = "Universal AI Platform | Yerel yönetim";
    frame.focus({ preventScroll: true });
    updateUnread(unread);
  }
  function showDashboard(view, write = true, fromFrame = false) {
    if (!routeNames.has(view)) return;
    if (!hidden) originalTitle = document.title;
    currentView = view;
    if (write) writeRoute(view);
    if (!frame) {
      frame = document.createElement("iframe");
      frame.id = "uap-live-dashboard";
      frame.title = "Yerel yönetim";
      frame.hidden = true;
      // The only embeddable endpoint is the exact local dashboard. Anchors
      // within it remain local, and external tools keep their separate tabs.
      frame.src = "/ui/dashboard-frame#" + view;
      frame.referrerPolicy = "no-referrer";
      frame.addEventListener("error", frameFailure);
      document.body.append(frame);
      timer = setTimeout(frameFailure, 10000);
    } else if (ready) {
      if (!fromFrame) send("uap-local-dashboard-select", { view });
      if (!hidden) revealDashboard(view);
    } else {
      clearTimeout(timer);
      timer = setTimeout(frameFailure, 10000);
    }
  }
  if (supported) {
    // Register before the legacy destructive-navigation confirmation guard.
    document.addEventListener("click", event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("#rail a[href]") : null;
      if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, location.href);
      if (url.origin !== origin || url.pathname !== "/" || url.search ||
        !["", "#rooms", "#settings"].includes(url.hash)) return;
      if ((!shouldKeep() && !frame) || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      showDashboard(url.hash === "#rooms" ? "rooms" : url.hash === "#settings" ? "settings" : "home");
    }, true);
    window.addEventListener("message", event => {
      if (event.origin !== origin || !frame || event.source !== frame.contentWindow ||
        !event.data || typeof event.data !== "object") return;
      const { type, view } = event.data;
      if (type === "uap-local-dashboard-ready") {
        ready = true;
        if (currentView !== "messages") {
          send("uap-local-dashboard-select", { view: currentView });
          revealDashboard(currentView);
        }
      } else if (ready && hidden && type === "uap-local-dashboard-route" && routeNames.has(view)) {
        showDashboard(view, true, true);
      } else if (ready && hidden && type === "uap-local-dashboard-return") {
        returnToMessages();
      }
    });
    window.addEventListener("popstate", () => {
      if (!frame) return;
      const view = routeFromURL();
      if (view === "messages") returnToMessages(false);
      else if (view) showDashboard(view, false);
    });
    // Existing pagehide ownership/cleanup remains authoritative on reload,
    // closing the tab, or actually leaving the application's document.
    window.addEventListener("pagehide", () => clearTimeout(timer));
  }
  return Object.freeze({ isHidden: () => hidden, updateUnread });
}
