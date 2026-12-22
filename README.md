# Jomaa — Technion Assignments Android App & AI Agent Skill

A unified Hebrew RTL homework and deadline tracker for **Technion Moodle** (`https://moodle26.technion.ac.il`), **Technion WeBWorK** (`https://webwork.technion.ac.il/webwork2`), and **Gradescope** (via Moodle LTI).

This repository consists of two main components:
1. **Android Application (`android/` + `web/`)** — A zero-server, on-device Android app (`app.jomaa.android`) that performs Microsoft Entra ID login and all Moodle/WeBWorK/Gradescope scraping directly from the user's Android device IP.
2. **[AI Agent Skill & CLI Scraper (`.agents/skills/technion-assignments/`)](.agents/skills/technion-assignments/SKILL.md)** — A Python + Playwright skill and command-line utility that enables AI coding agents (or local terminal users) to fetch and inspect upcoming assignments.

> For the scraping protocol, LTI handoff details, and HTML/AJAX parsing rules, see **[`docs/scraping-specification.md`](docs/scraping-specification.md)**. For the Android architecture design, see **[`docs/superpowers/specs/2026-12-22-android-app-refactor-design.md`](docs/superpowers/specs/2026-12-22-android-app-refactor-design.md)**.

---

## 1. Main Components

### A. Android Application (`app.jomaa.android`)

A thin native Kotlin shell (`android/`) hosting the Split-Flap Concourse Hebrew RTL dashboard and pure-JS scrapers (`web/`) with **zero external servers or databases**:

- **On-Device Scraping (User's Own IP)**:
  - Runs Moodle, WeBWorK, and Gradescope scraping directly on the Android device via an origin-locked AndroidX `WebMessageListener` backed by `OkHttp` (`NativeHttpBridge.kt`), avoiding geo-blocking from non-Israeli cloud servers.
  - Enforces an HTTPS host allowlist (`technion.ac.il`, `microsoftonline.com`, `live.com`, `microsoft.com`, `gradescope.com`, `turnitin.com` and their subdomains).
- **Interactive Microsoft Entra ID Login (`AuthActivity.kt`)**:
  - Opens Technion's real OIDC / Microsoft Entra ID login page inside an in-app `WebView` with native support for Microsoft Authenticator, OTP, passkeys, and "Stay signed in" (no password storage required).
  - Extracts session cookies via `CookieManager` (`CookieExtractor.kt`) and uses silent OIDC refresh (`trySilentOidcRefresh`) before prompting to sign in again.
- **Course-Grouped Hebrew RTL Dashboard (`web/`)**:
  - Unifies Moodle assignments/quizzes, WeBWorK problem sets, and Gradescope tasks under each 8-digit Technion course code (e.g., `01040012`).
  - Status chips: **`פתוחות`** (default), **`הושלמו`**, **`טרם נפתחו`**, **`הכל`**, and **`מוסתרות`** (manual hide/restore with 5-second undo toast).
  - Mobile filter drawer with multi-select course filtering (`בחר הכל` / `נקה הכל`) and due-date filtering (72h, 14d, custom date).
  - Per-course natural Hebrew numeric sorting (`HW2` before `HW10`), collapsible course boards, Light & Dark themes synced to Android system bars, and rule-based exclusion of administrative noise (Zoom links, `מילואים`, Sandbox).

### B. AI Agent Skill & CLI Scraper — [`.agents/skills/technion-assignments/`](.agents/skills/technion-assignments/SKILL.md)

A self-contained agent skill that allows AI assistants or local CLI users to fetch Technion assignments directly into `output/assignments.json`:

- **Skill Definition**: [`.agents/skills/technion-assignments/SKILL.md`](.agents/skills/technion-assignments/SKILL.md)
- **CLI Scraper Script**: [`.agents/skills/technion-assignments/scripts/fetch_assignments.py`](.agents/skills/technion-assignments/scripts/fetch_assignments.py)

---

## 2. Repository Structure

```text
├── web/                                   # Single source of truth for UI & pure-JS scrapers
│   ├── index.html                         # Dashboard HTML (Hebrew RTL)
│   ├── styles.css                         # Split-Flap Concourse styling (Dark & Light)
│   ├── app.js                             # Client state, filters, sorting, on-device sync
│   ├── native-bridge.js                   # Android WebMessage <-> fetchImpl adapter
│   └── scrapers/                          # Pure-JS ES module scrapers
│       ├── moodle.js                      # Moodle AJAX + course page + silent OIDC refresh
│       ├── webwork.js                     # Moodle LTI -> WeBWorK sets & grades scraper
│       ├── gradescope.js                  # Moodle LTI 1.3 -> Gradescope scraper
│       └── lib/                           # CookieJar, Israeli date parsers, HTML parsers, filters
├── android/                               # Native Android Gradle project (Kotlin, minSdk 26)
│   └── app/src/
│       ├── main/java/app/jomaa/android/   # MainActivity, AuthActivity, NativeHttpBridge, CookieExtractor, HostAllowlist
│       └── test/java/app/jomaa/android/   # JUnit tests (CookieExtractorTest, HostAllowlistTest)
├── tests/                                 # Node.js unit & mobile-viewport E2E test suite
│   ├── scrapers.test.mjs                  # Pure-JS scraper, parser, date & cookie unit tests
│   ├── native-bridge.test.mjs             # WebMessage bridge adapter unit tests
│   └── frontend-e2e.test.mjs              # Mobile-viewport Playwright E2E tests (mocked bridge)
├── .agents/skills/technion-assignments/   # Local Python + Playwright CLI scraper & skill
└── docs/                                  # Technical & design specifications
```

---

## 3. Building & Testing Locally

### Building the Android Debug APK
Gradle automatically copies `web/` into `android/app/src/main/assets/web/` before every build (`copyWebAssets`).

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
& .\android\gradlew.bat -p android testDebugUnitTest assembleDebug
```

The debug APK is written to:
`android/app/build/outputs/apk/debug/app-debug.apk`

### Running the JavaScript Unit & Mobile E2E Tests
Requires Node.js >= 20 (`npm install` only needed for `playwright-core` devDependency used by E2E tests):

```powershell
npm test
```

- Unit tests only (zero browser needed): `npm run test:unit`
- Mobile-viewport E2E tests: `npm run test:e2e`
