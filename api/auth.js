import { extractMoodleSesskey, applyMicrosoftLoginHint, detectUpstreamBlockPage } from "./_lib/html-parsers.js";
import { trySilentOidcRefresh } from "./moodle.js";
import { acquireAuthSlot } from "./_lib/browser-pool.js";
import {
  assertAllowedMoodleUrl,
  isAllowedBrowserRequestUrl
} from "./_lib/url-safety.js";

const ATTEMPT_TTL_MS = 60_000;
const TWO_FA_TIMEOUT_MS = 40_000;
const attemptStore = new Map();

export const ACTIVE_EMAIL_INPUT_SELECTOR =
  'input[name="loginfmt"]:not(.moveOffScreen):not([aria-hidden="true"]):not([tabindex="-1"])';
export const ACTIVE_PASSWORD_INPUT_SELECTOR =
  'input[name="passwd"]:not(.moveOffScreen):not([aria-hidden="true"]):not([tabindex="-1"])';

export function storeAuthAttempt(attemptId, payload) {
  if (!attemptId) return;
  const existing = attemptStore.get(attemptId);
  if (existing?.timer) {
    clearTimeout(existing.timer);
  }
  const timer = setTimeout(() => {
    attemptStore.delete(attemptId);
  }, ATTEMPT_TTL_MS);
  if (typeof timer?.unref === "function") {
    timer.unref();
  }
  attemptStore.set(attemptId, {
    ...payload,
    updatedAt: Date.now(),
    timer
  });
}

export function consumeAuthAttempt(attemptId) {
  if (!attemptId || !attemptStore.has(attemptId)) {
    return { status: "not_found" };
  }
  const entry = attemptStore.get(attemptId);
  if (entry.status === "completed" || entry.status === "error") {
    if (entry.timer) clearTimeout(entry.timer);
    attemptStore.delete(attemptId);
  }
  const { timer, ...rest } = entry;
  return rest;
}

const DEFAULT_BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function resolveClientUserAgent(req, body) {
  let rawUa = "";
  if (body && typeof body.userAgent === "string" && body.userAgent.trim()) {
    rawUa = body.userAgent.trim();
  } else if (req?.headers) {
    if (typeof req.headers.get === "function") {
      rawUa = req.headers.get("user-agent") || "";
    } else {
      rawUa = req.headers["user-agent"] || req.headers["User-Agent"] || "";
    }
  }
  const cleaned = String(rawUa || "").trim().replace(/HeadlessChrome\//gi, "Chrome/");
  return cleaned || DEFAULT_BROWSER_UA;
}

export function buildAuthContextOptions(req, body) {
  return {
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: true,
    locale: "he-IL",
    timezoneId: "Asia/Jerusalem",
    userAgent: resolveClientUserAgent(req, body)
  };
}

export function shouldClickSignInAnotherWay({
  anotherWayVisible = false,
  anotherWayClicked = false,
  mfaProofSelected = false,
  signCount = 0,
  proofsCount = 0,
  pushDescCount = 0,
  otcCount = 0
} = {}) {
  return Boolean(
    anotherWayVisible &&
      !anotherWayClicked &&
      !mfaProofSelected &&
      signCount === 0 &&
      proofsCount === 0 &&
      pushDescCount === 0 &&
      otcCount === 0
  );
}

export function chooseMfaProofCandidateIndex(candidates = []) {
  if (!Array.isArray(candidates) || candidates.length === 0) return -1;

  // Priority 1: Explicit PhoneAppNotification (Microsoft Authenticator push / number match)
  const exactPushIdx = candidates.findIndex(
    (c) => String(c?.value || "").toLowerCase() === "phoneappnotification"
  );
  if (exactPushIdx !== -1) return exactPushIdx;

  const skipTokens = [
    "face",
    "fingerprint",
    "security key",
    "fido",
    "hello",
    "email",
    "mail",
    "דואר",
    "אימייל",
    "מייל"
  ];
  const preferTokens = [
    "authenticator",
    "approve",
    "notification",
    "phoneapp",
    "אשר",
    "אפליקצי",
    "sms",
    "otp",
    "קוד"
  ];

  // Priority 2: Authenticator / OTP / SMS option that is NOT FIDO/Face/Email
  for (let i = 0; i < candidates.length; i++) {
    const txt = String(candidates[i]?.text || "").toLowerCase();
    const val = String(candidates[i]?.value || "").toLowerCase();
    if (skipTokens.some((s) => txt.includes(s) || val.includes(s))) {
      continue;
    }
    if (preferTokens.some((k) => txt.includes(k) || val.includes(k))) {
      return i;
    }
  }

  // Priority 3: Any non-FIDO, non-Email option
  for (let i = 0; i < candidates.length; i++) {
    const txt = String(candidates[i]?.text || "").toLowerCase();
    const val = String(candidates[i]?.value || "").toLowerCase();
    if (!skipTokens.some((s) => txt.includes(s) || val.includes(s))) {
      return i;
    }
  }

  return 0;
}

export function computePostApprovalDeadline({
  currentDeadline,
  functionHardDeadline,
  twoFaWasShown = false,
  signVisible = false,
  pushVisible = false,
  kmsiAccepted = false
} = {}) {
  if (twoFaWasShown && (kmsiAccepted || (!signVisible && !pushVisible))) {
    return Math.max(currentDeadline, functionHardDeadline);
  }
  return currentDeadline;
}

function normalizeCookiesForPlaywright(cookies = []) {
  if (!Array.isArray(cookies)) return [];
  const valid = [];
  for (const c of cookies) {
    if (!c || !c.name || typeof c.value !== "string") continue;
    const copy = {
      name: c.name,
      value: c.value,
      domain: c.domain || "moodle26.technion.ac.il",
      path: c.path || "/",
      secure: c.secure ?? true,
      httpOnly: c.httpOnly ?? false
    };
    if (typeof c.expires === "number" && c.expires > 0) {
      copy.expires = c.expires;
    }
    if (c.sameSite && ["Strict", "Lax", "None"].includes(c.sameSite)) {
      copy.sameSite = c.sameSite;
    }
    valid.push(copy);
  }
  return valid;
}

export function shouldAbortAuthResource(reqUrl, resourceType = "") {
  const type = String(resourceType || "").toLowerCase();
  if (["image", "media", "font"].includes(type)) {
    return true;
  }
  let host = "";
  try {
    host = new URL(reqUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (/^moodle\d*\.technion\.ac\.il$/i.test(host) && ["stylesheet", "other"].includes(type)) {
    return true;
  }
  return false;
}

export default async function authHandler(req, res) {
  if (req.method === "GET") {
    const attemptId = req.query?.attemptId || new URL(req.url, "http://localhost").searchParams.get("attemptId");
    const state = consumeAuthAttempt(attemptId);
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(state));
    return;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }));
    return;
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  const {
    attemptId = `att-${Date.now()}`,
    email = "",
    password = "",
    cookies = [],
    otpCode = "",
    moodleUrl = "https://moodle26.technion.ac.il"
  } = body;

  // Set up SSE headers
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let clientClosed = false;
  let slotAcquired = false;
  const queueAbortController = new AbortController();
  const onClientDisconnect = () => {
    clientClosed = true;
    if (!slotAcquired) {
      queueAbortController.abort();
    }
  };
  if (typeof res.on === "function") {
    res.on("close", () => {
      if (!res.writableEnded) {
        onClientDisconnect();
      }
    });
  } else {
    req.on?.("close", onClientDisconnect);
  }

  const sendEvent = (payload) => {
    if (!clientClosed) {
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        clientClosed = true;
      }
    }
  };

  storeAuthAttempt(attemptId, { status: "pending", attemptId });
  const keepAliveTimer = setInterval(() => {
    if (!clientClosed) {
      try {
        res.write(`: keepalive\n\n`);
      } catch {
        clientClosed = true;
      }
    }
  }, 2000);

  let slot = null;
  let context = null;
  try {
    let cleanMoodleUrl;
    try {
      cleanMoodleUrl = assertAllowedMoodleUrl(moodleUrl);
    } catch {
      const message = "כתובת השרת אינה מורשית.";
      storeAuthAttempt(attemptId, { status: "error", error: message });
      sendEvent({ type: "ERROR", error: message });
      if (!clientClosed && !res.writableEnded) {
        res.end();
      }
      return;
    }
    const initialCookies = normalizeCookiesForPlaywright(cookies);

    // 0. Fast Path: Try pure-fetch silent OIDC refresh before acquiring a Chromium slot
    if (initialCookies.length > 0) {
      sendEvent({ type: "STATUS", message: "בודק חיבור מהיר מול שרתי הטכניון..." });
      const silentRes = await trySilentOidcRefresh({
        moodleUrl: cleanMoodleUrl,
        cookies: initialCookies,
        email
      });
      if (silentRes.ok && Array.isArray(silentRes.cookies)) {
        storeAuthAttempt(attemptId, { status: "completed", cookies: silentRes.cookies });
        sendEvent({ type: "SUCCESS", cookies: silentRes.cookies, silent: true });
        res.end();
        return;
      }
    }

    sendEvent({ type: "STATUS", message: "פותח חיבור מאובטח לטכניון..." });
    try {
      slot = await acquireAuthSlot({
        contextOptions: buildAuthContextOptions(req, body),
        signal: queueAbortController.signal,
        onQueuePosition: (pos) => {
          sendEvent({
            type: "STATUS",
            message: `עומס זמני בהתחברות — מיקומך בתור: ${pos}. נא להמתין...`
          });
        }
      });
      slotAcquired = true;
      context = slot.context;
    } catch (err) {
      if (err?.name === "AbortError") {
        if (!clientClosed && !res.writableEnded) {
          res.end();
        }
        return;
      }
      if (err?.code === "AUTH_QUEUE_FULL") {
        const message = "השרת בעומס רגעי, אנא נסה שוב בעוד כדקה.";
        storeAuthAttempt(attemptId, { status: "error", error: message });
        sendEvent({ type: "ERROR", error: message });
        if (!clientClosed && !res.writableEnded) {
          res.end();
        }
        return;
      }
      if (err?.code === "SERVER_DRAINING") {
        const message = "השרת מתעדכן כרגע, אנא נסה שוב בעוד מספר שניות.";
        storeAuthAttempt(attemptId, { status: "error", error: message });
        sendEvent({ type: "ERROR", error: message });
        if (!clientClosed && !res.writableEnded) {
          res.end();
        }
        return;
      }
      throw err;
    }

    const functionHardDeadline = Date.now() + 120_000;

    if (initialCookies.length > 0) {
      await context.addCookies(initialCookies);
    }

    await context.route("**/*", (route) => {
      const request = route.request();
      const reqUrl = request.url();
      const resourceType = typeof request.resourceType === "function" ? request.resourceType() : "";
      if (!isAllowedBrowserRequestUrl(reqUrl) || shouldAbortAuthResource(reqUrl, resourceType)) {
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });

    const page = await context.newPage();

    // 1. Check if existing cookies already grant a Moodle session
    await page.goto(`${cleanMoodleUrl}/my/`, { waitUntil: "domcontentloaded", timeout: 20000 });
    const initialHtml = await page.content();
    const initialWafBlock = detectUpstreamBlockPage(initialHtml);
    if (initialWafBlock) {
      console.error(`[auth] upstream WAF rejected /my/ (supportId=${initialWafBlock.supportId || "unknown"})`);
      throw new Error("שרת Moodle של הטכניון חסם זמנית את ההתחברות מהשרת. אנא נסה שוב בעוד מספר דקות.");
    }
    const initialUrl = page.url();
    if (
      initialUrl.startsWith(cleanMoodleUrl) &&
      !initialUrl.includes("/login/") &&
      !initialUrl.includes("/auth/oidc/") &&
      extractMoodleSesskey(initialHtml)
    ) {
      const finalCookies = await context.cookies();
      storeAuthAttempt(attemptId, { status: "completed", cookies: finalCookies });
      sendEvent({ type: "SUCCESS", cookies: finalCookies, silent: true });
      res.end();
      return;
    }

    // 2. Initiate OIDC flow (may still complete silently via ESTSAUTHPersistent)
    sendEvent({ type: "STATUS", message: "מתחבר ל-Microsoft Entra ID..." });
    await page.goto(`${cleanMoodleUrl}/auth/oidc/?source=loginpage`, {
      waitUntil: "domcontentloaded",
      timeout: 25000
    });

    const oidcHtml = await page.content().catch(() => "");
    const oidcWafBlock = detectUpstreamBlockPage(oidcHtml);
    if (oidcWafBlock) {
      console.error(`[auth] upstream WAF rejected /auth/oidc/ (supportId=${oidcWafBlock.supportId || "unknown"})`);
      throw new Error("שרת Moodle של הטכניון חסם זמנית את ההתחברות מהשרת. אנא נסה שוב בעוד מספר דקות.");
    }

    // Strict Single-Shot Step Flags
    let loginHintApplied = false;
    let accountTileClicked = false;
    let emailSubmitted = false;
    let passwordSubmitted = false;
    let passwordAttempts = 0;
    let anotherWayClicked = false;
    let mfaProofSelected = false;
    let otpSubmitted = false;
    let kmsiAccepted = false;
    let notified2faCode = null;
    let notified2faPush = false;

    let deadline = functionHardDeadline;

    while (Date.now() < deadline) {
      const currentUrl = page.url();

      if (currentUrl.startsWith(cleanMoodleUrl) && !currentUrl.includes("/auth/oidc/")) {
        if (currentUrl.includes("/login/")) {
          throw new Error("[SAFETY_ABORT] הופנה חזרה לדף ההתחברות של Moodle. העצירה בוצעה למניעת נעילת חשבון.");
        }
        const html = await page.content();
        if (extractMoodleSesskey(html)) {
          const finalCookies = await context.cookies();
          storeAuthAttempt(attemptId, { status: "completed", cookies: finalCookies });
          sendEvent({ type: "SUCCESS", cookies: finalCookies });
          res.end();
          return;
        }
      }

      // Technion++ optimization: rewrite Microsoft OAuth URL with login_hint to skip email screen & animation
      if (email && !loginHintApplied && !emailSubmitted && !passwordSubmitted) {
        const hintedUrl = applyMicrosoftLoginHint(currentUrl, email);
        if (hintedUrl) {
          loginHintApplied = true;
          sendEvent({ type: "STATUS", message: "מזהה חשבון טכניוני..." });
          await page.goto(hintedUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
          await page.waitForTimeout(700);
          continue;
        }
      }

      // Check Microsoft Credential Error Banners (Single-Shot Circuit Breaker)
      let emptyPasswordRetryTriggered = false;
      for (const errSel of ["#usernameError", "#passwordError", "#idSpan_Tile_Error", "#errorText"]) {
        const loc = page.locator(errSel);
        if ((await loc.count()) > 0 && (await loc.first().isVisible())) {
          const errText = (await loc.first().innerText()).trim();
          if (errText) {
            const isEmptyPassPrompt =
              /please enter your password|enter your password|נא להזין את הסיסמה|הזן את הסיסמה|הזן סיסמה|להזין סיסמה/i.test(
                errText
              );
            if (isEmptyPassPrompt && password && passwordAttempts < 3) {
              // Microsoft's slide-in transition cleared the password input before submit; retry filling
              passwordSubmitted = false;
              emptyPasswordRetryTriggered = true;
              break;
            }
            const isCredErr = !isEmptyPassPrompt;
            storeAuthAttempt(attemptId, { status: "error", error: errText, isCredentialError: isCredErr });
            sendEvent({ type: "ERROR", error: errText, isCredentialError: isCredErr });
            res.end();
            return;
          }
        }
      }
      if (emptyPasswordRetryTriggered) {
        await page.waitForTimeout(450);
      }

      // Check MFA Error / Denied Banners
      for (const mfaErrSel of ["#idDiv_SAOTCAS_Error", "#idSpan_SAOTCC_Error_OTC"]) {
        const loc = page.locator(mfaErrSel);
        if ((await loc.count()) > 0 && (await loc.first().isVisible())) {
          const errText = (await loc.first().innerText()).trim();
          if (errText) {
            storeAuthAttempt(attemptId, { status: "error", error: errText, isMfaError: true });
            sendEvent({ type: "ERROR", error: errText, isMfaError: true });
            res.end();
            return;
          }
        }
      }

      // A. Pick an account tile
      if (email && !accountTileClicked && !emailSubmitted) {
        const tile = page.locator(`div[data-test-id="${email}"]`);
        if ((await tile.count()) > 0 && (await tile.first().isVisible())) {
          accountTileClicked = true;
          emailSubmitted = true;
          await tile.first().click();
          await page.waitForTimeout(1500);
          continue;
        }
      }

      // B. Email Input (ignore off-screen prefill elements)
      const emailInput = page.locator(ACTIVE_EMAIL_INPUT_SELECTOR);
      if ((await emailInput.count()) > 0 && (await emailInput.first().isVisible()) && !emailSubmitted) {
        if (!email) {
          throw new Error("נדרשת כתובת אימייל של הטכניון להתחברות.");
        }
        emailSubmitted = true;
        sendEvent({ type: "STATUS", message: "מזין כתובת אימייל..." });
        await emailInput.first().fill(email);
        await page.waitForTimeout(300);
        await page.locator("#idSIButton9").first().click();
        await page.waitForTimeout(1500);
        continue;
      }

      // C. Password Input (ignore Microsoft's .moveOffScreen / aria-hidden prefill input!)
      const passwdInput = page.locator(ACTIVE_PASSWORD_INPUT_SELECTOR);
      if ((await passwdInput.count()) > 0 && (await passwdInput.first().isVisible()) && !passwordSubmitted) {
        if (!password) {
          throw new Error("נדרשת סיסמה להתחברות (פג תוקף החיבור השמור).");
        }
        passwordSubmitted = true;
        passwordAttempts += 1;
        sendEvent({ type: "STATUS", message: "מאמת סיסמה..." });
        const targetPasswd = passwdInput.first();
        // Wait for Microsoft's slide-in animation & Knockout observable binding to settle
        await page.waitForTimeout(450);
        if (typeof targetPasswd.click === "function") {
          await targetPasswd.click({ timeout: 2000 }).catch(() => {});
        }
        if (passwordAttempts > 1 && typeof targetPasswd.pressSequentially === "function") {
          await targetPasswd.fill("").catch(() => {});
          await targetPasswd.pressSequentially(password, { delay: 15 });
        } else {
          await targetPasswd.fill(password);
        }
        await page.waitForTimeout(250);
        if (typeof targetPasswd.inputValue === "function") {
          const currentVal = await targetPasswd.inputValue().catch(() => password);
          if (currentVal !== password) {
            await targetPasswd.fill(password);
            await page.waitForTimeout(200);
          }
        }
        if (typeof targetPasswd.evaluate === "function") {
          await targetPasswd
            .evaluate((el, val) => {
              if (el.value !== val) el.value = val;
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
            }, password)
            .catch(() => {});
        }
        await page.locator("#idSIButton9").first().click();
        await page.waitForTimeout(1800);
        continue;
      }

      // E. Check "Don't ask again for X days" on MFA screen
      const rememberMfa = page.locator("#idChkBx_SAOTCAS_TD");
      if ((await rememberMfa.count()) > 0 && (await rememberMfa.first().isVisible())) {
        try {
          if (!(await rememberMfa.first().isChecked())) {
            await rememberMfa.first().check();
          }
        } catch {
          // ignore
        }
      }

      // F. Number Matching Display (#idRichContext_DisplaySign) — 40s window
      const signLoc = page.locator("#idRichContext_DisplaySign");
      const signCount = await signLoc.count();
      const signVisible = signCount > 0 && (await signLoc.first().isVisible());
      if (signVisible) {
        const code = (await signLoc.first().innerText()).trim();
        if (code && code !== notified2faCode) {
          notified2faCode = code;
          deadline = Math.min(functionHardDeadline, Date.now() + TWO_FA_TIMEOUT_MS);
          const timeoutSeconds = Math.max(15, Math.min(40, Math.ceil((deadline - Date.now()) / 1000)));
          storeAuthAttempt(attemptId, { status: "2fa_required", mode: "number_match", code, timeoutSeconds });
          sendEvent({
            type: "2FA_REQUIRED",
            mode: "number_match",
            code,
            timeoutSeconds,
            attemptId
          });
        }
        await page.waitForTimeout(1200);
        continue;
      }

      // G. Push Approval without number matching (#idDiv_SAOTCAS_Description)
      const pushLoc = page.locator("#idDiv_SAOTCAS_Description");
      const pushDescCount = await pushLoc.count();
      const pushVisible = pushDescCount > 0 && (await pushLoc.first().isVisible());
      if (pushVisible && !notified2faPush && !notified2faCode) {
        notified2faPush = true;
        deadline = Math.min(functionHardDeadline, Date.now() + TWO_FA_TIMEOUT_MS);
        const timeoutSeconds = Math.max(15, Math.min(40, Math.ceil((deadline - Date.now()) / 1000)));
        storeAuthAttempt(attemptId, { status: "2fa_required", mode: "push", timeoutSeconds });
        sendEvent({
          type: "2FA_REQUIRED",
          mode: "push",
          code: "אשר בנייד",
          timeoutSeconds,
          attemptId
        });
        await page.waitForTimeout(1200);
        continue;
      }

      // H. OTP Input (#idTxtBx_SAOTCC_OTC)
      const otcLoc = page.locator("#idTxtBx_SAOTCC_OTC");
      const otcCount = await otcLoc.count();
      if (otcCount > 0 && (await otcLoc.first().isVisible()) && !otpSubmitted) {
        if (otpCode) {
          otpSubmitted = true;
          await otcLoc.first().fill(otpCode);
          const submitBtn = page.locator("#idSubmit_SAOTCC_Continue");
          if ((await submitBtn.count()) > 0) {
            await submitBtn.first().click();
          }
          await page.waitForTimeout(1800);
          continue;
        } else {
          sendEvent({
            type: "OTP_REQUIRED",
            message: "חשבונך דורש קוד אימות בן 6 ספרות (OTP). הזן את הקוד בחלונית ההתחברות."
          });
          res.end();
          return;
        }
      }

      // D1. Escape Windows Hello / Passkey prompt once (ONLY when no Authenticator push/number/OTP is active)
      const anotherWay = page.locator("#signInAnotherWay");
      const proofs = page.locator("#idDiv_SAOTCS_Proofs div[data-value]");
      const proofsCount = await proofs.count();
      const anotherWayVisible = (await anotherWay.count()) > 0 && (await anotherWay.first().isVisible());
      if (
        shouldClickSignInAnotherWay({
          anotherWayVisible,
          anotherWayClicked,
          mfaProofSelected,
          signCount,
          proofsCount,
          pushDescCount,
          otcCount
        })
      ) {
        anotherWayClicked = true;
        await anotherWay.first().click();
        await page.waitForTimeout(1500);
        continue;
      }

      // D2. MFA Proof Selection (Once! Prefer PhoneAppNotification, never Email)
      if (proofsCount > 0 && (await proofs.first().isVisible()) && !mfaProofSelected) {
        const candidates = [];
        for (let i = 0; i < proofsCount; i++) {
          const candidate = proofs.nth(i);
          candidates.push({
            text: (await candidate.innerText().catch(() => "")) || "",
            value: (await candidate.getAttribute("data-value").catch(() => "")) || ""
          });
        }
        const chosenIdx = chooseMfaProofCandidateIndex(candidates);
        const chosenProof = chosenIdx >= 0 ? proofs.nth(chosenIdx) : proofs.first();
        mfaProofSelected = true;
        await chosenProof.click();
        await page.waitForTimeout(1800);
        continue;
      }

      // Extend deadline if 2FA was shown and the user already approved it (transitioning to KMSI / Moodle redirect)
      deadline = computePostApprovalDeadline({
        currentDeadline: deadline,
        functionHardDeadline,
        nowMs: Date.now(),
        twoFaWasShown: Boolean(notified2faCode || notified2faPush),
        signVisible,
        pushVisible,
        kmsiAccepted
      });

      // I. "Stay signed in?" KMSI prompt
      const kmsiLoc = page.locator("#kmsiTitle, #KmsiCheckboxField, input[name='DontShowAgain']");
      const stayBtn = page.locator("#idSIButton9");
      if ((await kmsiLoc.count()) > 0 && (await kmsiLoc.first().isVisible()) && (await stayBtn.count()) > 0 && !kmsiAccepted) {
        kmsiAccepted = true;
        deadline = computePostApprovalDeadline({
          currentDeadline: deadline,
          functionHardDeadline,
          nowMs: Date.now(),
          twoFaWasShown: true,
          signVisible: false,
          pushVisible: false,
          kmsiAccepted: true
        });
        const chk = page.locator("#KmsiCheckboxField, input[name='DontShowAgain']");
        try {
          if ((await chk.count()) > 0 && (await chk.first().isVisible()) && !(await chk.first().isChecked())) {
            await chk.first().check();
          }
        } catch {
          // ignore
        }
        await stayBtn.first().click();
        await page
          .waitForURL((u) => String(u).startsWith(cleanMoodleUrl) && !String(u).includes("/auth/oidc/"), {
            timeout: 6000
          })
          .catch(() => {});
        continue;
      }

      await page.waitForTimeout(1000);
    }

    // Final check in case navigation to Moodle completed right as the loop ended
    const lastUrl = page.url();
    if (lastUrl.startsWith(cleanMoodleUrl) && !lastUrl.includes("/auth/oidc/") && !lastUrl.includes("/login/")) {
      const lastHtml = await page.content().catch(() => "");
      if (extractMoodleSesskey(lastHtml)) {
        const finalCookies = await context.cookies();
        storeAuthAttempt(attemptId, { status: "completed", cookies: finalCookies });
        sendEvent({ type: "SUCCESS", cookies: finalCookies });
        res.end();
        return;
      }
    }

    throw new Error("תם הזמן לאישור האימות הדו-שלבי (40 שניות). אנא נסה שנית.");
  } catch (err) {
    const message = err?.message || String(err);
    const partialCookies = context ? await context.cookies().catch(() => []) : [];
    storeAuthAttempt(attemptId, { status: "error", error: message, partialCookies });
    sendEvent({ type: "ERROR", error: message, partialCookies });
    if (!clientClosed) {
      res.end();
    }
  } finally {
    clearInterval(keepAliveTimer);
    if (slot) {
      await slot.release().catch(() => {});
    }
  }
}
