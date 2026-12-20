# Technion Assignments — Web Dashboard & AI Agent Skill

A unified homework and deadline tracker for **Technion Moodle** (`https://moodle26.technion.ac.il`) and **Technion WeBWorK** (`https://webwork.technion.ac.il/webwork2`).

This repository consists of two main components:
1. **[Live Web Application (`https://jomaa-sigma.vercel.app/`)](https://jomaa-sigma.vercel.app/)** — A responsive, zero-database Hebrew RTL web dashboard deployed on Vercel for Desktop, Tablet, and Smartphone.
2. **[AI Agent Skill & CLI Scraper (`.agents/skills/technion-assignments/`)](.agents/skills/technion-assignments/SKILL.md)** — A Python + Playwright skill and command-line utility that enables AI coding agents (or local terminal users) to fetch and inspect upcoming assignments.

> For the in-depth technical protocol, authentication state machine, LTI handoff details, and HTML/AJAX parsing rules, see **[`docs/scraping-specification.md`](docs/scraping-specification.md)**.

---

## 1. Main Components

### A. Web Application — [https://jomaa-sigma.vercel.app/](https://jomaa-sigma.vercel.app/)

A stateless web application (`public/` + `api/`) built for Vercel's Free/Hobby tier with **zero server-side database or credential storage**:

- **Course-Grouped Hebrew RTL Dashboard**:
  - Automatically unifies Moodle assignments/quizzes and WeBWorK problem sets under the same Technion course card (matched by 8-digit Technion course code, e.g., `01040012`).
  - Displays **Start Date (`תאריך פתיחה`)**, **End Date (`תאריך סיום`)**, **Source (`Moodle` / `WeBWorK`)**, and **Completion / Progress Status** (including WeBWorK score breakdowns and due dates for already-submitted assignments whose deadline has not passed yet).
  - Responsive layout that adapts between full sortable tables on Desktop/Tablet and compact task cards on iOS/Android smartphones, with Light and Dark themes.
- **Compact Filtering & Natural Sorting**:
  - **Status Chips**: Defaults to **`פתוחות`** (open tasks without a submission), with instant switching to **`הושלמו`** (completed/submitted tasks), **`טרם נפתחו`** (tasks not open yet), and **`הכל`** (all tasks).
  - **Multi-Select Course Filter**: Filter by any combination of courses (`בחר הכל` / `נקה הכל` or individual checkboxes).
  - **End-Date Filter**: Filter tasks due within 72 hours, 14 days, or before a custom date.
  - **Per-Course Natural Sorting**: Sort tasks within each course by End Date, Task Name (using natural numeric order so `HW2` comes before `HW10`), Source, Completion Status, or Start Date.
  - **Rule-Based Task Exclusion (`api/_lib/task-filters.js`)**: Automatically filters out administrative or non-homework items (such as Zoom links and `מילואים` / reserve-duty modules).
- **Zero-Database Client Persistence & 2FA Streaming**:
  - Session cookies (`MoodleSession`, Microsoft Entra `ESTSAUTHPersistent`, and WeBWorK cookies) and cached assignments are stored strictly in the user's browser `localStorage`.
  - When re-authentication is required, `/api/auth` streams the Microsoft Authenticator 2-digit number-matching challenge over Server-Sent Events (SSE) with mobile app-switch recovery.

### B. AI Agent Skill & CLI Scraper — [`.agents/skills/technion-assignments/`](.agents/skills/technion-assignments/SKILL.md)

A self-contained agent skill that allows AI assistants (such as Claude Code, Antigravity, Cursor) or local CLI users to fetch Technion assignments directly into `output/assignments.json`:

- **Skill Definition**: [`.agents/skills/technion-assignments/SKILL.md`](.agents/skills/technion-assignments/SKILL.md)
- **CLI Scraper Script**: [`.agents/skills/technion-assignments/scripts/fetch_assignments.py`](.agents/skills/technion-assignments/scripts/fetch_assignments.py)
- Uses a persistent local browser profile (`.auth/browser_profile/`) and local caches (`.auth/session_cookies.json`, `.auth/webwork_courses_cache.json`) for fast repeat runs.

---

## 2. Repository Structure

```text
├── public/                        # Static Frontend (Hebrew RTL SPA)
│   ├── index.html                 # Main dashboard & 2FA connection modal
│   ├── styles.css                 # Responsive Desktop/Tablet/Mobile styling (Light & Dark)
│   └── app.js                     # Client state, natural sorting, multi-course filtering & sync
├── api/                           # Stateless Vercel Serverless Functions (Node.js)
│   ├── auth.js                    # Headless Chromium (@sparticuz/chromium) OIDC + 2FA SSE stream
│   ├── moodle.js                  # Pure-HTTP Moodle AJAX + course page scraper
│   ├── webwork.js                 # Pure-HTTP Moodle LTI -> WeBWorK sets & grades scraper
│   └── _lib/                      # Shared parsers & rules
│       ├── cookies.js             # Stateless CookieJar manager
│       ├── dates.js               # Hebrew & Israeli (Asia/Jerusalem) date parsers
│       ├── html-parsers.js        # Moodle course page, LTI form, and WeBWorK HTML parsers
│       └── task-filters.js        # Rule-based task exclusion engine (Zoom, Miluim, etc.)
├── .agents/skills/technion-assignments/
│   ├── SKILL.md                   # AI Agent skill instructions
│   └── scripts/
│       └── fetch_assignments.py   # Local Python + Playwright CLI scraper
├── tests/                         # Automated Verification Suite
│   ├── test_lib_units.py          # Backend unit & serverless handler tests
│   └── test_frontend_e2e.py       # Playwright E2E tests (Desktop & Mobile viewports)
├── docs/                          # Documentation & Specifications
│   ├── scraping-specification.md  # In-depth technical scraping & protocol specification
│   └── superpowers/               # Design specs and implementation plans
├── package.json
└── vercel.json                    # Vercel Serverless Function configuration
```

---

## 3. Local Development & Testing

### Running the Web App Locally
1. Install Node.js dependencies:
   ```bash
   npm install
   ```
2. Start the local Vercel development server:
   ```bash
   npx vercel dev --listen 3000
   ```
3. Open `http://localhost:3000` in your browser.

### Running the Python CLI Skill Locally
1. Create a `.env` file in the repository root with `TECHNION_EMAIL` and `TECHNION_PASSWORD`.
2. Run the scraper using the local virtual environment:
   ```powershell
   .\.venv\Scripts\python.exe .agents/skills/technion-assignments/scripts/fetch_assignments.py
   ```

### Running the Automated Test Suite
```powershell
.\.venv\Scripts\python.exe tests/test_lib_units.py
.\.venv\Scripts\python.exe tests/test_frontend_e2e.py
```

---

## 4. Technical Documentation

- **[Technical Architecture & Scraping Specification (`docs/scraping-specification.md`)](docs/scraping-specification.md)** — Detailed documentation of the Moodle OIDC + Microsoft Entra ID 2FA flow, anti-lockout circuit breaker rules, Moodle AJAX RPC endpoints, LTI 1.0 form handoff to WeBWorK, and Hebrew/Israeli date parsing rules.
- **[Web App Design Specification (`docs/superpowers/specs/2026-11-14-vercel-assignments-web-design.md`)](docs/superpowers/specs/2026-11-14-vercel-assignments-web-design.md)** — UI/UX architecture and serverless design decisions.
