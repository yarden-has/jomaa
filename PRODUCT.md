# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary user is the creator — a Technion student — along with classmates and friends across the Technion who may share the tool (sized for a few dozen daily users plus simultaneous launch-day login spikes). They use it repeatedly throughout the semester on both desktop and mobile browsers to check upcoming homework, quizzes, and problem sets across Technion's fragmented course platforms without manually logging into multiple sites. Because it is a daily-driver tool rather than a marketing site, repeat-use efficiency outweighs first-time onboarding ceremony.

## Product Purpose

Jomaa unifies Technion homework and deadline tracking across **Technion Moodle**, **Technion WeBWorK**, and **Gradescope** (via Moodle LTI or direct Gradescope login) into a single Hebrew RTL web dashboard. It exists so students can immediately see what is open, what is due soon, what is already completed (including score/submission status), and what has not opened yet—grouped by course—without hunting across separate LMS portals. Success means opening the app and knowing what needs attention next in seconds.

## Positioning

A stateless, zero-database Hebrew RTL deadline tracker that unifies Technion Moodle, WeBWorK, and Gradescope under each course's 7/8-digit Technion course code while keeping all session cookies, optional credentials, and cached task data strictly in the user's own browser—running as a self-hosted Docker/Coolify Node.js server behind Cloudflare Tunnel at `https://jomaa.dev`.

## Operating Context

- **Academic workflow**: Semester-long daily/weekly deadline triage across multiple Technion courses, each potentially using any combination of Moodle assignments/quizzes, WeBWorK problem sets, and Gradescope submissions.
- **Authentication ritual**: Technion Microsoft Entra ID OIDC login with Microsoft Authenticator 2-digit number-matching 2FA, powered by a queued warm Playwright Chromium pool (`MAX_CONCURRENT_AUTH=10`, `MAX_AUTH_QUEUE=40`) and streamed live over SSE with mobile app-switch recovery and anti-lockout circuit-breaker protection. Sessions persist in browser `localStorage` so re-authentication is only needed when cookies expire.
- **Filtering & sorting**: Default view focuses on open incomplete tasks (`פתוחות`), with quick switching to completed (`הושלמו`), not yet open (`טרם נפתחו`), and all (`הכל`); multi-select course filtering; due-date filtering (72h, 14d, custom date); and per-course natural numeric sorting (e.g., `HW2` before `HW10`).
- **Time & locale**: Israeli time (`Asia/Jerusalem`) and Hebrew date conventions.
- **Companion tooling**: The repository also contains a local Python + Playwright CLI scraper and AI agent skill (`.agents/skills/technion-assignments/`) targeting the same Technion platforms.

## Capabilities and Constraints

- **Unified multi-source aggregation**: Fetches from Moodle (`/api/moodle`), WeBWorK (`/api/webwork`), and Gradescope (`/api/gradescope`), merging tasks under unified course groups matched by 7/8-digit Technion course code (e.g., `01040012`, `0234114/7`).
- **Strict zero-database / browser-only storage**: No server-side database, no stored user credentials, and no server-side persistence of session cookies or assignments. All state lives in browser `localStorage`.
- **SSRF & domain allowlisting**: `api/_lib/url-safety.js` restricts outbound HTTP fetches and Playwright browser requests to approved HTTPS Technion, Gradescope, and Microsoft hosts.
- **Self-hosted Docker/Coolify deployment**: Pure `node:http` server (`server.js`) packaged in Docker (`node:22-bookworm-slim` + Playwright Chromium) and managed by Coolify on a dedicated Ubuntu server, exposed publicly via Cloudflare Tunnel at `https://jomaa.dev`, with warm shared Chromium pooling, `/api/health` checks, and test-first GitHub Actions auto-deploy over Tailscale on push to `main`.
- **Hebrew RTL only**: The web interface is strictly Hebrew RTL (`lang="he" dir="rtl"`), with LTR isolation for email/password inputs, course codes, and platform names.
- **Noise exclusion**: Rule-based filtering (`api/_lib/task-filters.js`) excludes administrative or non-homework items (such as Zoom links and `מילואים` modules).
- **Branding**: The UI displays the `JOMAA` split-flap brand header paired with `לוח מטלות הטכניון` (`<title>Jomaa — לוח מטלות הטכניון</title>`).

## Brand Commitments

- **Brand name**: Jomaa (displayed in the header as `JOMAA` split-flap tiles paired with `לוח מטלות הטכניון`).
- **Language**: Hebrew RTL only.
- **No institutional affiliation**: Independent student-built tool for Technion courses; must not imply official Technion endorsement.

## Evidence on Hand

- **Live deployment**: `https://jomaa.dev/`
- **Web application source**: `public/index.html`, `public/app.js`, `public/styles.css`, and HTTP server and route handlers in `server.js` and `api/` (`auth.js`, `moodle.js`, `webwork.js`, `gradescope.js`, `api/_lib/` including `browser-pool.js` and `url-safety.js`).
- **Deployment & CI configuration**: `Dockerfile`, `docker-compose.yml`, and `.github/workflows/deploy.yml`.
- **Technical specifications**: `docs/scraping-specification.md` and `docs/superpowers/specs/2026-11-14-vercel-assignments-web-design.md` (historical initial design spec, superseded on hosting/runtime).
- **Automated verification**: `tests/test_server_and_pool.mjs`, `tests/test_lib_units.py`, and `tests/test_frontend_e2e.py`.
- **Absences (do not fabricate)**: No public user testimonials, usage metrics, press coverage, or official Technion endorsements exist.

## Product Principles

1. **Repeat-use speed over onboarding ceremony** — Optimize every interaction for a student checking deadlines daily on mobile or desktop; surface open, urgent work immediately.
2. **Zero-server-storage privacy by design** — Keep authentication cookies, optional saved credentials, and cached tasks strictly in the browser with zero server-side persistence of credentials, cookies, or tasks.
3. **One course, all platforms** — Group Moodle, WeBWorK, and Gradescope tasks together under their unified 8-digit Technion course code rather than fragmenting by source system.
4. **Native Hebrew RTL** — Treat Hebrew RTL reading order, Israeli time (`Asia/Jerusalem`), and Technion terminology as first-class defaults, not a translation layer.
5. **Signal over LMS clutter** — Filter out administrative noise (Zoom links, `מילואים` notices) and highlight real due dates, open windows, and completion/score progress.
