> **Historical Document — Superseded Hosting Architecture**: Jomaa has migrated off Vercel Serverless (`vercel.json` and `@sparticuz/chromium` removed) to a self-hosted Docker/Coolify Node.js server (`server.js` + `api/_lib/browser-pool.js`) exposed via Cloudflare Tunnel at `https://jomaa.dev`. See [`README.md`](../../../README.md), [`PRODUCT.md`](../../../PRODUCT.md), and [`docs/scraping-specification.md`](../../scraping-specification.md) for current documentation.

# Technion Assignments Web App (Vercel Stateless Architecture) — Design Specification

**Date**: 2026-11-14
**Status**: Draft (Pending Review & Approval)

---

## 1. Intent & Why

Technion students have coursework split across **Technion Moodle** (`https://moodle26.technion.ac.il`) and **Technion WeBWorK** (`https://webwork.technion.ac.il/webwork2`). Currently, the repository provides a local Python + Playwright CLI scraper ([`.agents/skills/technion-assignments/scripts/fetch_assignments.py`](../../../.agents/skills/technion-assignments/scripts/fetch_assignments.py)) that requires a local Python environment, `.env` file, and a local Edge browser profile.

The goal of this project is to make the assignment scraper easily shareable with other Technion students via a **single URL hosted on Vercel's free (Hobby) tier**, using a static HTML/JS frontend and **stateless** Vercel Serverless Functions—so that **no backend database or server under the author's control ever stores user credentials or session tokens**.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Zero Server-Side Credential or Session Persistence**: All user session cookies (`MoodleSession`, Microsoft Entra ID `ESTSAUTHPersistent`, `fpc`, `buid`), course caches, and optional encrypted login credentials live exclusively in the user's own browser (`localStorage`).
- **Low-Friction 2FA with Multi-Week Session Persistence**:
  - Fit initial Microsoft Entra ID 2FA confirmation within Vercel Hobby's **60-second serverless timeout** by streaming the 2FA matching number via Server-Sent Events (SSE) and giving the user a **40-second confirmation window**.
  - Check Microsoft's *"Don't ask again for X days"* (`#idChkBx_SAOTCAS_TD`) and *"Stay signed in?"* (`#KmsiCheckboxField`) checkboxes during `/api/auth` and persist the resulting `login.microsoftonline.com` cookies (`ESTSAUTHPersistent`, `fpc`, `buid`) in `localStorage`.
  - When `MoodleSession` expires hours or days later, reuse the saved Microsoft cookies in `/api/auth` to silently mint a fresh `MoodleSession` without requiring 2FA (or password re-entry if persistent SSO is still valid).
- **Hebrew RTL Dashboard Grouped by Course**:
  - Full **Hebrew RTL (`dir="rtl"`, `lang="he"`)** user interface.
  - Assignments are grouped into sections/cards **by course**, using the canonical **Hebrew course name** from Moodle (or WeBWorK's Hebrew `#page-title` fallback). WeBWorK courses launched from a Moodle course page are unified into that same Hebrew course group (matching via `moodle_course_id` or 8-digit Technion course code `/\b(\d{8})\b/`).
  - Individual WeBWorK assignment titles that are in English (e.g., `HW01`, `HW02-Complex`) remain in English (`dir="ltr"` inline where appropriate).
- **Complete Task Lifecycle Visibility**:
  - Display **Start Date (`start_timestamp`)**, **End/Due Date (`due_timestamp`)**, and **Completion Status** for every task.
  - Include **all viewable tasks that have not opened yet** (both WeBWorK sets with `data-set-status="not-open"` / `"ייפתח ב-..."` and Moodle activities with future open dates), clearly marked in Hebrew as **"טרם נפתח"** (`not_open`).
- **Rich Client-Side Filtering**:
  - Filter tasks by:
    1. **Course** (All courses or specific course selection)
    2. **End Date** (All, due within 72 hours, due within 7 days, or custom date range)
    3. **Completion Status** (All, completed / submitted, incomplete / open)
    4. **Open State** (Show/hide or isolate tasks that **haven't opened yet** — `"טרם נפתח"`)
- **Strict Anti-Lockout Protections**:
  - Enforce all 5 anti-lockout rules from [`README.md` Section 3](../../../README.md#L48-L67): failed-credential SHA-256 circuit breaker in `localStorage`, 60-second SSO cooldown, single-shot DOM step guards in `/api/auth`, cookie persistence, and course link caching.

### Non-Goals
- Server-side database, user accounts, or background cron notifications (all syncing is user-initiated when opening/refreshing the web app).
- Modifying or deleting the existing Python CLI skill in `.agents/skills/technion-assignments/` (it remains intact for CLI/agent use).
- Native mobile app or browser extension in this phase.

### Anti-Goals (Failure Conditions Even If Technically Working)
- **Storing, logging, or caching user passwords or cookies on the server** (including in Vercel KV, Redis, `/tmp` across requests, or server console logs).
- **Retrying failed logins or double-clicking MFA proof options**, which could lock a student's Technion Microsoft account.
- **Dropping future WeBWorK sets >7 days away**: Unlike the CLI script's default 7-day filter on `is_future`, the web app must return all viewable `not-open` sets so students can filter and inspect upcoming coursework.

---

## 3. Constraints (Vercel Hobby Tier & Browser Limits)

1. **Runtime & Bundle Size**:
   - Vercel Hobby allows up to **250 MB unzipped** for Node.js Serverless Functions.
   - `/api/auth` will run on the **Node.js 20.x runtime** using `playwright-core` + `@sparticuz/chromium` (configured with `memory: 1024` MB and `maxDuration: 60` seconds in `vercel.json`).
   - `/api/moodle` and `/api/webwork` do **not** bundle Chromium; they use pure Node.js `fetch` + `cheerio` for sub-second cold starts and 1–4 second execution.
2. **2FA Time Budget (60s Ceiling)**:
   - Cold start + Chromium launch + OIDC redirect + email/password submission: **~12–15 seconds**.
   - Remaining window for user 2FA approval on phone + redirect back to Moodle: **40 seconds** (enforced by a client-side and server-side countdown timer).
3. **Stateless Execution**:
   - Each Vercel function invocation is isolated. All state required for a request (`cookies`, `sesskey`, `cachedCourseLinks`) is passed in the HTTPS `POST` request body and returned in the JSON/SSE response.

---

## 4. Approaches Considered

### Approach A: Monolithic `/api/sync` + `/api/auth` (2 Endpoints)
- **Description**: One `/api/auth` endpoint for headless browser login and one `/api/sync` endpoint that scrapes Moodle Timeline, all Moodle course pages, and all WeBWorK courses in a single HTTP request.
- **Trade-offs**: Simpler frontend orchestration, but uncached syncs across 8–10 courses take 8–15 seconds with no intermediate UI feedback, and a single slow course page risks hitting function timeouts.

### Approach B: Step-by-Step Endpoints Driven by the Frontend (`/api/auth`, `/api/moodle`, `/api/webwork`) — **Selected**
- **Description**:
  1. `/api/auth` (SSE stream, `playwright-core` + `@sparticuz/chromium`, `maxDuration: 60`): Handles silent cookie refresh or interactive email/password + 40s 2FA login, returning the full cookie jar to `localStorage`.
  2. `/api/moodle` (Pure HTTP `fetch` + `cheerio`, `maxDuration: 30`): Verifies `MoodleSession`, fetches Moodle Timeline events + enrolled courses, and (when course cache is empty or user clicks *"רענן קורסים"*) scans Moodle course pages for `start_timestamp`, `due_timestamp`, submission status, and WeBWorK LTI links.
  3. `/api/webwork` (Pure HTTP `fetch` + `cheerio`, `maxDuration: 30`): Takes one WeBWorK LTI launch URL (or direct URL) + `MoodleSession`, performs the LTI OAuth `<form>` auto-POST to `webwork.technion.ac.il`, and scrapes both the course sets page (`/webwork2/{course_id}/`) and grades page (`/webwork2/{course_id}/grades`).
- **Why Selected**: Every `/api/moodle` and `/api/webwork` call completes in **1–4 seconds**, Moodle tasks render immediately while WeBWorK courses load in parallel with live Hebrew status updates, and per-course failures are isolated.

---

## 5. Detailed Architecture & Data Flow

### 5.1 Repository Layout (Builder's Call)
To keep the existing Python CLI skill untouched while making the root repository directly deployable to Vercel as a zero-build static + serverless project:
```text
/
├── api/
│   ├── auth.js              # POST (SSE): Playwright + @sparticuz/chromium OIDC/2FA login & silent refresh
│   ├── moodle.js            # POST (JSON): Pure HTTP Moodle AJAX + Course page date/LTI discovery
│   ├── webwork.js           # POST (JSON): Pure HTTP LTI launch + WeBWorK sets & grades scraper
│   └── _lib/
│       ├── cookies.js       # Cookie jar serialization & Domain/Path matching for Node fetch
│       ├── dates.js         # Hebrew & Israeli date parsers (start_timestamp & due_timestamp)
│       └── html-parsers.js  # Cheerio parsers for Moodle course pages & WeBWorK sets/grades
├── public/
│   ├── index.html           # Hebrew RTL single-page dashboard
│   ├── styles.css           # RTL responsive layout, course cards, status badges, filter bar
│   └── app.js               # State management (localStorage), SSE client, filter engine, UI renderer
├── package.json             # Dependencies: playwright-core, @sparticuz/chromium, cheerio
└── vercel.json              # Function maxDuration (60s for auth, 30s for moodle/webwork) & rewrites
```

### 5.2 Authentication & Session Lifecycle (`/api/auth`)

1. **Client Anti-Lockout Pre-Checks (`localStorage` key `technion_login_guard`)**:
   - Before calling `/api/auth`, `app.js` computes `SHA-256(email.trim().toLowerCase() + ":" + password)`.
   - If `failed_cred_hash` matches, block immediately in the UI with a Hebrew warning banner until the user edits their email or password.
   - If `Date.now() - last_sso_attempt_ts < 60000`, show a countdown and refuse to initiate `/api/auth` until 60 seconds have elapsed.
2. **Silent Session Renewal vs. Full 2FA Flow**:
   - When `/api/moodle` returns `401 SESSION_EXPIRED`, `app.js` calls `POST /api/auth` passing a client-generated `attemptId` (UUID), the saved `cookies` from `localStorage` (which include Microsoft's `ESTSAUTHPersistent`, `fpc`, `buid` cookies), and, if available, the user's credentials.
   - `/api/auth` restores those cookies into the Chromium context and navigates to `https://moodle26.technion.ac.il/auth/oidc/?source=loginpage`.
   - **Case 1 (Silent Refresh)**: Microsoft Entra ID accepts `ESTSAUTHPersistent` + MFA device trust and redirects back to `moodle26.technion.ac.il` within ~3–5 seconds. `/api/auth` immediately emits `{ type: "SUCCESS", cookies }` with zero user interaction.
   - **Case 2 (Password + 2FA Required)**:
     - Single-shot step flags (`accountTileClicked`, `emailSubmitted`, `passwordSubmitted`, `anotherWayClicked`, `mfaProofSelected`, `kmsiAccepted`) ensure each DOM action executes at most once.
     - Automatically checks `#idChkBx_SAOTCAS_TD` (*"Don't ask again for X days"*) and `#KmsiCheckboxField` (*"Stay signed in?"*).
     - When `#idRichContext_DisplaySign` appears, emits SSE event:
       ```json
       { "type": "2FA_REQUIRED", "mode": "number_match", "code": "42", "timeoutSeconds": 40 }
       ```
     - The frontend displays a modal in Hebrew showing the 2-digit matching number (`42`) and a live 40-second countdown bar.
     - Once redirected back to Moodle (`window.M.cfg.sesskey` present), emits `{ type: "SUCCESS", cookies }` and closes the browser.
3. **Mobile & Tablet App-Switching Resilience (iOS Safari & Android Chrome)**:
   - On smartphones and tablets, users must switch from their browser to the **Microsoft Authenticator** app on the same device to approve the 2FA number. Mobile OSes (especially iOS Safari) frequently suspend backgrounded tabs or drop open `fetch`/SSE streams during app switching.
   - To ensure 2FA never fails when switching apps on mobile:
     - **Server-side decoupled completion**: `/api/auth` does **not** abort the Playwright login loop if the client HTTP stream closes after 2FA has been initiated. Instead, it continues waiting for the redirect (up to the 40s window) and stores the resulting `{ status, cookies, error }` in a transient in-memory `Map` keyed by `attemptId` (automatically purged immediately upon retrieval or after 60 seconds—never written to disk or external storage).
     - **Client-side `visibilitychange` recovery**: When the user returns from Microsoft Authenticator to their mobile browser (`document.visibilityState === "visible"`), if the SSE stream was interrupted, `app.js` immediately calls `GET /api/auth?attemptId={attemptId}` to retrieve the completed session cookies from the warm instance.
     - **App-Switcher Visibility**: While 2FA is pending, `document.title` updates to `"[42] אימות טכניון"` and the modal displays a large number with a 1-tap copy button and `navigator.wakeLock` (where supported) so the code is effortless to read when switching apps.
   - **Note on SMS/OTP Fallback (Builder's Call)**: Because `/api/auth` explicitly prioritizes `PhoneAppNotification` (Microsoft Authenticator push / number matching) when selecting an MFA proof (`#idDiv_SAOTCS_Proofs`), users with Authenticator push enabled get the number-matching flow. If the user's account requires a 6-digit OTP code (`#idTxtBx_SAOTCC_OTC`), the login modal allows submitting the OTP via `POST /api/auth?attemptId={attemptId}` or pre-entering an Authenticator TOTP code.

### 5.3 Normalized Task Schema (With Start Date, End Date & Open State)

Every assignment object returned by `/api/moodle` and `/api/webwork` adheres to this unified schema:

```json
{
  "id": "webwork:01040012_2627a:HW02",
  "source": "WeBWorK",
  "course_key": "01040012",
  "moodle_course_id": 601,
  "webwork_course_id": "01040012_2627a",
  "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
  "title": "HW02",
  "module": "webwork_set",
  "open_state": "not_open",
  "start_timestamp": 1794196800,
  "start_iso": "2026-11-09T06:00:00+02:00",
  "due_timestamp": null,
  "due_iso": null,
  "completed": false,
  "overdue": false,
  "progress_text": "טרם נפתח",
  "raw_status": "ייפתח ב-09.11.2026 @ 06:00.",
  "url": "https://webwork.technion.ac.il/webwork2/01040012_2627a/HW02"
}
```

#### Field Rules:
- **`course_key` & Course Grouping**:
  - Extract the 8-digit Technion course number (`/\b(\d{8})\b/`) from `course_name` or `webwork_course_id` (fallback to `String(moodle_course_id || webwork_course_id)`).
  - Always use the **Hebrew course name** from Moodle (`course.fullname`) as the display header for that `course_key` group.
- **`open_state`**:
  - `"open"`: Currently open for submission (`is_open === true` and `start_timestamp <= now`).
  - `"not_open"`: Task is visible on Moodle or WeBWorK (`data-set-status="not-open"`, `"ייפתח ב-..."`, or Moodle `start_timestamp > now`), but cannot be submitted yet.
  - `"closed"`: Past due date / closed (`overdue === true` or `data-set-status="past-due"`).
- **Start Date (`start_timestamp`) & End Date (`due_timestamp`) Extraction**:
  - **Moodle Course Pages**: Parse `[data-region="activity-dates"]` by splitting into clauses:
    - Start clause markers: `"נפתח:"`, `"ייפתח:"`, `"יפתח:"`, `"Opened:"`, `"Opens:"` → `start_timestamp`.
    - Due clause markers: `"מסתיים:"`, `"הגשה עד:"`, `"נסגר:"`, `"Due:"`, `"Closes:"` → `due_timestamp`.
    - If the start marker is future (`"ייפתח:"` / `"Opens:"` or `start_timestamp > now`), set `open_state = "not_open"`.
  - **Moodle Timeline API**: Set `due_timestamp = ev.timesort || ev.timestart`. When merged with course-page activity metadata for the same activity URL (`?id=CMID`), enrich the Timeline item with the course-page `start_timestamp` and `completed` status.
  - **WeBWorK Course Page**:
    - Do **not** filter out future sets (`data-set-status="not-open"`). Return all sets on the page.
    - When `is_future` is true (`data-set-status="not-open"` or status text contains `"ייפתח"` / `"יפתח"` / `"will open"`), the parsed `DD.MM.YYYY @ HH:MM` date is stored as **`start_timestamp`** (with `due_timestamp = null` and `open_state = "not_open"`).
    - When `is_open` or `is_closed` is true, the parsed date is stored as **`due_timestamp`** (and if the status string contains both an open and due timestamp, extract both).

---

## 6. Hebrew RTL Dashboard & Filtering UX

### 6.1 Layout, Header & Per-Course Sorting
- Document root: `<html lang="he" dir="rtl">`.
- All UI labels, buttons, filter controls, status badges, and course headers are in **Hebrew**:
  - **Header actions**: Single **"סנכרן עכשיו"** (Sync Now) button (no separate "Refresh Courses" button—course discovery and date extraction happen automatically during sync), theme toggle (**מצב כהה/בהיר**), and **"התחברות / 2FA"** button.
  - **Per-Course Task Sorting**:
    - Each course card maintains its own sort field and direction (`asc` / `desc`, defaulting to `due_timestamp asc`).
    - Supported sort fields per course:
      1. **תאריך סיום** (`due_timestamp` — End Date, default)
      2. **שם מטלה** (`title` — Task Name, alphabetical)
      3. **מקור** (`source` — Moodle / WeBWorK)
      4. **סטטוס השלמה** (`status` — Incomplete Open → Not Opened Yet → Completed)
      5. **תאריך פתיחה** (`start_timestamp` — Start Date)
    - **Desktop/Tablet**: Clicking any column header (`מטלה`, `מקור`, `תאריך פתיחה`, `תאריך סיום`, `סטטוס והתקדמות`) sorts that course's tasks and toggles `▲` / `▼`.
    - **Mobile & All Devices**: Each course card also includes a compact inline sort selector (`מיון: תאריך סיום ▲`) so smartphone users (where table headers are hidden in favor of stacked cards) can sort each course's tasks effortlessly.
  - **Table/Row columns per course card**:
    1. **מטלה** (Task Name — English WeBWorK names like `HW01` render with `dir="ltr"` so punctuation/numbers align naturally, linked to `url`)
    2. **מקור** (Source badge: `Moodle` / `WeBWorK`)
    3. **תאריך פתיחה** (Start Date — formatted `DD/MM/YYYY HH:mm` or `—` if unknown)
    4. **תאריך סיום** (End Date — formatted `DD/MM/YYYY HH:mm`, highlighted in red/amber if due within 72 hours, or `—` for tasks not opened yet whose due date isn't published)
    5. **סטטוס והתקדמות** (Completion & Open Status badge:
       - 🟢 **הושלם** (`completed === true`, showing WeBWorK score e.g. `100% (10/10)` or `הוגש`)
       - 🔵 **פתוח להגשה** (`open_state === "open"` and `!completed`, showing partial WeBWorK score if any e.g. `50% (5/10)`)
       - 🟣 **טרם נפתח** (`open_state === "not_open"`)
       - 🔴 **נסגר / באיחור** (`open_state === "closed"` and `!completed`))

### 6.2 Ultra-Compact Filter Bar (Merged Status Chips + Inline Selects)
To keep assignments immediately visible above the fold (especially on smartphone screens, where stacked dropdowns and separate summary boxes would otherwise consume the entire viewport), the separate summary stat boxes and multi-row filter dropdowns are unified into a **compact 2-part toolbar (~80px height on mobile, 1 row on desktop)**:
1. **Interactive Status & Count Pills (Horizontal Chip Strip)**:
   - Combines summary counters and completion/open-state filters into single-tap chips:
     - `הכל (10)`
     - `פתוחות להגשה (5)` (Open & incomplete)
     - `ב-72 שעות (2)` (Urgent / due within 72h)
     - `טרם נפתחו (3)` (Not opened yet — `open_state === "not_open"`)
     - `הושלמו (2)` (Completed — `completed === true`)
2. **Compact Inline Course & End-Date Selects (Side-by-Side on Mobile & Desktop)**:
   - Label-less, self-describing compact dropdowns (`height: 38px`, `font-size: 16px` on mobile to prevent iOS zoom) placed side-by-side in a 2-column row:
     - **Course Select**: `קורס: כל הקורסים` (or specific Hebrew course name)
     - **End-Date Select**: `תאריך סיום: הכל` | `ב-72 השעות הקרובות` | `בשבוע הקרוב` | `עד תאריך...` (reveals inline date input when selected)
     - **Completion / Open Fine-Filter** (accessible via the chips or a compact pill toggle so any combination of Course + End Date + Completion Status + Not-Opened-Yet can be filtered).

### 6.3 Cross-Platform & Responsive Design Requirements (Desktop, Tablet, Smartphone)
- **Desktop (`>= 1024px` — Windows, macOS, Linux)**:
  - Centered container (`max-width: 1200px`), sticky horizontal filter bar, and full 5-column RTL tables inside collapsible course sections.
  - Full keyboard accessibility (`:focus-visible`, `Escape` to close modals, `Tab` order respecting RTL).
- **Tablet (`768px – 1023px` — iPadOS, Android Tablets)**:
  - Touch-friendly filter controls (`min-height: 44px` tap targets) arranged in a 2-column/2-row grid and compact course tables with comfortable horizontal padding.
- **Smartphone (`< 768px` — iOS Safari/Chrome, Android Chrome)**:
  - **Zero horizontal scrolling (`overflow-x: clip`)**: Course tables automatically transform into **stacked RTL task cards** inside each course section (Task Title + Source badge on the top row, Start Date & End Date side-by-side in a 2-column grid in the middle, and Completion/Open Status badge at the bottom).
  - **Mobile Filter Bar**: Quick-status pills remain visible at the top, while detailed course/date filters collapse into a toggleable drawer (`"סינון מתקדם"`) so assignments stay above the fold.
  - **iOS & Android Browser Compatibility**:
    - All `<input>` and `<select>` elements use `font-size: max(16px, 1rem)` to prevent iOS Safari from auto-zooming the viewport on focus.
    - Modals and full-height layouts use `100dvh` (dynamic viewport height) and `env(safe-area-inset-*)` padding so mobile browser toolbars and iPhone home indicators never overlap buttons.
    - WeBWorK tasks provide both the direct set URL (`url`) and the Moodle LTI launch URL (`launch_url`) so tapping a WeBWorK task on a phone or tablet logs the user into WeBWorK automatically via Moodle LTI.

---

## 7. Styling & Visual Decisions (Locked In)
- **Color Palette & Theme Mode**:
  - **Light Mode (Default)**: Warm Paper (`#F7F6F2` page surface), pure white course cards (`#FFFFFF`), Technion Navy (`#0F2D59`) primary brand/header/button accent, subtle slate borders (`#E2E8F0`), and distinct semantic status tokens (Emerald `#059669` for completed, Cobalt `#1D4ED8` for open, Amber/Crimson `#D97706`/`#DC2626` for due within 72h / overdue, Violet/Slate `#6D28D9` for not-open `"טרם נפתח"`).
  - **Dark Mode (Header Toggle + `prefers-color-scheme`)**: Deep Slate Night (`#0B1120` background, `#111827` cards, `#1E293B` elevated rows, `#38BDF8` sky/navy accents).
- **Course Section Structure**:
  - Collapsible Course Accordion Cards with summary counter pills in each card header (e.g., `2 פתוחות · 1 הושלמה · 3 טרם נפתחו`).
  - **Initial State**: All course cards start **expanded** (`aria-expanded="true"`).
- **Typography**:
  - **Hebrew UI & Headings**: `Heebo` (`400`, `500`, `600`, `700`).
  - **Dates, Scores, Countdowns & English Set Codes (`HW01`)**: `JetBrains Mono` (`400`, `500`, `600`) with `font-variant-numeric: tabular-nums`.
- **What Is Left to the Builder**:
  - Exact `localStorage` key names and Web Crypto AES-GCM encryption wrapper if the user toggles "זכור סיסמה במכשיר זה" (Remember password on this device).
  - Graceful retry/error toast formatting in Hebrew when Technion Moodle or WeBWorK is temporarily unreachable.
