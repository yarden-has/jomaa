# Jomaa Android App Refactor — Design Specification

**Date**: 2026-12-22
**Branch**: `feat/android-app`
**Status**: Draft for review

---

## 1. Context & Problem Statement

Technion now blocks access to its systems (`moodle26.technion.ac.il`, `webwork.technion.ac.il`) from non-Israeli IP addresses. Jomaa's previous architecture ran Moodle, WeBWorK, Gradescope, and Microsoft Entra ID authentication inside Vercel serverless functions (`fra1`, Frankfurt), which are now blocked.

### Goals
- Refactor Jomaa from a Vercel-hosted web app into an **Android-only application** so all authentication and scraping requests originate directly from the user's Android device IP.
- Preserve the **exact same Split-Flap Concourse Hebrew RTL UI** (dark and light themes, mobile layout) and **every existing user feature**:
  - Unified Moodle, WeBWorK, and Gradescope aggregation grouped by 8-digit Technion course code
  - Status chips (`פתוחות`, `הושלמו`, `טרם נפתחו`, `הכל`, `מוסתרות`) with animated flap counters
  - Hide/restore tasks with 5-second undo toast and restore-all bar
  - Mobile filter drawer with active-filter indicator, multi-select course filter (`בחר הכל` / `נקה הכל`), and due-date filter (`הכל`, `72h`, `14d`, custom date)
  - Collapsible course boards with inline summary and per-course natural Hebrew numeric sorting + direction toggle
  - Instant cached startup from local storage, dark/light theme toggle, and zero server-side storage
- Replace the fragile headless-browser credential/2FA modal with an **interactive in-app Microsoft Entra ID login WebView** (supporting Microsoft Authenticator, passkeys, OTP, and "Stay signed in" natively without storing passwords).
- Remove Vercel serverless configuration and server-only dependencies while leaving the local Python CLI skill (`.agents/skills/technion-assignments/`) untouched.

### Non-Goals
- PC / desktop browser and iOS support are no longer required.
- No remote backend, database, or Google Play Store publishing setup (distributed as a sideloaded APK).
- No redesign of the dashboard visual language or task-filtering behavior.

---

## 2. Architecture Overview

Jomaa Android uses a **thin native Kotlin shell** wrapping the existing HTML/CSS/JS dashboard and pure-JS scraping modules:

```mermaid
flowchart TD
    subgraph Android["Android App (app.jomaa.android)"]
        MA["MainActivity (Dashboard WebView)"]
        AA["AuthActivity (Interactive Login WebView)"]
        HB["NativeHttpBridge (WebMessageListener + OkHttp)"]
        CE["CookieExtractor (CookieManager -> CookieJar)"]
        AL["WebViewAssetLoader (https://appassets.androidplatform.net/web/)"]

        subgraph Web["Bundled Web & Pure-JS Scrapers (web/)"]
            UI["index.html + styles.css + app.js"]
            NB["native-bridge.js"]
            SC["scrapers/{moodle,webwork,gradescope}.js + lib/*"]
        end

        MA --> AL
        AL --> UI
        UI --> SC
        SC --> NB
        NB <-->|"WebMessage (origin-locked)"| HB
        MA -->|"startActivityForResult"| AA
        AA --> CE
        CE -->|"cookies + userLabel"| MA
    end

    HB -->|"User's Israeli IP (HTTPS)"| TECH["Moodle / WeBWorK / Gradescope / Entra ID"]
    AA -->|"User's Israeli IP (WebView)"| TECH
```

### Why This Architecture
1. **Pixel-identical UI**: Renders the actual Split-Flap Concourse HTML/CSS/JS inside the Android WebView rather than approximating 1,787 lines of custom CSS in Compose.
2. **Maximum code & test reuse**: `moodle.js`, `webwork.js`, `gradescope.js`, `dates.js`, `cookies.js`, `html-parsers.js`, and `task-filters.js` are already 100% pure browser-compatible ES modules with injectable `fetchImpl` and zero Node-only dependencies.
3. **Full HTTP control**: OkHttp bypasses browser CORS restrictions and exposes raw multi-value `Set-Cookie` headers plus `redirect: "manual"` hopping required by Technion's silent OIDC refresh and LTI 1.1/1.3 handshakes.
4. **Minimal footprint**: No Capacitor/Cordova runtime bloat; small APK (~5 MB) and full native control over `CookieManager`, edge-to-edge system bars, and back navigation.

---

## 3. Repository Structure & File Ownership

```text
├── web/                                   # Single source of truth for UI & pure-JS scrapers
│   ├── index.html                         # Dashboard HTML (auth modal & Vercel analytics removed)
│   ├── styles.css                         # Split-Flap Concourse CSS (dark/light, mobile RTL)
│   ├── app.js                             # Dashboard state, filters, sorting, on-device sync
│   ├── native-bridge.js                   # Adapter wrapping Android WebMessage into fetchImpl & UI actions
│   └── scrapers/
│       ├── moodle.js                      # Pure executeMoodleSync & trySilentOidcRefresh
│       ├── webwork.js                     # Pure executeWebworkSync
│       ├── gradescope.js                  # Pure executeGradescopeSync
│       └── lib/
│           ├── cookies.js                 # CookieJar serialization, Set-Cookie parsing, fetchWithCookieJar
│           ├── dates.js                   # Hebrew & Israeli (Asia/Jerusalem) date parsing
│           ├── html-parsers.js            # Moodle, LTI, WeBWorK, Gradescope, ICS parsers
│           └── task-filters.js            # Rule-based exclusion engine (Zoom, Miluim, Sandbox)
├── android/                               # Native Android Gradle project (Kotlin)
│   ├── settings.gradle.kts
│   ├── build.gradle.kts
│   ├── gradle.properties
│   ├── gradle/wrapper/
│   └── app/
│       ├── build.gradle.kts               # minSdk 26, compileSdk/targetSdk 36, copyWebAssets preBuild task
│       └── src/
│           ├── main/
│           │   ├── AndroidManifest.xml
│           │   ├── java/app/jomaa/android/
│           │   │   ├── MainActivity.kt
│           │   │   ├── NativeHttpBridge.kt
│           │   │   ├── AuthActivity.kt
│           │   │   └── CookieExtractor.kt
│           │   └── res/                   # Adaptive Split-Flap launcher icon, themes, strings, layouts
│           └── test/java/app/jomaa/android/
│               ├── CookieExtractorTest.kt
│               └── HostAllowlistTest.kt
├── tests/
│   ├── test_lib_units.py                  # JS scraper & native-bridge unit tests
│   └── test_frontend_e2e.py               # Mobile-viewport Playwright E2E tests with mocked bridge
├── .agents/skills/technion-assignments/   # Preserved untouched (local Python CLI skill)
├── docs/                                  # Specifications & architecture docs
└── package.json                           # Minimal ESM manifest + helper test scripts (zero Vercel deps)
```

### Removed Files & Dependencies
- Deleted: `vercel.json`, `api/auth.js`, `api/moodle.js`, `api/webwork.js`, `api/gradescope.js`, `api/_lib/*` (pure scraper logic moved into `web/scrapers/` without Vercel `req/res` handler wrappers), `public/*` (moved into `web/`).
- Removed from `package.json`: `@sparticuz/chromium`, `@vercel/analytics`, `playwright-core`, `cheerio`.
- Gitignored: `android/app/src/main/assets/web/` (generated from `web/` by Gradle `copyWebAssets` on every build so there is never drift between `web/` and Android assets), `android/.gradle/`, `android/app/build/`, `android/local.properties`.

---

## 4. Detailed Component Design

### 4.1 `MainActivity.kt`
- **Origin & Asset Serving**: Uses `androidx.webkit.WebViewAssetLoader` mapping `/web/` to `AssetsPathHandler` and loads `https://appassets.androidplatform.net/web/index.html`. This gives ES modules (`<script type="module">`), `localStorage`, and `Intl` a real HTTPS origin with zero local HTTP server.
- **WebView Settings**: `javaScriptEnabled = true`, `domStorageEnabled = true`, `allowFileAccess = false`, `allowContentAccess = false`, `setSupportMultipleWindows(false)` (so `<a target="_blank">` links route directly through `shouldOverrideUrlLoading`).
- **Navigation & External Links**:
  - Requests to `https://appassets.androidplatform.net/*` stay inside the WebView.
  - All other HTTP/HTTPS navigations (including `<a target="_blank">` task links to Moodle, WeBWorK, or Gradescope) are intercepted in `shouldOverrideUrlLoading`, launched via `Intent(Intent.ACTION_VIEW, uri)` in the user's default Android browser, and return `true` so the dashboard never navigates away.
- **System Chrome & Edge-to-Edge**:
  - Uses `enableEdgeToEdge()` and applies top/bottom system bar padding so the sticky header and bottom scroll area never overlap Android status or navigation bars.
  - Exposes a bridge message `{ type: "set_theme", theme: "dark" | "light" }` that updates Android status/nav bar colors (`#0E1014` dark / `#161920` header in light) and icon appearance via `WindowInsetsControllerCompat`.
- **Android Back Button**: Uses `OnBackPressedDispatcher` to ask JS (`window.__handleAndroidBack?.()`) to close an open course multi-select menu or mobile filter drawer first; if nothing was open, finishes the activity normally.
- **Configuration Changes**: Declares `android:configChanges="orientation|screenSize|keyboardHidden"` so screen rotation never reloads the WebView or interrupts an in-progress sync.

### 4.2 `NativeHttpBridge.kt` & `web/native-bridge.js`
- **Transport**: Registered via `WebViewCompat.addWebMessageListener(webView, "JomaaNative", setOf("https://appassets.androidplatform.net"), listener)`.
- **Outbound Host Allowlist** (enforced in Kotlin on every `http` request):
  - Scheme must be `https`.
  - Host must match one of: `technion.ac.il`, `*.technion.ac.il`, `microsoftonline.com`, `*.microsoftonline.com`, `live.com`, `*.live.com`, `microsoft.com`, `*.microsoft.com`, `gradescope.com`, `*.gradescope.com`, `turnitin.com`, `*.turnitin.com`.
  - Disallowed URLs fail immediately with `{ ok: false, errorCode: "DISALLOWED_HOST" }`.
- **Message Protocol**:
  - **JS → Kotlin**:
    - `{ type: "http", id: string, url: string, method: string, headers: Record<string, string>, body?: string, redirect: "manual" | "follow" }`
    - `{ type: "open_auth", id: string, clearCookies?: boolean }`
    - `{ type: "set_theme", theme: "dark" | "light" }`
  - **Kotlin → JS** (via `JavaScriptReplyProxy.postMessage` or `webView.post`):
    - `{ type: "http_response", id: string, ok: boolean, status: number, url: string, headers: [string, string][], body: string, error?: string, errorCode?: string }`
    - `{ type: "auth_result", id: string, status: "success" | "cancelled" | "error", cookies?: Cookie[], userLabel?: string, error?: string }`
- **OkHttp Execution**:
  - Base `OkHttpClient`: `connectTimeout = 20s`, `readTimeout = 30s`, `writeTimeout = 20s`, `followRedirects = false`, `followSslRedirects = false`.
  - Derived `followClient`: `baseClient.newBuilder().followRedirects(true).followSslRedirects(true).build()` (shares the same connection pool and dispatcher).
  - Requests execute asynchronously via `call.enqueue(...)`, allowing parallel Moodle course scans, submission checks, WeBWorK syncs, and Gradescope syncs to run concurrently.
  - Response headers are serialized as an array of `[name, value]` pairs so multiple `Set-Cookie` headers are never collapsed.
- **JS Adapter (`web/native-bridge.js`)**:
  - Converts each `http_response` into a `Response`-compatible object implementing `.ok`, `.status`, `.url`, `.text()`, `.json()`, and `.headers` (`get(name)` case-insensitive, `getSetCookie()` returning all `set-cookie` values as `string[]`).
  - Supports dependency injection (`window.__JOMAA_MOCK_BRIDGE__`) so Playwright E2E tests and Node unit tests can exercise the full app without Android.

### 4.3 `AuthActivity.kt` & `CookieExtractor.kt`
- **Layout**: Minimal Hebrew RTL top bar (close button `ביטול`, title `התחברות לטכניון`, secondary button `החלף חשבון` to clear cookies and restart login, and an indeterminate/determinate horizontal progress bar) above a full-screen `WebView`.
- **WebView Configuration**:
  - `javaScriptEnabled = true`, `domStorageEnabled = true`, `CookieManager.setAcceptCookie(true)`, `CookieManager.setAcceptThirdPartyCookies(webView, true)`.
  - Strips `; wv` from the default WebView User-Agent string so Microsoft Entra ID treats the login session as standard Android Chrome.
  - Declares `android:configChanges="orientation|screenSize|keyboardHidden"` so switching to **Microsoft Authenticator** or using Android split-screen never reloads or cancels the 2FA flow.
  - Loads `https://moodle26.technion.ac.il/auth/oidc/?source=loginpage`.
- **Login Completion Detection**:
  - On `onPageFinished(view, url)`, if `url` starts with `https://moodle26.technion.ac.il` and does not contain `/login/` or `/auth/oidc/`:
    - Runs `evaluateJavascript` to verify `Boolean(window.M && window.M.cfg && window.M.cfg.sesskey) && !document.body.classList.contains('notloggedin')` and optionally read the user display text from Moodle's user menu (`.usertext` / `[data-userfullname]` / `#user-menu-toggle`).
    - On confirmation: calls `CookieManager.getInstance().flush()`, extracts cookies via `CookieExtractor`, finishes `AuthActivity` with `RESULT_OK` + cookies JSON + optional user label.
- **Cookie Extraction (`CookieExtractor.kt`)**:
  - Queries `CookieManager.getCookie(url)` across:
    - `https://moodle26.technion.ac.il/` → domain `moodle26.technion.ac.il`
    - `https://login.microsoftonline.com/` → domain `login.microsoftonline.com`
    - `https://login.live.com/` → domain `login.live.com`
    - `https://webwork.technion.ac.il/webwork2/` → domain `webwork.technion.ac.il`
    - `https://gradescope.com/` → domain `gradescope.com`
    - `https://www.gradescope.com/` → domain `www.gradescope.com`
  - Parses `"k1=v1; k2=v2"` into `{ name, value, domain, path: "/", expires: -1 }` objects, deduplicating by `(domain, path, name)` and preserving values containing `=` (splitting on the first `=`).
- **Switch Account**: Tapping `החלף חשבון` clears cookies via `CookieManager.removeAllCookies` + `flush()` and reloads `/auth/oidc/?source=loginpage`.

### 4.4 On-Device Sync & Session Recovery (`web/app.js`)
1. **Startup**: Restores theme, hidden tasks, filter/sort/accordion prefs, and cached courses/assignments from `localStorage` and renders immediately.
2. **Sync (`runSync`)**:
   - Calls `executeMoodleSync({ cookies, includeClosed: true, moodleCalProp, cachedCourses: state.courses, fetchImpl: nativeFetch })`.
   - Inside `executeMoodleSync`: verifies `/my/`, attempts pure-HTTP `trySilentOidcRefresh` if `MoodleSession` expired, or throws `SESSION_EXPIRED` / returns `authExpired: true`.
   - If session expired: invokes `nativeBridge.openAuth()` once.
     - On `status === "success"`: persists merged cookies + user label, then re-runs `runSync({ allowAuthPrompt: false })` so cancellation/error can never cause an infinite auth loop.
     - On `status === "cancelled"`: resets sync banner and re-enables the Sync button silently without showing an error alert.
   - Once Moodle succeeds: runs `executeWebworkSync` for each `webworkLink` and `executeGradescopeSync` for each `gradescopeLink` in parallel via `nativeFetch`.
   - Commits courses, merged assignments, updated cookies, `moodleCalProp`, and `fetchedAt` atomically to `localStorage` and re-renders the dashboard.

---

## 5. UI Parity & Android Adaptations

- **Preserved unchanged**:
  - All visual tokens, typography (`Heebo`, `JetBrains Mono`), Split-Flap `JOMAA` header, concourse rail, status chips, course cards, mobile task cards, status lamps, source badges, undo toast, sync/error banners, and dark/light themes.
  - All user behaviors: filtering, natural Hebrew numeric sorting, per-course collapse/expand, hide/unhide/restore-all, preference persistence.
- **Removed**:
  - `#authModal` (credential form + 40s 2FA modal), `STORAGE_KEYS.CREDS`, `STORAGE_KEYS.GUARD`, `encryptLocalCreds`/`decryptLocalCreds`, SSE stream reader, `tryRecoverMobileAuthAttempt`, `/_vercel/insights/script.js`, and iOS `apple-mobile-web-app-capable` meta tag.
- **Updated copy**:
  - Empty-state subtext: `"העוגיות ונתוני המטלות נשמרים במכשיר שלך בלבד ואינם נשמרים בשום שרת."`
- **Launcher identity**:
  - App label: `Jomaa`.
  - Adaptive Android launcher icon: dark charcoal `#0E1014` background with a split-flap tile (`#161920` / seam hairline) and bold concourse amber `#F5B800` `J` monogram.

---

## 6. Error Handling

| Scenario | Behavior |
| :--- | :--- |
| Device offline / DNS failure / timeout | `NativeHttpBridge` returns `{ ok: false, errorCode: "NETWORK_ERROR" \| "TIMEOUT", error }`; `app.js` displays a clear Hebrew error in `#errorBanner` while keeping cached tasks visible. |
| Session expired during sync | Opens `AuthActivity` once (`allowAuthPrompt` guard prevents infinite loops). |
| User cancels `AuthActivity` | Returns `status: "cancelled"`; sync stops cleanly with no error banner. |
| Individual WeBWorK or Gradescope course fails | Caught per-link; Moodle and remaining external courses still succeed and render. |
| Disallowed outbound URL in `NativeHttpBridge` | Rejected immediately in Kotlin with `DISALLOWED_HOST`; never transmitted. |
| Empty or malformed `CookieManager` string | `CookieExtractor` safely skips blank/malformed pairs and returns `[]`. |

---

## 7. Verification Strategy

1. **JS Unit Tests (`tests/test_lib_units.py`)**:
   - Retarget all imports to `web/scrapers/*` and `web/scrapers/lib/*`.
   - Remove deleted `api/auth.js` tests.
   - Add unit tests for `web/native-bridge.js` (`createNativeFetch` response wrapper, multi-value `Set-Cookie`, manual redirect preservation, error handling, auth promise resolution/cancellation).
2. **Frontend E2E Tests (`tests/test_frontend_e2e.py`)**:
   - Serve `web/` locally and run Playwright on an Android mobile viewport (`412x915`) with a mocked `window.__JOMAA_MOCK_BRIDGE__`.
   - Verify: cached startup, full sync flow (Moodle + WeBWorK + Gradescope), `SESSION_EXPIRED` → auth handoff → sync, cancelled auth handling, status chips (`פתוחות`, `הושלמו`, `טרם נפתחו`, `הכל`, `מוסתרות`), hide/restore + undo toast, multi-select course filter, due-date filter (`72h`, `14d`, custom), per-course natural sorting, collapsible course boards, dark/light theme toggle & native theme sync, and Android back-button menu dismissal.
3. **Kotlin Unit Tests (`android/` — `gradlew testDebugUnitTest`)**:
   - `CookieExtractorTest`: multi-domain extraction, `=` inside cookie values, deduplication, empty/null inputs.
   - `HostAllowlistTest`: allowed Technion/Microsoft/Gradescope/Turnitin HTTPS hosts, rejected HTTP URLs, rejected lookalike/untrusted domains (e.g. `technion.ac.il.evil.com`).
4. **Android Build Verification**:
   - Run `gradlew assembleDebug` using the local Android SDK 36 and Android Studio JBR; confirm `copyWebAssets` bundles `web/` cleanly and produces a valid debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`).
