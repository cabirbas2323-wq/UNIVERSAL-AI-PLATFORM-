/* One same-origin, presentation-only preference for the normal dashboard and messaging page. */
(() => {
  const themes = new Set(["system", "light", "dark"]);
  function normalize(value) {
    if (value === "auto") return "system";
    return themes.has(value) ? value : "system";
  }
  function open() {
    return new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) return reject(new Error("Tarayıcı depolaması kullanılamıyor."));
      let request;
      try { request = indexedDB.open("uap-appearance", 1); }
      catch (error) { reject(error); return; }
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("preferences")) request.result.createObjectStore("preferences");
      };
      request.onerror = request.onblocked = () => reject(new Error("Tarayıcı depolaması kullanılamıyor."));
      request.onsuccess = () => resolve(request.result);
    });
  }
  async function read() {
    const db = await open();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction("preferences", "readonly");
        const request = tx.objectStore("preferences").get("theme");
        tx.oncomplete = () => resolve(normalize(request.result));
        tx.onabort = tx.onerror = () => reject(tx.error || new Error("Tema tercihi okunamadı."));
      } catch (error) { reject(error); }
      finally { db.close(); }
    });
  }
  async function write(value) {
    if (!themes.has(value)) throw new TypeError("Bilinmeyen tema tercihi.");
    const db = await open();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction("preferences", "readwrite");
        tx.objectStore("preferences").put(value, "theme");
        tx.oncomplete = () => resolve(value);
        tx.onabort = tx.onerror = () => reject(tx.error || new Error("Tema tercihi kaydedilemedi."));
      } catch (error) { reject(error); }
      finally { db.close(); }
    });
  }
  function isLight(value) {
    return value === "light" || (value === "system" && globalThis.matchMedia?.("(prefers-color-scheme: light)").matches === true);
  }
  function subscribe(callback) {
    const query = globalThis.matchMedia?.("(prefers-color-scheme: light)");
    if (!query) return () => {};
    query.addEventListener?.("change", callback);
    return () => query.removeEventListener?.("change", callback);
  }
  globalThis.UapAppearance = Object.freeze({ read, write, isLight, subscribe });
})();
