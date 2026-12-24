# Product

<!-- impeccable:product-schema 1 -->

## Platform

android

## Users

Primary user is the creator — a Technion student — along with a small circle of classmates/friends who may share the APK. They use it repeatedly throughout the semester on Android phones to check upcoming homework, quizzes, and problem sets across Technion's fragmented course platforms without manually logging into multiple sites. Because it is a daily-driver personal tool rather than a public Play Store consumer product, repeat-use efficiency outweighs first-time onboarding ceremony.

## Product Purpose

Jomaa unifies Technion homework and deadline tracking across **Technion Moodle**, **Technion WeBWorK**, and **Gradescope** (via Moodle LTI) into a single Hebrew RTL Android dashboard. It exists so students can immediately see what is open, what is due soon, what is already completed (including score/submission status), and what has not opened yet—grouped by course—without hunting across separate LMS portals. Success means opening the app and knowing what needs attention next in seconds.

## Positioning

A zero-server, on-device Hebrew RTL Android deadline tracker (`app.jomaa.android`) that unifies Technion Moodle, WeBWorK, and Gradescope under each course's 8-digit Technion course code while keeping all session cookies and cached task data strictly on the user's phone—running every Technion request directly from the user's own IP address.

## Operating Context

- **Academic workflow**: Semester-long daily/weekly deadline triage across multiple Technion courses, each potentially using any combination of Moodle assignments/quizzes, WeBWorK problem sets, and Gradescope submissions.
- **Israeli IP requirement**: Technion blocks access to Moodle and WeBWorK from non-Israeli IP addresses, so all authentication and scraping execute on the user's Android device rather than a remote cloud server.
- **Authentication ritual**: Interactive in-app Microsoft Entra ID OIDC login `WebView` (`AuthActivity`) supporting Microsoft Authenticator, OTP, passkeys, and "Stay signed in" natively without storing user passwords. Cookies persist locally and refresh silently via OIDC when possible.
- **Filtering & sorting**: Default view focuses on open incomplete tasks (`פתוחות`), with quick switching to completed (`הושלמו`), not yet open (`טרם נפתחו`), all (`הכל`), and hidden (`מוסתרות`); multi-select course filtering; due-date filtering (72h, 14d, custom date); and per-course natural numeric sorting (e.g., `HW2` before `HW10`).
- **Time & locale**: Israeli time (`Asia/Jerusalem`) and Hebrew date conventions.
- **Companion tooling**: The repository also contains a local Python + Playwright CLI scraper and AI agent skill (`.agents/skills/technion-assignments/`) targeting the same Technion platforms.

## Capabilities and Constraints

- **Unified multi-source aggregation**: Fetches from Moodle (`web/scrapers/moodle.js`), WeBWorK (`web/scrapers/webwork.js`), and Gradescope (`web/scrapers/gradescope.js`) on-device over an origin-locked `OkHttp` native bridge (`NativeHttpBridge.kt`), merging tasks under unified course groups matched by 8-digit Technion course code (e.g., `01040012`).
- **Strict zero-server / device-only storage**: No remote backend, no server-side database, no stored user passwords. Session cookies and cached tasks stay strictly on the user's Android device.
- **Android-only support**: Targets Android 8.0+ (`minSdk 26`, `targetSdk 36`); PC browser and iOS support are out of scope.
- **Hebrew RTL only**: The interface is strictly Hebrew RTL (`lang="he" dir="rtl"`), with LTR isolation for course codes, timestamps, and platform names.
- **Noise exclusion**: Rule-based filtering (`web/scrapers/lib/task-filters.js`) excludes administrative or non-homework items (Zoom links, `מילואים` modules, Sandbox items).

## Brand Commitments

- **Brand name**: Jomaa (`app.jomaa.android`, Split-Flap Concourse visual identity).
- **Language**: Hebrew RTL only.
- **No institutional affiliation**: Independent student-built tool for Technion courses; must not imply official Technion endorsement.

## Evidence on Hand

- **Android shell**: `android/app/src/main/java/app/jomaa/android/` (`MainActivity.kt`, `AuthActivity.kt`, `NativeHttpBridge.kt`, `CookieExtractor.kt`, `HostAllowlist.kt`).
- **Bundled web UI & pure-JS scrapers**: `web/index.html`, `web/styles.css`, `web/app.js`, `web/native-bridge.js`, and `web/scrapers/*`.
- **Technical specifications**: `docs/scraping-specification.md` and `docs/superpowers/specs/2026-12-22-android-app-refactor-design.md`.
- **Automated verification**: `tests/scrapers.test.mjs`, `tests/native-bridge.test.mjs`, `tests/frontend-e2e.test.mjs`, and Android JUnit tests (`CookieExtractorTest.kt`, `HostAllowlistTest.kt`).
- **Absences (do not fabricate)**: No public user testimonials, usage metrics, press coverage, or official Technion endorsements exist.

## Product Principles

1. **Repeat-use speed over onboarding ceremony** — Optimize every interaction for a student checking deadlines daily on Android; surface cached tasks immediately and open, urgent work first.
2. **Zero-server privacy by design** — Run authentication and scraping directly on the user's phone with zero remote backend or password storage.
3. **One course, all platforms** — Group Moodle, WeBWorK, and Gradescope tasks together under their unified 8-digit Technion course code rather than fragmenting by source system.
4. **Native Hebrew RTL** — Treat Hebrew RTL reading order, Israeli time (`Asia/Jerusalem`), and Technion terminology as first-class defaults, not a translation layer.
5. **Signal over LMS clutter** — Filter out administrative noise (Zoom links, `מילואים` notices, Sandbox tasks) and highlight real due dates, open windows, and completion/score progress.
