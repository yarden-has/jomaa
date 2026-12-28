# Technion Assignments — Technical Architecture & Scraping Specification

> **Purpose of this document**: This specification details the internal authentication, session management, LTI handoff, and HTML/AJAX scraping flows used by both the **Self-Hosted Web App** ([`server.js`](../server.js) + [`api/`](../api/)) and the **Python CLI Skill** ([`.agents/skills/technion-assignments/scripts/fetch_assignments.py`](../.agents/skills/technion-assignments/scripts/fetch_assignments.py)).
>
> *Terminology Note*: The Technion homework and grading platforms scraped by this project are **Technion Moodle** (`https://moodle26.technion.ac.il`), **Technion WeBWorK** (`https://webwork.technion.ac.il/webwork2`, including its `/grades` view), and **Gradescope** (`https://www.gradescope.com`, via Moodle LTI 1.3 or direct login).

---

## 1. End-to-End Architecture & Data Flow

```mermaid
flowchart TD
    A["Start Client / Sync Job"] --> B{"Valid MoodleSession?"}
    B -- "Yes (GET /my/ has window.M.cfg.sesskey)" --> F["Extract Moodle sesskey"]
    B -- "No" --> C["Check Anti-Lockout Circuit Breaker"]
    C --> D["Navigate to /auth/oidc/?source=loginpage"]
    D --> E["Microsoft Entra ID SSO + 2FA (Authenticator Number Match)"]
    E --> F
    F --> G["Moodle AJAX API: Timeline Events & Active Courses"]
    G --> H["Crawl Moodle Course Pages (/course/view.php?id=...)"]
    H --> I["Extract WeBWorK LTI/Direct Links + Course-Page Assignments"]
    I --> J["Check Submission Status & Due Dates on Course-Page Assignments"]
    J --> K["Apply Task Exclusion Rules (e.g., Zoom, Miluim)"]
    K --> L["Launch WeBWorK via Moodle LTI (/mod/lti/launch.php?id=...)"]
    L --> M["Scrape WeBWorK Course Root (/webwork2/<course_id>/)"]
    M --> N["Scrape WeBWorK Grades Page (/webwork2/<course_id>/grades)"]
    N --> O["Merge, Normalize, & Group Assignments by Course"]
```

---

## 2. Critical Safety & Anti-Lockout Rules (MUST IMPLEMENT)

Technion accounts use **Microsoft Entra ID (`login.microsoftonline.com`)** with strict rate-limiting, MFA fraud detection, and automatic account lockouts. Every client implementation **must** enforce these five safeguards:

1. **Failed-Password Circuit Breaker**:
   - Compute `SHA-256(lowercase(trim(email)) + ":" + password)`.
   - If Microsoft Entra ID displays an error banner (`#usernameError`, `#passwordError`, `#idSpan_Tile_Error`, `#errorText`), immediately persist `failed_cred_hash` to storage (`login_guard.json` or `localStorage`) and **abort**.
   - Refuse to attempt login again until the user modifies their email or password.
2. **SSO Cooldown Timer**:
   - Enforce a minimum **60-second cooldown** (`SSO_COOLDOWN_SECONDS = 60`) between initiating full OIDC login flows.
3. **Single-Shot Step Guards**:
   - Within a single authentication run, each DOM interaction (clicking account tile, submitting email, submitting password, clicking "Sign in another way", selecting an MFA proof, accepting KMSI) may execute **at most once**. Never loop-click MFA options, which triggers MFA push-spam alerts.
4. **Session & Device-Trust Persistence**:
   - Persist both persistent cookies (`MoodleSession`, `MOODLEID1_`, Microsoft `ESTSAUTH*`, `buid`, `fpc`) and **session cookies** (`expires = -1`) across sessions so users rarely need to re-authenticate.
5. **Task Exclusion Rules (`api/_lib/task-filters.js`)**:
   - Filter out non-homework modules (`zoom`) and administrative/reserve-duty modules (`מילואים` / `מלואים` / `miluim` / `reserve duty`) before returning assignments.
6. **SSRF & Domain Allowlisting (`api/_lib/url-safety.js`)**:
   - Enforce HTTPS allowlists for Technion, Gradescope, and Microsoft hosts on both server-side `fetch` calls and Playwright `context.route` requests.
7. **Warm Browser Pool Isolation (`api/_lib/browser-pool.js`)**:
   - Bound concurrent Chromium logins with an isolated `BrowserContext` per login so there is zero cross-user cookie sharing.

---

## 3. Phase-by-Phase Protocol Specification

### Phase 1: Moodle Session Verification & OIDC Authentication

#### 1.1 Checking Existing Session
Navigate to or fetch `GET {MOODLE_URL}/my/` (default `MOODLE_URL`: `https://moodle26.technion.ac.il`).
A session is valid if and only if:
- Final URL starts with `{MOODLE_URL}` and does **not** contain `/login/`, `/auth/oidc/`, or `login.microsoftonline.com`.
- `document.body` does **not** have class `\bnotloggedin\b` and has class `\bloggedin\b` (or contains `/login/logout.php`).
- `window.M.cfg.sesskey` is present (or extractable via regex `"sesskey"\s*:\s*"([^"]+)"` from the page HTML).

#### 1.2 Initiating Microsoft Entra ID OIDC Login
If unauthenticated, navigate to:
```text
GET {MOODLE_URL}/auth/oidc/?source=loginpage
```
This redirects to `https://login.microsoftonline.com/...`. Poll the page state every ~1.2s and handle the following states **at most once each**:

| Step | Condition / Selector | Action |
| :--- | :--- | :--- |
| **Error Check** | `#usernameError`, `#passwordError`, `#idSpan_Tile_Error`, `#errorText` visible | Record credential hash in circuit breaker and **abort immediately**. |
| **MFA Error Check** | `#idDiv_SAOTCAS_Error`, `#idSpan_SAOTCC_Error_OTC` visible | **Abort immediately** (2FA denied or timed out). |
| **A. Account Tile** | `div[data-test-id="{email}"]` visible | Click tile (skips email input). |
| **B. Email Input** | `input[name="loginfmt"]` visible | Fill `{email}`, click `#idSIButton9`. |
| **C. Password Input** | `input[name="passwd"]` visible | Fill `{password}`, click `#idSIButton9`. |
| **D1. Alternate MFA** | `#signInAnotherWay` visible (and `#idRichContext_DisplaySign` & `#idDiv_SAOTCS_Proofs` absent) | Click `#signInAnotherWay` to escape Windows Hello / Passkey prompt. |
| **D2. MFA Proof List** | `#idDiv_SAOTCS_Proofs div[data-value]` visible | Prefer `div[data-value="PhoneAppNotification"]` (Authenticator push), else first non-FIDO/non-Face option (`authenticator`, `approve`, `אשר`, `אימות`). Click once. |
| **E. Remember MFA** | `#idChkBx_SAOTCAS_TD` visible | Check the "Don't ask again for X days" checkbox. |
| **F. Number Match** | `#idRichContext_DisplaySign` visible | Read the 2-digit number text and stream/display it to the user (`[2FA_REQUIRED] Matching Number: XX`). Wait for redirect. |
| **G. Push Prompt** | `#idDiv_SAOTCAS_Description` visible | Notify user to approve push request in Microsoft Authenticator. |
| **H. Stay Signed In** | `#kmsiTitle`, `#KmsiCheckboxField`, or `input[name="DontShowAgain"]` visible | Check `#KmsiCheckboxField` / `input[name="DontShowAgain"]`, click `#idSIButton9`. |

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

#### 2.1 Fetch Upcoming Action Events (`core_calendar_get_action_events_by_timesort`)
Retrieves upcoming Moodle assignments, quizzes, and VPL exercises across all courses in a single call.
- **Args**:
  ```json
  {
    "timesortfrom": 1794000000,
    "limitnum": 50
  }
  ```
- **Filtering & Mapping**:
  - Iterate over `data.events`, deduplicate by `ev.id`, and apply exclusion rules (`shouldExcludeTask`).
  - Extract `course_id`, `course_name`, `title`, `module`, `due_timestamp`, `overdue`, `actionable`, and `url`.

#### 2.2 Fetch Enrolled In-Progress Courses (`core_course_get_enrolled_courses_by_timeline_classification`)
Retrieves the user's active courses for the current semester (`classification: "inprogress"`).

---

### Phase 3: Moodle Course Page Discovery (WeBWorK Links & Extra Assignments)

Some Technion courses:
1. Link to WeBWorK via an LTI External Tool (`/mod/lti/view.php?id=CMID`), a Moodle URL redirect (`/mod/url/view.php?id=CMID`), or a direct `webwork.technion.ac.il` anchor.
2. Publish assignments/quizzes on the course page with `[data-region="activity-dates"]` that do **not** appear in the Moodle Timeline API (for example, when already submitted or configured without calendar action events).

#### Course Page Scraping (`GET {MOODLE_URL}/course/view.php?id={course_id}`)
1. **Direct WeBWorK URLs**: Any `<a href="...">` containing `webwork.technion.ac.il`.
2. **Moodle LTI / URL WeBWorK Activities**:
   - Inspect all `/mod/lti/view.php` and `/mod/url/view.php` anchors and `li.activity` blocks whose title or surrounding text matches `"webwork"`, `"וובוורק"`, or `"ווב-וורק"`.
   - **LTI Launch URL Transformation**: Transform `/mod/lti/view.php?id={cmid}` into `{MOODLE_URL}/mod/lti/launch.php?id={cmid}`.
3. **Course-Page Assignments & Dates**:
   - Extract balanced `<div data-region="activity-dates">...</div>` blocks (which contain nested `<div>` elements for `נפתח:` and `מסתיים:`) to populate `start_timestamp` and `due_timestamp` on both timeline and course-page assignments.
4. **Checking Submission Status & Due Dates on Course-Page Assignments**:
   - Fetch `/mod/assign/view.php?id=...` or `/mod/quiz/view.php?id=...`.
   - Mark `completed = true` if `.submissionstatussubmitted` is present or the page text contains `"הוגש למתן ציון"` or `"Submitted for grading"`.
   - Also extract `due_timestamp` from the activity dates region or `תאריך הגשה` / `Due date` table row so already-submitted tasks retain their due date if the deadline has not passed yet.

---

### Phase 4: WeBWorK Scraping (Problem Sets & Grades)

Technion WeBWorK is hosted at `https://webwork.technion.ac.il/webwork2`.

1. **LTI Handshake (`/mod/lti/launch.php?id=...`)**:
   - Fetch `launch.php` with the Moodle session cookie.
   - Parse the auto-submit `<form>` (`action` + all `<input name="..." value="...">` attributes, preserving single quotes inside double-quoted values so OAuth 1.0 HMAC-SHA1 signatures remain valid).
   - `POST` the form fields (`application/x-www-form-urlencoded`) to WeBWorK while tracking cookies across redirects (`fetchWithCookieJar`).
2. **Scraping Problem Sets (`/webwork2/{ww_course_id}/`)**:
   - Parse WeBWorK 2.21+ Bootstrap 5 `#set-list-container li.list-group-item` items (or fallback table rows), extracting `data-set-status` (`open`, `reduced`, `not-open`, `past-due`), set title, URL, and Israeli `DD.MM.YYYY @ HH:MM` open/due timestamps.
3. **Scraping Completion & Scores (`/webwork2/{ww_course_id}/grades`)**:
   - Parse `.grade-item` blocks (`.grade-item-title`, `.display-grade` / `.grade-item-percent`, and `table.problem-table caption`), marking sets with `100%` as `completed = true`.

---

## 4. Date & Localization Parsing Rules (Hebrew & Israeli Formats)

### 4.1 Moodle Activity Dates
Moodle activity dates appear in Hebrew or English inside `[data-region="activity-dates"]`, for example:
```text
נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM
מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM
```
- Extract `start_timestamp` from `"נפתח:"` / `"Opens:"` / `"Opened:"` and `due_timestamp` from `"מסתיים:"` / `"הגשה עד:"` / `"נסגר:"` / `"Due:"` / `"Closes:"`.
- Convert Hebrew month names (`ינואר`..`דצמבר`) and 12-hour `AM`/`PM` into Unix timestamps in the `Asia/Jerusalem` timezone.

### 4.2 WeBWorK Status & Due Dates
Technion WeBWorK uses **Israeli `DD.MM.YYYY @ HH:MM` order** in both English and Hebrew:
- `"Open. Due 08.11.2026 @ 23:59."` -> `open_state = "open"`, `due_timestamp` parsed.
- `"ייפתח ב-09.11.2026 @ 06:00."` -> `open_state = "not_open"`, `start_timestamp` parsed, `due_timestamp = null`.
- `"Closed."` / `"סגור"` -> `open_state = "open"` (past-due closed).
