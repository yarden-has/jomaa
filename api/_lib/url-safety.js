const DEFAULT_MOODLE_URL = "https://moodle26.technion.ac.il";
const DEFAULT_WEBWORK_BASE_URL = "https://webwork.technion.ac.il/webwork2";

function createInvalidUrlError(message = "Disallowed URL") {
  const err = new Error(message);
  err.name = "InvalidUrlError";
  err.statusCode = 400;
  err.code = "INVALID_URL";
  return err;
}

function matchesDomainSuffix(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function isBlockedInternalHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (!host.includes(".")) return true;
  if (host.includes(":") || host.startsWith("[") || host.endsWith("]")) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  if (host.split(".").every((label) => /^(?:0x[0-9a-f]+|\d+)$/i.test(label))) return true;
  return false;
}

function parseValidatedHttpsUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    throw createInvalidUrlError("Invalid URL syntax.");
  }
  if (u.protocol !== "https:") {
    throw createInvalidUrlError("Only HTTPS URLs are allowed.");
  }
  if (u.username || u.password) {
    throw createInvalidUrlError("Credentials in URLs are not allowed.");
  }
  if (u.port && u.port !== "443") {
    throw createInvalidUrlError("Non-standard ports are not allowed.");
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (isBlockedInternalHost(host)) {
    throw createInvalidUrlError("Internal or IP-literal hosts are not allowed.");
  }
  return { url: u, host };
}

export function assertAllowedMoodleUrl(rawUrl, fallback = DEFAULT_MOODLE_URL) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    return fallback;
  }
  const { url, host } = parseValidatedHttpsUrl(trimmed);
  if (!/^moodle\d*\.technion\.ac\.il$/i.test(host)) {
    throw createInvalidUrlError(`Disallowed Moodle host: ${host}`);
  }
  return url.origin;
}

export function assertAllowedWebworkBaseUrl(rawUrl, fallback = DEFAULT_WEBWORK_BASE_URL) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    return fallback;
  }
  const { url, host } = parseValidatedHttpsUrl(trimmed);
  if (host !== "webwork.technion.ac.il") {
    throw createInvalidUrlError(`Disallowed WeBWorK host: ${host}`);
  }
  const cleanPath = url.pathname.replace(/\/+$/, "");
  if (cleanPath !== "/webwork2" && !cleanPath.startsWith("/webwork2/")) {
    throw createInvalidUrlError("Invalid WeBWorK base path.");
  }
  return `${url.origin}${cleanPath}`;
}

export function assertAllowedExternalUrl(rawUrl, { allowMicrosoftAuth = false } = {}) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    throw createInvalidUrlError("URL is required.");
  }
  const { url, host } = parseValidatedHttpsUrl(trimmed);

  const isCoreAllowed =
    matchesDomainSuffix(host, "technion.ac.il") ||
    matchesDomainSuffix(host, "gradescope.com") ||
    matchesDomainSuffix(host, "turnitin.com");

  const isMicrosoftAllowed =
    allowMicrosoftAuth &&
    (matchesDomainSuffix(host, "microsoftonline.com") ||
      matchesDomainSuffix(host, "live.com") ||
      matchesDomainSuffix(host, "msauth.net") ||
      matchesDomainSuffix(host, "msftauth.net") ||
      matchesDomainSuffix(host, "microsoft.com"));

  if (!isCoreAllowed && !isMicrosoftAllowed) {
    throw createInvalidUrlError(`Disallowed external host: ${host}`);
  }
  return url.toString();
}

export function isAllowedBrowserRequestUrl(rawUrl) {
  const str = String(rawUrl || "").trim();
  if (!str) return false;
  if (str === "about:blank" || str.startsWith("data:") || str.startsWith("blob:")) {
    return true;
  }
  let u;
  try {
    u = new URL(str);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "wss:") {
    return false;
  }
  if (u.username || u.password) {
    return false;
  }
  if (u.port && u.port !== "443") {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  return !isBlockedInternalHost(host);
}

export function sanitizeMoodleCalProp(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  return /^userid=\d+&authtoken=[A-Za-z0-9_-]{4,128}$/.test(trimmed) ? trimmed : "";
}
