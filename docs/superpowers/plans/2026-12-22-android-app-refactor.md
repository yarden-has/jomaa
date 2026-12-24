# Jomaa Android App Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor Jomaa from a Vercel serverless web app into an Android-only app that executes Microsoft Entra ID login and all Moodle, WeBWorK, and Gradescope scraping directly from the user's Android device IP while preserving the exact Split-Flap Concourse Hebrew RTL UI and all user features.

**Architecture:** A thin native Kotlin Android shell (`android/`) loads the existing HTML/CSS/JS dashboard and pure-JS scraping modules (`web/`) via AndroidX `WebViewAssetLoader` (`https://appassets.androidplatform.net/web/`). An origin-locked AndroidX `WebMessageListener` backed by `OkHttpClient` gives the pure-JS scrapers an async CORS-free `fetchImpl` with manual redirect and raw multi-value `Set-Cookie` support, while a dedicated interactive `AuthActivity` `WebView` handles Technion Microsoft Entra ID sign-in and extracts cookies from `CookieManager`.

**Tech Stack:** Kotlin, Android Gradle Plugin (AGP 9), AndroidX (`appcompat`, `activity`, `webkit`), OkHttp 4, JUnit 4, vanilla ES-module JavaScript/HTML/CSS, Node 24 (`node --test`), Playwright (`playwright-core` devDependency for mobile-viewport E2E tests).

**Spec:** [docs/superpowers/specs/2026-12-22-android-app-refactor-design.md](../specs/2026-12-22-android-app-refactor-design.md)

## Global Constraints

- **Application ID & Branding**: `app.jomaa.android`, launcher label `Jomaa` (no `technion.ac.il` institutional affiliation).
- **Android SDK Floors**: `minSdk = 26`, `compileSdk = 36`, `targetSdk = 36`; local builds use `JAVA_HOME="C:\Program Files\Android\Android Studio\jbr"` and `ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"`.
- **Single Source of Truth**: `web/` owns all UI and pure-JS scraper files; Gradle `copyWebAssets` copies `web/` into gitignored `android/app/src/main/assets/web/` before every build.
- **Zero Runtime Server / npm Bloat**: Remove `vercel.json`, `api/`, `@sparticuz/chromium`, `@vercel/analytics`, `cheerio`, and move `playwright-core` to `devDependencies` only (zero runtime `dependencies`). Keep `.agents/skills/technion-assignments/` untouched.
- **Hebrew RTL & UI Parity**: Keep `lang="he" dir="rtl"`, exact Split-Flap Concourse dark/light design and every dashboard feature; update empty-state privacy copy to `"העוגיות ונתוני המטלות נשמרים במכשיר שלך בלבד ואינם נשמרים בשום שרת."`.
- **Security**: `WebMessageListener` locked strictly to `https://appassets.androidplatform.net`; `NativeHttpBridge` allows HTTPS only on `technion.ac.il`, `microsoftonline.com`, `live.com`, `microsoft.com`, `gradescope.com`, `turnitin.com` (and their subdomains); `usesCleartextTraffic="false"`.
- **Git Branch**: All commits stay on dedicated branch `feat/android-app`.

## Review Focus

1. **Cookie values containing `=` (Base64/JWT tokens in `ESTSAUTHPersistent` or Moodle cookies)**: Splitting cookie pairs naively on `=` truncates values and silently breaks auth → pinned in Task 4 (`CookieExtractorTest`).
2. **Outbound host allowlist bypasses (`technion.ac.il.evil.com`, `https://technion.ac.il@evil.com`, `http://moodle26.technion.ac.il`)**: Naive substring/suffix checks could leak Technion cookies to untrusted hosts → pinned in Task 4 (`HostAllowlistTest`).
3. **Concurrent out-of-order HTTP responses and multi-value `Set-Cookie` headers**: Parallel Moodle/WeBWorK/Gradescope syncs interleave responses and rely on every `Set-Cookie` header + manual `Location` hop → pinned in Task 2 (`tests/native-bridge.test.mjs`).
4. **Auth cancellation or immediate post-login `SESSION_EXPIRED`**: Cancelling `AuthActivity` must stop sync cleanly without an error banner, and a post-login 401 must never trigger an infinite `AuthActivity` loop or leave `#syncNowBtn` disabled → pinned in Task 3 (`tests/frontend-e2e.test.mjs`).
5. **Offline / network failure when cached tasks already exist**: Failed sync must show a Hebrew error banner while preserving already-rendered cached assignments and re-enabling the Sync button → pinned in Task 3 (`tests/frontend-e2e.test.mjs`).

---

### Task 1: Move Pure-JS Scrapers to `web/scrapers/` & Migrate Unit Tests to `node --test`

**Files:**
- Create: `web/scrapers/moodle.js`, `web/scrapers/webwork.js`, `web/scrapers/gradescope.js`
- Create: `web/scrapers/lib/cookies.js`, `web/scrapers/lib/dates.js`, `web/scrapers/lib/html-parsers.js`, `web/scrapers/lib/task-filters.js`
- Create: `tests/scrapers.test.mjs`
- Modify: `package.json`
- Delete: `vercel.json`, `api/auth.js`, `api/moodle.js`, `api/webwork.js`, `api/gradescope.js`, `api/_lib/cookies.js`, `api/_lib/dates.js`, `api/_lib/html-parsers.js`, `api/_lib/task-filters.js`, `tests/test_lib_units.py`

**Interfaces:**
- Produces:
  - `web/scrapers/moodle.js`: `export async function executeMoodleSync({ cookies, moodleUrl, includeClosed, email, moodleCalProp, cachedCourses, fetchImpl, nowTs })`, `export async function trySilentOidcRefresh({ fetchImpl, moodleUrl, cookies, email })`, `export async function fetchMoodleCalendarExportProp(fetchImpl, cleanMoodleUrl, sesskey, cookieJar)`
  - `web/scrapers/webwork.js`: `export async function executeWebworkSync({ cookies, link, webworkBaseUrl, fetchImpl, nowTs })`
  - `web/scrapers/gradescope.js`: `export async function executeGradescopeSync({ cookies, link, fetchImpl, nowTs })`
  - `web/scrapers/lib/*`: all existing exports (`cookies.js`, `dates.js`, `html-parsers.js`, `task-filters.js`) unchanged, with relative imports updated from `./_lib/` to `./lib/`.

- [ ] **Step 1: Write `tests/scrapers.test.mjs` importing from `../web/scrapers/*`**

Port all non-auth unit tests from `tests/test_lib_units.py` into `node:test` (`test_dates_and_cookies`, `test_html_parsers`, `test_moodle_and_webwork_sync`, `test_gradescope_parsing_and_sync`, `test_moodle_quiz_locked_and_graded_status`, `test_webwork_missing_and_advance_tasks`) directly importing `../web/scrapers/moodle.js`, `../web/scrapers/webwork.js`, `../web/scrapers/gradescope.js`, and `../web/scrapers/lib/*`. Exclude the deleted `api/auth.js` Playwright tests. Also assert that `executeMoodleSync` rejects with `err.message === "SESSION_EXPIRED"` and `err.statusCode === 401` when `/my/` redirects to `/login/` without valid iCal fallback.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/scrapers.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `web/scrapers/...`.

- [ ] **Step 3: Move pure-JS scrapers to `web/scrapers/`, strip Vercel handlers, and clean `package.json`**

1. Copy `api/_lib/{cookies,dates,html-parsers,task-filters}.js` → `web/scrapers/lib/`.
2. Copy `api/{moodle,webwork,gradescope}.js` → `web/scrapers/`, update imports from `./_lib/` to `./lib/`, and remove the default-exported Vercel `req/res` handler functions (`moodleHandler`, `webworkHandler`, `gradescopeHandler`).
3. Update `package.json`: name `"jomaa-android"`, `"type": "module"`, remove `"dependencies"` completely, keep `"playwright-core": "^1.65.1"` under `"devDependencies"`, and set scripts: `"test:unit": "node --test tests/scrapers.test.mjs tests/native-bridge.test.mjs"`, `"test:e2e": "node --test tests/frontend-e2e.test.mjs"`, `"test": "node --test tests/*.test.mjs"`.
4. Delete `vercel.json`, `api/`, and `tests/test_lib_units.py`.

- [ ] **Step 4: Run unit tests to verify they pass**

Run: `node --test tests/scrapers.test.mjs`
Expected: PASS (all migrated scraper, date, cookie, HTML parser, Moodle, WeBWorK, and Gradescope tests pass).

- [ ] **Step 5: Commit**

```powershell
git add web/scrapers tests/scrapers.test.mjs package.json
git rm -r api vercel.json tests/test_lib_units.py
git commit -m "refactor: move pure-JS scrapers to web/scrapers and migrate unit tests to node:test"
```

---

### Task 2: Implement `web/native-bridge.js` Adapter & Unit Tests

**Files:**
- Create: `web/native-bridge.js`
- Create: `tests/native-bridge.test.mjs`

**Interfaces:**
- Consumes:
  - Native transport `window.JomaaNative` (AndroidX `WebMessageListener` with `postMessage(jsonStr)` and `onmessage = (ev) => ...`), OR test override `window.__JOMAA_MOCK_BRIDGE__`.
  - Protocol messages defined in Spec Section 4.2:
    - Outbound: `{ type: "http", id, url, method, headers, body?, redirect }`, `{ type: "open_auth", id, clearCookies? }`, `{ type: "set_theme", theme }`
    - Inbound: `{ type: "http_response", id, ok, status, url, headers: [string, string][], body, error?, errorCode? }`, `{ type: "auth_result", id, status, cookies?, userLabel?, error? }`
- Produces:
  - `export function createNativeHeaders(headerPairs = [])` → `{ get(name), getSetCookie(), entries() }`
  - `export function createNativeBridge(options = {})` → `{ httpRequest({ url, method, headers, body, redirect }), openAuth({ clearCookies } = {}), setTheme(theme), isNativeAvailable() }`
  - `export function createNativeFetch(bridge)` → `async (url, init = {}) => ResponseLike` (`.ok`, `.status`, `.url`, `.headers`, `.text()`, `.json()`)
  - `export function getDefaultBridge()` → lazily resolves `window.__JOMAA_MOCK_BRIDGE__` or wraps `window.JomaaNative`.

- [ ] **Step 1: Write failing tests in `tests/native-bridge.test.mjs`**

Write `node:test` cases covering:
1. `createNativeHeaders` case-insensitive `get("Location")` / `get("location")` and `getSetCookie()` returning all multi-value `Set-Cookie` entries in order (Review Focus #3).
2. `createNativeFetch` concurrent out-of-order responses routed accurately by `id`, forwarding `method`, `headers`, `body`, and `redirect: "manual"` vs default `"follow"` (Review Focus #3).
3. Structured bridge errors (`NETWORK_ERROR`, `TIMEOUT`, `DISALLOWED_HOST`) rejecting the `fetch` promise with an `Error` carrying `err.code = errorCode` and Hebrew-friendly fallback message.
4. `openAuth({ clearCookies })` resolving `{ status: "success", cookies, userLabel }`, `{ status: "cancelled" }`, and `{ status: "error", error }`.
5. `setTheme("dark" | "light")` posting `{ type: "set_theme", theme }` without throwing when native transport is absent.
6. `getDefaultBridge()` preferring `globalThis.__JOMAA_MOCK_BRIDGE__` when present.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/native-bridge.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `web/native-bridge.js`.

- [ ] **Step 3: Implement `web/native-bridge.js`**

Implement `createNativeHeaders`, `createNativeBridge`, `createNativeFetch`, and `getDefaultBridge` matching the Interfaces block. Ensure `createNativeBridge` tracks pending requests in a `Map<string, { resolve, reject, timer }>` with a safety timeout (65s for HTTP, none for interactive auth since user may take time in Authenticator), ignores malformed inbound payloads safely, and serializes outgoing messages with `JSON.stringify`.

- [ ] **Step 4: Run unit tests to verify they pass**

Run: `node --test tests/native-bridge.test.mjs tests/scrapers.test.mjs`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```powershell
git add web/native-bridge.js tests/native-bridge.test.mjs
git commit -m "feat: add web/native-bridge.js WebMessage adapter and unit tests"
```

---

### Task 3: Refactor Dashboard UI to `web/` & Mobile-Viewport E2E Tests

**Files:**
- Create: `web/index.html`, `web/styles.css`, `web/app.js`
- Create: `tests/frontend-e2e.test.mjs`
- Delete: `public/index.html`, `public/styles.css`, `public/app.js`, `tests/test_frontend_e2e.py`

**Interfaces:**
- Consumes:
  - `web/scrapers/moodle.js` (`executeMoodleSync`)
  - `web/scrapers/webwork.js` (`executeWebworkSync`)
  - `web/scrapers/gradescope.js` (`executeGradescopeSync`)
  - `web/native-bridge.js` (`getDefaultBridge`, `createNativeFetch`)
- Produces:
  - `window.__handleAndroidBack()`: closes open `#courseFilterMenu` or `#compactSelectsRow[data-mobile-open="true"]` and returns `true`; returns `false` when nothing was open (consumed by `MainActivity.kt` in Task 5).
  - Preserves exact Split-Flap Concourse DOM structure, IDs (`syncNowBtn`, `themeToggleBtn`, `openAuthModalBtn`, `coursesContainer`, `undoToast`, `syncBanner`, `errorBanner`, status chips, filters), CSS design tokens, and `localStorage` persistence (`COOKIES`, `CACHE`, `CAL_PROP`, `FILTERS`, `THEME`, `HIDDEN_TASKS`).

- [ ] **Step 1: Write failing mobile-viewport E2E tests in `tests/frontend-e2e.test.mjs`**

Serve `web/` on an ephemeral `127.0.0.1` Node `http.createServer` (serving `.js`/`.mjs` as `application/javascript`, `.css` as `text/css`, `.html` as `text/html`), launch Playwright Chromium (`msedge`/`chrome`) at Android mobile viewport `412x915`, inject `window.__JOMAA_MOCK_BRIDGE__` via `page.addInitScript`, and test:
1. Initial empty state shows `"העוגיות ונתוני המטלות נשמרים במכשיר שלך בלבד ואינם נשמרים בשום שרת."`, `#authModal` does NOT exist in DOM, and `/_vercel/insights/script.js` is NOT loaded.
2. Sync triggers `openAuth` when Moodle returns `SESSION_EXPIRED` (login redirect), merges returned cookies + `userLabel`, runs Moodle + parallel WeBWorK & Gradescope scrapes, renders unified course cards with XSS-escaped titles, hides Zoom/Miluim/Sandbox tasks, and persists cache across page reload.
3. Cancelled auth (`{ status: "cancelled" }`) stops sync silently without showing `#errorBanner`, re-enables `#syncNowBtn`, and does not loop (Review Focus #4).
4. Post-login `SESSION_EXPIRED` (when `allowAuthPrompt: false`) does NOT open `openAuth` a second time and surfaces an error cleanly while re-enabling `#syncNowBtn` (Review Focus #4).
5. Offline network error (`code: "NETWORK_ERROR"`) after tasks are already cached shows a Hebrew error in `#errorBanner` while keeping cached course cards visible and re-enabling `#syncNowBtn` (Review Focus #5).
6. All 5 status chips (`פתוחות`, `הושלמו`, `טרם נפתחו`, `הכל`, `מוסתרות`), hide task + 5s undo toast + undo + restore-all bar, mobile filter drawer toggle + course multi-select (`בחר הכל` / `נקה הכל`) + due-date filter (`72h`, `14d`, `custom`), per-course natural numeric sort (`HW2` before `HW10`) + sort direction toggle, and course collapse/expand.
7. Theme toggle switches `data-theme` between `dark` and `light` and invokes `bridge.setTheme(...)`.
8. `window.__handleAndroidBack()` returns `true` and closes an open course menu or mobile filter drawer, and returns `false` when both are closed.

- [ ] **Step 2: Run E2E test to verify it fails**

Run: `node --test tests/frontend-e2e.test.mjs`
Expected: FAIL because `web/index.html` does not exist yet.

- [ ] **Step 3: Move and refactor `public/` → `web/`**

1. Copy `public/index.html` → `web/index.html`:
   - Remove `<meta name="apple-mobile-web-app-capable" content="yes" />`, the entire `#authModal` block, and both Vercel Analytics `<script>` tags.
   - Update empty-state subtext to `"העוגיות ונתוני המטלות נשמרים במכשיר שלך בלבד ואינם נשמרים בשום שרת."`.
   - Keep `<script type="module" src="./app.js"></script>` and all dashboard markup identical.
2. Copy `public/styles.css` → `web/styles.css`:
   - Preserve all Split-Flap Concourse dark/light tokens, typography, and mobile styles identically; remove unused `.modal-*` / `.auth-2fa-*` / `.countdown-*` / `.code-box` rules; keep `padding-top: env(safe-area-inset-top)` / bottom safe-area support cleanly.
3. Copy `public/app.js` → `web/app.js`:
   - Import `executeMoodleSync` from `./scrapers/moodle.js`, `executeWebworkSync` from `./scrapers/webwork.js`, `executeGradescopeSync` from `./scrapers/gradescope.js`, `mergeCookieJars` from `./scrapers/lib/cookies.js`, and `getDefaultBridge`, `createNativeFetch` from `./native-bridge.js`.
   - Remove `STORAGE_KEYS.CREDS`, `STORAGE_KEYS.GUARD`, `SSO_COOLDOWN_MS`, `encryptLocalCreds`/`decryptLocalCreds`, `sha256Hex`, `#authModal` handlers, SSE stream reader, `tryRecoverMobileAuthAttempt`, and `visibilitychange` recovery.
   - Refactor `runSync({ allowAuthPrompt = true } = {})` to call `executeMoodleSync`, `executeWebworkSync`, `executeGradescopeSync` directly with `fetchImpl: createNativeFetch(bridge)`. On `err?.statusCode === 401 || err?.message === "SESSION_EXPIRED" || moodleData.authExpired`: if `allowAuthPrompt`, call `await handleInteractiveAuth({ triggerSync: true })` (which calls `runSync({ allowAuthPrompt: false })` on success, or returns silently on `cancelled`); if `!allowAuthPrompt`, throw `"פג תוקף ההתחברות למודל. נסה להתחבר מחדש."`.
   - Wire `#openAuthModalBtn` to `handleInteractiveAuth({ triggerSync: true })`.
   - Wire `applyThemeVisuals(theme)` to also call `bridge.setTheme(theme)`.
   - Export/attach `window.__handleAndroidBack = () => { ... }` to close `#courseFilterMenu` or `#compactSelectsRow[data-mobile-open="true"]`.
   - Map bridge `NETWORK_ERROR` / `TIMEOUT` to clear Hebrew messages in `#errorBanner` without mutating `state.assignments`.
4. Delete `public/` and `tests/test_frontend_e2e.py`.

- [ ] **Step 4: Run full JS test suite (unit + mobile E2E)**

Run: `npm test`
Expected: PASS (all unit tests and mobile-viewport E2E tests pass).

- [ ] **Step 5: Commit**

```powershell
git add web/index.html web/styles.css web/app.js tests/frontend-e2e.test.mjs
git rm -r public tests/test_frontend_e2e.py
git commit -m "feat: refactor dashboard UI to web/ for on-device scraping and interactive auth"
```

---

### Task 4: Scaffold Android Project (`android/`) + TDD `CookieExtractor` & `HostAllowlist`

**Files:**
- Modify: `.gitignore`
- Create: `android/settings.gradle.kts`, `android/build.gradle.kts`, `android/gradle.properties`, `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper/*`
- Create: `android/app/build.gradle.kts`, `android/app/src/main/AndroidManifest.xml`
- Create: `android/app/src/main/java/app/jomaa/android/CookieExtractor.kt`
- Create: `android/app/src/main/java/app/jomaa/android/HostAllowlist.kt`
- Create: `android/app/src/test/java/app/jomaa/android/CookieExtractorTest.kt`
- Create: `android/app/src/test/java/app/jomaa/android/HostAllowlistTest.kt`

**Interfaces:**
- Produces:
  - `data class ExtractedCookie(val name: String, val value: String, val domain: String, val path: String = "/", val expires: Long = -1L)`
  - `object CookieExtractor`:
    - `val DEFAULT_DOMAINS: List<Pair<String, String>>` (URL → domain for `moodle26.technion.ac.il`, `login.microsoftonline.com`, `login.live.com`, `webwork.technion.ac.il`, `gradescope.com`, `www.gradescope.com`)
    - `fun parseCookieHeader(rawCookieHeader: String?, domain: String, path: String = "/"): List<ExtractedCookie>`
    - `fun extractAll(cookieProvider: (String) -> String?, domainTargets: List<Pair<String, String>> = DEFAULT_DOMAINS): List<ExtractedCookie>`
    - `fun toJsonArray(cookies: List<ExtractedCookie>): org.json.JSONArray`
  - `object HostAllowlist`:
    - `fun isAllowedOutboundUrl(rawUrl: String?): Boolean` (HTTPS only; exact or subdomain match for `technion.ac.il`, `microsoftonline.com`, `live.com`, `microsoft.com`, `gradescope.com`, `turnitin.com`; rejects userinfo/non-HTTPS/malformed URLs)
    - `fun isSafeExternalBrowserUrl(rawUrl: String?): Boolean` (allows `http` / `https` non-asset URLs with non-empty host; rejects `javascript:`, `file:`, `content:`, `intent:`)

- [ ] **Step 1: Update `.gitignore` and scaffold Gradle project in `android/`**

1. Add `android/app/src/main/assets/web/`, `android/.gradle/`, `android/app/build/`, `android/local.properties` to `.gitignore`.
2. Run `android create empty-activity --name="Jomaa" --minSdk=26 --output=./android` to bootstrap a valid AGP 9 + Gradle wrapper compatible with the local JDK 25 / SDK 36 environment.
3. Strip Compose/template code and configure `android/app/build.gradle.kts` cleanly:
   - `namespace = "app.jomaa.android"`, `applicationId = "app.jomaa.android"`, `minSdk = 26`, `compileSdk = 36`, `targetSdk = 36`, `versionCode = 1`, `versionName = "1.0.0"`.
   - Dependencies: `androidx.appcompat:appcompat`, `androidx.activity:activity-ktx`, `androidx.webkit:webkit`, `com.squareup.okhttp3:okhttp`, `org.json:json` (testImplementation for JVM unit tests if Android SDK stubs throw on `JSONObject` — or `testOptions { unitTests.isReturnDefaultValues = true }` plus `testImplementation("org.json:json:20240303")`), `junit:junit:4.13.2`.
   - Register `tasks.register<Copy>("copyWebAssets")` copying `rootProject.file("../web")` into `layout.projectDirectory.dir("src/main/assets/web")` (deleting stale files via `Sync` task!) and hook `tasks.named("preBuild").configure { dependsOn("copyWebAssets") }`.

- [ ] **Step 2: Write failing JUnit tests (`CookieExtractorTest.kt` and `HostAllowlistTest.kt`)**

- `CookieExtractorTest.kt`:
  - Parses `"MoodleSession=abc123; MOODLEID1_=xyz"` for `moodle26.technion.ac.il`.
  - Preserves `=` inside Base64/JWT cookie values like `"ESTSAUTHPersistent=0.AXEA==abc=def=="` (Review Focus #1).
  - Deduplicates identical `(domain, path, name)` pairs, keeping the latest value.
  - Handles `null`, blank, and malformed segments without crashing.
  - Extracts across all `DEFAULT_DOMAINS` (`moodle26.technion.ac.il`, `login.microsoftonline.com`, `login.live.com`, `webwork.technion.ac.il`, `gradescope.com`, `www.gradescope.com`).
- `HostAllowlistTest.kt`:
  - Allows `https://moodle26.technion.ac.il/my/`, `https://webwork.technion.ac.il/webwork2/`, `https://login.microsoftonline.com/common/oauth2`, `https://login.live.com/`, `https://www.gradescope.com/courses/1`, `https://gradescope.com/`, `https://lti.int.turnitin.com/launch/gs`.
  - Rejects `http://moodle26.technion.ac.il/my/`, `https://technion.ac.il.evil.com/`, `https://evil-technion.ac.il/`, `https://technion.ac.il@evil.com/`, `javascript:alert(1)`, `file:///etc/passwd`, `""`, `null` (Review Focus #2).
  - `isSafeExternalBrowserUrl` allows `https://moodle26.technion.ac.il/mod/assign/view.php?id=1` and `http://example.com`, rejects `javascript:alert(1)` and `file:///data/data/...`.

- [ ] **Step 3: Run Gradle unit tests to verify they fail**

Run:
```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
Set-Location android
.\gradlew.bat testDebugUnitTest
```
Expected: FAIL with unresolved references `CookieExtractor` and `HostAllowlist`.

- [ ] **Step 4: Implement `CookieExtractor.kt` and `HostAllowlist.kt`**

Implement both objects in `android/app/src/main/java/app/jomaa/android/` matching the exact Interfaces block. Use `java.net.URI` (rejecting non-null `rawUserInfo`, checking `scheme.equals("https", ignoreCase = true)`, and matching `host == allowed || host.endsWith(".$allowed")`).

- [ ] **Step 5: Run Gradle unit tests to verify they pass**

Run:
```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
Set-Location android
.\gradlew.bat testDebugUnitTest
```
Expected: PASS (`CookieExtractorTest` and `HostAllowlistTest` all green).

- [ ] **Step 6: Commit**

```powershell
git add .gitignore android/
git commit -m "feat: scaffold Android project with CookieExtractor, HostAllowlist, and unit tests"
```

---

### Task 5: Implement `NativeHttpBridge.kt`, `AuthActivity.kt`, `MainActivity.kt` & Launcher Resources

**Files:**
- Create: `android/app/src/main/java/app/jomaa/android/NativeHttpBridge.kt`
- Create: `android/app/src/main/java/app/jomaa/android/AuthActivity.kt`
- Create: `android/app/src/main/java/app/jomaa/android/MainActivity.kt`
- Create: `android/app/src/main/res/layout/activity_auth.xml`
- Create: `android/app/src/main/res/values/strings.xml`, `android/app/src/main/res/values/themes.xml`
- Create: `android/app/src/main/res/drawable/ic_launcher_background.xml`, `android/app/src/main/res/drawable/ic_launcher_foreground.xml`, `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`, `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml`
- Modify: `android/app/src/main/AndroidManifest.xml`

**Interfaces:**
- Consumes:
  - `HostAllowlist.isAllowedOutboundUrl`, `HostAllowlist.isSafeExternalBrowserUrl`
  - `CookieExtractor.extractAll`, `CookieExtractor.toJsonArray`
  - `web/` assets at `https://appassets.androidplatform.net/web/index.html` and `window.__handleAndroidBack()`
  - Message protocol from Task 2 (`JomaaNative` `WebMessageListener`).
- Produces:
  - Installable debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`) with bundled `assets/web/`.

- [ ] **Step 1: Implement `NativeHttpBridge.kt`**

Create `NativeHttpBridge(private val onOpenAuth: (requestId: String, clearCookies: Boolean) -> Unit, private val onSetTheme: (theme: String) -> Unit)` implementing `WebViewCompat.WebMessageListener`:
- Base `OkHttpClient` (`connectTimeout(20, SECONDS)`, `readTimeout(30, SECONDS)`, `writeTimeout(20, SECONDS)`, `followRedirects(false)`, `followSslRedirects(false)`) and `followClient = baseClient.newBuilder().followRedirects(true).followSslRedirects(true).build()`.
- On `onPostMessage(view, message, sourceOrigin, isMainFrame, replyProxy)`:
  - Retain the latest `replyProxy` (and verify `isMainFrame && sourceOrigin.toString() == "https://appassets.androidplatform.net"`).
  - Route `"http"` → validate with `HostAllowlist.isAllowedOutboundUrl(url)` (if disallowed, reply immediately with `DISALLOWED_HOST`), build OkHttp `Request` with provided method, headers, and optional body (respecting `Content-Type` header when present), execute via `call.enqueue(...)`, serialize response headers as `JSONArray` of `[name, value]` pairs, and reply `{ type: "http_response", id, ok, status, url, headers, body }`. Map `SocketTimeoutException` → `TIMEOUT`, other `IOException` → `NETWORK_ERROR`.
  - Route `"open_auth"` → invoke `onOpenAuth(id, clearCookies)`.
  - Route `"set_theme"` → invoke `onSetTheme(theme)`.
- Expose `deliverAuthResult(id: String, status: String, cookies: List<ExtractedCookie> = emptyList(), userLabel: String = "", error: String? = null)` posting `{ type: "auth_result", ... }` safely on the main thread via `replyProxy`.

- [ ] **Step 2: Implement `AuthActivity.kt` and `res/layout/activity_auth.xml`**

- Layout (`activity_auth.xml`): Vertical `LinearLayout` (`layoutDirection="rtl"`, dark `#161920` header bar) containing a minimal top bar with `ביטול` (`cancelBtn`), `התחברות לטכניון` title, `החלף חשבון` (`switchAccountBtn`), a thin `ProgressBar` (`style="?android:attr/progressBarStyleHorizontal"`), and a full-bleed `WebView`.
- `AuthActivity.kt`:
  - Configure `WebView`: `javaScriptEnabled = true`, `domStorageEnabled = true`, `CookieManager.setAcceptCookie(true)`, `setAcceptThirdPartyCookies(webView, true)`, strip `"; wv"` from `userAgentString`.
  - If intent extra `clear_cookies == true`, clear cookies via `CookieManager.removeAllCookies` before loading `https://moodle26.technion.ac.il/auth/oidc/?source=loginpage`.
  - On `switchAccountBtn` click: clear cookies via `CookieManager.removeAllCookies`, flush, and reload the OIDC URL.
  - On `onPageFinished(view, url)`: when `url.startsWith("https://moodle26.technion.ac.il")` and `!url.contains("/login/")` and `!url.contains("/auth/oidc/")`, run `evaluateJavascript` to check `sesskey` & `!notloggedin` and read optional user display name from `.usertext` / `#user-menu-toggle`. Once verified (guarded by an `AtomicBoolean` so it completes once), flush `CookieManager`, run `CookieExtractor.extractAll`, return `RESULT_OK` with `cookies_json` and `user_label` extras, and `finish()`.
  - Apply edge-to-edge top/bottom insets so the RTL header bar never hides behind the Android status bar.

- [ ] **Step 3: Implement `MainActivity.kt`, `AndroidManifest.xml`, themes, strings, and adaptive launcher icon**

- `MainActivity.kt`:
  - `enableEdgeToEdge()`, apply system-bar padding to root container, set initial dark status/nav bar colors (`#0E1014` / light icons false).
  - Create `WebViewAssetLoader.Builder().addPathHandler("/web/", AssetsPathHandler(this)).build()`.
  - Configure dashboard `WebView`: `javaScriptEnabled = true`, `domStorageEnabled = true`, `allowFileAccess = false`, `allowContentAccess = false`, `setSupportMultipleWindows(false)`.
  - Attach `NativeHttpBridge` via `WebViewCompat.addWebMessageListener(webView, "JomaaNative", setOf("https://appassets.androidplatform.net"), bridge)`.
  - In `WebViewClient`:
    - `shouldInterceptRequest`: delegate to `assetLoader.shouldInterceptRequest(request.url)`.
    - `shouldOverrideUrlLoading`: allow `appassets.androidplatform.net`; for external URLs passing `HostAllowlist.isSafeExternalBrowserUrl`, open `Intent(Intent.ACTION_VIEW, uri)` inside `try { startActivity(intent) } catch (_: ActivityNotFoundException) {}` and return `true`; block all other schemes.
  - Register `ActivityResultLauncher` for `AuthActivity` delivering `success` / `cancelled` / `error` back through `bridge.deliverAuthResult(...)`.
  - Register `OnBackPressedCallback` evaluating `window.__handleAndroidBack && window.__handleAndroidBack()` — if result is `"true"`, stay in app; otherwise call `finish()`.
  - Load `https://appassets.androidplatform.net/web/index.html`.
- `AndroidManifest.xml`: `INTERNET` permission, `usesCleartextTraffic="false"`, `supportsRtl="true"`, `label="@string/app_name"` (`Jomaa`), `MainActivity` (`LAUNCHER`, `configChanges="orientation|screenSize|keyboardHidden"`), `AuthActivity` (`configChanges="orientation|screenSize|keyboardHidden"`).
- Adaptive launcher icon: `#0E1014` background vector + split-flap charcoal tile (`#161920`, subtle center seam) with bold concourse amber `#F5B800` `J`.

- [ ] **Step 4: Build APK & run Android unit tests**

Run:
```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
Set-Location android
.\gradlew.bat testDebugUnitTest assembleDebug
```
Expected: `BUILD SUCCESSFUL`, `android/app/build/outputs/apk/debug/app-debug.apk` exists, and inspecting the APK zip confirms `assets/web/index.html`, `assets/web/app.js`, `assets/web/native-bridge.js`, and `assets/web/scrapers/moodle.js` are packaged inside.

- [ ] **Step 5: Commit**

```powershell
git add android/
git commit -m "feat: implement NativeHttpBridge, AuthActivity, MainActivity, and launcher resources"
```

---

### Task 6: Update Documentation & Run Full Verification Suite

**Files:**
- Modify: `README.md`
- Modify: `PRODUCT.md`

**Interfaces:**
- None (documentation & final verification).

- [ ] **Step 1: Update `README.md` and `PRODUCT.md`**

Update both docs to reflect:
- Platform is now Android (`app.jomaa.android`) — all Technion auth & scraping run directly on-device using the user's IP (replacing Vercel serverless hosting and PC/iOS support).
- Interactive Microsoft Entra ID login `WebView` + OkHttp native bridge + bundled `web/` Split-Flap Concourse UI.
- Updated repository layout (`web/`, `android/`, `.agents/skills/technion-assignments/`, `tests/`).
- Local build & test commands (`npm test`, `android\gradlew.bat testDebugUnitTest assembleDebug`).

- [ ] **Step 2: Run complete verification suite**

Run:
```powershell
npm test
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
& .\android\gradlew.bat -p android testDebugUnitTest assembleDebug
```
Expected:
- All JS unit tests (`tests/scrapers.test.mjs`, `tests/native-bridge.test.mjs`) PASS.
- All mobile-viewport E2E tests (`tests/frontend-e2e.test.mjs`) PASS.
- All Kotlin JUnit tests (`CookieExtractorTest`, `HostAllowlistTest`) PASS.
- `app-debug.apk` builds cleanly with zero errors.

- [ ] **Step 3: Commit**

```powershell
git add README.md PRODUCT.md
git commit -m "docs: update README and PRODUCT for Android app architecture"
```
