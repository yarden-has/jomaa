import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import {
  AuthQueueFullError,
  createBrowserPool
} from "../api/_lib/browser-pool.js";
import { createAppServer } from "../server.js";

function createFakeBrowserFactory() {
  let browserSeq = 0;
  let contextSeq = 0;
  const browsers = [];

  const launchBrowserFn = async () => {
    const id = ++browserSeq;
    let connected = true;
    const contexts = [];
    const browser = {
      id,
      contexts,
      closeCalls: 0,
      isConnected: () => connected,
      crash: () => {
        connected = false;
      },
      newContext: async (opts) => {
        const ctxId = ++contextSeq;
        let closeCalls = 0;
        const ctx = {
          id: ctxId,
          browserId: id,
          opts,
          get closeCalls() {
            return closeCalls;
          },
          close: async () => {
            closeCalls += 1;
          }
        };
        contexts.push(ctx);
        return ctx;
      },
      close: async () => {
        browser.closeCalls += 1;
        connected = false;
      }
    };
    browsers.push(browser);
    return browser;
  };

  return { launchBrowserFn, browsers };
}

function rawHttpRequest(port, { method = "GET", path = "/", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8")
        });
      });
    });
    req.on("error", reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

async function startTestServer(options = {}) {
  const server = createAppServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
      setImmediate(() => server.closeIdleConnections?.());
    });
  return { server, port: address.port, close };
}

describe("createBrowserPool", () => {
  it("reuses a single warm browser, creates isolated contexts, and makes release idempotent", async () => {
    const { launchBrowserFn, browsers } = createFakeBrowserFactory();
    const pool = createBrowserPool({
      maxConcurrent: 2,
      maxQueue: 5,
      staggerMs: 0,
      recycleAfter: 10,
      idleRecycleMs: 0,
      launchBrowserFn
    });

    await Promise.all([pool.warm(), pool.warm()]);
    assert.equal(browsers.length, 1);

    const s1 = await pool.acquire({ contextOptions: { locale: "he-IL", id: 1 } });
    const s2 = await pool.acquire({ contextOptions: { locale: "en-US", id: 2 } });

    assert.equal(browsers.length, 1);
    assert.notEqual(s1.context.id, s2.context.id);
    assert.equal(s1.context.browserId, s2.context.browserId);
    assert.equal(pool.getStats().activeAuth, 2);

    await s1.release();
    await s1.release();
    assert.equal(s1.context.closeCalls, 1);
    assert.equal(pool.getStats().activeAuth, 1);
    assert.equal(pool.getStats().totalHandled, 1);

    await s2.release();
    assert.equal(s2.context.closeCalls, 1);
    assert.equal(pool.getStats().activeAuth, 0);
    assert.equal(pool.getStats().totalHandled, 2);
    assert.equal(pool.getStats().browserConnected, true);

    await pool.shutdown();
  });

  it("enforces maxConcurrent, FIFO ordering, and live onQueuePosition updates", async () => {
    const { launchBrowserFn } = createFakeBrowserFactory();
    const pool = createBrowserPool({
      maxConcurrent: 1,
      maxQueue: 5,
      staggerMs: 0,
      recycleAfter: 100,
      idleRecycleMs: 0,
      launchBrowserFn
    });

    const first = await pool.acquire({ contextOptions: { tag: "first" } });
    const order = [];
    const positions = { second: [], third: [], fourth: [] };

    const p2 = pool
      .acquire({
        contextOptions: { tag: "second" },
        onQueuePosition: (pos, total) => positions.second.push([pos, total])
      })
      .then((slot) => {
        order.push("second");
        return slot;
      });
    const p3 = pool
      .acquire({
        contextOptions: { tag: "third" },
        onQueuePosition: (pos, total) => positions.third.push([pos, total])
      })
      .then((slot) => {
        order.push("third");
        return slot;
      });
    const p4 = pool
      .acquire({
        contextOptions: { tag: "fourth" },
        onQueuePosition: (pos, total) => positions.fourth.push([pos, total])
      })
      .then((slot) => {
        order.push("fourth");
        return slot;
      });

    assert.equal(pool.getStats().activeAuth, 1);
    assert.equal(pool.getStats().queuedAuth, 3);
    assert.deepEqual(positions.second[0], [1, 1]);
    assert.deepEqual(positions.third[0], [2, 2]);
    assert.deepEqual(positions.fourth[0], [3, 3]);

    await first.release();
    const second = await p2;
    assert.deepEqual(positions.third.at(-1), [1, 2]);
    assert.deepEqual(positions.fourth.at(-1), [2, 2]);

    await second.release();
    const third = await p3;
    assert.deepEqual(positions.fourth.at(-1), [1, 1]);

    await third.release();
    const fourth = await p4;
    await fourth.release();

    assert.deepEqual(order, ["second", "third", "fourth"]);
    assert.equal(pool.getStats().queuedAuth, 0);
    assert.equal(pool.getStats().totalHandled, 4);

    await pool.shutdown();
  });

  it("handles AbortSignal before queuing and while queued with position updates", async () => {
    const { launchBrowserFn } = createFakeBrowserFactory();
    const pool = createBrowserPool({
      maxConcurrent: 1,
      maxQueue: 5,
      staggerMs: 0,
      recycleAfter: 100,
      idleRecycleMs: 0,
      launchBrowserFn
    });

    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () => pool.acquire({ signal: preAborted.signal }),
      (err) => err?.name === "AbortError"
    );

    const active = await pool.acquire();
    const ac1 = new AbortController();
    const waiter2Positions = [];

    const p1 = pool.acquire({ signal: ac1.signal });
    const p2 = pool.acquire({
      onQueuePosition: (pos, total) => waiter2Positions.push([pos, total])
    });

    assert.deepEqual(waiter2Positions[0], [2, 2]);
    ac1.abort();

    await assert.rejects(
      () => p1,
      (err) => err?.name === "AbortError"
    );
    assert.equal(pool.getStats().queuedAuth, 1);
    assert.deepEqual(waiter2Positions.at(-1), [1, 1]);

    await active.release();
    const second = await p2;
    await second.release();
    await pool.shutdown();
  });

  it("rejects with AuthQueueFullError (503) when the queue is full", async () => {
    const { launchBrowserFn } = createFakeBrowserFactory();
    const pool = createBrowserPool({
      maxConcurrent: 1,
      maxQueue: 1,
      staggerMs: 0,
      recycleAfter: 100,
      idleRecycleMs: 0,
      launchBrowserFn
    });

    const s1 = await pool.acquire();
    const p2 = pool.acquire();

    await assert.rejects(
      () => pool.acquire(),
      (err) =>
        err instanceof AuthQueueFullError &&
        err.statusCode === 503 &&
        err.code === "AUTH_QUEUE_FULL"
    );

    await s1.release();
    const s2 = await p2;
    await s2.release();
    await pool.shutdown();
  });

  it("auto-respawns browser when isConnected() becomes false", async () => {
    const { launchBrowserFn, browsers } = createFakeBrowserFactory();
    const pool = createBrowserPool({
      maxConcurrent: 2,
      maxQueue: 2,
      staggerMs: 0,
      recycleAfter: 100,
      idleRecycleMs: 0,
      launchBrowserFn
    });

    const s1 = await pool.acquire();
    assert.equal(browsers.length, 1);
    assert.equal(s1.context.browserId, 1);
    await s1.release();

    browsers[0].crash();
    assert.equal(pool.getStats().browserConnected, false);

    const s2 = await pool.acquire();
    assert.equal(browsers.length, 2);
    assert.equal(s2.context.browserId, 2);
    await s2.release();
    await pool.shutdown();
  });

  it("recycles browser cleanly when idle after recycleAfter logins", async () => {
    const { launchBrowserFn, browsers } = createFakeBrowserFactory();
    const pool = createBrowserPool({
      maxConcurrent: 2,
      maxQueue: 2,
      staggerMs: 0,
      recycleAfter: 2,
      idleRecycleMs: 0,
      launchBrowserFn
    });

    const s1 = await pool.acquire();
    await s1.release();
    assert.equal(browsers[0].closeCalls, 0);

    const s2 = await pool.acquire();
    await s2.release();
    assert.equal(browsers[0].closeCalls, 1);
    assert.equal(pool.getStats().browserConnected, false);

    const s3 = await pool.acquire();
    assert.equal(browsers.length, 2);
    assert.equal(s3.context.browserId, 2);
    await s3.release();
    await pool.shutdown();
  });

  it("enforces staggerMs between consecutive context launches", async () => {
    const { launchBrowserFn } = createFakeBrowserFactory();
    const sleeps = [];
    const pool = createBrowserPool({
      maxConcurrent: 3,
      maxQueue: 3,
      staggerMs: 350,
      recycleAfter: 100,
      idleRecycleMs: 0,
      launchBrowserFn,
      nowFn: () => 10_000,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      }
    });

    const [s1, s2, s3] = await Promise.all([pool.acquire(), pool.acquire(), pool.acquire()]);
    assert.deepEqual(sleeps, [350, 700]);
    await Promise.all([s1.release(), s2.release(), s3.release()]);
    await pool.shutdown();
  });

  it("drains active slots on shutdown() and rejects queued and new callers with SERVER_DRAINING", async () => {
    const { launchBrowserFn, browsers } = createFakeBrowserFactory();
    const pool = createBrowserPool({
      maxConcurrent: 1,
      maxQueue: 5,
      staggerMs: 0,
      recycleAfter: 100,
      idleRecycleMs: 0,
      launchBrowserFn
    });

    const active = await pool.acquire();
    const queued = pool.acquire();

    let shutdownDone = false;
    const shutdownPromise = pool.shutdown(5000).then(() => {
      shutdownDone = true;
    });

    await assert.rejects(
      () => queued,
      (err) => err?.statusCode === 503 && err?.code === "SERVER_DRAINING"
    );
    await assert.rejects(
      () => pool.acquire(),
      (err) => err?.statusCode === 503 && err?.code === "SERVER_DRAINING"
    );
    assert.equal(pool.getStats().draining, true);
    assert.equal(shutdownDone, false);

    await active.release();
    await shutdownPromise;
    assert.equal(shutdownDone, true);
    assert.equal(browsers[0].closeCalls, 1);
  });
});

describe("server.js", () => {
  it("serves static assets with proper content types and without _vercel/insights", async () => {
    const { port, close } = await startTestServer();
    try {
      const indexRes = await rawHttpRequest(port, { path: "/" });
      assert.equal(indexRes.statusCode, 200);
      assert.match(indexRes.headers["content-type"], /^text\/html/i);
      assert.equal(indexRes.headers["cache-control"], "no-cache");
      assert.equal(indexRes.headers["x-content-type-options"], "nosniff");
      assert.equal(indexRes.headers["referrer-policy"], "same-origin");
      assert.ok(!indexRes.body.includes("_vercel/insights"));
      assert.ok(!indexRes.body.includes("window.va"));

      const jsRes = await rawHttpRequest(port, { path: "/app.js" });
      assert.equal(jsRes.statusCode, 200);
      assert.match(jsRes.headers["content-type"], /^application\/javascript/i);

      const cssRes = await rawHttpRequest(port, { path: "/styles.css" });
      assert.equal(cssRes.statusCode, 200);
      assert.match(cssRes.headers["content-type"], /^text\/css/i);
    } finally {
      await close();
    }
  });

  it("rejects path traversal attempts (raw and percent-encoded)", async () => {
    const { port, close } = await startTestServer();
    try {
      const rawTrav = await rawHttpRequest(port, { path: "/../package.json" });
      assert.ok(rawTrav.statusCode === 403 || rawTrav.statusCode === 404);
      assert.ok(!rawTrav.body.includes("playwright-core"));

      const encodedTrav = await rawHttpRequest(port, { path: "/%2e%2e/package.json" });
      assert.ok(encodedTrav.statusCode === 403 || encodedTrav.statusCode === 404);
      assert.ok(!encodedTrav.body.includes("playwright-core"));
    } finally {
      await close();
    }
  });

  it("serves /api/health with 200 JSON when healthy and 503 when draining", async () => {
    let draining = false;
    const { port, close } = await startTestServer({
      isDrainingFn: () => draining
    });
    try {
      const okRes = await rawHttpRequest(port, { path: "/api/health" });
      assert.equal(okRes.statusCode, 200);
      const okJson = JSON.parse(okRes.body);
      assert.equal(okJson.ok, true);
      assert.equal(okJson.status, "ok");
      assert.equal(typeof okJson.uptimeSec, "number");
      assert.equal(typeof okJson.pool, "object");
      assert.equal(typeof okJson.memoryMb.rss, "number");
      assert.equal(typeof okJson.memoryMb.heapUsed, "number");

      draining = true;
      const drainRes = await rawHttpRequest(port, { path: "/api/health" });
      assert.equal(drainRes.statusCode, 503);
      const drainJson = JSON.parse(drainRes.body);
      assert.equal(drainJson.ok, false);
      assert.equal(drainJson.status, "draining");
    } finally {
      await close();
    }
  });

  it("sets SSE headers for POST /api/auth and routes GET /api/auth?attemptId=... with req.query", async () => {
    let capturedQuery = null;
    let capturedBody = null;
    const { port, close } = await startTestServer({
      authHandlerFn: async (req, res) => {
        if (req.method === "GET") {
          capturedQuery = req.query;
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ status: "pending", attemptId: req.query.attemptId }));
          return;
        }
        capturedBody = req.body;
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.end('data: {"type":"STATUS","message":"ok"}\n\n');
      }
    });
    try {
      const postRes = await rawHttpRequest(port, {
        method: "POST",
        path: "/api/auth",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attemptId: "att-1" })
      });
      assert.equal(postRes.statusCode, 200);
      assert.equal(postRes.headers["x-accel-buffering"], "no");
      assert.match(postRes.headers["content-type"], /^text\/event-stream/i);
      assert.deepEqual(capturedBody, { attemptId: "att-1" });

      const getRes = await rawHttpRequest(port, {
        method: "GET",
        path: "/api/auth?attemptId=att-xyz"
      });
      assert.equal(getRes.statusCode, 200);
      assert.deepEqual(capturedQuery, { attemptId: "att-xyz" });
      assert.deepEqual(JSON.parse(getRes.body), { status: "pending", attemptId: "att-xyz" });
    } finally {
      await close();
    }
  });

  it("returns 405 on GET /api/moodle, 400 on invalid JSON, and 413 on oversized JSON body", async () => {
    const { port, close } = await startTestServer({
      jsonBodyLimitBytes: 64
    });
    try {
      const methodRes = await rawHttpRequest(port, { method: "GET", path: "/api/moodle" });
      assert.equal(methodRes.statusCode, 405);
      assert.deepEqual(JSON.parse(methodRes.body), { error: "METHOD_NOT_ALLOWED" });

      const badJsonRes = await rawHttpRequest(port, {
        method: "POST",
        path: "/api/moodle",
        headers: { "Content-Type": "application/json" },
        body: "{bad json"
      });
      assert.equal(badJsonRes.statusCode, 400);
      assert.deepEqual(JSON.parse(badJsonRes.body), { error: "INVALID_JSON" });

      const bigRes = await rawHttpRequest(port, {
        method: "POST",
        path: "/api/moodle",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: "x".repeat(200) })
      });
      assert.equal(bigRes.statusCode, 413);
      assert.deepEqual(JSON.parse(bigRes.body), { error: "PAYLOAD_TOO_LARGE" });
    } finally {
      await close();
    }
  });
});
