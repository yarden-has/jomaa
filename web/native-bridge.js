const DEFAULT_HTTP_TIMEOUT_MS = 65_000;

export function createNativeHeaders(headerPairs = []) {
  const normalized = [];
  if (Array.isArray(headerPairs)) {
    for (const pair of headerPairs) {
      if (Array.isArray(pair) && pair.length >= 2) {
        normalized.push([String(pair[0]), String(pair[1] ?? "")]);
      }
    }
  }

  return {
    get(name) {
      const target = String(name || "").toLowerCase();
      if (!target) return null;
      const matches = [];
      for (const [k, v] of normalized) {
        if (k.toLowerCase() === target) {
          matches.push(v);
        }
      }
      return matches.length > 0 ? matches.join(", ") : null;
    },
    getSetCookie() {
      const cookies = [];
      for (const [k, v] of normalized) {
        if (k.toLowerCase() === "set-cookie") {
          cookies.push(v);
        }
      }
      return cookies;
    },
    entries() {
      return normalized[Symbol.iterator]();
    }
  };
}

function normalizeRequestHeaders(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === "function") {
    headers.forEach((v, k) => {
      if (v !== undefined && v !== null) out[String(k)] = String(v);
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      if (k && v !== undefined && v !== null) out[String(k)] = String(v);
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && v !== null) out[String(k)] = String(v);
  }
  return out;
}

function makeBridgeError(code, message) {
  const err = new Error(message || code || "NATIVE_BRIDGE_ERROR");
  err.code = code || "NATIVE_BRIDGE_ERROR";
  return err;
}

export function createNativeBridge(options = {}) {
  const transport =
    "transport" in options ? options.transport : (globalThis.JomaaNative ?? null);
  const httpTimeoutMs = options.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const pendingHttp = new Map();
  const pendingAuth = new Map();
  let seq = 0;

  const nextId = (prefix) => `${prefix}-${Date.now()}-${++seq}`;

  const handleMessage = (ev) => {
    let msg;
    try {
      const raw = typeof ev === "string" ? ev : ev?.data;
      msg = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || !msg.id) return;

    if (msg.type === "http_response") {
      const entry = pendingHttp.get(msg.id);
      if (!entry) return;
      pendingHttp.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.errorCode) {
        entry.reject(makeBridgeError(msg.errorCode, msg.error));
      } else {
        entry.resolve(msg);
      }
      return;
    }

    if (msg.type === "auth_result") {
      const entry = pendingAuth.get(msg.id);
      if (!entry) return;
      pendingAuth.delete(msg.id);
      entry.resolve({
        status: msg.status || "error",
        provider: msg.provider === "gradescope" ? "gradescope" : "moodle",
        cookies: Array.isArray(msg.cookies) ? msg.cookies : [],
        userLabel: typeof msg.userLabel === "string" ? msg.userLabel : "",
        userEmail: typeof msg.userEmail === "string" ? msg.userEmail : "",
        cookiesCleared: Boolean(msg.cookiesCleared),
        sesskey: typeof msg.sesskey === "string" ? msg.sesskey : "",
        error: typeof msg.error === "string" ? msg.error : ""
      });
    }
  };

  if (transport && typeof transport.postMessage === "function") {
    if (typeof transport.addEventListener === "function") {
      transport.addEventListener("message", handleMessage);
    } else {
      transport.onmessage = handleMessage;
    }
  }

  function isNativeAvailable() {
    return Boolean(transport && typeof transport.postMessage === "function");
  }

  function httpRequest({ url, method = "GET", headers = {}, body = undefined, redirect = "follow" }) {
    if (!isNativeAvailable()) {
      return Promise.reject(makeBridgeError("BRIDGE_UNAVAILABLE", "Android native HTTP bridge is unavailable"));
    }

    const id = nextId("http");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pendingHttp.has(id)) return;
        pendingHttp.delete(id);
        reject(makeBridgeError("TIMEOUT", "Request timed out waiting for native HTTP response"));
      }, httpTimeoutMs);
      if (typeof timer?.unref === "function") {
        timer.unref();
      }
      pendingHttp.set(id, { resolve, reject, timer });

      try {
        const payload = {
          type: "http",
          id,
          url: String(url),
          method: String(method || "GET").toUpperCase(),
          headers: normalizeRequestHeaders(headers),
          redirect: redirect === "manual" ? "manual" : "follow"
        };
        if (body !== undefined && body !== null) {
          payload.body = typeof body === "string" ? body : String(body);
        }
        transport.postMessage(JSON.stringify(payload));
      } catch (err) {
        pendingHttp.delete(id);
        clearTimeout(timer);
        reject(makeBridgeError("BRIDGE_POST_ERROR", err?.message || "Failed to post HTTP request"));
      }
    });
  }

  function openAuth({
    clearCookies = false,
    provider = "moodle",
    silentFirst = false,
    emailHint = ""
  } = {}) {
    if (!isNativeAvailable()) {
      return Promise.resolve({
        status: "error",
        provider,
        cookies: [],
        userLabel: "",
        userEmail: "",
        error: "שירות ההתחברות של Android אינו זמין."
      });
    }

    const id = nextId("auth");
    return new Promise((resolve) => {
      pendingAuth.set(id, { resolve });
      try {
        transport.postMessage(
          JSON.stringify({
            type: "open_auth",
            id,
            provider: provider === "gradescope" ? "gradescope" : "moodle",
            clearCookies: Boolean(clearCookies),
            silentFirst: Boolean(silentFirst),
            emailHint: String(emailHint || "").trim()
          })
        );
      } catch (err) {
        pendingAuth.delete(id);
        resolve({
          status: "error",
          provider,
          cookies: [],
          userLabel: "",
          userEmail: "",
          error: err?.message || "שגיאה בפתיחת חלון ההתחברות."
        });
      }
    });
  }

  function setTheme(theme) {
    if (!isNativeAvailable()) return;
    try {
      transport.postMessage(
        JSON.stringify({
          type: "set_theme",
          theme: theme === "light" ? "light" : "dark"
        })
      );
    } catch {
      // Ignore theme sync failures
    }
  }

  function consumePendingAuth() {
    if (!isNativeAvailable()) {
      return Promise.resolve(null);
    }
    const id = nextId("pending-auth");
    return new Promise((resolve) => {
      pendingAuth.set(id, {
        resolve: (res) => resolve(res?.status === "success" ? res : null)
      });
      try {
        transport.postMessage(JSON.stringify({ type: "consume_pending_auth", id }));
      } catch {
        pendingAuth.delete(id);
        resolve(null);
      }
    });
  }

  return {
    httpRequest,
    openAuth,
    consumePendingAuth,
    setTheme,
    isNativeAvailable
  };
}

export function createNativeFetch(bridge) {
  return async function nativeFetch(url, init = {}) {
    const res = await bridge.httpRequest({
      url: String(url),
      method: init?.method || "GET",
      headers: init?.headers || {},
      body: init?.body,
      redirect: init?.redirect || "follow"
    });
    const bodyText = typeof res.body === "string" ? res.body : "";
    const status = Number(res.status || 0);
    return {
      ok: typeof res.ok === "boolean" ? res.ok : status >= 200 && status < 300,
      status,
      url: res.url || String(url),
      headers: createNativeHeaders(res.headers || []),
      async text() {
        return bodyText;
      },
      async json() {
        return JSON.parse(bodyText);
      }
    };
  };
}

let cachedDefaultBridge = null;

export function getDefaultBridge() {
  if (globalThis.__JOMAA_MOCK_BRIDGE__) {
    return globalThis.__JOMAA_MOCK_BRIDGE__;
  }
  if (!cachedDefaultBridge) {
    cachedDefaultBridge = createNativeBridge();
  }
  return cachedDefaultBridge;
}
