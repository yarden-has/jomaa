# Technion Assignments — Web Dashboard & AI Agent Skill

A unified homework and deadline tracker for **Technion Moodle** (`https://moodle26.technion.ac.il`), **Technion WeBWorK** (`https://webwork.technion.ac.il/webwork2`), and **Gradescope**.

This repository consists of two main components:
1. **Self-Hosted Web Application (`server.js` + `public/` + `api/`)** — Live at **`https://jomaa.dev`**: a responsive, zero-database Hebrew RTL web dashboard deployed via Docker/Coolify behind Cloudflare Tunnel for Desktop, Tablet, and Smartphone.
2. **[AI Agent Skill & CLI Scraper (`.agents/skills/technion-assignments/`)](.agents/skills/technion-assignments/SKILL.md)** — A Python + Playwright skill and command-line utility that enables AI coding agents (or local terminal users) to fetch and inspect upcoming assignments.

> For the in-depth technical protocol, authentication state machine, LTI handoff details, and HTML/AJAX parsing rules, see **[`docs/scraping-specification.md`](docs/scraping-specification.md)**.

---

## 1. Main Components

### A. Self-Hosted Web Application (`server.js` + `public/` + `api/`)

A stateless Node.js web application served at **`https://jomaa.dev`** by a lightweight `node:http` server (`server.js`) with a shared warm Playwright Chromium pool (`api/_lib/browser-pool.js`) and **zero server-side database or credential storage**:

- **Course-Grouped Hebrew RTL Dashboard**:
  - Automatically unifies Moodle assignments/quizzes, WeBWorK problem sets, and Gradescope assignments under the same Technion course card (matched by 8-digit Technion course code, e.g., `01040012`).
  - Displays **End Date (`תאריך סיום`)**, **Source (`Moodle` / `WeBWorK` / `Gradescope`)**, and **Completion / Progress Status** (including WeBWorK score breakdowns and due dates for already-submitted assignments whose deadline has not passed yet).
  - Responsive layout that adapts between full sortable tables on Desktop/Tablet and compact task cards on iOS/Android smartphones, with Light and Dark themes.
- **Compact Filtering & Natural Sorting**:
  - **Status Chips**: Defaults to **`פתוחות`** (open tasks without a submission), with instant switching to **`הושלמו`** (completed/submitted tasks), **`טרם נפתחו`** (tasks not open yet), **`הכל`** (all tasks), and **`מוסתרות`** (hidden tasks).
  - **Multi-Select Course Filter**: Filter by any combination of courses (`בחר הכל` / `נקה הכל` or individual checkboxes).
  - **End-Date Filter**: Filter tasks due within 72 hours, 14 days, or before a custom date.
  - **Per-Course Natural Sorting**: Sort tasks within each course by End Date, Task Name (using natural numeric order so `HW2` comes before `HW10`), Source, or Completion Status.
  - **Rule-Based Task Exclusion (`api/_lib/task-filters.js`)**: Automatically filters out administrative or non-homework items (such as Zoom links and `מילואים` / reserve-duty modules).
- **Zero-Database Client Persistence & Queued 2FA Streaming**:
  - Session cookies (`MoodleSession`, Microsoft Entra `ESTSAUTHPersistent`, WeBWorK, and Gradescope cookies) and cached assignments are stored strictly in the user's browser `localStorage`.
  - When re-authentication is required, `/api/auth` reuses a single warm persistent Chromium instance via an isolated `BrowserContext` per login (with bounded concurrency, FIFO queue position updates, and crash auto-respawn) and streams the Microsoft Authenticator 2-digit number-matching challenge over Server-Sent Events (SSE) with mobile app-switch recovery.

### B. AI Agent Skill & CLI Scraper — [`.agents/skills/technion-assignments/`](.agents/skills/technion-assignments/SKILL.md)

A self-contained agent skill that allows AI assistants (such as Claude Code, Antigravity, Cursor) or local CLI users to fetch Technion assignments directly into `output/assignments.json`:

- **Skill Definition**: [`.agents/skills/technion-assignments/SKILL.md`](.agents/skills/technion-assignments/SKILL.md)
- **CLI Scraper Script**: [`.agents/skills/technion-assignments/scripts/fetch_assignments.py`](.agents/skills/technion-assignments/scripts/fetch_assignments.py)
- Uses a persistent local browser profile (`.auth/browser_profile/`) and local caches (`.auth/session_cookies.json`, `.auth/webwork_courses_cache.json`) for fast repeat runs.

---

## 2. Repository Structure

```text
├── server.js                      # Pure node:http server (API router, static files, /api/health, graceful drain)
├── public/                        # Static Frontend (Hebrew RTL SPA)
│   ├── index.html                 # Main dashboard & 2FA connection modal
│   ├── styles.css                 # Responsive Desktop/Tablet/Mobile styling (Light & Dark)
│   └── app.js                     # Client state, natural sorting, multi-course filtering & sync
├── api/                           # Node.js HTTP Route Handlers
│   ├── auth.js                    # Queued Playwright OIDC + 2FA SSE stream (uses shared browser pool)
│   ├── moodle.js                  # Pure-HTTP Moodle AJAX + course page scraper
│   ├── webwork.js                 # Pure-HTTP Moodle LTI -> WeBWorK sets & grades scraper
│   ├── gradescope.js              # Pure-HTTP Moodle LTI 1.3 or direct login -> Gradescope scraper
│   └── _lib/                      # Shared browser pool, parsers & rules
│       ├── browser-pool.js        # Warm persistent Chromium pool with concurrency cap & FIFO queue
│       ├── cookies.js             # Stateless CookieJar manager
│       ├── dates.js               # Hebrew & Israeli (Asia/Jerusalem) date parsers
│       ├── html-parsers.js        # Moodle, LTI form, WeBWorK, and Gradescope HTML parsers
│       ├── task-filters.js        # Rule-based task exclusion engine (Zoom, Miluim, etc.)
│       └── url-safety.js          # HTTPS domain allowlist & SSRF protection
├── .agents/skills/technion-assignments/
│   ├── SKILL.md                   # AI Agent skill instructions
│   └── scripts/
│       └── fetch_assignments.py   # Local Python + Playwright CLI scraper
├── tests/                         # Automated Verification Suite
│   ├── test_server_and_pool.mjs   # Node unit tests for browser-pool.js and server.js
│   ├── test_lib_units.py          # Backend unit & handler tests
│   └── test_frontend_e2e.py       # Playwright E2E tests (Desktop & Mobile viewports)
├── .github/workflows/
│   └── deploy.yml                 # Test-first CI + Docker smoke check + Tailscale/Coolify deploy
├── Dockerfile                     # Production container image (node:22-bookworm-slim + Chromium)
├── .dockerignore
├── docker-compose.yml             # Coolify-compatible Compose service definition
├── docs/                          # Documentation & Specifications
│   ├── scraping-specification.md  # In-depth technical scraping & protocol specification
│   └── superpowers/               # Design specs and implementation plans
└── package.json
```

---

## 3. Local Development, Deployment & Testing

### Running Locally with Node.js
1. Install Node.js dependencies:
   ```bash
   npm install
   ```
2. Start the self-hosted server:
   ```bash
   npm start
   ```
   (Set `DISABLE_BROWSER_PREWARM=1` if you want to skip launching Chromium on startup.)
3. Open `http://localhost:3000` in your browser. Health status is available at `http://localhost:3000/api/health`.

### Running with Docker Compose
```bash
docker compose up --build
```
The service exposes port `3000` internally and configures `/api/health` checks, `init: true`, `shm_size: "1gb"`, and graceful drain (`stop_grace_period: 50s`).

Key optional environment variables:
- `PORT` (default: `3000`)
- `HOST` (default: `0.0.0.0`)
- `JSON_BODY_LIMIT_BYTES` (default: `1048576`)
- `MAX_CONCURRENT_AUTH` (default: `10`)
- `MAX_AUTH_QUEUE` (default: `40`)
- `AUTH_LAUNCH_STAGGER_MS` (default: `400`)
- `BROWSER_RECYCLE_AFTER_LOGINS` (default: `60`)
- `BROWSER_IDLE_RECYCLE_MS` (default: `21600000` — 6 hours)
- `CHROMIUM_EXECUTABLE_PATH` (optional custom Chromium binary path)

### Automated CI/CD (Coolify + GitHub Actions)
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs a test-first pipeline on every push to `main` and pull request:
1. **`test` job**: runs `npm ci`, `npm test`, `python tests/test_lib_units.py`, `python tests/test_frontend_e2e.py`, and a `docker build -t jomaa:ci .` smoke check.
2. **`deploy` job** (`main` pushes & manual dispatch only): connects over Tailscale and triggers the Coolify deploy webhook once the repository secrets `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET`, `COOLIFY_WEBHOOK_URL`, and `COOLIFY_API_TOKEN` are configured (if unset, it logs a warning with setup instructions and skips deployment cleanly).
3. **Production ingress**: public HTTPS traffic is served at `https://jomaa.dev` (`www.jomaa.dev` redirects to `https://jomaa.dev`) via Cloudflare Tunnel -> Coolify Traefik (`http://127.0.0.1:80`), while Tailscale stays private for Coolify administration, SSH, and GitHub Actions deploy webhooks.

### Running the Python CLI Skill Locally
1. Create a `.env` file in the repository root with `TECHNION_EMAIL` and `TECHNION_PASSWORD`.
2. Run the scraper using the local virtual environment:
   ```powershell
   .\.venv\Scripts\python.exe .agents/skills/technion-assignments/scripts/fetch_assignments.py
   ```

### Running the Automated Test Suite
```bash
npm test
```
```powershell
.\.venv\Scripts\python.exe tests/test_lib_units.py
.\.venv\Scripts\python.exe tests/test_frontend_e2e.py
```

---

## 4. Technical Documentation

- **[Technical Architecture & Scraping Specification (`docs/scraping-specification.md`)](docs/scraping-specification.md)** — Detailed documentation of the Moodle OIDC + Microsoft Entra ID 2FA flow, anti-lockout circuit breaker rules, Moodle AJAX RPC endpoints, LTI form handoffs to WeBWorK/Gradescope, and Hebrew/Israeli date parsing rules.
- **[Web App Design Specification (`docs/superpowers/specs/2026-11-14-vercel-assignments-web-design.md`)](docs/superpowers/specs/2026-11-14-vercel-assignments-web-design.md)** — Historical initial UI/UX architecture and design decisions.
