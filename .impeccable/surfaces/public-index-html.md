---
version: 1
slug: "public-index-html"
primary_target: "public/index.html"
related_targets: ["public/styles.css","public/app.js"]
---

# Surface Brief: Jomaa Dashboard

- **Scope**: Primary web dashboard (`public/index.html`, `public/styles.css`, `public/app.js`)
- **Visitor mode**: Operate
- **Audience & job**: Personal daily-driver tool for a Technion student (and classmates) checking Moodle, WeBWorK, and Gradescope deadlines on mobile and desktop.
- **Constraints**: Hebrew RTL only; dark-first with light theme toggle; zero-database browser-only storage; preserve all filtering, per-course sorting, 2FA modal flow, and E2E test contracts.

## Direction contract

- **THESIS:** Jomaa is a dark-first Technion departure concourse where course headers anchor the page and every deadline scans like a live tabular time cell—refusing generic light-gray SaaS cards, pastel pill clutter, and top-heavy mobile chrome.
- **OWN-WORLD:** Brushed gunmetal steel frames (`#0E1014` ground, `#161920` / `#1C2029` surfaces, `#2B303B` hairlines), recessed `#090A0D` split-flap cells for the `JOMAA` mark, 8-digit course codes, and due-time stamps, crisp `#F2F2F2` letter white, `#F5B800` delay amber for primary actions and <72h urgency lamps, `#EF4444` cancel red for overdue, `#10B981` emerald for completed, paired with a high-contrast daylight aluminum light theme. Typography pairs Heebo with JetBrains Mono tabular numerals and crisp uniform-stroke inline SVG icons.
- **STORY:** A student opens Jomaa on phone or desktop, immediately sees their courses and which assignments close within 72 hours via amber-lit time cells and status lamps, filters or sorts in one tap without vertical clutter, and clicks straight into Moodle, WeBWorK, or Gradescope—or re-authenticates via the 2FA modal when cookies expire.
- **FIRST VIEWPORT:** A slim 56px gunmetal top bar (`JOMAA` split-flap tiles + sync status, amber `סנכרן עכשיו` primary action, theme & auth buttons), a single-row 46px filter rail (status tabs with tabular counts; desktop inline course/date filters, mobile collapsible filter drawer), and the first course board immediately visible above the fold with recessed course code, bold course title, compact sort control, and hairline-ruled task rows leading with a recessed tabular due-time cell and amber urgency lamp. Signature interaction: crisp 160ms mechanical flap settle on count/filter updates and collapsible mobile filter drawer that reclaims first-screen vertical space.
- **FORM:** Split-Flap Concourse (`signals-instruments-split-flap-concourse`, bolder re-roll round 1 challenger #6, won both axes against deal-order leader), code-led build matching `.impeccable/mocks/decision/r2-splitflap.html`, `seed:e6710575dec1d648`.
- **FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
