import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import authHandler from "./api/auth.js";
import moodleHandler from "./api/moodle.js";
import webworkHandler from "./api/webwork.js";
import gradescopeHandler from "./api/gradescope.js";
import {
  getPoolStats,
  shutdownBrowserPool,
  warmBrowserPool
} from "./api/_lib/browser-pool.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_PUBLIC_DIR = path.join(__dirname, "public");
const DEFAULT_JSON_BODY_LIMIT_BYTES = 1_048_576;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2"
};

function parseIntEnv(value, fallback, min = 1) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (Number.isFinite(parsed) && parsed >= min) {
    return parsed;
  }
  return fallback;
}

function sendJson(res, statusCode, payload, { headOnly = false, extraHeaders = {} } = {}) {
  const bodyBuf = Buffer.from(JSON.stringify(payload), "utf8");
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", String(bodyBuf.length));
  res.setHeader("X-Content-Type-Options", "nosniff");
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(headOnly ? undefined : bodyBuf);
}

function sendText(res, statusCode, text, { headOnly = false, extraHeaders = {} } = {}) {
  const bodyBuf = Buffer.from(text, "utf8");
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Length", String(bodyBuf.length));
  res.setHeader("X-Content-Type-Options", "nosniff");
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(headOnly ? undefined : bodyBuf);
}

function extractRawPathnameAndQuery(rawUrl) {
  const urlStr = String(rawUrl || "/");
  const qIdx = urlStr.indexOf("?");
  const hIdx = urlStr.indexOf("#");
  let pathEnd = urlStr.length;
  if (qIdx !== -1 && qIdx < pathEnd) pathEnd = qIdx;
  if (hIdx !== -1 && hIdx < pathEnd) pathEnd = hIdx;
  const rawPathname = urlStr.slice(0, pathEnd) || "/";

  let queryStr = "";
  if (qIdx !== -1 && (hIdx === -1 || qIdx < hIdx)) {
    const queryEnd = hIdx === -1 ? urlStr.length : hIdx;
    queryStr = urlStr.slice(qIdx + 1, queryEnd);
  }

  const query = {};
  if (queryStr) {
    const params = new URLSearchParams(queryStr);
    for (const [k, v] of params.entries()) {
      query[k] = v;
    }
  }

  return { rawPathname, query };
}

function readJsonBody(req, limitBytes) {
  const contentLengthHeader = req.headers?.["content-length"];
  if (contentLengthHeader !== undefined) {
    const declared = Number.parseInt(String(contentLengthHeader), 10);
    if (Number.isFinite(declared) && declared > limitBytes) {
      req.resume();
      return Promise.resolve({ tooLarge: true });
    }
  }

  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let tooLarge = false;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on("data", (chunk) => {
      if (tooLarge) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > limitBytes) {
        tooLarge = true;
        chunks.length = 0;
        req.resume();
        finish({ tooLarge: true });
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (tooLarge) return;
      if (chunks.length === 0) {
        finish({ body: {} });
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        finish({ body: {} });
        return;
      }
      try {
        finish({ body: JSON.parse(raw) });
      } catch {
        finish({ invalidJson: true });
      }
    });

    req.on("error", () => {
      finish({ readError: true });
    });
  });
}

function roundMb(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

export function createAppServer(options = {}) {
  const publicDir = path.resolve(options.publicDir || DEFAULT_PUBLIC_DIR);
  const jsonBodyLimitBytes =
    options.jsonBodyLimitBytes ??
    parseIntEnv(process.env.JSON_BODY_LIMIT_BYTES, DEFAULT_JSON_BODY_LIMIT_BYTES, 1);

  const authHandlerFn = options.authHandlerFn ?? authHandler;
  const moodleHandlerFn = options.moodleHandlerFn ?? moodleHandler;
  const webworkHandlerFn = options.webworkHandlerFn ?? webworkHandler;
  const gradescopeHandlerFn = options.gradescopeHandlerFn ?? gradescopeHandler;
  const getHealthFn = options.getHealthFn ?? null;
  const isDrainingFn = options.isDrainingFn ?? null;

  const apiRoutes = new Map([
    ["/api/auth", { handler: authHandlerFn, isSse: true }],
    ["/api/moodle", { handler: moodleHandlerFn, isSse: false }],
    ["/api/webwork", { handler: webworkHandlerFn, isSse: false }],
    ["/api/gradescope", { handler: gradescopeHandlerFn, isSse: false }]
  ]);

  const server = http.createServer(async (req, res) => {
    const startMs = Date.now();
    const { rawPathname, query } = extractRawPathnameAndQuery(req.url);
    const method = String(req.method || "GET").toUpperCase();

    let logged = false;
    const logAccess = () => {
      if (logged) return;
      logged = true;
      const durationMs = Date.now() - startMs;
      console.log(`[${new Date().toISOString()}] ${method} ${rawPathname} ${res.statusCode} ${durationMs}ms`);
    };
    res.on("finish", logAccess);
    res.on("close", logAccess);

    try {
      // Health check endpoint
      if (rawPathname === "/api/health") {
        if (method !== "GET" && method !== "HEAD") {
          sendJson(res, 405, { error: "METHOD_NOT_ALLOWED" }, { extraHeaders: { Allow: "GET, HEAD" } });
          return;
        }
        const poolStats = getPoolStats();
        const draining = Boolean(isDrainingFn ? isDrainingFn() : poolStats.draining);
        const mem = process.memoryUsage();
        const basePayload = {
          ok: !draining,
          status: draining ? "draining" : "ok",
          uptimeSec: Math.floor(process.uptime()),
          pool: poolStats,
          memoryMb: {
            rss: roundMb(mem.rss),
            heapUsed: roundMb(mem.heapUsed)
          }
        };
        const payload = getHealthFn ? await getHealthFn(basePayload) : basePayload;
        const statusCode = payload?.ok === false || draining ? 503 : 200;
        sendJson(res, statusCode, payload, {
          headOnly: method === "HEAD",
          extraHeaders: { "Cache-Control": "no-store" }
        });
        return;
      }

      // API routes
      const route = apiRoutes.get(rawPathname);
      if (route) {
        req.query = query;

        if (method === "POST") {
          const parsed = await readJsonBody(req, jsonBodyLimitBytes);
          if (parsed.tooLarge) {
            sendJson(
              res,
              413,
              { error: "PAYLOAD_TOO_LARGE" },
              { extraHeaders: { Connection: "close" } }
            );
            return;
          }
          if (parsed.invalidJson) {
            sendJson(res, 400, { error: "INVALID_JSON" });
            return;
          }
          if (parsed.readError) {
            sendJson(res, 400, { error: "BAD_REQUEST" });
            return;
          }
          req.body = parsed.body;
        }

        if (route.isSse) {
          req.setTimeout?.(0);
          res.setTimeout?.(0);
          res.setHeader("X-Accel-Buffering", "no");
        }

        await route.handler(req, res);
        return;
      }

      // Static file serving
      if (method !== "GET" && method !== "HEAD") {
        sendText(res, 405, "Method Not Allowed", { extraHeaders: { Allow: "GET, HEAD" } });
        return;
      }

      let decodedPathname;
      try {
        decodedPathname = decodeURIComponent(rawPathname);
      } catch {
        sendText(res, 400, "Bad Request");
        return;
      }

      if (decodedPathname.includes("\0")) {
        sendText(res, 400, "Bad Request");
        return;
      }

      const relPath = decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
      if (relPath.includes("\\")) {
        sendText(res, 403, "Forbidden");
        return;
      }

      const resolvedFile = path.resolve(publicDir, relPath);
      if (resolvedFile !== publicDir && !resolvedFile.startsWith(publicDir + path.sep)) {
        sendText(res, 403, "Forbidden");
        return;
      }

      let stat;
      try {
        stat = await fsp.stat(resolvedFile);
      } catch {
        sendText(res, 404, "Not Found");
        return;
      }

      if (!stat.isFile()) {
        sendText(res, 404, "Not Found");
        return;
      }

      const ext = path.extname(resolvedFile).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      const cacheControl =
        ext === ".html" || ext === ".js" || ext === ".mjs" || ext === ".css"
          ? "no-cache"
          : "public, max-age=3600";

      res.statusCode = 200;
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Length", String(stat.size));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "same-origin");
      res.setHeader("Cache-Control", cacheControl);

      if (method === "HEAD") {
        res.end();
        return;
      }

      const stream = fs.createReadStream(resolvedFile);
      stream.on("error", () => {
        if (!res.headersSent) {
          sendText(res, 500, "Internal Server Error");
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 500, { error: "INTERNAL_SERVER_ERROR" });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return server;
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;

if (isMain) {
  const port = parseIntEnv(process.env.PORT, 3000, 1);
  const host = process.env.HOST || "0.0.0.0";
  let draining = false;

  const server = createAppServer({
    isDrainingFn: () => draining
  });

  server.listen(port, host, () => {
    console.log(`Jomaa server listening on http://${host}:${port}`);
    if (process.env.DISABLE_BROWSER_PREWARM !== "1") {
      warmBrowserPool().catch((err) => {
        console.error("Browser prewarm failed:", err?.message || err);
      });
    }
  });

  const handleShutdown = async (signal) => {
    if (draining) return;
    draining = true;
    console.log(`Received ${signal}; draining server...`);

    const closeServerPromise = new Promise((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });

    await Promise.all([closeServerPromise, shutdownBrowserPool(45_000)]);
    process.exit(0);
  };

  process.on("SIGTERM", () => {
    void handleShutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void handleShutdown("SIGINT");
  });
}
