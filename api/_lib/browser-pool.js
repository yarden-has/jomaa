const DEFAULT_MAX_CONCURRENT_AUTH = 10;
const DEFAULT_MAX_AUTH_QUEUE = 40;
const DEFAULT_AUTH_LAUNCH_STAGGER_MS = 400;
const DEFAULT_BROWSER_RECYCLE_AFTER_LOGINS = 60;
const DEFAULT_BROWSER_IDLE_RECYCLE_MS = 6 * 60 * 60 * 1000;

function parseIntEnv(value, fallback, min = 1) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (Number.isFinite(parsed) && parsed >= min) {
    return parsed;
  }
  return fallback;
}

function getEnv(name) {
  if (typeof process === "undefined" || !process.env) return undefined;
  return process.env[name];
}

export class AuthQueueFullError extends Error {
  constructor(message = "Auth queue is full") {
    super(message);
    this.name = "AuthQueueFullError";
    this.statusCode = 503;
    this.code = "AUTH_QUEUE_FULL";
  }
}

function createDrainingError(message = "Server is draining") {
  const err = new Error(message);
  err.name = "ServerDrainingError";
  err.statusCode = 503;
  err.code = "SERVER_DRAINING";
  return err;
}

function createAbortError(message = "Auth queue wait aborted") {
  const err = new Error(message);
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  return err;
}

async function defaultLaunchBrowser(executablePath) {
  const pw = await import("playwright-core");
  const isLinux = typeof process !== "undefined" && process.platform === "linux";

  if (isLinux) {
    const launchOpts = {
      headless: true,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage"
      ]
    };
    if (executablePath) {
      launchOpts.executablePath = executablePath;
    }
    return await pw.chromium.launch(launchOpts);
  }

  const stealthArgs = ["--disable-blink-features=AutomationControlled"];
  for (const channel of [undefined, "msedge", "chrome"]) {
    try {
      const launchOpts = { headless: true, args: stealthArgs };
      if (channel) {
        launchOpts.channel = channel;
      } else if (executablePath) {
        launchOpts.executablePath = executablePath;
      }
      return await pw.chromium.launch(launchOpts);
    } catch {
      continue;
    }
  }
  throw new Error("Could not launch headless Chromium for authentication.");
}

function defaultSleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer?.unref === "function") {
      timer.unref();
    }
  });
}

export function createBrowserPool(options = {}) {
  const maxConcurrent =
    options.maxConcurrent ??
    parseIntEnv(getEnv("MAX_CONCURRENT_AUTH"), DEFAULT_MAX_CONCURRENT_AUTH, 1);
  const maxQueue =
    options.maxQueue ??
    parseIntEnv(getEnv("MAX_AUTH_QUEUE"), DEFAULT_MAX_AUTH_QUEUE, 0);
  const staggerMs =
    options.staggerMs ??
    parseIntEnv(getEnv("AUTH_LAUNCH_STAGGER_MS"), DEFAULT_AUTH_LAUNCH_STAGGER_MS, 0);
  const recycleAfter =
    options.recycleAfter ??
    parseIntEnv(getEnv("BROWSER_RECYCLE_AFTER_LOGINS"), DEFAULT_BROWSER_RECYCLE_AFTER_LOGINS, 1);
  const idleRecycleMs =
    options.idleRecycleMs ??
    parseIntEnv(getEnv("BROWSER_IDLE_RECYCLE_MS"), DEFAULT_BROWSER_IDLE_RECYCLE_MS, 0);
  const executablePath = options.executablePath ?? (getEnv("CHROMIUM_EXECUTABLE_PATH") || undefined);
  const launchBrowserFn = options.launchBrowserFn ?? (() => defaultLaunchBrowser(executablePath));
  const nowFn = options.nowFn ?? (() => Date.now());
  const sleepFn = options.sleepFn ?? defaultSleep;

  let browser = null;
  let launchPromise = null;
  let activeAuth = 0;
  let totalHandled = 0;
  let handledSinceLaunch = 0;
  let lastUsedAt = 0;
  let lastLaunchStartAt = -Infinity;
  let draining = false;
  let idleTimer = null;
  const queue = [];
  const drainWaiters = [];

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleRecycle() {
    clearIdleTimer();
    if (draining || !browser || idleRecycleMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!draining && activeAuth === 0 && queue.length === 0 && browser) {
        if (lastUsedAt === 0 || nowFn() - lastUsedAt >= idleRecycleMs) {
          void recycleBrowser();
        } else {
          scheduleIdleRecycle();
        }
      }
    }, idleRecycleMs);
    if (typeof idleTimer?.unref === "function") {
      idleTimer.unref();
    }
  }

  function checkDrainComplete() {
    if (activeAuth === 0 && drainWaiters.length > 0) {
      const waiters = drainWaiters.splice(0, drainWaiters.length);
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  async function recycleBrowser() {
    clearIdleTimer();
    if (!browser) {
      handledSinceLaunch = 0;
      return;
    }
    const oldBrowser = browser;
    browser = null;
    handledSinceLaunch = 0;
    try {
      await oldBrowser.close();
    } catch {
      // ignore close errors during recycle
    }
  }

  async function ensureBrowser() {
    if (browser && browser.isConnected()) {
      return browser;
    }
    if (browser && !browser.isConnected()) {
      browser = null;
      handledSinceLaunch = 0;
    }
    if (launchPromise) {
      return await launchPromise;
    }

    launchPromise = Promise.resolve()
      .then(() => launchBrowserFn())
      .then((launched) => {
        browser = launched;
        handledSinceLaunch = 0;
        lastUsedAt = nowFn();
        return launched;
      })
      .finally(() => {
        launchPromise = null;
      });

    return await launchPromise;
  }

  async function waitForStaggerSlot() {
    if (staggerMs <= 0) return;
    const now = nowFn();
    const target = Number.isFinite(lastLaunchStartAt)
      ? Math.max(now, lastLaunchStartAt + staggerMs)
      : now;
    lastLaunchStartAt = target;
    const delay = target - now;
    if (delay > 0) {
      await sleepFn(delay);
    }
  }

  function notifyQueuePositions() {
    const len = queue.length;
    for (let i = 0; i < len; i++) {
      const waiter = queue[i];
      if (typeof waiter.onQueuePosition === "function") {
        try {
          waiter.onQueuePosition(i + 1, len);
        } catch {
          // ignore callback errors so queue progress continues
        }
      }
    }
  }

  async function createSlot(contextOptions) {
    clearIdleTimer();

    if (
      browser &&
      browser.isConnected() &&
      activeAuth === 1 &&
      queue.length === 0 &&
      (handledSinceLaunch >= recycleAfter ||
        (idleRecycleMs > 0 && lastUsedAt > 0 && nowFn() - lastUsedAt >= idleRecycleMs))
    ) {
      await recycleBrowser();
    }

    await waitForStaggerSlot();

    let activeBrowser = await ensureBrowser();
    let context;
    try {
      context = await activeBrowser.newContext(contextOptions);
    } catch (err) {
      if (!activeBrowser.isConnected()) {
        if (browser === activeBrowser) {
          browser = null;
          handledSinceLaunch = 0;
        }
        activeBrowser = await ensureBrowser();
        context = await activeBrowser.newContext(contextOptions);
      } else {
        throw err;
      }
    }

    lastUsedAt = nowFn();

    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      try {
        await context.close();
      } catch {
        // ignore context close errors
      } finally {
        activeAuth = Math.max(0, activeAuth - 1);
        totalHandled += 1;
        handledSinceLaunch += 1;
        lastUsedAt = nowFn();

        if (queue.length > 0 && !draining) {
          dispatchQueue();
        } else if (activeAuth === 0 && queue.length === 0) {
          if (
            browser &&
            (handledSinceLaunch >= recycleAfter ||
              (idleRecycleMs > 0 && nowFn() - lastUsedAt >= idleRecycleMs))
          ) {
            await recycleBrowser();
          } else if (browser && idleRecycleMs > 0 && !draining) {
            scheduleIdleRecycle();
          }
          checkDrainComplete();
        }
      }
    };

    return { context, release };
  }

  function startWaiter(waiter) {
    activeAuth += 1;
    createSlot(waiter.contextOptions).then(waiter.resolve, (err) => {
      activeAuth = Math.max(0, activeAuth - 1);
      if (queue.length > 0 && !draining) {
        dispatchQueue();
      }
      checkDrainComplete();
      waiter.reject(err);
    });
  }

  function dispatchQueue() {
    while (!draining && activeAuth < maxConcurrent && queue.length > 0) {
      const waiter = queue.shift();
      if (waiter.cleanupAbort) {
        waiter.cleanupAbort();
      }
      notifyQueuePositions();
      startWaiter(waiter);
    }
  }

  function acquire({ contextOptions = {}, signal, onQueuePosition } = {}) {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }
    if (draining) {
      return Promise.reject(createDrainingError());
    }

    if (activeAuth < maxConcurrent && queue.length === 0) {
      return new Promise((resolve, reject) => {
        startWaiter({ contextOptions, resolve, reject });
      });
    }

    if (queue.length >= maxQueue) {
      return Promise.reject(new AuthQueueFullError());
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        contextOptions,
        onQueuePosition,
        resolve,
        reject,
        cleanupAbort: null
      };

      if (signal && typeof signal.addEventListener === "function") {
        const onAbort = () => {
          const idx = queue.indexOf(waiter);
          if (idx === -1) return;
          queue.splice(idx, 1);
          if (waiter.cleanupAbort) {
            waiter.cleanupAbort();
          }
          notifyQueuePositions();
          reject(createAbortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanupAbort = () => {
          signal.removeEventListener("abort", onAbort);
          waiter.cleanupAbort = null;
        };
      }

      queue.push(waiter);
      if (typeof onQueuePosition === "function") {
        try {
          onQueuePosition(queue.length, queue.length);
        } catch {
          // ignore callback errors
        }
      }
    });
  }

  async function warm() {
    if (draining) return null;
    const activeBrowser = await ensureBrowser();
    if (activeAuth === 0 && queue.length === 0 && idleRecycleMs > 0 && !draining) {
      scheduleIdleRecycle();
    }
    return activeBrowser;
  }

  function getStats() {
    return {
      browserConnected: Boolean(browser && browser.isConnected()),
      activeAuth,
      queuedAuth: queue.length,
      maxConcurrentAuth: maxConcurrent,
      maxAuthQueue: maxQueue,
      totalHandled,
      draining
    };
  }

  async function shutdown(timeoutMs = 45_000) {
    draining = true;
    clearIdleTimer();

    while (queue.length > 0) {
      const waiter = queue.shift();
      if (waiter.cleanupAbort) {
        waiter.cleanupAbort();
      }
      waiter.reject(createDrainingError());
    }

    if (activeAuth > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, timeoutMs));
        if (typeof timer?.unref === "function") {
          timer.unref();
        }
        drainWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    if (launchPromise) {
      await launchPromise.catch(() => {});
    }

    await recycleBrowser();
  }

  return {
    acquire,
    warm,
    getStats,
    shutdown
  };
}

const defaultPool = createBrowserPool();

export function acquireAuthSlot(options) {
  return defaultPool.acquire(options);
}

export function warmBrowserPool() {
  return defaultPool.warm();
}

export function getPoolStats() {
  return defaultPool.getStats();
}

export function shutdownBrowserPool(timeoutMs = 45_000) {
  return defaultPool.shutdown(timeoutMs);
}
