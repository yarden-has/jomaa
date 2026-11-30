---
name: Jomaa
description: Dark-first Hebrew RTL Technion assignment departure concourse built on brushed gunmetal steel, recessed split-flap tabular cells, and delay-amber urgency signals.
colors:
  delay-amber: "#F5B800"
  delay-amber-hover: "#FFC826"
  delay-amber-ink-light: "#9A6700"
  on-accent: "#0B0D11"
  cancel-red: "#EF4444"
  cancel-red-text: "#F87171"
  emerald-cleared: "#10B981"
  emerald-cleared-text: "#34D399"
  future-slate: "#94A3B8"
  source-moodle: "#FDBA74"
  source-webwork: "#7DD3FC"
  source-gradescope: "#5EEAD4"
  concourse-ground: "#0E1014"
  steel-header: "#161920"
  rail-surface: "#12151B"
  board-surface: "#15181F"
  board-elevated: "#1C2029"
  flap-recess: "#090A0D"
  subtle-control: "#1E222B"
  row-hover: "#1E232D"
  hairline-default: "#262B35"
  hairline-strong: "#363D4B"
  hairline-flap: "#2D3340"
  letter-white: "#F2F2F2"
  steel-secondary: "#C5CBD4"
  steel-muted: "#8E98A8"
  daylight-ground: "#ECEDF0"
  daylight-rail: "#F7F8FA"
  daylight-surface: "#FFFFFF"
  daylight-elevated: "#F3F4F7"
  daylight-flap: "#14171D"
  daylight-hairline: "#D5D9E1"
  daylight-ink: "#14171D"
typography:
  display:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "3rem"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "0.08em"
  headline:
    fontFamily: "Heebo, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "1.18rem"
    fontWeight: 800
    lineHeight: 1.3
    letterSpacing: "0em"
  title:
    fontFamily: "Heebo, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "1.02rem"
    fontWeight: 800
    lineHeight: 1.3
    letterSpacing: "0em"
  body:
    fontFamily: "Heebo, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "Heebo, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "0.74rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "0.02em"
  mono-cell:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.82rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0.03em"
    fontFeature: '"tnum" 1'
rounded:
  flap: "4px"
  control: "5px"
  board: "8px"
  modal: "10px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "14px"
  lg: "18px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.delay-amber}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.control}"
    padding: "6px 13px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.delay-amber-hover}"
    textColor: "{colors.on-accent}"
  button-ghost:
    backgroundColor: "{colors.subtle-control}"
    textColor: "{colors.letter-white}"
    rounded: "{rounded.control}"
    padding: "6px 13px"
    height: "36px"
  button-secondary:
    backgroundColor: "{colors.subtle-control}"
    textColor: "{colors.letter-white}"
    rounded: "{rounded.control}"
    padding: "6px 13px"
    height: "36px"
  filter-chip:
    backgroundColor: "{colors.rail-surface}"
    textColor: "{colors.steel-muted}"
    padding: "0 12px"
    height: "46px"
  filter-chip-active:
    backgroundColor: "{colors.rail-surface}"
    textColor: "{colors.delay-amber}"
    padding: "0 12px"
    height: "46px"
  course-board:
    backgroundColor: "{colors.board-surface}"
    textColor: "{colors.letter-white}"
    rounded: "{rounded.board}"
  due-flap:
    backgroundColor: "{colors.flap-recess}"
    textColor: "{colors.letter-white}"
    typography: "{typography.mono-cell}"
    rounded: "{rounded.flap}"
    padding: "4px 9px"
  due-flap-urgent:
    backgroundColor: "{colors.flap-recess}"
    textColor: "{colors.delay-amber}"
    typography: "{typography.mono-cell}"
    rounded: "{rounded.flap}"
    padding: "4px 9px"
  form-input:
    backgroundColor: "{colors.concourse-ground}"
    textColor: "{colors.letter-white}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "42px"
  modal-dialog:
    backgroundColor: "{colors.board-surface}"
    textColor: "{colors.letter-white}"
    rounded: "{rounded.modal}"
    padding: "24px"
    width: "430px"
---

# Design System: Jomaa

## Overview

**Creative North Star: "The Split-Flap Concourse"**

Jomaa treats Technion assignment tracking like a live transit departure board. Rather than wrapping homework items in soft consumer cards or pastel badge clouds, every course is mounted inside a dark brushed-gunmetal steel frame with hairline-ruled rows, recessed mechanical flap cells for time stamps and 8-digit course codes, and single-dot status lamps that let a student scan what closes within 72 hours in under a second.

The system is dark-first by default and strictly Hebrew RTL (`lang="he" dir="rtl"`), with an aluminum-daylight light theme toggle that preserves the dark steel top concourse bar and dark recessed split-flap cells so mechanical contrast stays intact in bright lecture halls. Every layout choice prioritizes repeat-use speed on both desktop and mobile: zero onboarding hero chrome, sticky single-row status filtering, and immediate above-the-fold visibility of open course boards.

**Key Characteristics:**
- Dark gunmetal steel frames (`#0E1014` ground, `#15181F` boards) paired with a high-contrast daylight aluminum alternate theme (`#ECEDF0` ground, `#FFFFFF` boards).
- Recessed obsidian split-flap cells (`#090A0D`) bisected by a 1px horizontal seam for the `JOMAA` mark, 8-digit Technion course codes, due-time stamps, and 2FA matching numbers.
- Single-voice Delay Amber (`#F5B800`) reserved exclusively for primary sync/auth actions, active filter indicators, and tasks due within 72 hours.
- Native Hebrew RTL reading order with strict LTR isolation (`direction: ltr; unicode-bidi: embed`) on numeric timestamps, course codes, credentials, and English-only task titles.
- Crisp 160ms mechanical flap-settle motion on counter changes, respecting `prefers-reduced-motion`.

## Colors

A disciplined industrial steel palette where neutral dark metal carries 90%+ of the viewport so amber urgency, red overdue alerts, and emerald completion lamps read instantaneously.

### Primary
- **Delay Amber** (`#F5B800`, hover `#FFC826`, light-theme text `#9A6700`, on-accent ink `#0B0D11`): Reserved for the primary sync and login submission actions, active status tab underline, active focus rings, recessed course codes, 2FA code digits, and `<72h` urgency lamps and due-time flaps.

### Secondary
- **Cancel Red** (`#EF4444` lamp, `#F87171` dark text / `#B91C1C` light text): Overdue task lamps, overdue due-time flap borders, subtle overdue row washes (`rgba(239, 68, 68, 0.1)` dark / `#FEF2F2` light), and error banners.
- **Emerald Cleared** (`#10B981` lamp, `#34D399` dark text / `#047857` light text): Connected session indicator dot, completed task lamps, and completed course summary counts.
- **Future Slate** (`#94A3B8` text, `#475569` dark lamp / `#94A3B8` light lamp): Tasks that have not opened yet (`טרם נפתחו`).
- **Quiet Source Mono Codes** (`#FDBA74` Moodle, `#7DD3FC` WeBWorK, `#5EEAD4` Gradescope in dark mode; `#B45309`, `#0369A1`, `#0F766E` in light mode): Text-only monospace source labels without pill backgrounds.

### Neutral
- **Concourse Ground** (`#0E1014` dark / `#ECEDF0` light): Page canvas and recessed form input background.
- **Brushed Steel Header** (`#161920` in both themes): Permanent dark top concourse bar anchoring the `JOMAA` split-flap brand tiles.
- **Sticky Rail Surface** (`#12151B` dark / `#F7F8FA` light): Filter sub-bar and table column header strips.
- **Board Surface & Elevated Header** (`#15181F` / `#1C2029` dark; `#FFFFFF` / `#F3F4F7` light): Course board bodies and course header bars.
- **Flap Recess** (`#090A0D` dark / `#14171D` light): Recessed dark cavities for split-flap tiles, count chips, course codes, due-time cells, and the 2FA code box.
- **Structural Hairlines** (`#262B35` default, `#363D4B` strong, `#2D3340` flap in dark; `#D5D9E1`, `#B8BFC9`, `#2A303B` in light): 1px frames and row dividers.
- **Letter White & Steel Text** (`#F2F2F2` primary, `#C5CBD4` secondary, `#8E98A8` muted in dark; `#14171D`, `#3E4552`, `#5C6473` in light): High-contrast legible hierarchy.

### Named Rules
**The Concourse Amber Rule.** Delay Amber (`#F5B800`) signals either an immediate user action (`סנכרן עכשיו`, active filter) or a `<72h` deadline. Never use amber decoratively on neutral text, inactive chrome, or background fills.

**The Permanent Dark Steel Rule.** The top concourse header (`#161920`) and recessed split-flap cells (`#090A0D` / `#14171D`) remain dark even when the user switches to the Daylight Aluminum light theme, preserving the mechanical departure-board silhouette.

**The Quiet Source Rule.** Platform labels (`Moodle`, `WeBWorK`, `Gradescope`) render as colored monospace text only—never wrapped in filled badges or pastel pills.

## Typography

**Display Font:** JetBrains Mono (with `ui-monospace, SFMono-Regular, Menlo, monospace`)
**Body Font:** Heebo (with `-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`)
**Label/Mono Font:** JetBrains Mono for tabular numerals, course codes, timestamps, and platform codes; Heebo Bold (`700`) for Hebrew labels and column headers.

**Character:** Geometric Hebrew clarity paired with precision mechanical monospace. Heebo handles dense Hebrew course names and task descriptions cleanly at compact sizes, while JetBrains Mono locks every timestamp, count, and 8-digit Technion course code into strict tabular columns.

### Hierarchy
- **Display** (`700`, `3rem`, `1.1`, `0.08em` tracking): 2-digit Microsoft Authenticator 2FA matching number inside the recessed `.code-box` flap.
- **Headline** (`800`, `1.18rem`, `1.3`): Modal dialog titles (`התחברות לחשבון הטכניון`, 2FA prompt).
- **Title** (`800`, `1.02rem`, `1.3`): Course board titles inside `.course-header-bar`; `1rem` (`700`) for the desktop brand subtitle `לוח מטלות הטכניון` and empty-state title.
- **Body** (`400` base `15px` / `1.5`, `600` at `0.94rem` for task links): Primary assignment titles, modal descriptions (`0.86rem`), and helper copy (`0.85rem`, capped at `52ch–56ch` in empty states).
- **Label** (`700`, `0.74rem–0.88rem`, `0.02em` tracking on table headers): Table column headers (`0.74rem`), status rail tabs (`0.88rem` desktop / `0.77rem` mobile), and status text indicators (`0.83rem`).
- **Mono Cell** (`700`, `0.76rem–0.92rem`, `tabular-nums`, `ltr`): Recessed due-time flaps (`0.82rem`), 8-digit course codes (`0.78rem`), small-caps platform source codes (`0.8rem`, `all-small-caps`, `0.05em` tracking), tab count badges (`0.76rem`), and `JOMAA` split-flap brand characters (`0.92rem` desktop / `0.82rem` mobile; `1.25rem` on empty-state `SYNC` tiles).

### Named Rules
**The Tabular Lock Rule.** Every timestamp (`DD/MM/YYYY HH:MM`), 8-digit course code, status counter, and 2FA countdown timer must use `JetBrains Mono` with `font-variant-numeric: tabular-nums` and `direction: ltr; unicode-bidi: embed` so columns align vertically and digits never reverse in RTL.

**The 16px Mobile Input Rule.** Interactive `<input>` and primary filter-drawer `<select>` controls inside modals and the mobile filter drawer (`<= 680px`) render at `16px` font size to prevent iOS Safari auto-zoom.

## Layout

All primary horizontal bands—the top concourse header, sticky filter rail, and main board stack—align to a centered `1280px` max-width container with `24px` desktop horizontal padding (`12px` on mobile) and safe-area inset support (`env(safe-area-inset-*)`).

- **Top Concourse Header**: Single horizontal bar (`10px` vertical padding desktop, `8px` mobile) pairing the `JOMAA` split-flap tiles and connection/sync-freshness status on the start edge with `סנכרן עכשיו`, theme toggle, and auth buttons on the end edge.
- **Sticky Filter Rail**: Pinned to `top: 0` (`z-index: 30`, `min-height: 48px` desktop / `44px` mobile), separating the four status tabs (`פתוחות`, `הושלמו`, `טרם נפתחו`, `הכל`) from course multiselect and due-date filters.
- **Course Boards Stack**: Vertical flex column (`18px` gap desktop, `12px` mobile). Each expanded board renders a fixed-layout 4-column desktop table leading on the RTL start edge with `24%` due-time flap + status lamp, followed by `44%` task title, `12%` source, and `20%` status & progress.
- **Responsive Breakpoints**:
  - **Tablet (`<= 960px`)**: Stacks `.brand-group` vertically, hides the email/connection label and dot separator while keeping the status dot and last-synced timestamp visible, and allows long course names to wrap.
  - **Mobile (`<= 680px`)**: Hides the Hebrew header brand title (keeping the `JOMAA` flap tiles and compact `0.7rem` sync-freshness indicator) and collapses desktop button labels on theme/auth buttons into `36px × 36px` icon buttons. Secondary course and due-date filters fold into a collapsible drawer toggled by the `סינון` button (with an amber active indicator dot). The 4-column desktop table swaps to flat, hairline-separated mobile concourse rows with zero nested cards.

## Elevation & Depth

Jomaa uses a hybrid depth model: subtle recessed cavities (`#090A0D` dark / `#14171D` light with 1px seams) anchor mechanical data cells *below* the board plane, while hairline 1px borders (`--border-default`, `--border-strong`), top-edge metallic bezel highlights, and restrained ambient shadows separate floating layers (`board`, `menu`, `modal`) above the concourse ground.

### Shadow Vocabulary
- **Board Grounding & Top Bezel** (`border-top-color: var(--border-strong); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 4px 16px rgba(0, 0, 0, 0.34)` dark / `0 2px 8px rgba(15, 23, 42, 0.06)` light): Subtle resting elevation and machined top-edge highlight on `.course-card` departure boards.
- **Dropdown Menu** (`box-shadow: 0 14px 32px rgba(0, 0, 0, 0.56)` dark / `0 12px 28px rgba(15, 23, 42, 0.16)` light): Floating elevation for the desktop course multiselect popover (`z-index: 60`).
- **Modal Dialog** (`box-shadow: 0 24px 56px rgba(0, 0, 0, 0.68)` dark / `0 24px 52px rgba(15, 23, 42, 0.26)` light): Top-layer elevation for the credentials & 2FA dialog (`z-index: 100`) over an `80%` dark (`64%` light) backdrop.
- **Flap Inner Highlight** (`box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05)`): Top-edge machined glint inside `.flap-char` tiles, `.chip-count` flaps, and `.course-code-badge` cells.

### Named Rules
**The Recessed-Data, Framed-Board Rule.** Numeric flaps and course codes sink into the surface via dark `#090A0D` cavities and 1px seams; course boards sit on crisp 1px steel hairlines with low ambient shadow. Never use heavy drop shadows on individual task rows or inline badges.

## Shapes

Machined industrial geometry with tight, disciplined radii and zero pill bloat on buttons or containers:
- **Split-Flap Tiles & Data Cells**: Tight machined corners (`3px` on individual `.flap-char` tiles and `.chip-count`; `4px` via `--radius-flap` on `.due-flap`, `.course-code-badge`, and per-course sort controls).
- **Interactive Controls & Banners**: Subtle `5px` radius (`--radius-control`) on buttons, selects, text inputs, and sync/error banners.
- **Course Boards & Popovers**: `8px` radius (`--radius-board`) on `.course-card`, `.empty-state-card`, and `.course-multiselect-menu`.
- **Modal Dialog**: `10px` radius on `.modal-dialog`.
- **Signal Lamps & Countdown Track**: Full circle / pill (`50%` / `999px`) reserved strictly for `7px–8px` status indicator dots (`.status-dot`, `.row-lamp`, `.sync-lamp`, `.filter-active-dot`) and the `6px`-tall 2FA countdown track.

## Components

### Buttons
Compact, high-contrast mechanical switches with uniform `15px` inline SVG icons (`stroke-width: 2–2.2`), `36px` minimum height, and a `1px` downward press (`translateY(1px)`) on `:active`.
- **Shape:** Machined control corner (`5px` radius).
- **Primary (`סנכרן עכשיו` / `התחבר וסנכרן`):** Delay Amber fill (`#F5B800`), dark obsidian ink (`#0B0D11`), `6px 13px` padding (`6px 10px` mobile), bold `0.86rem` Heebo. Hover shifts to `#FFC826` (`#E0A800` in light mode).
- **Ghost (Header Theme & Auth):** Dark steel fill (`#1E222B`), `#E2E8F0` ink, `#303642` 1px border; hover lifts to `#272C37` with `#464F61` border. Collapses to `36px × 36px` icon-only squares on `<= 680px`.
- **Secondary (Modal Cancel / Copy / Force):** Theme-aware subtle surface (`--bg-subtle`), primary ink, `--border-strong` border.
- **Hover / Focus:** `150ms ease` color/border transitions; `2px solid var(--accent-focus)` focus-visible ring with `2px` offset.

### Chips (Status Filter Tabs)
Bottom-bordered concourse rail tabs rather than rounded pill chips, keeping the filter bar flat and scannable.
- **Style:** Transparent background, `46px` height (`42px` mobile), `0 12px` padding (`0 6px` mobile), `2px` bottom border indicator, paired with a recessed monospace `.chip-count` split-flap (`#090A0D` background, `3px` radius, `top: 50%` `--flap-seam` bisector, top-edge inset highlight).
- **State:** Unselected uses muted steel text (`--text-muted`); active switches label and bottom border to Delay Amber (`--accent-amber-text` / `--accent-amber`) and lights the count flap amber with a `160ms` `.flap-tick` settle animation whenever counts change.

### Cards / Containers
Structured steel departure boards rather than decorative cards.
- **Corner Style:** `8px` radius (`--radius-board`), `overflow: hidden`, with a stronger top bezel (`border-top-color: var(--border-strong)`) and `1px` top-edge inset glint.
- **Background:** Elevated header strip (`--bg-surface-elevated`, `11px 18px` padding) over primary board body (`--bg-surface`), separated by a 1px `--border-default` hairline.
- **Shadow Strategy:** Grounded with `--shadow-board` plus top-edge inset highlight; rows inside are strictly flat and separated by 1px `--border-default` hairlines.
- **Behavior:** Clicking the course header toggles `data-expanded="true|false"`, rotating the inline chevron `90deg` over `160ms`. Per-course sort controls (`.course-sort-group`) sit de-emphasized as ghost controls on desktop (`opacity: 0.68`, transparent borders until hover/focus-within) and render framed at full opacity on mobile (`28px` height). Urgent rows carry a subtle amber tint (`--status-urgent-bg`), overdue rows carry a red tint (`--status-overdue-bg`), and completed rows dim to `0.64` opacity (restoring to `1` on hover).

### Inputs / Fields
Recessed dark fields designed for fast keyboard entry and RTL/LTR clarity.
- **Style:** `42px` minimum height, `8px 12px` padding, `16px` font size, `--bg-page` fill, `1px solid var(--border-strong)`, `5px` radius, amber caret (`caret-color: var(--accent-amber)`). Email and password fields enforce `direction: ltr; text-align: left` with `JetBrains Mono`.
- **Compact Filter Selects:** `32px` height desktop (`40px` full-width mobile), `--bg-surface-elevated` fill, custom inline SVG chevron anchored `left 8px center` for RTL alignment.
- **Focus:** Border shifts to `--accent-amber` with a `2px` `--accent-focus` outline.

### Navigation
Dual-tier concourse chrome: a static dark steel top bar (`.app-header`) paired with a sticky single-row filter rail (`.concourse-rail`, `position: sticky; top: 0; z-index: 30`). On mobile (`<= 680px`), secondary selects collapse behind the `סינון` toggle button (`aria-expanded`) so the first course board and urgent tasks stay visible above the fold.

### Split-Flap Primitives & Status Lamps
The signature mechanical vocabulary of Jomaa:
- **Brand & Empty-State Flap Tiles (`.flap-char`)**: `22px × 26px` (`20px × 24px` mobile; `34px × 40px` on empty-state `SYNC` tiles), `#090A0D` fill, `1px solid #303642`, amber monospace character, bisected horizontally at `50%` by a `1px rgba(0,0,0,0.65)` split seam.
- **Recessed Due-Time Cell (`.due-flap`)**: Inline-flex `#090A0D` (`#14171D` light) cavity with `4px 9px` padding, `4px` radius, tabular `DD/MM/YYYY HH:MM` timestamp, and a `1px` `--flap-seam` bisector. Turns amber (`.due-urgent`) within 72 hours and red (`.due-overdue`) when overdue.
- **Course Code Badge (`.course-code-badge`)**: Recessed dark split-flap (`3px 8px` padding, `4px` radius, `top: 50%` `--flap-seam` bisector, top-edge inset highlight) displaying the 8-digit Technion course code in amber `JetBrains Mono`.
- **Status Lamps (`.row-lamp`)**: `8px` solid circle leading every due-time cell on desktop (and every task title on mobile), colored by state (`#5B6678` open, `#F5B800` urgent, `#EF4444` overdue, `#10B981` completed, `#475569` future).
- **2FA Matching Code Flap (`.code-box`)**: Oversized `3rem` amber monospace split-flap box with a `1px` center seam and a `6px` amber countdown bar (`transform-origin: right center` for RTL depletion).

## Do's and Don'ts

### Do:
- **Do** isolate all timestamps, 8-digit course codes, email/password inputs, and English-only task titles in LTR (`direction: ltr`) with `JetBrains Mono` and `tabular-nums`.
- **Do** keep Delay Amber (`#F5B800`) restricted to primary actions, active filters, and `<72h` deadlines under The Concourse Amber Rule.
- **Do** represent task urgency and completion via `8px` status lamps, subtle row tint washes, and recessed due-time flaps rather than heavy pill badges.
- **Do** keep the top concourse header (`#161920`) and recessed split-flap cells dark across both dark and light themes.
- **Do** use uniform-stroke inline SVG icons (`13px–15px`, `stroke-width: 2–2.4`) and respect `prefers-reduced-motion: reduce` by disabling animations and transitions.

### Don't:
- **Don't** wrap platform names (`Moodle`, `WeBWorK`, `Gradescope`) or status strings in filled pastel pills or bordered capsules.
- **Don't** render nested cards inside mobile course boards; keep mobile tasks as flat hairline-separated rows inside a single course board.
- **Don't** add marketing hero banners, kickers/eyebrows, or decorative onboarding chrome above the sticky filter rail.
- **Don't** drop mobile input or select font sizes below `16px`, or hardcode left/right physical properties where logical RTL (`inset-inline`, `padding-inline`) is required.
- **Don't** imply official Technion institutional endorsement in header copy, colors, or iconography.
