import test from "node:test";
import assert from "node:assert/strict";

import {
  createNativeHeaders,
  createNativeBridge,
  createNativeFetch,
  getDefaultBridge
} from "../web/native-bridge.js";

function createFakeTransport() {
  const sent = [];
  const transport = {
    onmessage: null,
    postMessage(raw) {
      sent.push(JSON.parse(raw));
    },
    emitFromNative(payload) {
      if (typeof transport.onmessage === "function") {
        transport.onmessage({ data: typeof payload === "string" ? payload : JSON.stringify(payload) });
      }
    }
  };
  return { transport, sent };
}

test("createNativeHeaders supports case-insensitive get and preserves multiple Set-Cookie headers", () => {
  const headers = createNativeHeaders([
    ["Content-Type", "text/html; charset=utf-8"],
    ["Location", "https://moodle26.technion.ac.il/my/"],
    ["Set-Cookie", "MoodleSession=abc123; Path=/; Secure"],
    ["set-cookie", "MOODLEID1_=xyz; Path=/"]
  ]);

  assert.equal(headers.get("location"), "https://moodle26.technion.ac.il/my/");
  assert.equal(headers.get("LOCATION"), "https://moodle26.technion.ac.il/my/");
  assert.equal(headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(headers.get("x-missing"), null);
  assert.deepEqual(headers.getSetCookie(), [
    "MoodleSession=abc123; Path=/; Secure",
    "MOODLEID1_=xyz; Path=/"
  ]);
});

test("createNativeFetch routes concurrent out-of-order responses by id and preserves redirect & headers", async () => {
  const { transport, sent } = createFakeTransport();
  const bridge = createNativeBridge({ transport });
  const nativeFetch = createNativeFetch(bridge);

  const p1 = nativeFetch("https://moodle26.technion.ac.il/auth/oidc/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: "a=1" },
    body: "code=123",
    redirect: "manual"
  });
  const p2 = nativeFetch("https://webwork.technion.ac.il/webwork2/01040012/grades", {
    method: "GET",
    headers: { Cookie: "ww=2" }
  });

  assert.equal(sent.length, 2);
  assert.equal(sent[0].type, "http");
  assert.equal(sent[0].method, "POST");
  assert.equal(sent[0].redirect, "manual");
  assert.equal(sent[0].body, "code=123");
  assert.equal(sent[1].redirect, "follow");

  // Resolve second request BEFORE first request to verify out-of-order routing
  transport.emitFromNative({
    type: "http_response",
    id: sent[1].id,
    ok: true,
    status: 200,
    url: sent[1].url,
    headers: [["Content-Type", "application/json"]],
    body: JSON.stringify({ grade: "100%" })
  });
  transport.emitFromNative({
    type: "http_response",
    id: sent[0].id,
    ok: false,
    status: 302,
    url: sent[0].url,
    headers: [
      ["Location", "https://moodle26.technion.ac.il/my/"],
      ["Set-Cookie", "MoodleSession=s1; Path=/"],
      ["Set-Cookie", "ESTSAUTH=e1; Path=/"]
    ],
    body: ""
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.get("location"), "https://moodle26.technion.ac.il/my/");
  assert.deepEqual(r1.headers.getSetCookie(), [
    "MoodleSession=s1; Path=/",
    "ESTSAUTH=e1; Path=/"
  ]);
  assert.equal(await r1.text(), "");

  assert.equal(r2.status, 200);
  assert.equal(r2.ok, true);
  assert.deepEqual(await r2.json(), { grade: "100%" });
});

test("createNativeFetch rejects with structured error code on NETWORK_ERROR, TIMEOUT, and DISALLOWED_HOST", async () => {
  const { transport, sent } = createFakeTransport();
  const bridge = createNativeBridge({ transport });
  const nativeFetch = createNativeFetch(bridge);

  for (const code of ["NETWORK_ERROR", "TIMEOUT", "DISALLOWED_HOST"]) {
    const reqPromise = nativeFetch("https://moodle26.technion.ac.il/my/");
    const last = sent[sent.length - 1];
    transport.emitFromNative({
      type: "http_response",
      id: last.id,
      ok: false,
      status: 0,
      url: last.url,
      headers: [],
      body: "",
      errorCode: code,
      error: `Failed: ${code}`
    });
    await assert.rejects(reqPromise, (err) => err.code === code && err.message.includes(code));
  }
});

test("openAuth resolves success, cancelled, and error results and ignores malformed inbound messages", async () => {
  const { transport, sent } = createFakeTransport();
  const bridge = createNativeBridge({ transport });

  const pSuccess = bridge.openAuth({
    clearCookies: true,
    provider: "gradescope",
    silentFirst: true,
    emailHint: "student@campus.technion.ac.il"
  });
  assert.equal(sent[0].type, "open_auth");
  assert.equal(sent[0].clearCookies, true);
  assert.equal(sent[0].provider, "gradescope");
  assert.equal(sent[0].silentFirst, true);
  assert.equal(sent[0].emailHint, "student@campus.technion.ac.il");
  transport.emitFromNative("not-valid-json{{{");
  transport.emitFromNative({
    type: "auth_result",
    id: sent[0].id,
    status: "success",
    provider: "gradescope",
    cookies: [{ name: "MoodleSession", value: "v1", domain: "moodle26.technion.ac.il", path: "/" }],
    userLabel: "Student",
    userEmail: "student@campus.technion.ac.il",
    cookiesCleared: true,
    sesskey: "sk_from_auth"
  });
  const res1 = await pSuccess;
  assert.equal(res1.status, "success");
  assert.equal(res1.provider, "gradescope");
  assert.equal(res1.userLabel, "Student");
  assert.equal(res1.userEmail, "student@campus.technion.ac.il");
  assert.equal(res1.cookies.length, 1);
  assert.equal(res1.cookiesCleared, true);
  assert.equal(res1.sesskey, "sk_from_auth");

  const pCancel = bridge.openAuth();
  transport.emitFromNative({ type: "auth_result", id: sent[1].id, status: "cancelled" });
  const res2 = await pCancel;
  assert.equal(res2.status, "cancelled");

  const pErr = bridge.openAuth();
  transport.emitFromNative({ type: "auth_result", id: sent[2].id, status: "error", error: "WebView failed" });
  const res3 = await pErr;
  assert.equal(res3.status, "error");
  assert.equal(res3.error, "WebView failed");
});

test("setTheme posts message and degrades gracefully when transport is absent", () => {
  const { transport, sent } = createFakeTransport();
  const bridge = createNativeBridge({ transport });
  assert.equal(bridge.isNativeAvailable(), true);
  bridge.setTheme("light");
  assert.deepEqual(sent[0], { type: "set_theme", theme: "light" });

  const noTransportBridge = createNativeBridge({ transport: null });
  assert.equal(noTransportBridge.isNativeAvailable(), false);
  assert.doesNotThrow(() => noTransportBridge.setTheme("dark"));
});

test("getDefaultBridge prefers globalThis.__JOMAA_MOCK_BRIDGE__ when present", () => {
  const mockBridge = { isMock: true };
  const prev = globalThis.__JOMAA_MOCK_BRIDGE__;
  try {
    globalThis.__JOMAA_MOCK_BRIDGE__ = mockBridge;
    assert.equal(getDefaultBridge(), mockBridge);
  } finally {
    if (prev === undefined) {
      delete globalThis.__JOMAA_MOCK_BRIDGE__;
    } else {
      globalThis.__JOMAA_MOCK_BRIDGE__ = prev;
    }
  }
});
