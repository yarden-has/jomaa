# Faster On-Device Local Sync — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Safely cut Jomaa's Android on-device sync latency roughly in half (and faster on repeat syncs) by eliminating redundant round-trips, overlapping independent Moodle/WeBWorK/Gradescope work, caching immutable completion & LTI-probe facts, and raising OkHttp's per-host concurrency from 5 to 10.

**Architecture:** All optimizations preserve identical assignment data and correctness while exploiting the fact that scraping now runs directly on the user's phone over OkHttp's HTTP/2 connection pool instead of a remote serverless function. Five independent, additive optimizations can be implemented and verified one task at a time.

**Tech Stack:** Kotlin (`OkHttp`, `AuthActivity`, `MainActivity`, `NativeHttpBridge`), ES-module JavaScript (`web/scrapers/moodle.js`, `web/native-bridge.js`, `web/app.js`), Node `node:test`, Playwright E2E, JUnit 4.

**Related Spec:** [docs/superpowers/specs/2026-12-22-android-app-refactor-design.md](../specs/2026-12-22-android-app-refactor-design.md)

## Global Constraints

- **Safety & Politeness**: Never exceed browser-equivalent concurrency (`maxRequestsPerHost <= 10`, course batches `<= 6`, submission-check batches `<= 8`) so Technion Moodle / WeBWorK / Gradescope never rate-limit or throttle the student's IP.
- **Zero Correctness Regressions**: Never skip checking an *incomplete* open or overdue Moodle task; only skip re-checking tasks already proven completed/graded with a known `due_timestamp` (or already marked completed on the live course page).
- **Backward Compatible Cache**: Any new `localStorage` cache keys must be optional, TTL-bounded, and cleared automatically on Switch Account (`cookiesCleared: true`).
- **Tests First**: Every task adds a failing unit/E2E test first, watches it fail, implements minimal code, and verifies `npm test` + `gradlew testDebugUnitTest assembleDebug`.

## Review Focus

1. **Stale `initialSesskey` reuse**: Passing a `sesskey` from `AuthActivity` into `executeMoodleSync` must gracefully fall back to `GET /my/` + silent OIDC refresh if the first Moodle AJAX call returns a `sesskey`/session error.
2. **Newly un-submitted / reopened task**: Skipping Phase 4 status checks must ONLY apply when `completed === true` (and `due_timestamp !== null` for cached items) — never skip open incomplete tasks, and invalidate cached completion if the course page explicitly marks a task incomplete.
3. **Course LTI changes mid-semester**: The LTI probe cache (`technion_lti_probe_cache_v1`) must key by `cmid` (not course ID alone) and expire after 7 days so newly added WeBWorK/Gradescope LTI activities are always discovered immediately.
4. **Overlapped external sync cookie merging**: When `executeWebworkSync` / `executeGradescopeSync` start before Moodle Phase 4 finishes, both receive Moodle's `cookieJar` snapshot and merge returned cookies cleanly via `mergeCookieJars` without clobbering `MoodleSession`.
5. **Switch Account cache isolation**: Switching accounts (`cookiesCleared: true`) must clear `technion_lti_probe_cache_v1` along with cookies and assignments so another student's LTI cache never leaks.

---

### Task 1: Reuse `sesskey` From `AuthActivity` to Skip Redundant Post-Login `GET /my/`

**Files:**
- Modify: `android/app/src/main/java/app/jomaa/android/AuthActivity.kt`
- Modify: `android/app/src/main/java/app/jomaa/android/MainActivity.kt`
- Modify: `android/app/src/main/java/app/jomaa/android/NativeHttpBridge.kt`
- Modify: `web/native-bridge.js`
- Modify: `web/scrapers/moodle.js`
- Modify: `web/app.js`
- Test: `tests/scrapers.test.mjs`, `tests/native-bridge.test.mjs`, `tests/frontend-e2e.test.mjs`

**Interfaces:**
- Produces:
  - `AuthActivity.EXTRA_SESSKEY = "sesskey"` passed through `MainActivity` → `NativeHttpBridge.deliverAuthResult(..., sesskey: String = "")` → `auth_result.sesskey`.
  - `executeMoodleSync({ ..., initialSesskey = "" })`: skips `GET /my/` when `initialSesskey` is non-empty and falls back to `GET /my/` if the AJAX calls fail with a session/sesskey error.

- [ ] **Step 1: Write failing tests in `tests/scrapers.test.mjs` and `tests/native-bridge.test.mjs`**
  - In `tests/scrapers.test.mjs`: assert `executeMoodleSync({ cookies, initialSesskey: "sk_fast", fetchImpl })` does NOT request `/my/` and succeeds directly via AJAX; also assert that if AJAX returns a Moodle invalid-sesskey exception, it falls back to `GET /my/` cleanly (Review Focus #1).
  - In `tests/native-bridge.test.mjs`: assert `openAuth` resolves `sesskey` from `auth_result`.
- [ ] **Step 2: Run `node --test tests/scrapers.test.mjs tests/native-bridge.test.mjs` and verify FAIL**
- [ ] **Step 3: Implement `sesskey` handoff**
  - Return `window.M.cfg.sesskey` from `AuthActivity.verifyMoodleSessionAndFinish` in `EXTRA_SESSKEY` and forward through `MainActivity` (including `SharedPreferences` process-death handoff) and `NativeHttpBridge`.
  - Expose `sesskey` in `web/native-bridge.js`, accept `initialSesskey` in `executeMoodleSync` (with AJAX-error fallback to `/my/`), and pass `authRes.sesskey` into the post-login `runSync` call in `web/app.js`.
- [ ] **Step 4: Run `npm test` and `gradlew testDebugUnitTest assembleDebug` and verify PASS**
- [ ] **Step 5: Commit**

```powershell
git add android/ web/ tests/
git commit -m "perf: reuse sesskey from AuthActivity to skip redundant post-login /my/ fetch"
```

---

### Task 2: Raise OkHttp Per-Host Concurrency & Moodle Batch Sizes

**Files:**
- Modify: `android/app/src/main/java/app/jomaa/android/NativeHttpBridge.kt`
- Modify: `web/scrapers/moodle.js`
- Test: `tests/scrapers.test.mjs`

**Interfaces:**
- Produces:
  - `OkHttpClient` configured with `Dispatcher().apply { maxRequests = 64; maxRequestsPerHost = 10 }` (up from OkHttp's default of 5).
  - `executeMoodleSync`: course-page `batchSize = 6` (was `3`), submission-check batch size `8` (was `6`).

- [ ] **Step 1: Write a concurrency test in `tests/scrapers.test.mjs`**
  - Verify `executeMoodleSync` with 6 enrolled courses fetches all 6 course pages in a single parallel batch (all 6 `fetchImpl` calls initiated before the first resolves).
- [ ] **Step 2: Run `node --test tests/scrapers.test.mjs` and verify FAIL** (fails at 3 with current `batchSize = 3`).
- [ ] **Step 3: Configure `Dispatcher(maxRequestsPerHost = 10)` in `NativeHttpBridge.kt` and update batch sizes to `6` and `8` in `web/scrapers/moodle.js`**
- [ ] **Step 4: Run `npm test` and `gradlew testDebugUnitTest assembleDebug` and verify PASS**
- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/app/jomaa/android/NativeHttpBridge.kt web/scrapers/moodle.js tests/scrapers.test.mjs
git commit -m "perf: raise OkHttp maxRequestsPerHost to 10 and Moodle fetch batch sizes"
```

---

### Task 3: Skip Redundant Phase 4 Submission Checks for Already-Completed Moodle Tasks

**Files:**
- Modify: `web/scrapers/moodle.js`
- Modify: `web/app.js`
- Test: `tests/scrapers.test.mjs`

**Interfaces:**
- Produces:
  - `executeMoodleSync({ ..., cachedAssignments = [] })`: skips Phase 4 `/mod/{assign,quiz,vpl}/view.php` status fetches for items that are ALREADY `item.completed === true` (with `due_timestamp !== null` or `open_state === "closed"`) from the course page OR matched by `id` in `cachedAssignments` with `completed === true && due_timestamp !== null` (copying cached `completed` + `progress_text`). Always verifies incomplete tasks (Review Focus #2).

- [ ] **Step 1: Write failing tests in `tests/scrapers.test.mjs`**
  - Test 1: An assignment already marked `completed: true` with `due_timestamp` from the course page does NOT trigger a `/mod/assign/view.php` fetch.
  - Test 2: A previously cached completed assignment (`cachedAssignments`) with `due_timestamp !== null` preserves `completed: true` and `progress_text` without fetching `/mod/assign/view.php`, while an incomplete open assignment IS still fetched.
- [ ] **Step 2: Run `node --test tests/scrapers.test.mjs` and verify FAIL**
- [ ] **Step 3: Implement Phase 4 skip logic in `web/scrapers/moodle.js` and pass `cachedAssignments: previousAssignments` from `web/app.js`**
- [ ] **Step 4: Run `npm test` and verify PASS**
- [ ] **Step 5: Commit**

```powershell
git add web/scrapers/moodle.js web/app.js tests/scrapers.test.mjs
git commit -m "perf: skip redundant Moodle submission checks for already-completed tasks"
```

---

### Task 4: Cache LTI Probe Results (`cmid` → `webwork` | `gradescope` | `other`, 7-Day TTL)

**Files:**
- Modify: `web/scrapers/moodle.js`
- Modify: `web/app.js`
- Test: `tests/scrapers.test.mjs`, `tests/frontend-e2e.test.mjs`

**Interfaces:**
- Produces:
  - `executeMoodleSync({ ..., ltiProbeCache = {} })` returns `ltiProbeCache` (map of `cmid` → `{ kind: "gradescope" | "webwork" | "other", checkedAt: number }`, TTL `7 * 86400` seconds).
  - `STORAGE_KEYS.LTI_CACHE = "technion_lti_probe_cache_v1"` persisted in `web/app.js` and cleared on Switch Account (`cookiesCleared: true`) (Review Focus #3 & #5).

- [ ] **Step 1: Write failing tests in `tests/scrapers.test.mjs`**
  - Assert that a fresh cached `cmid` (`kind: "other"`) is NOT re-probed via `/mod/lti/launch.php`, a cached `kind: "gradescope"` is added to `gradescopeLinks` without probing, an expired entry (> 7 days) IS re-probed, and a brand-new `cmid` IS probed.
- [ ] **Step 2: Run `node --test tests/scrapers.test.mjs` and verify FAIL**
- [ ] **Step 3: Implement `ltiProbeCache` support in `web/scrapers/moodle.js` and persist/clear it in `web/app.js`**
- [ ] **Step 4: Run `npm test` and verify PASS**
- [ ] **Step 5: Commit**

```powershell
git add web/scrapers/moodle.js web/app.js tests/scrapers.test.mjs tests/frontend-e2e.test.mjs
git commit -m "perf: cache Moodle LTI probe outcomes by cmid with 7-day TTL"
```

---

### Task 5: Overlap WeBWorK & Gradescope Syncs With Moodle Phase 4 Submission Checks

**Files:**
- Modify: `web/scrapers/moodle.js`
- Modify: `web/app.js`
- Test: `tests/scrapers.test.mjs`, `tests/frontend-e2e.test.mjs`

**Interfaces:**
- Produces:
  - `executeMoodleSync({ ..., onExternalLinksReady = null })`: invokes `onExternalLinksReady({ webworkLinks, gradescopeLinks, cookies })` immediately after Phase 3 + 3b finish — BEFORE Phase 4 submission verification starts — so `web/app.js` starts `executeWebworkSync` and `executeGradescopeSync` concurrently with Phase 4 (Review Focus #4).

- [ ] **Step 1: Write failing test in `tests/scrapers.test.mjs`**
  - Record call timestamps/order in `fetchImpl`: assert `onExternalLinksReady` fires BEFORE the first `/mod/assign/view.php` submission-check request is issued.
- [ ] **Step 2: Run `node --test tests/scrapers.test.mjs` and verify FAIL**
- [ ] **Step 3: Add `onExternalLinksReady` hook in `web/scrapers/moodle.js` and overlap external-tool promises with `executeMoodleSync` in `web/app.js`**
  - Keep existing fallback path if `onExternalLinksReady` was not triggered; merge all returned cookies safely via `mergeCookieJars` after `Promise.all` finishes.
- [ ] **Step 4: Run full verification (`npm test` + `gradlew testDebugUnitTest assembleDebug`) and verify PASS**
- [ ] **Step 5: Commit**

```powershell
git add web/scrapers/moodle.js web/app.js tests/scrapers.test.mjs tests/frontend-e2e.test.mjs
git commit -m "perf: overlap WeBWorK and Gradescope scraping with Moodle submission checks"
```
