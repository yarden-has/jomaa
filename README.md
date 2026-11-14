# Technion Assignments — Agent Architecture & Scraping Specification

> **Purpose of this document**: This `README.md` is written specifically for **AI coding agents and developers** building multi-platform clients (JavaScript/TypeScript web apps, Android mobile apps, desktop clients, or backend services) that replicate the assignment and grade retrieval flow implemented in [`.agents/skills/technion-assignments/scripts/fetch_assignments.py`](.agents/skills/technion-assignments/scripts/fetch_assignments.py).
>
> *Terminology Note*: While sometimes colloquially referred to as "Moodle and Gradescope", the Technion homework and grading platforms scraped by this project are **Technion Moodle** (`https://moodle26.technion.ac.il`) and **Technion WeBWorK** (`https://webwork.technion.ac.il/webwork2`, including its `/grades` view). The LTI and session patterns documented below also apply if extending to Gradescope LTI tools in the future.

---

## 1. Repository Structure & Reference Implementation

- **Vercel Web App (Zero-Database Hebrew RTL Dashboard)**:
  - [`public/index.html`](public/index.html), [`public/styles.css`](public/styles.css), [`public/app.js`](public/app.js) — Responsive Hebrew RTL single-page dashboard (Desktop, Tablet, and Smartphone) with course-grouped cards, start/end dates, not-opened-yet (`טרם נפתח`) tracking, ultra-compact filter chips, per-course sorting, and client-side `localStorage` session persistence.
  - [`api/auth.js`](api/auth.js) — Stateless Vercel Serverless Function (`maxDuration: 60`, `playwright-core` + `@sparticuz/chromium`) handling silent OIDC cookie renewal and interactive 40-second streamed 2FA (with mobile app-switching recovery).
  - [`api/moodle.js`](api/moodle.js) & [`api/webwork.js`](api/webwork.js) — Fast pure-HTTP Serverless Functions that scrape Moodle Timeline, Moodle course pages (`start_timestamp` + `due_timestamp`), and WeBWorK LTI sets & `/grades`.
  - [`api/_lib/`](api/_lib/) — Shared date, cookie-jar, and HTML/LTI parser modules.
- **Skill Instructions (CLI)**: [`.agents/skills/technion-assignments/SKILL.md`](.agents/skills/technion-assignments/SKILL.md)
- **Reference Scraper (Python + Playwright CLI)**: [`.agents/skills/technion-assignments/scripts/fetch_assignments.py`](.agents/skills/technion-assignments/scripts/fetch_assignments.py)
- **Automated Test Suite**: [`tests/test_lib_units.py`](tests/test_lib_units.py) and [`tests/test_frontend_e2e.py`](tests/test_frontend_e2e.py)
- **Persistent Auth & Cache State (CLI)**: `.auth/`
  - `.auth/browser_profile/` — Persistent Chromium/Edge profile (cookies, IndexedDB, Microsoft Entra ID MFA device trust tokens).
  - `.auth/session_cookies.json` — Exported cookie jar including session-only cookies (`expires: -1`, such as `MoodleSession`).
  - `.auth/login_guard.json` — Anti-lockout circuit breaker state (failed credential hash + last SSO attempt timestamp).
  - `.auth/webwork_courses_cache.json` — Cached WeBWorK LTI/direct links and course-page assignments discovered from Moodle course pages.
- **Output**: [`output/assignments.json`](output/assignments.json) — Normalized chronological report of all Moodle and WeBWorK assignments.

---

## 2. End-to-End Architecture & Data Flow

```mermaid
flowchart TD
    A["Start Client / Sync Job"] --> B{"Valid MoodleSession?"}
    B -- "Yes (GET /my/ has window.M.cfg.sesskey)" -->F["Extract Moodle sesskey"]
    B -- "No" --> C["Check Anti-Lockout Circuit Breaker"]
    C --> D["Navigate to /auth/oidc/?source=loginpage"]
    D --> E["Microsoft Entra ID SSO + 2FA (Authenticator / OTP)"]
    E --> F
    F --> G["Moodle AJAX API: Timeline Events & Active Courses"]
    G --> H{"Course Cache Valid?"}
    H -- "No or Force Refresh" --> I["Crawl Moodle Course Pages (/course/view.php?id=...)"]
    I --> J["Extract WeBWorK LTI/Direct Links + Course-Page Assignments"]
    J --> K["Check Submission Status on Extra Moodle Assignments"]
    K --> L["Save Course Cache"]
    H -- "Yes" --> M["Load Cached WeBWorK Links & Extra Assignments"]
    L --> N["Launch WeBWorK via Moodle LTI (/mod/lti/launch.php?id=...)"]
    M --> N
    N --> O["Scrape WeBWorK Course Root (/webwork2/<course_id>/)"]
    O --> P["Scrape WeBWorK Grades Page (/webwork2/<course_id>/grades)"]
    P --> Q["Merge, Normalize, & Sort Assignments by due_timestamp"]
```

---

## 3. Critical Safety & Anti-Lockout Rules (MUST IMPLEMENT)

Technion accounts use **Microsoft Entra ID (`login.microsoftonline.com`)** with strict rate-limiting, MFA fraud detection, and automatic account lockouts. Every client implementation **must** enforce these five safeguards:

1. **Failed-Password Circuit Breaker**:
   - Compute `SHA-256(lowercase(trim(email)) + ":" + password)`.
   - If Microsoft Entra ID displays an error banner (`#usernameError`, `#passwordError`, `#idSpan_Tile_Error`, `#errorText`), immediately persist `failed_cred_hash` to storage (`login_guard.json` or device preferences) and **abort**.
   - Refuse to attempt login again until the user modifies their email or password.
2. **SSO Cooldown Timer**:
   - Enforce a minimum **60-second cooldown** (`SSO_COOLDOWN_SECONDS = 60`) between initiating full OIDC login flows.
3. **Single-Shot Step Guards**:
   - Within a single authentication run, each DOM interaction (clicking account tile, submitting email, submitting password, clicking "Sign in another way", selecting an MFA proof, accepting KMSI) may execute **at most once**. Never loop-click MFA options, which triggers MFA push-spam alerts.
4. **Session & Device-Trust Persistence**:
   - Persist both persistent cookies (`MoodleSession`, `MOODLEID1_`, Microsoft `ESTSAUTH*`, `buid`, `fpc`) and **session cookies** (`expires = -1`) across app restarts so users rarely need to re-authenticate.
5. **Polite Delays & Course Caching**:
   - Insert human-like random delays (`0.8s – 2.0s`) between full HTML page navigations.
   - Cache discovered WeBWorK links and non-timeline Moodle assignments per enrolled course list so routine syncs only need:
     - **2 Moodle AJAX requests** (Timeline + Enrolled Courses), plus
     - **2 WeBWorK page loads per WeBWorK course** (Sets list + Grades page).

---

## 4. Phase-by-Phase Protocol Specification

### Phase 1: Moodle Session Verification & OIDC Authentication

#### 1.1 Checking Existing Session
Navigate to or fetch `GET {MOODLE_URL}/my/` (default `MOODLE_URL`: `https://moodle26.technion.ac.il`).
A session is valid if and only if:
- Final URL starts with `{MOODLE_URL}` and does **not** contain `/login/`, `/auth/oidc/`, or `login.microsoftonline.com`.
- `document.body` does **not** have class `notloggedin` and has class `loggedin` (or contains `a[href*="/login/logout.php"]`).
- `window.M.cfg.sesskey` is present (or extractable via regex `"sesskey"\s*:\s*"([^"]+)"` from the page HTML).

#### 1.2 Initiating Microsoft Entra ID OIDC Login
If unauthenticated, navigate to:
```text
GET {MOODLE_URL}/auth/oidc/?source=loginpage
```
This redirects to `https://login.microsoftonline.com/...`. Poll the page state every ~1.2s (up to 210s timeout for 2FA approval) and handle the following states **at most once each**:

| Step | Condition / Selector | Action |
| :--- | :--- | :--- |
| **Error Check** | `#usernameError`, `#passwordError`, `#idSpan_Tile_Error`, `#errorText` visible | Record credential hash in circuit breaker and **abort immediately**. |
| **MFA Error Check** | `#idDiv_SAOTCAS_Error`, `#idSpan_SAOTCC_Error_OTC` visible | **Abort immediately** (2FA denied or timed out). |
| **A. Account Tile** | `div[data-test-id="{email}"]` visible | Click tile (skips email input). |
| **B. Email Input** | `input[name="loginfmt"]` visible | Fill `{email}`, click `#idSIButton9`. |
| **C. Password Input** | `input[name="passwd"]` visible | Fill `{password}`, click `#idSIButton9`. |
| **D1. Alternate MFA** | `#signInAnotherWay` visible (and `#idRichContext_DisplaySign` & `#idDiv_SAOTCS_Proofs` absent) | Click `#signInAnotherWay` to escape Windows Hello / Passkey prompt. |
| **D2. MFA Proof List** | `#idDiv_SAOTCS_Proofs div[data-value]` visible | Prefer `div[data-value="PhoneAppNotification"]` (Authenticator push), else first non-FIDO/non-Face option (`authenticator`, `approve`, `sms`, `otp`, `אשר`, `אימות`). Click once. |
| **E. Remember MFA** | `#idChkBx_SAOTCAS_TD` visible | Check the "Don't ask again for X days" checkbox. |
| **F. Number Match** | `#idRichContext_DisplaySign` visible | Read the 2-digit number text and display it to the user (`[2FA_REQUIRED] Matching Number: XX`). Wait for redirect. |
| **G. Push Prompt** | `#idDiv_SAOTCAS_Description` visible | Notify user to approve push request in Microsoft Authenticator. |
| **H. OTP Input** | `#idTxtBx_SAOTCC_OTC` visible | Prompt user for 6-digit OTP code, fill `#idTxtBx_SAOTCC_OTC`, click `#idSubmit_SAOTCC_Continue`. |
| **I. Stay Signed In** | `#kmsiTitle`, `#KmsiCheckboxField`, or `input[name="DontShowAgain"]` visible | Check `#KmsiCheckboxField` / `input[name="DontShowAgain"]`, click `#idSIButton9`. |

---

### Phase 2: Querying Moodle AJAX APIs

Once authenticated on `{MOODLE_URL}/my/`, extract `sesskey` (`window.M.cfg.sesskey`).
Moodle exposes a JSON RPC endpoint that requires valid session cookies (`MoodleSession`) and `sesskey`:

- **Endpoint**:
  ```text
  POST {MOODLE_URL}/lib/ajax/service.php?sesskey={sesskey}&info={methodname}
  Content-Type: application/json
  ```
- **Request Body**:
  ```json
  [
    {
      "index": 0,
      "methodname": "<method_name>",
      "args": { ... }
    }
  ]
  ```
- **Response Body**:
  ```json
  [
    {
      "error": false,
      "data": { ... }
    }
  ]
  ```

#### 2.1 Fetch Upcoming Action Events (`core_calendar_get_action_events_by_timesort`)
Retrieves upcoming Moodle assignments, quizzes, and VPL exercises across all courses in a single call.
- **Args**:
  ```json
  {
    "timesortfrom": 1794000000,
    "limitnum": 50
  }
  ```
  *(Set `timesortfrom` to `now_unix - 86400` for open/upcoming, or `now_unix - 7 * 86400` when `include_closed` is enabled).*
- **Filtering & Mapping**:
  - Iterate over `data.events`.
  - Deduplicate by `ev.id`.
  - Skip events where `ev.modulename.toLowerCase() === "zoom"`.
  - Extract:
    - `course_id`: `ev.course.id`
    - `course_name`: HTML-unescaped `ev.course.fullname || ev.course.shortname`
    - `title`: HTML-unescaped `ev.activityname || ev.name`
    - `event_name`: HTML-unescaped `ev.name`
    - `module`: `ev.modulename` (e.g., `assign`, `quiz`, `vpl`)
    - `due_timestamp`: `ev.timesort || ev.timestart` (Unix seconds)
    - `overdue`: `Boolean(ev.overdue)`
    - `actionable`: `Boolean(ev.action?.actionable ?? true)`
    - `url`: `ev.action?.url || ev.url`

#### 2.2 Fetch Enrolled In-Progress Courses (`core_course_get_enrolled_courses_by_timeline_classification`)
Retrieves the user's active courses for the current semester.
- **Args**:
  ```json
  {
    "offset": 0,
    "limit": 100,
    "classification": "inprogress",
    "sort": "fullname"
  }
  ```
- **Mapping**:
  - Iterate over `data.courses`, extracting `id`, `fullname`, `shortname`, and `viewurl` (`{MOODLE_URL}/course/view.php?id={id}`).

---

### Phase 3: Moodle Course Page Discovery (WeBWorK Links & Extra Assignments)

Some Technion courses:
1. Link to WeBWorK via an LTI External Tool (`/mod/lti/view.php?id=CMID`), a Moodle URL redirect (`/mod/url/view.php?id=CMID`), or a direct `webwork.technion.ac.il` anchor.
2. Publish assignments/quizzes on the course page with `[data-region="activity-dates"]` that do **not** appear in the Moodle Timeline API (for example, when already submitted or configured without calendar action events).

#### 3.1 Caching Strategy
Compare the sorted list of enrolled `course_ids` against `webwork_courses_cache.json`. If identical and `--refresh-courses` was not requested, reuse the cached `webwork_links` and `extra_moodle_assignments` without visiting individual course pages.

#### 3.2 Course Page Scraping (`GET {MOODLE_URL}/course/view.php?id={course_id}`)
For each enrolled course:
1. **Direct WeBWorK URLs**:
   - Any `<a href="...">` containing `webwork.technion.ac.il`.
2. **Moodle LTI / URL WeBWorK Activities**:
   - Inspect each `li.activity, div.activity-item`.
   - Find the primary `<a href="...">` and activity title (`.instancename, .activityname`).
   - Check if `href` contains `/mod/lti/view.php` or `/mod/url/view.php` **and** the combined lowercase text matches any keyword: `"webwork"`, `"וובוורק"`, `"ווב-וורק"`.
   - **LTI Launch URL Transformation**: If `/mod/lti/view.php?id={cmid}`, construct:
     ```text
     {MOODLE_URL}/mod/lti/launch.php?id={cmid}
     ```
     Navigating to `launch.php` automatically returns an HTML form that auto-POSTs OAuth/LTI parameters to `webwork.technion.ac.il`, authenticating the user into WeBWorK without separate credentials.
3. **Course-Page Assignments Missing from Timeline**:
   - In `li.activity, div.activity-item`, if `href` matches `/mod/assign/view.php`, `/mod/quiz/view.php`, or `/mod/vpl/view.php`:
   - Look for child `[data-region="activity-dates"]`.
   - If present and the activity URL is not already in `moodle_assignments`, parse the Hebrew/English date string (see **Section 5.1**) and strip trailing Hebrew type suffixes (`/\s+(מטלה|בוחן)$/`) from the title.
4. **Checking Submission Status on Extra Moodle Assignments**:
   - For each extra assignment discovered on a course page, fetch its `url` (`/mod/assign/view.php?id=...` or `/mod/quiz/view.php?id=...`).
   - Mark `completed = true` (`actionable = false`) if the page has `.submissionstatussubmitted` or its text contains `"הוגש למתן ציון"`, `"Submitted for grading"`, `"100 %"`, or `"100%"`.

---

### Phase 4: WeBWorK Scraping (Problem Sets & Grades)

Technion WeBWorK is hosted at `https://webwork.technion.ac.il/webwork2`.

#### 4.1 Authenticating & Reaching the Course Root
For each discovered WeBWorK link (plus any manual course IDs in `WEBWORK_COURSES`):
1. Navigate to `launch_url` (e.g., `https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545`) or direct URL.
2. Wait for the LTI auto-submit redirect to leave `mod/lti/launch.php` and land on `webwork.technion.ac.il`.
   - *Iframe fallback*: If Moodle embeds WeBWorK inside an `<iframe>`, inspect child frames where `frame.url` contains `"webwork"`.
3. Extract `ww_course_id` from the URL path `/webwork2/{ww_course_id}/...`.
4. If the LTI launch landed deep inside a specific set (`/webwork2/{ww_course_id}/{set_name}`), navigate to the course root while preserving the query string (which may contain `effectiveUser`, `key`, or LTI session params):
   ```text
   https://webwork.technion.ac.il/webwork2/{ww_course_id}/?{query}
   ```

#### 4.2 Scraping Problem Sets from the Course Root
Parse the WeBWorK course HTML using two strategies:

- **Strategy 1: WeBWorK 2.21+ Bootstrap 5 Theme (Primary)**
  - **Container Selector**: `#set-list-container li.list-group-item, ol.list-group li.list-group-item, ul.list-group li.list-group-item`
  - **Set Status Attribute**: Read `li.getAttribute("data-set-status")` (`"open"`, `"reduced"`, `"not-open"`, `"past-due"`).
  - **Set Title & Link**:
    - First `<a href="...">` inside `li` whose `href` does **not** contain `"hardcopy"`, `"grades"`, `"options"`, or `"logout"`.
    - If the set is not yet open (not a link), fallback to `li.querySelector('div[dir="ltr"], .fw-bold')`.
  - **Status / Due Date Text**:
    - Join text of all `.font-sm` elements inside `li` with `" | "`.
    - Parse due date and open/future flags (see **Section 5.2**).
  - **Filtering**:
    - Include if `is_open` is true, **or** if `is_future` is true and opens within 7 days (`due_ts - now_ts <= 7 * 86400`), **or** if `include_closed` is true.

- **Strategy 2: Classic WeBWorK Table Theme (Fallback)**
  - If Strategy 1 yields 0 items, iterate over `tr` elements with `>= 2` cells (`td`/`th`), finding the first `<a href>` not matching `hardcopy|grades|options|logout|instructor|achievements` as the set name/URL and joining remaining cell texts as `status_text`.

#### 4.3 Scraping Completion & Scores from WeBWorK `/grades`
To determine whether an open WeBWorK set is already completed (`100%`) or partially solved:
1. Navigate to:
   ```text
   https://webwork.technion.ac.il/webwork2/{ww_course_id}/grades?{query}
   ```
2. Iterate over `.grade-item` elements:
   - **Set Name**: `.grade-item-title a, .grade-item-title h3`
   - **Percentage**: `.display-grade, .grade-item-percent` (e.g., `"100%"`, `"50%"`)
   - **Raw Score**: `table.problem-table caption` (e.g., `"Score: 10 out of 10"`)
   - **Completed Flag**: `percent.trim() === "100%"`
3. Merge into the corresponding set object by matching `title === set_name`:
   - Set `progress = "{percent} ({score without 'Score: '})"`.
   - Set `completed = true` if `100%`.

---

## 5. Date & Localization Parsing Rules (Hebrew & Israeli Formats)

### 5.1 Moodle Course-Page Activity Dates
Moodle activity dates appear in Hebrew or English inside `[data-region="activity-dates"]`, for example:
```text
נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM
```
1. **Isolate the Due/Closing Clause**:
   Split on the first matching marker: `"מסתיים:"`, `"הגשה עד:"`, `"נסגר:"`, `"Due:"`, or `"Closes:"`, and take the substring after it.
   - If none of those markers exist and the text contains `"נפתח:"` or `"Opened:"`, the item only has an open date and **no due date** (`due_timestamp = null`).
2. **Parse Hebrew Date & Time**:
   - Regex: `/(\d{1,2})\s+ב?([א-ת]+)\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})\s*(AM|PM)?/i`
   - Map Hebrew month names to `1..12`:
     ```json
     {
       "ינואר": 1, "פברואר": 2, "מרץ": 3, "מרס": 3, "אפריל": 4,
       "מאי": 5, "יוני": 6, "יולי": 7, "אוגוסט": 8, "ספטמבר": 9,
       "אוקטובר": 10, "נובמבר": 11, "דצמבר": 12
     }
     ```
   - Convert 12-hour `AM`/`PM` to 24-hour time and interpret in local Israel timezone (`Asia/Jerusalem`).

### 5.2 WeBWorK Status & Due Dates
Technion WeBWorK uses **Israeli `DD.MM.YYYY @ HH:MM` order** in both English and Hebrew:
- `"Open. Due 08.11.2026 @ 23:59."`
- `"ייפתח ב-09.11.2026 @ 06:00."`
- `"Closed."` / `"סגור"`

1. **Determine State Flags**:
   - `is_future`: `data-set-status === "not-open"` or text contains `"ייפתח"`, `"יפתח"`, or `"will open"`.
   - `is_closed`: `data-set-status === "past-due"` or text starts with `"closed"` or contains `"סגור"` or `"past due"`.
   - `is_open`: `data-set-status` is `"open"` or `"reduced"`, or `(!is_closed && !is_future)`.
2. **Extract Timestamp**:
   - Regex: `/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\s*(?:@|at|ב-?)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?/i`
   - Interpret `p1` as `day` and `p2` as `month` (unless `p2 > 12`, in which case swap).

---

## 6. Normalized Output Data Schema (`output/assignments.json`)

All clients should produce and consume this normalized JSON schema so UI components and agent skills can interoperate seamlessly.

```json
{
  "fetched_at": "2026-11-06T17:53:21.454026+02:00",
  "user": "student@campus.technion.ac.il",
  "courses_scanned": 8,
  "webwork_links_found": 2,
  "total_assignments": 20,
  "moodle_count": 15,
  "webwork_count": 5,
  "assignments": [
    {
      "source": "WeBWorK",
      "course_id": "01040012_2627a",
      "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012 (01040012_2627a)",
      "title": "HW01",
      "event_name": "Open. Due 08.11.2026 @ 23:59.",
      "module": "webwork_set",
      "due_timestamp": 1794175140,
      "due_iso": "2026-11-08T23:59:00+02:00",
      "due_display": "2026-11-08 23:59 [Completed: 100% (10 out of 10)]",
      "overdue": false,
      "actionable": true,
      "completed": true,
      "progress": "100% (10 out of 10)",
      "status": "Open. Due 08.11.2026 @ 23:59.",
      "url": "https://webwork.technion.ac.il/webwork2/01040012_2627a/HW01?effectiveUser=student%40campus.technion.ac.il"
    }
  ]
}
```

### Sorting Rule
Sort `assignments` ascending by tuple:
1. `due_timestamp === null` (items with known timestamps come first; `null` timestamps last)
2. `due_timestamp || 0` (chronological order)
3. `title` (alphabetical tie-breaker)

---

## 7. Platform-Specific Implementation Guide for Agents

When porting this flow to new platforms in this repository, adhere to the constraints below:

### A. Android App (Kotlin / Java / React Native / Flutter)
- **Why Direct Browser CORS Doesn't Apply, But Cookies Do**:
  - Use an embedded `WebView` with `CookieManager.getInstance().setAcceptCookie(true)` and `setAcceptThirdPartyCookies(webView, true)` for initial Microsoft Entra ID OIDC login + 2FA approval.
  - Because the user interacts directly with the Microsoft login page inside the `WebView` (or system Authenticator app switch), you get native MFA support and device token persistence inside the WebView profile.
  - Call `CookieManager.getInstance().flush()` after login so session cookies (`MoodleSession`) are committed to disk.
- **Background Syncing**:
  - Once `MoodleSession` and `sesskey` are obtained, Moodle's `/lib/ajax/service.php` endpoints can be called directly via `OkHttp` / `Ktor` using the shared cookie jar, or via headless `WebView.evaluateJavascript(...)`.
  - For WeBWorK LTI launches (`/mod/lti/launch.php?id=...`), either follow the HTTP GET + auto-POST form in `OkHttp` (parsing the `<form>` inputs and POSTing them to `form.action` with a persistent `CookieJar`) or load the URL in an offscreen `WebView` and extract the DOM via `evaluateJavascript` / `Jsoup`.

### B. JavaScript Website / Web App
- **Browser CORS & Same-Origin Constraints**:
  - A standard client-side SPA running on `localhost` or a custom domain **cannot** directly `fetch("https://moodle26.technion.ac.il/...")` from the browser due to CORS and `SameSite` cookie restrictions.
  - **Supported Web Architectures**:
    1. **Backend Proxy / Scraper Service (Node.js + Playwright, or Python FastAPI/Flask)**: The web frontend communicates with a local or server-side backend that runs the persistent browser context / HTTP sessionjar and returns the normalized JSON.
    2. **Browser Extension (Manifest V3)**: If packaged as a Chrome/Edge extension with `host_permissions` for `*://moodle26.technion.ac.il/*` and `*://webwork.technion.ac.il/*`, content scripts or background service workers can piggyback directly on the user's already-logged-in browser cookies without managing credentials or 2FA at all.

### C. Pure HTTP Client Port (Avoiding Full Browser Overhead After Login)
Once authenticated cookies are captured from the browser/WebView:
1. `GET https://moodle26.technion.ac.il/my/` → Regex match `"sesskey":"([^"]+)"`.
2. `POST https://moodle26.technion.ac.il/lib/ajax/service.php?sesskey={sesskey}&info=...` → JSON response.
3. For LTI Launch (`GET https://moodle26.technion.ac.il/mod/lti/launch.php?id={cmid}`):
   - Moodle returns an HTML page with `<form action="https://webwork.technion.ac.il/webwork2/..." method="post">` and hidden `<input name="..." value="...">` fields (OAuth 1.0a LTI launch payload).
   - Parse all `<input>` key-values and `POST` them (`application/x-www-form-urlencoded`) to the form's `action` URL while storing the resulting WeBWorK session cookie (`WeBWorKCourseAuthen...`).
   - Subsequent `GET` requests to `/webwork2/{course_id}/` and `/webwork2/{course_id}/grades` can then be performed via standard HTTP + HTML parser (Cheerio / Jsoup / BeautifulSoup).
