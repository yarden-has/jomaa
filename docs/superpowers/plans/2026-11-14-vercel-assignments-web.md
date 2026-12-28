> **Historical Document — Superseded Hosting Architecture**: Jomaa has migrated off Vercel Serverless (`vercel.json` and `@sparticuz/chromium` removed) to a self-hosted Docker/Coolify Node.js server (`server.js` + `api/_lib/browser-pool.js`) exposed via Cloudflare Tunnel at `https://jomaa.dev`. See [`README.md`](../../../README.md), [`PRODUCT.md`](../../../PRODUCT.md), and [`docs/scraping-specification.md`](../../scraping-specification.md) for current documentation.

# Technion Assignments Web App (Vercel Stateless Architecture) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Vercel-deployable Hebrew RTL web application (`public/` + `api/`) that scrapes and displays Technion Moodle and WeBWorK assignments (including start dates, end dates, completion status, and not-opened-yet tasks) grouped by course, with a 40-second streamed 2FA window and zero server-side credential storage.

**Architecture:** A zero-build static HTML/CSS/JS frontend in `public/` communicates with three stateless Node.js Vercel Serverless Functions (`api/auth.js`, `api/moodle.js`, `api/webwork.js`). All user session cookies (`MoodleSession`, Microsoft Entra ID `ESTSAUTHPersistent`, `fpc`, `buid`) and login circuit-breaker state live exclusively in the client's `localStorage`; `/api/auth` uses `playwright-core` + `@sparticuz/chromium` over SSE (with mobile `visibilitychange` polling recovery) while `/api/moodle` and `/api/webwork` use pure HTTP `fetch` + HTML parsing.

**Tech Stack:** Vanilla HTML5/CSS3/ES2022 (`public/`), Node.js 20+ Serverless Functions (`api/`), `playwright-core` + `@sparticuz/chromium` (auth only), `cheerio` (HTML parsing), Playwright Python (`.\.venv\Scripts\python.exe` with `msedge` channel for automated verification & unit/integration tests when local Node CLI is absent).

**Spec:** [`docs/superpowers/specs/2026-11-14-vercel-assignments-web-design.md`](../specs/2026-11-14-vercel-assignments-web-design.md)

## Global Constraints

- **Zero Server-Side Credential or Cookie Storage**: Never persist passwords, session cookies, or tokens to disk, database, or server logs. Transient in-memory `attemptStore` entries in `api/auth.js` (for mobile app-switch recovery) must auto-delete on read or after 60 seconds.
- **Anti-Lockout Safeguards**:
  - Client `localStorage` circuit breaker hashes `SHA-256(email.trim().toLowerCase() + ":" + password)` and blocks retries after any Microsoft credential error until credentials change.
  - Enforce a 60-second cooldown (`SSO_COOLDOWN_MS = 60000`) between initiating full OIDC login flows.
  - Single-shot step guards in `api/auth.js`: each DOM interaction (account tile, email, password, `#signInAnotherWay`, MFA proof selection, KMSI) executes at most once per login run.
- **40-Second 2FA Window**: `api/auth.js` runs with `maxDuration: 60` in `vercel.json` and enforces a 40-second countdown once `#idRichContext_DisplaySign` or `#idDiv_SAOTCAS_Description` is visible.
- **Keep Existing Python CLI Untouched**: Do not modify or delete `.agents/skills/technion-assignments/`.
- **Hebrew RTL & Styling Rules**:
  - `<html lang="he" dir="rtl">` with `overflow-x: clip` on `html` and `body`.
  - Every color and font declared via CSS custom properties at `:root` (`Heebo` for Hebrew UI, `JetBrains Mono` with `tabular-nums` for dates, scores, and `dir="ltr"` English task titles).
  - Course cards start **expanded** (`data-expanded="true"`), grouped by 8-digit Technion course key (`/\b(\d{8})\b/`) using the Hebrew course name.
  - Include **all** viewable `not-open` tasks (`open_state: "not_open"`, labeled `"טרם נפתח"`).
  - Single **"סנכרן עכשיו"** button in header (no separate "Refresh Courses" button).
  - Ultra-compact filter bar (interactive status/count chips + 2 inline Course and End-Date selects) and per-course task sorting by **End Date (`due`)**, **Task Name (`title`)**, **Source (`source`)**, **Completion Status (`status`)**, and **Start Date (`start`)**.

## Review Focus

1. **Moodle Activity With Only an Open Date (`נפתח:` / `ייפתח:`) and No Closing Date**: `parseMoodleActivityDates` must populate `start_timestamp` / `start_iso`, set `due_timestamp: null`, and set `open_state: "not_open"` when the start date is in the future (or `"open"` when in the past) instead of misclassifying the open date as a due date.
2. **WeBWorK Future Sets Opening More Than 7 Days Ahead**: `parseWebworkSetsPage` must keep all `data-set-status="not-open"` sets regardless of how far in the future they open, storing their `ייפתח ב-DD.MM.YYYY @ HH:MM` date in `start_timestamp` (`due_timestamp: null`, `open_state: "not_open"`).
3. **Course Grouping Unification Between Moodle & WeBWorK**: A WeBWorK course with ID `01040012_2627a` launched from Moodle course `601` (`"חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012"`) must share `course_key: "01040012"` and the Hebrew `course_name` so tasks from both platforms appear in the same course card.
4. **Mobile Browser App-Switch Disconnect During 2FA**: If the client SSE connection drops while the user switches to the Microsoft Authenticator app on iOS/Android, `api/auth.js` must finish capturing cookies into the 60s TTL `attemptStore` and return them on `GET /api/auth?attemptId=...` when the mobile tab regains visibility.
5. **Per-Course Sort Stability With Null Timestamps**: Sorting a course's tasks by `due` (End Date) or `start` (Start Date) in either ascending or descending order must place tasks with `null` timestamps at the end rather than above imminent deadlines.

---

### Task 1: Project Configuration & Shared Date/Cookie Utilities (`package.json`, `vercel.json`, `api/_lib/dates.js`, `api/_lib/cookies.js`)

**Files:**
- Create: `package.json`
- Create: `vercel.json`
- Create: `api/_lib/dates.js`
- Create: `api/_lib/cookies.js`
- Test: `tests/test_lib_units.py` (executes the ES modules in headless Edge via `.\.venv\Scripts\python.exe` so tests run cleanly on this machine without requiring a global `node` binary)

**Interfaces:**
- Produces:
  - `extractCourseKey(courseNameOrId: string | number): string` — returns 8-digit Technion course number match `/\b(\d{8})\b/` or fallback trimmed string.
  - `parseMoodleActivityDates(datesText: string, nowTs?: number): { start_timestamp: number | null, start_iso: string | null, due_timestamp: number | null, due_iso: string | null, open_state: "open" | "not_open" | "closed" }`
  - `parseWebworkDates(statusText: string, setStatusAttr?: string, nowTs?: number): { start_timestamp: number | null, start_iso: string | null, due_timestamp: number | null, due_iso: string | null, open_state: "open" | "not_open" | "closed", is_open: boolean, is_future: boolean, is_closed: boolean }`
  - `serializeCookieHeader(cookies: Array<{name: string, value: string, domain?: string, path?: string, expires?: number}>, targetUrl: string): string`
  - `parseSetCookieHeaders(setCookieHeaders: string[], defaultUrl: string): Array<{name: string, value: string, domain: string, path: string, expires: number}>`
  - `mergeCookieJars(existing: Array<object>, incoming: Array<object>): Array<object>`

- [ ] **Step 1: Write the failing unit tests in `tests/test_lib_units.py`**

```python
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

def run_js_module_test(script_body: str):
    dates_js = (ROOT / "api" / "_lib" / "dates.js").read_text(encoding="utf-8")
    cookies_js = (ROOT / "api" / "_lib" / "cookies.js").read_text(encoding="utf-8")
    # Strip ES export keywords for inline browser evaluation
    bundle = (
        dates_js.replace("export function ", "function ").replace("export const ", "const ")
        + "\n"
        + cookies_js.replace("export function ", "function ").replace("export const ", "const ")
        + "\n"
        + script_body
    )
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        page = browser.new_page()
        res = page.evaluate(f"() => {{ {bundle} }}")
        browser.close()
        return res

def test_dates_and_cookies():
    res = run_js_module_test("""
        const nowTs = 1794000000; // 2026-11-06
        const m1 = parseMoodleActivityDates(
            "נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM",
            nowTs
        );
        const mFuture = parseMoodleActivityDates(
            "ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM מסתיים: יום שלישי, 1 דצמבר 2026, 11:59 PM",
            nowTs
        );
        const mOnlyOpen = parseMoodleActivityDates(
            "נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM",
            nowTs
        );
        const wwFuture = parseWebworkDates("ייפתח ב-25.11.2026 @ 06:00.", "not-open", nowTs);
        const wwOpen = parseWebworkDates("Open. Due 08.11.2026 @ 23:59.", "open", nowTs);
        const key1 = extractCourseKey("חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012 (01040012_2627a)");

        const jar = mergeCookieJars(
            [{ name: "MoodleSession", value: "old", domain: "moodle26.technion.ac.il", path: "/" }],
            parseSetCookieHeaders(["MoodleSession=newval; Path=/; Secure; HttpOnly"], "https://moodle26.technion.ac.il/my/")
        );
        const hdr = serializeCookieHeader(jar, "https://moodle26.technion.ac.il/lib/ajax/service.php");

        return { m1, mFuture, mOnlyOpen, wwFuture, wwOpen, key1, hdr };
    """)
    assert res["m1"]["start_timestamp"] is not None
    assert res["m1"]["due_timestamp"] is not None
    assert res["m1"]["due_timestamp"] > res["m1"]["start_timestamp"]
    assert res["m1"]["open_state"] == "open"
    assert res["mFuture"]["open_state"] == "not_open"
    assert res["mOnlyOpen"]["start_timestamp"] is not None
    assert res["mOnlyOpen"]["due_timestamp"] is None
    assert res["wwFuture"]["open_state"] == "not_open"
    assert res["wwFuture"]["start_timestamp"] is not None
    assert res["wwFuture"]["due_timestamp"] is None
    assert res["wwOpen"]["open_state"] == "open"
    assert res["wwOpen"]["due_timestamp"] is not None
    assert res["key1"] == "01040012"
    assert res["hdr"] == "MoodleSession=newval"

if __name__ == "__main__":
    test_dates_and_cookies()
    print("PASS: test_dates_and_cookies")
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py`
Expected: FAIL with `FileNotFoundError` for `api/_lib/dates.js`.

- [ ] **Step 3: Create `package.json`, `vercel.json`, `api/_lib/dates.js`, and `api/_lib/cookies.js`**

- In `package.json`, set `"type": "module"`, `"engines": { "node": ">=20.0.0" }`, and dependencies: `"@sparticuz/chromium": "^131.0.0"`, `"cheerio": "^1.0.0"`, `"playwright-core": "^1.49.0"`.
- In `vercel.json`, configure function limits:
  ```json
  {
    "functions": {
      "api/auth.js": { "maxDuration": 60, "memory": 1024 },
      "api/moodle.js": { "maxDuration": 30, "memory": 512 },
      "api/webwork.js": { "maxDuration": 30, "memory": 512 }
    }
  }
  ```
- In `api/_lib/dates.js`, implement `HEBREW_MONTHS`, `extractCourseKey`, `parseMoodleActivityDates`, and `parseWebworkDates`. Split Moodle date text by start markers (`"נפתח:"`, `"ייפתח:"`, `"יפתח:"`, `"Opened:"`, `"Opens:"`) and due markers (`"מסתיים:"`, `"הגשה עד:"`, `"נסגר:"`, `"Due:"`, `"Closes:"`) so both timestamps are extracted independently. Interpret parsed dates in `Asia/Jerusalem` (`+02:00` / `+03:00`).
- In `api/_lib/cookies.js`, implement domain-matched cookie header serialization (`domain` suffix match and `path` prefix match), `Set-Cookie` parsing, and deduplicated merging by `name + domain + path`.

- [ ] **Step 4: Run test to verify it passes**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py`
Expected: `PASS: test_dates_and_cookies`

- [ ] **Step 5: Commit**

```powershell
git add package.json vercel.json api/_lib/dates.js api/_lib/cookies.js tests/test_lib_units.py
git commit -m "feat: add Vercel config and shared date/cookie utilities"
```

---

### Task 2: HTML & LTI Parsers for Moodle and WeBWorK (`api/_lib/html-parsers.js`)

**Files:**
- Create: `api/_lib/html-parsers.js`
- Modify: `tests/test_lib_units.py`

**Interfaces:**
- Consumes: `extractCourseKey`, `parseMoodleActivityDates`, `parseWebworkDates` from `api/_lib/dates.js`
- Produces:
  - `extractMoodleSesskey(html: string): string | null`
  - `parseMoodleCoursePage(html: string, course: {id: number, fullname: string, viewurl?: string}, moodleUrl: string, nowTs?: number): { webworkLinks: Array<object>, extraAssignments: Array<object>, activityDatesByCmid: Record<string, object> }`
  - `parseMoodleSubmissionStatus(html: string): { completed: boolean, progress_text: string }`
  - `parseLtiLaunchForm(html: string): { actionUrl: string, fields: Record<string, string> } | null`
  - `parseWebworkSetsPage(html: string, pageUrl: string, courseMeta: { moodle_course_id?: number | null, course_name?: string }, nowTs?: number): Array<object>`
  - `parseWebworkGradesPage(html: string): Record<string, { percent: string, score: string, completed: boolean }>`
  - `mergeWebworkGrades(sets: Array<object>, gradesBySet: Record<string, object>): Array<object>`

- [ ] **Step 1: Add failing parser tests to `tests/test_lib_units.py` using real saved WeBWorK HTML**

Add `test_html_parsers()` to `tests/test_lib_units.py` that loads `.auth/last_webwork_01040012_2627a.html` (or an inline fixture matching WeBWorK 2.21+ `#set-list-container li.list-group-item` with `data-set-status="open"` and `data-set-status="not-open"` through `HW10`), plus fixtures for Moodle `/my/` sesskey, Moodle course page activities with `נפתח:` + `מסתיים:` and `/mod/lti/view.php?id=68545` ("מערכת וובוורק"), LTI `<form>` auto-POST, and WeBWorK `.grade-item` grades:

```python
def test_html_parsers():
    parsers_js = (ROOT / "api" / "_lib" / "html-parsers.js").read_text(encoding="utf-8")
    # Verify all future not-open sets (even >7 days ahead) are returned with open_state == "not_open",
    # start_timestamp populated, due_timestamp == None, and unified course_key == "01040012".
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py`
Expected: FAIL with `FileNotFoundError` for `api/_lib/html-parsers.js`.

- [ ] **Step 3: Implement `api/_lib/html-parsers.js`**

- Make `api/_lib/html-parsers.js` work in both Node.js (using `cheerio` or regex/DOM helpers) and browser test contexts, or use pure regex/lightweight HTML entity & tag helpers alongside `cheerio` so it has zero fragility.
- In `parseWebworkSetsPage`:
  - Keep **all** sets on the page (open, reduced, past-due, and all `not-open` future sets regardless of how far ahead they open).
  - Unify `course_key` via `extractCourseKey(courseMeta.course_name || wwCourseId)` and keep `courseMeta.course_name` (the Hebrew Moodle course name) as `course_name`.
  - Include `launch_url: courseMeta.launch_url || null` on each WeBWorK set so mobile/tablet users can launch via Moodle LTI when needed.

- [ ] **Step 4: Run test to verify it passes**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py`
Expected: `PASS: test_dates_and_cookies` and `PASS: test_html_parsers`

- [ ] **Step 5: Commit**

```powershell
git add api/_lib/html-parsers.js tests/test_lib_units.py
git commit -m "feat: add Moodle and WeBWorK HTML/LTI parsers with full future-task support"
```

---

### Task 3: Stateless Serverless Endpoints (`api/auth.js`, `api/moodle.js`, `api/webwork.js`)

**Files:**
- Create: `api/auth.js`
- Create: `api/moodle.js`
- Create: `api/webwork.js`
- Modify: `tests/test_lib_units.py`

**Interfaces:**
- Consumes: `api/_lib/dates.js`, `api/_lib/cookies.js`, `api/_lib/html-parsers.js`
- Produces:
  - `POST /api/auth`: Accepts `{ attemptId, email, password, cookies, otpCode }`. Streams SSE events (`data: {"type":"STATUS"|"2FA_REQUIRED"|"OTP_REQUIRED"|"SUCCESS"|"ERROR", ...}\n\n`). Stores completed result in an in-memory `Map` (`attemptStore`) with a 60-second TTL for mobile app-switch recovery.
  - `GET /api/auth?attemptId=...`: Returns `{ status: "pending" | "2fa_required" | "completed" | "error", code?, cookies?, error? }` and deletes completed entries upon retrieval.
  - `POST /api/moodle`: Accepts `{ cookies, moodleUrl, courseCache, includeClosed }`. Returns `{ courses, assignments, webworkLinks, courseCache, cookies }`, or HTTP `401 { error: "SESSION_EXPIRED" }` if `/my/` is not logged in.
  - `POST /api/webwork`: Accepts `{ cookies, link: { course_id, course_name, url, launch_url, type }, webworkBaseUrl }`. Performs LTI launch auto-POST, scrapes `/webwork2/{ww_course_id}/` and `/webwork2/{ww_course_id}/grades`, and returns `{ assignments, cookies }`.

- [ ] **Step 1: Add endpoint handler tests in `tests/test_lib_units.py`**

Test the `attemptStore` TTL/recovery logic and mock-fetch orchestration for `moodle.js` and `webwork.js` (verifying `401 SESSION_EXPIRED` when `sesskey` is absent, enrichment of Moodle timeline items with course-page `start_timestamp`, and LTI form auto-POST to WeBWorK).

- [ ] **Step 2: Run test to verify it fails**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py`
Expected: FAIL with `FileNotFoundError` for `api/auth.js`, `api/moodle.js`, `api/webwork.js`.

- [ ] **Step 3: Implement `api/auth.js`, `api/moodle.js`, and `api/webwork.js`**

- In `api/auth.js`:
  - Dynamically import `playwright-core` and `@sparticuz/chromium` (falling back to local `msedge` channel when running locally on Windows dev machines).
  - Restore client `cookies` (`MoodleSession`, `ESTSAUTHPersistent`, `fpc`, `buid`) before navigating to `${moodleUrl}/my/` and `${moodleUrl}/auth/oidc/?source=loginpage`.
  - Enforce single-shot flags (`accountTileClicked`, `emailSubmitted`, `passwordSubmitted`, `anotherWayClicked`, `mfaProofSelected`, `kmsiAccepted`).
  - Once `#idRichContext_DisplaySign` or `#idDiv_SAOTCAS_Description` appears, set the remaining deadline to `Date.now() + 40_000` (40 seconds) and emit SSE `2FA_REQUIRED` with `timeoutSeconds: 40`.
  - Do **not** abort the Playwright loop on `req.on("close")` after 2FA starts; write the final `{ status: "completed", cookies }` to `attemptStore.set(attemptId, ...)` with a 60s `setTimeout` cleanup so mobile browsers returning from Microsoft Authenticator recover seamlessly via `GET /api/auth?attemptId=...`.
- In `api/moodle.js`:
  - Fetch `${moodleUrl}/my/` using `serializeCookieHeader`. If redirected to `/login/` or `sesskey` is missing, return `401 { error: "SESSION_EXPIRED" }`.
  - Call Moodle AJAX `core_calendar_get_action_events_by_timesort` and `core_course_get_enrolled_courses_by_timeline_classification`.
  - Crawl active enrolled course pages in batches of 3 to extract `activityDatesByCmid` (enriching timeline events with `start_timestamp`), `extraAssignments` (and their submission status), and `webworkLinks`.
- In `api/webwork.js`:
  - Fetch `link.launch_url || link.url` with `MoodleSession` cookies; if the response contains an LTI `<form>`, `POST` its urlencoded fields to `form.actionUrl` with `redirect: "manual"` to capture `Set-Cookie` headers (`WeBWorKCourseAuthen...`) via `mergeCookieJars`.
  - Fetch `/webwork2/${wwCourseId}/` and `/webwork2/${wwCourseId}/grades`, parse sets and grades, and return the normalized WeBWorK assignments.

- [ ] **Step 4: Run test to verify it passes**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py`
Expected: PASS for all unit and endpoint orchestration tests.

- [ ] **Step 5: Commit**

```powershell
git add api/auth.js api/moodle.js api/webwork.js tests/test_lib_units.py
git commit -m "feat: add stateless Vercel serverless endpoints for auth, Moodle, and WeBWorK"
```

---

### Task 4: Hebrew RTL Web Frontend (`public/index.html`, `public/styles.css`, `public/app.js`)

**Files:**
- Create: `public/index.html`
- Create: `public/styles.css`
- Create: `public/app.js`
- Create: `tests/test_frontend_e2e.py`

**Interfaces:**
- Consumes: `POST /api/auth`, `GET /api/auth?attemptId=...`, `POST /api/moodle`, `POST /api/webwork`
- Produces:
  - Responsive Hebrew RTL UI (`dir="rtl"`, `lang="he"`) matching the approved Mockup v2 design across Desktop (`>= 1024px`), Tablet (`768px–1023px`), and Smartphone (`< 680px`).
  - `localStorage` persistence for:
    - `technion_session_cookies` (Moodle + Microsoft persistent cookies)
    - `technion_assignments_cache` (last synced assignments & timestamp)
    - `technion_login_guard` (`failed_cred_hash`, `failed_at`, `last_sso_attempt_ts`)
    - `technion_theme` (`"light"` | `"dark"`)
    - Optional AES-GCM encrypted credentials in `localStorage` when user checks `"זכור פרטי התחברות בדפדפן זה"`.

- [ ] **Step 1: Write the failing E2E Playwright test in `tests/test_frontend_e2e.py`**

Write an automated Playwright test (`channel="msedge"`) that opens `public/index.html` across Desktop (`1360x900`) and Mobile (`390x844`) viewports with mocked `/api/moodle`, `/api/webwork`, and `/api/auth` routes and verifies:
1. All course cards start expanded (`data-expanded="true"`) with unified Moodle + WeBWorK tasks under Hebrew course names (`01040012`, `01040064`).
2. Start Date (`תאריך פתיחה`), End Date (`תאריך סיום`), Completion Status, and Not-Opened-Yet (`טרם נפתח`) badges render accurately.
3. The ultra-compact filter bar filters by Status Chips (`הכל`, `פתוחות`, `טרם נפתחו`, `הושלמו`), Course dropdown (`#courseFilter`), and End Date dropdown (`#dueFilter`, including custom date option `עד תאריך...`).
4. Per-course sorting works via both table column headers on desktop and the per-course sort dropdown (`מיון:`) + direction toggle (`▲`/`▼`) on mobile/desktop for all 5 fields (`due`, `title`, `source`, `status`, `start`), keeping `null` timestamps last.
5. Clicking **"סנכרן עכשיו"** triggers `/api/moodle` followed by parallel `/api/webwork` requests and updates the UI; if `/api/moodle` returns `401`, the login/2FA modal opens, enforces the SHA-256 circuit breaker and 60s cooldown, displays the 2-digit matching code with a 40s countdown, and recovers via `GET /api/auth?attemptId=...` on `visibilitychange`.
6. On a `390x844` mobile viewport, `.task-table` is hidden, `.mobile-task-list` is visible, there is zero horizontal overflow (`document.documentElement.scrollWidth <= 390`), and all inputs/selects have computed `font-size >= 16px`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\.venv\Scripts\python.exe tests/test_frontend_e2e.py`
Expected: FAIL because `public/index.html` does not exist yet.

- [ ] **Step 3: Implement `public/index.html`, `public/styles.css`, and `public/app.js`**

- In `public/styles.css`:
  - Include the Hallmark CSS token system from Mockup v2 (`--bg-page: #F7F6F2`, `--bg-header: #0F2D59`, dark mode `html[data-theme="dark"]` `#0B1120`, `Heebo` + `JetBrains Mono` fonts, `overflow-x: clip` on `html, body`, `:focus-visible` outlines, and `prefers-reduced-motion: reduce` support).
- In `public/index.html` and `public/app.js`:
  - Header with user status, last sync timestamp, **"סנכרן עכשיו"** primary button, theme toggle (**מצב כהה/בהיר**), and **"התחברות"** button.
  - Live sync progress bar banner (`"מסנכרן מול Moodle..."` → `"טוען מטלות מ-WeBWorK..."`).
  - Ultra-compact filter bar:
    - Interactive status chips with live counts: `הכל`, `פתוחות`, `ב-72 שעות`, `טרם נפתחו`, `הושלמו`.
    - Compact inline selects: `#courseFilter` (`קורס: הכל` + dynamic course list), `#dueFilter` (`סיום: הכל`, `ב-72 שעות`, `בשבוע הקרוב`, `עד תאריך...` with inline date picker `#customDueDate`).
  - Course cards starting expanded (`data-expanded="true"`), each with its own sort state (`due`, `title`, `source`, `status`, `start` + `asc`/`desc`) controllable via both table headers and the header sort selector.
  - Login & 40-second 2FA modal with:
    - Technion Email + Password inputs (`font-size: 16px`), "זכור פרטי התחברות בדפדפן זה" checkbox (using Web Crypto API `AES-GCM` in `localStorage`), SHA-256 failed-credential circuit breaker banner, and 60s SSO cooldown timer.
    - 2FA Matching Number view with 40s countdown bar, 1-tap copy button, tab title update (`[42] אימות טכניון`), Screen WakeLock request, and `visibilitychange` listener calling `GET /api/auth?attemptId=...` when returning from the Microsoft Authenticator app on mobile.

- [ ] **Step 4: Run E2E and unit tests to verify all pass**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py; .\.venv\Scripts\python.exe tests/test_frontend_e2e.py`
Expected: PASS on all unit and E2E assertions across desktop and mobile viewports.

- [ ] **Step 5: Commit**

```powershell
git add public/index.html public/styles.css public/app.js tests/test_frontend_e2e.py
git commit -m "feat: implement Hebrew RTL web dashboard with compact filters and per-course sorting"
```

---

### Task 5: Documentation & Vercel Deployment Guide (`README.md`)

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: Completed `public/` and `api/` implementation
- Produces: Updated `README.md` documenting how to deploy the repo to Vercel (1-click import, zero env vars required on the server) and how the stateless `/api/auth`, `/api/moodle`, and `/api/webwork` endpoints operate alongside the existing CLI skill.

- [ ] **Step 1: Update `README.md` with Vercel Web App Architecture & Deployment Instructions**

Add a concise section to `README.md` covering the `public/` + `api/` structure, local testing command (`.\.venv\Scripts\python.exe tests/test_frontend_e2e.py`), and deploying to Vercel Hobby tier.

- [ ] **Step 2: Run full test suite to verify everything is green**

Run: `.\.venv\Scripts\python.exe tests/test_lib_units.py; .\.venv\Scripts\python.exe tests/test_frontend_e2e.py`
Expected: All tests PASS.

- [ ] **Step 3: Commit**

```powershell
git add README.md
git commit -m "docs: document Vercel web app architecture and deployment in README"
```
