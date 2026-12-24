import { assertAllowedExternalUrl } from "./url-safety.js";

export function serializeCookieHeader(cookies, targetUrl) {
  if (!Array.isArray(cookies) || cookies.length === 0) return "";
  let host = "";
  let pathname = "/";
  try {
    const u = new URL(targetUrl);
    host = u.hostname.toLowerCase();
    pathname = u.pathname || "/";
  } catch {
    return "";
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const pairs = [];

  for (const c of cookies) {
    if (!c || !c.name) continue;
    if (typeof c.expires === "number" && c.expires > 0 && c.expires < nowSec) {
      continue;
    }
    const rawDomain = String(c.domain || "").toLowerCase().replace(/^\./, "");
    if (rawDomain && host !== rawDomain && !host.endsWith(`.${rawDomain}`)) {
      continue;
    }
    const cPath = c.path || "/";
    if (!pathname.startsWith(cPath)) {
      continue;
    }
    pairs.push(`${c.name}=${c.value ?? ""}`);
  }
  return pairs.join("; ");
}

export function parseSetCookieHeaders(setCookieHeaders, defaultUrl) {
  if (!Array.isArray(setCookieHeaders) || setCookieHeaders.length === 0) return [];
  let defaultDomain = "";
  try {
    defaultDomain = new URL(defaultUrl).hostname.toLowerCase();
  } catch {
    defaultDomain = "";
  }

  const parsed = [];
  for (const rawHeader of setCookieHeaders) {
    if (!rawHeader || typeof rawHeader !== "string") continue;
    const parts = rawHeader.split(";").map(p => p.trim()).filter(Boolean);
    if (parts.length === 0) continue;

    const eqIdx = parts[0].indexOf("=");
    if (eqIdx <= 0) continue;
    const name = parts[0].slice(0, eqIdx).trim();
    const value = parts[0].slice(eqIdx + 1).trim();

    let domain = defaultDomain;
    let path = "/";
    let expires = -1;

    for (let i = 1; i < parts.length; i++) {
      const [attrKey, ...attrValParts] = parts[i].split("=");
      const keyLow = attrKey.trim().toLowerCase();
      const val = attrValParts.join("=").trim();
      if (keyLow === "domain" && val) {
        domain = val.toLowerCase().replace(/^\./, "");
      } else if (keyLow === "path" && val) {
        path = val;
      } else if (keyLow === "max-age" && val) {
        const secs = parseInt(val, 10);
        if (!Number.isNaN(secs)) {
          expires = Math.floor(Date.now() / 1000) + secs;
        }
      } else if (keyLow === "expires" && val && expires === -1) {
        const ms = Date.parse(val);
        if (!Number.isNaN(ms)) {
          expires = Math.floor(ms / 1000);
        }
      }
    }

    parsed.push({ name, value, domain, path, expires });
  }
  return parsed;
}

export function extractSetCookies(resp, url) {
  if (!resp || !resp.headers) return [];
  if (typeof resp.headers.getSetCookie === "function") {
    return parseSetCookieHeaders(resp.headers.getSetCookie(), url);
  }
  const single = typeof resp.headers.get === "function" ? resp.headers.get("set-cookie") : null;
  return single ? parseSetCookieHeaders([single], url) : [];
}

export function mergeCookieJars(existing = [], incoming = []) {
  const map = new Map();
  for (const c of [...existing, ...incoming]) {
    if (!c || !c.name) continue;
    const domain = String(c.domain || "").toLowerCase().replace(/^\./, "");
    const path = c.path || "/";
    const key = `${domain}|${path}|${c.name}`;
    map.set(key, {
      ...c,
      domain: c.domain || domain,
      path
    });
  }
  return Array.from(map.values());
}

export async function fetchWithCookieJar(fetchImpl, initialUrl, initOpts, cookieJar, maxRedirects = 6) {
  let currentUrl = initialUrl;
  let method = initOpts?.method || "GET";
  let body = initOpts?.body;
  let extraHeaders = { ...(initOpts?.headers || {}) };
  let jar = Array.isArray(cookieJar) ? [...cookieJar] : [];
  let lastResp = null;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    currentUrl = assertAllowedExternalUrl(currentUrl, {
      allowMicrosoftAuth: Boolean(initOpts?.allowMicrosoftAuth)
    });
    const reqHeaders = {
      ...extraHeaders,
      Cookie: serializeCookieHeader(jar, currentUrl)
    };
    if (method === "GET" || method === "HEAD") {
      delete reqHeaders["Content-Type"];
    }
    const resp = await fetchImpl(currentUrl, {
      method,
      headers: reqHeaders,
      body: method === "POST" ? body : undefined,
      redirect: "manual"
    });
    jar = mergeCookieJars(jar, extractSetCookies(resp, resp?.url || currentUrl));
    lastResp = resp;

    const redirectLoc = resp?.headers && typeof resp.headers.get === "function"
      ? resp.headers.get("location")
      : null;
    if (!redirectLoc) {
      if (resp?.url) currentUrl = resp.url;
      break;
    }

    currentUrl = new URL(redirectLoc, currentUrl).toString();
    const status = resp.status || 302;
    if (status !== 307 && status !== 308) {
      method = "GET";
      body = undefined;
    }
  }

  const html = lastResp && typeof lastResp.text === "function" ? await lastResp.text() : "";
  return { html, url: currentUrl, cookieJar: jar, status: lastResp?.status || 200 };
}
