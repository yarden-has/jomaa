#!/usr/bin/env python3
"""
Technion Moodle & WeBWorK Assignments Scraper.

Safety & Anti-Lockout Protections:
1. Persistent Edge Browser Profile (`.auth/browser_profile`): Preserves full browser
   storage, cookies, IndexedDB, and Microsoft MFA device trust tokens so Entra ID
   sees the exact same browser across runs.
2. Failed-Password Lockout Circuit Breaker (`.auth/login_guard.json`): Hashes
   `(email, password)` on any credential error and blocks any further login attempt
   until `.env` is modified, making repeated wrong-password lockouts impossible.
3. Single-Shot MFA & OIDC Guards: Never clicks MFA proof options or OIDC login
   links more than once per run (preventing MFA push-spam / fraud alerts).
4. Login Cooldown: Prevents initiating SSO login more than once within 60 seconds.
5. Minimal Request Footprint: Uses Moodle's native dashboard AJAX API (1 request)
   for Moodle assignments and caches discovered WeBWorK course links in
   `.auth/webwork_courses_cache.json` with polite human-like delays between pages.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html as html_lib
import json
import os
import random
import re
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from dotenv import load_dotenv
from playwright.sync_api import BrowserContext, Page, sync_playwright

# Ensure UTF-8 output on Windows consoles
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


WORKSPACE_ROOT = Path(__file__).resolve().parents[4]
ENV_FILE = WORKSPACE_ROOT / ".env"
AUTH_DIR = WORKSPACE_ROOT / ".auth"
PROFILE_DIR = AUTH_DIR / "browser_profile"
SESSION_COOKIES_FILE = AUTH_DIR / "session_cookies.json"
LOGIN_GUARD_FILE = AUTH_DIR / "login_guard.json"
WW_CACHE_FILE = AUTH_DIR / "webwork_courses_cache.json"
DEFAULT_OUTPUT = WORKSPACE_ROOT / "output" / "assignments.json"

SSO_COOLDOWN_SECONDS = 60


def log(msg: str) -> None:
    print(msg, flush=True)


def polite_delay(min_s: float = 1.0, max_s: float = 2.0) -> None:
    """Human-like pause between page navigations to avoid rate-limiting."""
    time.sleep(random.uniform(min_s, max_s))


def compute_cred_hash(email: str, password: str) -> str:
    return hashlib.sha256(f"{email.strip().lower()}:{password}".encode("utf-8")).hexdigest()


def load_login_guard() -> dict[str, Any]:
    if LOGIN_GUARD_FILE.exists():
        try:
            return json.loads(LOGIN_GUARD_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_login_guard(data: dict[str, Any]) -> None:
    AUTH_DIR.mkdir(parents=True, exist_ok=True)
    LOGIN_GUARD_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


def check_login_safety_guard(email: str, password: str, force: bool = False) -> None:
    """
    Ensure we never retry a known-bad password or spam SSO login attempts.
    """
    guard = load_login_guard()
    cred_hash = compute_cred_hash(email, password)

    # 1. Never retry the exact same credentials after an authentication failure
    if guard.get("failed_cred_hash") == cred_hash:
        failed_at = guard.get("failed_at", "unknown time")
        failed_reason = guard.get("failed_reason", "Invalid credentials")
        raise RuntimeError(
            f"[SAFETY BLOCK] The current credentials in .env previously failed at {failed_at} "
            f"({failed_reason}). To prevent locking your Technion account, login is blocked "
            f"until you update TECHNION_EMAIL / TECHNION_PASSWORD in .env."
        )

    # 2. Enforce cooldown between full SSO login flows
    last_attempt = guard.get("last_sso_attempt_ts", 0)
    elapsed = time.time() - last_attempt
    if not force and last_attempt and elapsed < SSO_COOLDOWN_SECONDS:
        wait_rem = int(SSO_COOLDOWN_SECONDS - elapsed)
        raise RuntimeError(
            f"[SAFETY BLOCK] An SSO login attempt was made {int(elapsed)}s ago. "
            f"Waiting {wait_rem}s before trying again to avoid triggering rate limits."
        )


def record_sso_attempt() -> None:
    guard = load_login_guard()
    guard["last_sso_attempt_ts"] = time.time()
    save_login_guard(guard)


def record_cred_failure(email: str, password: str, reason: str) -> None:
    guard = load_login_guard()
    guard["failed_cred_hash"] = compute_cred_hash(email, password)
    guard["failed_at"] = dt.datetime.now().astimezone().isoformat()
    guard["failed_reason"] = reason
    save_login_guard(guard)


def clear_cred_failure() -> None:
    guard = load_login_guard()
    if "failed_cred_hash" in guard or "last_sso_attempt_ts" in guard:
        guard.pop("failed_cred_hash", None)
        guard.pop("failed_at", None)
        guard.pop("failed_reason", None)
        guard.pop("last_sso_attempt_ts", None)
        save_login_guard(guard)


def save_session_cookies(context: BrowserContext) -> None:
    """
    Save all browser cookies (including session cookies with expires=-1 like MoodleSession)
    so they survive browser restarts without requiring a new SSO login.
    """
    try:
        AUTH_DIR.mkdir(parents=True, exist_ok=True)
        cookies = context.cookies()
        SESSION_COOKIES_FILE.write_text(
            json.dumps(cookies, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    except Exception as exc:
        log(f"[AUTH] Warning: could not save session cookies: {exc}")


def restore_session_cookies(context: BrowserContext) -> None:
    """Restore saved cookies (including session cookies) into the persistent context."""
    if not SESSION_COOKIES_FILE.exists():
        return
    try:
        cookies = json.loads(SESSION_COOKIES_FILE.read_text(encoding="utf-8"))
        if isinstance(cookies, list) and cookies:
            # Strip fields Playwright add_cookies doesn't accept if any
            valid_cookies = []
            for c in cookies:
                c_copy = dict(c)
                if c_copy.get("expires", -1) <= 0:
                    c_copy.pop("expires", None)
                valid_cookies.append(c_copy)
            context.add_cookies(valid_cookies)
    except Exception as exc:
        log(f"[AUTH] Warning: could not restore session cookies: {exc}")


def launch_persistent_browser(playwright: Any, headed: bool = False) -> BrowserContext:
    """
    Launch a persistent browser profile (Edge or Chrome) so cookies, IndexedDB,
    and Microsoft Entra ID MFA device trust tokens persist naturally across runs.
    """
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    common_kwargs: dict[str, Any] = {
        "user_data_dir": str(PROFILE_DIR),
        "headless": not headed,
        "ignore_https_errors": True,
        "viewport": {"width": 1280, "height": 900},
    }
    for channel in ("msedge", "chrome", None):
        try:
            if channel:
                ctx = playwright.chromium.launch_persistent_context(
                    channel=channel, **common_kwargs
                )
            else:
                ctx = playwright.chromium.launch_persistent_context(**common_kwargs)
            restore_session_cookies(ctx)
            return ctx
        except Exception:
            continue
    raise RuntimeError(
        "Could not launch a persistent Chromium browser profile (tried msedge, chrome, chromium)."
    )


def is_logged_into_moodle(page: Page, moodle_url: str) -> bool:
    """Check if the current page is an authenticated Moodle session."""
    url = page.url
    if "/login/" in url or "login.microsoftonline.com" in url or "/auth/oidc/" in url:
        return False
    if not url.startswith(moodle_url):
        return False
    try:
        return bool(
            page.evaluate(
                """() => {
                    if (!document.body || document.body.classList.contains('notloggedin')) {
                        return false;
                    }
                    const hasSesskey = Boolean(window.M && window.M.cfg && window.M.cfg.sesskey);
                    const isLoggedInClass = document.body.classList.contains('loggedin');
                    const hasLogout = Boolean(document.querySelector('a[href*="/login/logout.php"]'));
                    return hasSesskey && (isLoggedInClass || hasLogout);
                }"""
            )
        )
    except Exception:
        return False


def perform_sso_login(
    page: Page,
    moodle_url: str,
    email: str,
    password: str,
    force_login: bool = False,
) -> None:
    """
    Authenticate with Technion Moodle via Microsoft Entra ID OIDC SSO.
    Strictly single-shot per step to never trigger account lockouts or MFA spam.
    """
    log("[AUTH] Checking Moodle session...")
    page.goto(f"{moodle_url}/my/", wait_until="domcontentloaded", timeout=30000)
    time.sleep(1.5)

    if is_logged_into_moodle(page, moodle_url):
        log("[AUTH] Existing browser session is valid (no login needed)!")
        clear_cred_failure()
        return

    if not password:
        raise RuntimeError(
            "Session is not logged in and TECHNION_PASSWORD is empty in .env. "
            "Please set TECHNION_PASSWORD in .env first."
        )

    # Verify safety guard before touching SSO
    check_login_safety_guard(email, password, force=force_login)
    record_sso_attempt()

    log("[AUTH] Session not authenticated. Initiating single Technion SSO login...")
    oidc_url = f"{moodle_url}/auth/oidc/?source=loginpage"
    page.goto(oidc_url, wait_until="domcontentloaded", timeout=30000)
    time.sleep(1.5)

    # Strict single-shot state flags: each action can happen AT MOST ONCE per run
    account_tile_clicked = False
    email_submitted = False
    password_submitted = False
    another_way_clicked = False
    mfa_proof_selected = False
    kmsi_accepted = False
    notified_2fa_code: str | None = None
    notified_2fa_generic = False

    deadline = time.time() + 210  # Allow up to 3.5 minutes for the user to approve 2FA on phone
    while time.time() < deadline:
        current_url = page.url

        # 1. Check if we're back on Moodle
        if current_url.startswith(moodle_url) and "/auth/oidc/" not in current_url:
            if "/login/" in current_url:
                raise RuntimeError(
                    f"[SAFETY ABORT] Redirected back to Moodle login page ({current_url}) "
                    f"after OIDC initiation. Aborting instead of retrying."
                )
            try:
                page.wait_for_load_state("domcontentloaded", timeout=10000)
            except Exception:
                pass
            if is_logged_into_moodle(page, moodle_url):
                log("[AUTH] Successfully authenticated with Technion Moodle!")
                clear_cred_failure()
                return

        # 2. Inspect Microsoft Entra ID page states safely
        try:
            # Check for any Microsoft login/credential error banners immediately
            for err_sel in (
                "#usernameError",
                "#passwordError",
                "#idSpan_Tile_Error",
                "#errorText",
            ):
                loc = page.locator(err_sel)
                if loc.count() > 0 and loc.first.is_visible():
                    err_text = loc.first.inner_text().strip()
                    if err_text:
                        record_cred_failure(email, password, err_text)
                        raise RuntimeError(
                            f"[AUTH ERROR] Microsoft rejected credentials: {err_text}\n"
                            f"(Circuit breaker tripped: further attempts with this password are blocked until .env is updated.)"
                        )

            # Check for MFA denied / timed out message (#idDiv_SAOTCAS_Error / #idSpan_SAOTCC_Error_OTC)
            for mfa_err_sel in ("#idDiv_SAOTCAS_Error", "#idSpan_SAOTCC_Error_OTC"):
                loc = page.locator(mfa_err_sel)
                if loc.count() > 0 and loc.first.is_visible():
                    err_text = loc.first.inner_text().strip()
                    if err_text:
                        raise RuntimeError(
                            f"[MFA ABORT] Microsoft 2FA error/timeout: {err_text}. Aborting cleanly."
                        )

            # A. "Pick an account" tile (at most once)
            tile = page.locator(f'div[data-test-id="{email}"]')
            if (
                tile.count() > 0
                and tile.first.is_visible()
                and not account_tile_clicked
                and not email_submitted
            ):
                log(f"[AUTH] Clicking existing account tile for {email}...")
                account_tile_clicked = True
                email_submitted = True
                tile.first.click()
                time.sleep(2.0)
                continue

            # B. Email input field (at most once)
            email_input = page.locator('input[name="loginfmt"]')
            if email_input.count() > 0 and email_input.first.is_visible() and not email_submitted:
                log(f"[AUTH] Entering Technion email ({email})...")
                email_submitted = True
                email_input.first.fill(email)
                time.sleep(0.5)
                page.locator("#idSIButton9").first.click()
                time.sleep(2.0)
                continue

            # C. Password input field (at most once!)
            passwd_input = page.locator('input[name="passwd"]')
            if (
                passwd_input.count() > 0
                and passwd_input.first.is_visible()
                and not password_submitted
            ):
                log("[AUTH] Entering password (single-shot)...")
                password_submitted = True
                passwd_input.first.fill(password)
                time.sleep(0.5)
                page.locator("#idSIButton9").first.click()
                time.sleep(2.5)
                continue

            # D1. If Microsoft defaulted to Windows Hello / Passkey prompt, click "Sign in another way" (once)
            another_way = page.locator("#signInAnotherWay")
            if (
                another_way.count() > 0
                and another_way.first.is_visible()
                and not another_way_clicked
                and not mfa_proof_selected
                and page.locator("#idRichContext_DisplaySign").count() == 0
            ):
                # Only click if we aren't already seeing the proofs list or number matching
                if page.locator("#idDiv_SAOTCS_Proofs div[data-value]").count() == 0:
                    log("[AUTH] Clicking 'Sign in another way' to select phone 2FA...")
                    another_way_clicked = True
                    another_way.first.click()
                    time.sleep(2.0)
                    continue

            # D2. MFA Proof Selection list (at most once! Prefer Microsoft Authenticator phone push)
            proofs = page.locator("#idDiv_SAOTCS_Proofs div[data-value]")
            if proofs.count() > 0 and proofs.first.is_visible() and not mfa_proof_selected:
                chosen_proof = None
                # Priority 1: PhoneAppNotification (Approve a request on Microsoft Authenticator app)
                phone_push = page.locator('#idDiv_SAOTCS_Proofs div[data-value="PhoneAppNotification"]')
                if phone_push.count() > 0 and phone_push.first.is_visible():
                    chosen_proof = phone_push.first
                else:
                    # Priority 2: Any proof mentioning Authenticator / Approve / SMS (skipping Face/PIN/Security key)
                    for i in range(proofs.count()):
                        candidate = proofs.nth(i)
                        txt = candidate.inner_text().strip().lower()
                        val = (candidate.get_attribute("data-value") or "").lower()
                        if any(skip in txt or skip in val for skip in ("face", "fingerprint", "security key", "fido", "hello")):
                            continue
                        if any(k in txt or k in val for k in ("authenticator", "approve", "notification", "אשר", "אימות", "sms", "text", "otp")):
                            chosen_proof = candidate
                            break
                    if chosen_proof is None:
                        # Fallback to the first non-FIDO proof
                        for i in range(proofs.count()):
                            candidate = proofs.nth(i)
                            txt = candidate.inner_text().strip().lower()
                            if "face" not in txt and "security key" not in txt:
                                chosen_proof = candidate
                                break
                        if chosen_proof is None:
                            chosen_proof = proofs.first

                proof_text = chosen_proof.inner_text().strip().replace("\n", " ")
                log(f"[AUTH] Selecting 2FA verification method (once): {proof_text}")
                mfa_proof_selected = True
                chosen_proof.click()
                time.sleep(2.5)
                continue

            # E. Check "Don't ask again for X days" on MFA screen if present
            remember_mfa = page.locator("#idChkBx_SAOTCAS_TD")
            if remember_mfa.count() > 0 and remember_mfa.first.is_visible():
                try:
                    if not remember_mfa.first.is_checked():
                        remember_mfa.first.check()
                except Exception:
                    pass

            # F. MFA Number Matching display (#idRichContext_DisplaySign)
            sign_loc = page.locator("#idRichContext_DisplaySign")
            if sign_loc.count() > 0 and sign_loc.first.is_visible():
                code = sign_loc.first.inner_text().strip()
                if code and code != notified_2fa_code:
                    log(
                        f"\n======================================================================\n"
                        f"[2FA_REQUIRED] Matching Number: {code}\n"
                        f"Please open Microsoft Authenticator on your phone and approve: {code}\n"
                        f"======================================================================\n"
                    )
                    notified_2fa_code = code
                time.sleep(2.0)
                continue

            # G. MFA Push approval without number matching (#idDiv_SAOTCAS_Description)
            push_loc = page.locator("#idDiv_SAOTCAS_Description")
            if push_loc.count() > 0 and push_loc.first.is_visible() and not notified_2fa_generic:
                desc = push_loc.first.inner_text().strip()
                log(
                    f"\n======================================================================\n"
                    f"[2FA_REQUIRED] Please approve the sign-in request on your phone!\n"
                    f"Details: {desc}\n"
                    f"======================================================================\n"
                )
                notified_2fa_generic = True
                time.sleep(2.0)
                continue

            # H. MFA OTP code entry (#idTxtBx_SAOTCC_OTC)
            otc_loc = page.locator("#idTxtBx_SAOTCC_OTC")
            if otc_loc.count() > 0 and otc_loc.first.is_visible():
                log(
                    "\n======================================================================\n"
                    "[2FA_OTP_REQUIRED] Microsoft is asking for a 6-digit verification code.\n"
                    "Type the code and press Enter:\n"
                    "======================================================================"
                )
                otp_code = sys.stdin.readline().strip()
                if otp_code:
                    otc_loc.first.fill(otp_code)
                    submit_btn = page.locator("#idSubmit_SAOTCC_Continue")
                    if submit_btn.count() > 0:
                        submit_btn.first.click()
                    time.sleep(2.5)
                continue

            # I. "Stay signed in?" prompt (at most once)
            kmsi_loc = page.locator("#kmsiTitle, #KmsiCheckboxField, input[name='DontShowAgain']")
            stay_btn = page.locator("#idSIButton9")
            if (
                kmsi_loc.count() > 0
                and kmsi_loc.first.is_visible()
                and stay_btn.count() > 0
                and not kmsi_accepted
            ):
                log("[AUTH] Accepting 'Stay signed in?' prompt to persist session...")
                kmsi_accepted = True
                chk = page.locator("#KmsiCheckboxField, input[name='DontShowAgain']")
                try:
                    if chk.count() > 0 and chk.first.is_visible() and not chk.first.is_checked():
                        chk.first.check()
                except Exception:
                    pass
                stay_btn.first.click()
                time.sleep(2.5)
                continue

        except RuntimeError:
            raise
        except Exception:
            # Page may be mid-navigation
            pass

        time.sleep(1.2)

    raise TimeoutError("Timed out waiting for Technion SSO / 2FA completion.")


def call_moodle_ajax(page: Page, sesskey: str, methodname: str, args: dict[str, Any]) -> Any:
    """Call a Moodle `/lib/ajax/service.php` method inside the authenticated page context."""
    url = f"/lib/ajax/service.php?sesskey={sesskey}&info={methodname}"
    payload = [{"index": 0, "methodname": methodname, "args": args}]
    result = page.evaluate(
        """async ({url, payload}) => {
            const resp = await fetch(url, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify(payload)
            });
            return await resp.json();
        }""",
        {"url": url, "payload": payload},
    )
    if isinstance(result, dict) and result.get("error"):
        raise RuntimeError(f"Moodle AJAX error in {methodname}: {result.get('error')}")
    if isinstance(result, list) and len(result) > 0:
        first = result[0]
        if first.get("error"):
            raise RuntimeError(f"Moodle AJAX error in {methodname}: {first.get('exception')}")
        return first.get("data")
    return None


def fetch_moodle_data(
    page: Page,
    moodle_url: str,
    include_closed: bool = False,
    refresh_courses: bool = False,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Fetch enrolled courses, Moodle upcoming assignments/events, and discover WeBWorK links.
    Uses cached WeBWorK links when available to avoid crawling every course page on every run.
    """
    if not page.url.startswith(f"{moodle_url}/my"):
        page.goto(f"{moodle_url}/my/", wait_until="domcontentloaded", timeout=30000)

    sesskey = page.evaluate("() => (window.M && window.M.cfg && window.M.cfg.sesskey) || null")
    if not sesskey:
        raise RuntimeError("Could not find Moodle sesskey on /my/ page.")

    now_ts = int(time.time())
    timesort_from = now_ts - (7 * 86400 if include_closed else 86400)

    moodle_assignments: list[dict[str, Any]] = []
    seen_event_ids: set[Any] = set()

    # 1. Fetch upcoming action events via Moodle Calendar/Timeline AJAX service (1 single API call)
    log("[MOODLE] Fetching upcoming assignments from Moodle Timeline API...")
    try:
        events_data = call_moodle_ajax(
            page,
            sesskey,
            "core_calendar_get_action_events_by_timesort",
            {
                "timesortfrom": timesort_from,
                "limitnum": 50,
            },
        )
        for ev in (events_data or {}).get("events", []):
            ev_id = ev.get("id")
            if ev_id in seen_event_ids:
                continue
            if (ev.get("modulename") or "").lower() == "zoom":
                continue
            seen_event_ids.add(ev_id)

            ts = ev.get("timesort") or ev.get("timestart")
            due_iso = (
                dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).astimezone().isoformat()
                if ts
                else None
            )
            due_str = (
                dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc)
                .astimezone()
                .strftime("%Y-%m-%d %H:%M")
                if ts
                else "Unknown"
            )
            course_info = ev.get("course", {})
            action_info = ev.get("action", {})
            raw_cname = course_info.get("fullname") or course_info.get("shortname") or ""
            moodle_assignments.append(
                {
                    "source": "Moodle",
                    "course_id": course_info.get("id"),
                    "course_name": html_lib.unescape(raw_cname),
                    "title": html_lib.unescape(ev.get("activityname") or ev.get("name") or ""),
                    "event_name": html_lib.unescape(ev.get("name") or ""),
                    "module": ev.get("modulename") or "",
                    "due_timestamp": ts,
                    "due_iso": due_iso,
                    "due_display": due_str,
                    "overdue": bool(ev.get("overdue")),
                    "actionable": bool(action_info.get("actionable", True)),
                    "completed": False,
                    "progress": "Not submitted",
                    "status": "Overdue" if ev.get("overdue") else "Open",
                    "url": action_info.get("url") or ev.get("url") or "",
                }
            )
    except Exception as exc:
        log(f"[MOODLE] Warning: timeline API call failed ({exc}).")

    # 2. Fetch active enrolled courses via AJAX (1 API call)
    log("[MOODLE] Fetching enrolled in-progress courses...")
    courses: list[dict[str, Any]] = []
    seen_course_ids: set[int] = set()
    try:
        c_data = call_moodle_ajax(
            page,
            sesskey,
            "core_course_get_enrolled_courses_by_timeline_classification",
            {
                "offset": 0,
                "limit": 100,
                "classification": "inprogress",
                "sort": "fullname",
            },
        )
        for c in (c_data or {}).get("courses", []):
            cid = c.get("id")
            if cid and cid not in seen_course_ids:
                seen_course_ids.add(cid)
                courses.append(
                    {
                        "id": cid,
                        "fullname": html_lib.unescape(c.get("fullname", "")),
                        "shortname": html_lib.unescape(c.get("shortname", "")),
                        "viewurl": c.get("viewurl") or f"{moodle_url}/course/view.php?id={cid}",
                    }
                )
    except Exception as exc:
        log(f"[MOODLE] Warning: could not fetch courses via AJAX: {exc}")

    # 3. Check if we already have cached WeBWorK & Gradescope links and extra course-page assignments
    current_course_ids = sorted(c["id"] for c in courses)
    if WW_CACHE_FILE.exists() and not refresh_courses:
        try:
            cache_obj = json.loads(WW_CACHE_FILE.read_text(encoding="utf-8"))
            if (
                cache_obj.get("course_ids") == current_course_ids
                and cache_obj.get("webwork_links") is not None
                and "gradescope_links" in cache_obj
                and "extra_moodle_assignments" in cache_obj
            ):
                cached_links = cache_obj["webwork_links"]
                cached_gs_links = cache_obj.get("gradescope_links", [])
                for extra_item in cache_obj.get("extra_moodle_assignments", []):
                    href = extra_item.get("url", "")
                    already_found = any(
                        href.split("?")[0] in item.get("url", "")
                        and str(href.split("=")[-1]) in item.get("url", "")
                        for item in moodle_assignments
                    )
                    if not already_found:
                        moodle_assignments.append(extra_item)
                log(
                    f"[MOODLE] Using {len(cached_links)} cached WeBWorK and {len(cached_gs_links)} Gradescope link(s) from {WW_CACHE_FILE.name} "
                    f"(pass --refresh-courses to re-scan Moodle course pages)."
                )
                return courses, moodle_assignments, cached_links, cached_gs_links
        except Exception:
            pass

    # 4. Scan each active course page politely to discover WeBWorK/Gradescope links and extra assignments
    webwork_links: list[dict[str, Any]] = []
    gradescope_links: list[dict[str, Any]] = []
    extra_moodle_assignments: list[dict[str, Any]] = []
    seen_ww_urls: set[str] = set()
    seen_gs_urls: set[str] = set()

    tool_specs = [
        {
            "links": webwork_links,
            "seen": seen_ww_urls,
            "domain": "webwork.technion.ac.il",
            "keywords": ("webwork", "וובוורק", "ווב-וורק"),
            "default_label": "WeBWorK",
        },
        {
            "links": gradescope_links,
            "seen": seen_gs_urls,
            "domain": "gradescope.com",
            "keywords": ("gradescope", "גריידסקופ", "גרייד-סקופ"),
            "default_label": "Gradescope",
        },
    ]

    def record_tool_link(spec: dict[str, Any], cid: Any, cname: str, href: str, label: str, is_lti: bool, is_direct: bool) -> None:
        if not href or href in spec["seen"]:
            return
        spec["seen"].add(href)
        if is_direct:
            spec["links"].append(
                {
                    "course_id": cid,
                    "course_name": cname,
                    "link_text": label or spec["default_label"],
                    "url": href,
                    "type": "direct",
                }
            )
            return
        m_id = re.search(r"[?&]id=(\d+)", href)
        cmid = m_id.group(1) if m_id else None
        launch_url = (
            f"{moodle_url}/mod/lti/launch.php?id={cmid}"
            if (is_lti and cmid)
            else href
        )
        spec["links"].append(
            {
                "course_id": cid,
                "course_name": cname,
                "link_text": label or spec["default_label"],
                "url": href,
                "launch_url": launch_url,
                "type": "lti" if is_lti else "url_mod",
            }
        )

    for idx, course in enumerate(courses):
        if idx > 0:
            polite_delay(1.0, 2.0)

        cid = course["id"]
        cname = course["fullname"]
        c_url = course["viewurl"]
        log(f"[MOODLE] Scanning course page ({idx + 1}/{len(courses)}): {cname}...")
        try:
            page.goto(c_url, wait_until="domcontentloaded", timeout=30000)
            html = page.content()
            soup = BeautifulSoup(html, "html.parser")

            # A. Direct WeBWorK / Gradescope URLs on the course page
            for a_tag in soup.find_all("a", href=True):
                href = a_tag["href"].strip()
                text = a_tag.get_text(" ", strip=True)
                low_href = href.lower()
                for spec in tool_specs:
                    if spec["domain"] in low_href:
                        record_tool_link(spec, cid, cname, href, text, is_lti=False, is_direct=True)

            # B. Moodle LTI or URL activities that match WeBWorK / Gradescope keywords
            course_lti_candidates: list[tuple[str, str]] = []
            for activity in soup.select("li.activity, div.activity-item"):
                a_tag = activity.find("a", href=True)
                if not a_tag:
                    continue
                href = a_tag["href"].strip()
                act_text = activity.get_text(" ", strip=True)
                act_name_el = activity.select_one(".instancename, .activityname")
                act_name = (
                    act_name_el.get_text(" ", strip=True)
                    if act_name_el
                    else a_tag.get_text(" ", strip=True)
                )

                low_text = f"{act_name} {act_text} {href}".lower()
                is_lti = "/mod/lti/view.php" in href
                is_url_mod = "/mod/url/view.php" in href

                if is_lti or is_url_mod:
                    matched_known = False
                    for spec in tool_specs:
                        if any(k in low_text for k in spec["keywords"]):
                            record_tool_link(spec, cid, cname, href, act_name, is_lti=is_lti, is_direct=False)
                            matched_known = True
                    if is_lti and not matched_known:
                        course_lti_candidates.append((href, act_name))

                # C. Check for course-page assignments with activity-dates not in timeline
                if (
                    "/mod/assign/view.php" in href
                    or "/mod/quiz/view.php" in href
                    or "/mod/vpl/view.php" in href
                ):
                    dates_region = activity.select_one('[data-region="activity-dates"]')
                    if dates_region:
                        dates_text = " ".join(dates_region.get_text(" ", strip=True).split())
                        already_found = any(
                            href.split("?")[0] in item.get("url", "")
                            and str(href.split("=")[-1]) in item.get("url", "")
                            for item in moodle_assignments
                        )
                        if dates_text and not already_found:
                            due_ts, due_iso, due_disp = parse_moodle_activity_dates(dates_text)
                            # Skip items that only have an 'Opened' date and no due date unless include_closed
                            if due_ts is None and ("נפתח:" in dates_text or "Opened:" in dates_text) and not include_closed:
                                continue
                            # Clean Moodle suffix like ' מטלה' / ' בוחן' from act_name
                            clean_title = re.sub(r"\s+(מטלה|בוחן)$", "", act_name).strip()
                            extra_item = {
                                "source": "Moodle",
                                "course_id": cid,
                                "course_name": cname,
                                "title": clean_title,
                                "event_name": dates_text,
                                "module": (
                                    "assign"
                                    if "assign" in href
                                    else ("quiz" if "quiz" in href else "vpl")
                                ),
                                "due_timestamp": due_ts,
                                "due_iso": due_iso,
                                "due_display": due_disp,
                                "overdue": False,
                                "actionable": True,
                                "status": dates_text,
                                "url": href,
                            }
                            moodle_assignments.append(extra_item)
                            extra_moodle_assignments.append(extra_item)
        except Exception as exc:
            log(f"[MOODLE] Warning: error scanning course {cname}: {exc}")

        # Probe unmatched LTI links in this course if no Gradescope link was matched by keyword
        if course_lti_candidates and not any(l["course_id"] == cid for l in gradescope_links):
            for cand_href, cand_name in course_lti_candidates:
                m_id = re.search(r"[?&]id=(\d+)", cand_href)
                if not m_id:
                    continue
                probe_url = f"{moodle_url}/mod/lti/launch.php?id={m_id.group(1)}"
                try:
                    resp = page.request.get(probe_url, timeout=15000)
                    probe_html = resp.text()
                    if re.search(r"lti\.int\.turnitin\.com/launch/gs|gradescope\.com", probe_html, re.I):
                        record_tool_link(tool_specs[1], cid, cname, cand_href, cand_name, is_lti=True, is_direct=False)
                        log(f"[MOODLE] Discovered Gradescope LTI '{cand_name}' in {cname}.")
                        break
                except Exception:
                    pass

    # 5. Check submission status on extra Moodle assignments discovered on course pages
    for extra_item in extra_moodle_assignments:
        try:
            polite_delay(0.6, 1.2)
            page.goto(extra_item["url"], wait_until="domcontentloaded", timeout=30000)
            act_soup = BeautifulSoup(page.content(), "html.parser")
            page_text = " ".join(act_soup.get_text(" ", strip=True).split())
            is_submitted = (
                bool(act_soup.select_one(".submissionstatussubmitted"))
                or "הוגש למתן ציון" in page_text
                or "Submitted for grading" in page_text
                or "100 %" in page_text
                or "100%" in page_text
            )
            extra_item["completed"] = is_submitted
            extra_item["actionable"] = not is_submitted
            if is_submitted:
                extra_item["progress"] = "Submitted / Completed"
                extra_item["due_display"] = f"{extra_item['due_display']} [Completed]"
            else:
                extra_item["progress"] = "Not submitted"
        except Exception:
            extra_item["completed"] = False
            extra_item["progress"] = "Unknown"

    # Save discovered WeBWorK & Gradescope links and extra Moodle assignments to cache
    if webwork_links or gradescope_links:
        AUTH_DIR.mkdir(parents=True, exist_ok=True)
        WW_CACHE_FILE.write_text(
            json.dumps(
                {
                    "updated_at": dt.datetime.now().astimezone().isoformat(),
                    "course_ids": current_course_ids,
                    "webwork_links": webwork_links,
                    "gradescope_links": gradescope_links,
                    "extra_moodle_assignments": extra_moodle_assignments,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

    return courses, moodle_assignments, webwork_links, gradescope_links


HEBREW_MONTHS = {
    "ינואר": 1,
    "פברואר": 2,
    "מרץ": 3,
    "מרס": 3,
    "אפריל": 4,
    "מאי": 5,
    "יוני": 6,
    "יולי": 7,
    "אוגוסט": 8,
    "ספטמבר": 9,
    "אוקטובר": 10,
    "נובמבר": 11,
    "דצמבר": 12,
}


def parse_moodle_activity_dates(dates_text: str) -> tuple[int | None, str | None, str]:
    """
    Parse Moodle course-page activity dates (Hebrew or English), e.g.:
    'נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM'
    Returns (due_timestamp, due_iso, due_display).
    """
    text = " ".join(dates_text.split())
    # Look specifically for the closing/due part first ('מסתיים:', ' לתאריך:', 'Due:', 'Closes:')
    due_part = text
    for marker in ("מסתיים:", "הגשה עד:", "נסגר:", "Due:", "Closes:"):
        if marker in text:
            due_part = text.split(marker, 1)[1].strip()
            break
    else:
        # If there is only 'נפתח:' ('Opened:') and no closing date, return None timestamp
        if "נפתח:" in text or "Opened:" in text:
            return None, None, text

    # Match '<day> <HebrewMonth> <year>, <HH>:<MM> <AM/PM>'
    m_heb = re.search(
        r"(\d{1,2})\s+ב?([א-ת]+)\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})\s*(AM|PM)?",
        due_part,
        re.I,
    )
    if m_heb:
        day_s, month_name, year_s, hour_s, min_s, ampm = m_heb.groups()
        month = HEBREW_MONTHS.get(month_name)
        if month:
            day = int(day_s)
            year = int(year_s)
            hour = int(hour_s)
            minute = int(min_s)
            if ampm:
                if ampm.upper() == "PM" and hour < 12:
                    hour += 12
                elif ampm.upper() == "AM" and hour == 12:
                    hour = 0
            try:
                local_tz = dt.datetime.now().astimezone().tzinfo
                parsed_dt = dt.datetime(year, month, day, hour, minute, tzinfo=local_tz)
                ts = int(parsed_dt.timestamp())
                return ts, parsed_dt.isoformat(), parsed_dt.strftime("%Y-%m-%d %H:%M")
            except ValueError:
                pass

    return None, None, text


def parse_webwork_due_date(
    status_text: str, set_status_attr: str = ""
) -> tuple[int | None, str | None, bool, bool]:
    """
    Parse WeBWorK status strings into (unix_timestamp, iso_string, is_open, is_future).
    Technion WeBWorK uses DD.MM.YYYY @ HH:MM format, e.g.:
      - 'Open. Due 08.11.2026 @ 23:59.'
      - 'ייפתח ב-09.11.2026 @ 06:00.'
    """
    text = " ".join(status_text.split())
    low = text.lower()
    attr_low = (set_status_attr or "").lower()

    is_future = (
        attr_low == "not-open"
        or "ייפתח" in low
        or "יפתח" in low
        or "will open" in low
    )
    is_closed = (
        attr_low == "past-due"
        or low.startswith("closed")
        or "סגור" in low
        or "past due" in low
    )
    is_open = (attr_low in ("open", "reduced")) or (not is_closed and not is_future)

    m = re.search(
        r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\s*(?:@|at|ב-?)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?",
        text,
        re.I,
    )
    if m:
        p1, p2, year_str, hour_str, minute_str, ampm = m.groups()
        year = int(year_str)
        if year < 100:
            year += 2000
        n1, n2 = int(p1), int(p2)
        # Technion WeBWorK uses DD.MM.YYYY (Israeli date order) unless n2 > 12
        if n2 > 12:
            month, day = n1, n2
        else:
            day, month = n1, n2

        hour = int(hour_str)
        minute = int(minute_str)
        if ampm:
            ampm_low = ampm.lower()
            if ampm_low == "pm" and hour < 12:
                hour += 12
            elif ampm_low == "am" and hour == 12:
                hour = 0

        try:
            local_tz = dt.datetime.now().astimezone().tzinfo
            parsed_dt = dt.datetime(year, month, day, hour, minute, tzinfo=local_tz)
            ts = int(parsed_dt.timestamp())
            return ts, parsed_dt.isoformat(), is_open, is_future
        except ValueError:
            pass

    return None, None, is_open, is_future


def parse_webwork_course_page(
    html: str, page_url: str, fallback_course_name: str, include_closed: bool = False
) -> list[dict[str, Any]]:
    """Parse problem sets and due dates from a WeBWorK course HTML page."""
    soup = BeautifulSoup(html, "html.parser")
    results: list[dict[str, Any]] = []

    parsed_url = urlparse(page_url)
    path_parts = [p for p in parsed_url.path.split("/") if p]
    ww_course_id = ""
    if "webwork2" in path_parts:
        idx = path_parts.index("webwork2")
        if idx + 1 < len(path_parts):
            ww_course_id = path_parts[idx + 1]

    # Prefer clean page title from WeBWorK if fallback is missing
    page_title_el = soup.select_one("#page-title")
    ww_page_title = page_title_el.get_text(" ", strip=True) if page_title_el else ""
    course_label = fallback_course_name or ww_page_title or ww_course_id or "WeBWorK"
    if ww_course_id and ww_course_id not in course_label:
        course_label = f"{course_label} ({ww_course_id})"

    seen_sets: set[str] = set()
    now_ts = int(time.time())

    # Strategy 1: WeBWorK 2.21+ Bootstrap 5 theme (#set-list-container li.list-group-item)
    for li in soup.select("#set-list-container li.list-group-item, ol.list-group li.list-group-item, ul.list-group li.list-group-item"):
        set_status_attr = (li.get("data-set-status") or "").strip()

        # Find the primary set link or span inside `div[dir="ltr"]` or `.fw-bold`
        name_el = None
        set_href = None
        for a_tag in li.find_all("a", href=True):
            href = a_tag["href"]
            if "hardcopy" in href or "grades" in href or "options" in href or "logout" in href:
                continue
            name_el = a_tag
            set_href = href
            break

        if name_el is None:
            name_el = li.select_one("div[dir='ltr'], .fw-bold")

        if name_el is None:
            continue

        set_name = " ".join(name_el.get_text(" ", strip=True).split())
        if not set_name or set_name in seen_sets:
            continue

        # Collect status text from `.font-sm` divs
        font_sm_texts = [
            " ".join(d.get_text(" ", strip=True).split())
            for d in li.select(".font-sm")
            if d.get_text(strip=True)
        ]
        if font_sm_texts:
            status_text = " | ".join(font_sm_texts)
        else:
            full_text = " ".join(li.get_text(" ", strip=True).split())
            status_text = full_text.replace(set_name, "", 1).strip(" -|:")

        due_ts, due_iso, is_open, is_future = parse_webwork_due_date(
            status_text, set_status_attr=set_status_attr
        )

        # Include all open/reduced sets; also include future sets opening within 7 days (or all if include_closed)
        opens_soon = is_future and due_ts is not None and (due_ts - now_ts) <= 7 * 86400
        if not is_open and not opens_soon and not include_closed:
            continue

        seen_sets.add(set_name)
        if is_future:
            due_display = (
                f"Opens {dt.datetime.fromtimestamp(due_ts).strftime('%Y-%m-%d %H:%M')}"
                if due_ts
                else status_text
            )
            status_label = f"Future ({status_text})"
        else:
            due_display = (
                dt.datetime.fromtimestamp(due_ts).strftime("%Y-%m-%d %H:%M")
                if due_ts
                else status_text
            )
            status_label = status_text

        results.append(
            {
                "source": "WeBWorK",
                "course_id": ww_course_id,
                "course_name": course_label,
                "title": set_name,
                "event_name": status_text,
                "module": "webwork_set",
                "due_timestamp": due_ts,
                "due_iso": due_iso,
                "due_display": due_display,
                "overdue": False,
                "actionable": is_open,
                "status": status_label,
                "url": urljoin(page_url, set_href) if set_href else page_url,
            }
        )

    # Strategy 2: Classic WeBWorK 2 table rows fallback
    if not results:
        for tr in soup.find_all("tr"):
            cells = tr.find_all(["td", "th"])
            if len(cells) < 2:
                continue
            set_link = None
            for a_tag in tr.find_all("a", href=True):
                href = a_tag["href"]
                if any(
                    skip in href
                    for skip in (
                        "hardcopy",
                        "grades",
                        "options",
                        "logout",
                        "instructor",
                        "achievements",
                    )
                ):
                    continue
                set_link = a_tag
                break

            if not set_link:
                continue

            set_name = " ".join(set_link.get_text(" ", strip=True).split())
            if not set_name or set_name.lower() in (
                "set name",
                "name",
                "homework sets",
                "problem sets",
            ):
                continue

            full_url = urljoin(page_url, set_link["href"])
            if set_name in seen_sets:
                continue

            other_texts = []
            for c in cells:
                if set_link in c.descendants or c == set_link:
                    continue
                t = " ".join(c.get_text(" ", strip=True).split())
                if t:
                    other_texts.append(t)

            status_text = " | ".join(other_texts)
            if not status_text:
                continue

            due_ts, due_iso, is_open, is_future = parse_webwork_due_date(status_text)
            if not is_open and not include_closed:
                continue

            seen_sets.add(set_name)
            results.append(
                {
                    "source": "WeBWorK",
                    "course_id": ww_course_id,
                    "course_name": course_label,
                    "title": set_name,
                    "event_name": status_text,
                    "module": "webwork_set",
                    "due_timestamp": due_ts,
                    "due_iso": due_iso,
                    "due_display": (
                        dt.datetime.fromtimestamp(due_ts).strftime("%Y-%m-%d %H:%M")
                        if due_ts
                        else status_text
                    ),
                    "overdue": False,
                    "actionable": is_open,
                    "status": status_text,
                    "url": full_url,
                }
            )

    return results


def parse_webwork_grades_page(html: str) -> dict[str, dict[str, Any]]:
    """
    Parse a WeBWorK `/grades` page to extract completion percentage and score per set.
    Returns {set_name: {"percent": "100%", "score": "Score: 10 out of 10", "completed": True}}.
    """
    soup = BeautifulSoup(html, "html.parser")
    grades_by_set: dict[str, dict[str, Any]] = {}

    for item in soup.select(".grade-item"):
        title_el = item.select_one(".grade-item-title a, .grade-item-title h3")
        if not title_el:
            continue
        set_name = " ".join(title_el.get_text(" ", strip=True).split())
        if not set_name:
            continue

        pct_el = item.select_one(".display-grade, .grade-item-percent")
        pct_str = " ".join(pct_el.get_text(" ", strip=True).split()) if pct_el else ""

        cap_el = item.select_one("table.problem-table caption")
        score_str = " ".join(cap_el.get_text(" ", strip=True).split()) if cap_el else ""

        completed = pct_str.strip() == "100%"
        grades_by_set[set_name] = {
            "percent": pct_str,
            "score": score_str,
            "completed": completed,
        }

    return grades_by_set


def fetch_webwork_assignments(
    page: Page,
    webwork_base_url: str,
    discovered_links: list[dict[str, Any]],
    extra_courses: list[str],
    email: str,
    include_closed: bool = False,
) -> list[dict[str, Any]]:
    """Navigate to discovered WeBWorK links (via Moodle LTI or direct URL) and scrape sets."""
    all_sets: list[dict[str, Any]] = []
    visited_ww_courses: set[str] = set()

    links_to_check = list(discovered_links)
    for raw_c in extra_courses:
        c = raw_c.strip()
        if not c:
            continue
        if c.startswith("http://") or c.startswith("https://"):
            url = c
        else:
            url = f"{webwork_base_url.rstrip('/')}/{c}?effectiveUser={email}"
        links_to_check.append(
            {
                "course_id": c,
                "course_name": f"WeBWorK {c}",
                "link_text": c,
                "url": url,
                "type": "env",
            }
        )

    for idx, item in enumerate(links_to_check):
        if idx > 0:
            polite_delay(1.0, 2.0)

        target_url = item.get("launch_url") or item["url"]
        cname = item.get("course_name", "WeBWorK")
        link_text = item.get("link_text", "")
        log(f"[WEBWORK] Opening '{link_text}' in {cname}...")

        try:
            page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
            time.sleep(2.0)

            if "mod/lti/launch.php" in page.url:
                try:
                    page.wait_for_url(lambda u: "mod/lti/launch.php" not in u, timeout=10000)
                except Exception:
                    pass

            current_url = page.url
            html = page.content()

            if "webwork" not in current_url.lower():
                for frame in page.frames:
                    if "webwork" in frame.url.lower():
                        current_url = frame.url
                        html = frame.content()
                        break

            if "webwork" not in current_url.lower():
                continue

            parsed = urlparse(current_url)
            parts = [p for p in parsed.path.split("/") if p]
            ww_course_key = parts[1] if len(parts) >= 2 and parts[0] == "webwork2" else parsed.path

            if len(parts) >= 3 and parts[0] == "webwork2":
                course_root = f"{parsed.scheme}://{parsed.netloc}/webwork2/{parts[1]}/"
                if parsed.query:
                    course_root = f"{course_root}?{parsed.query}"
                if ww_course_key not in visited_ww_courses:
                    log(f"[WEBWORK] Navigating to WeBWorK course root: {course_root}")
                    polite_delay(0.8, 1.5)
                    page.goto(course_root, wait_until="domcontentloaded", timeout=30000)
                    time.sleep(1.5)
                    current_url = page.url
                    html = page.content()

            if ww_course_key in visited_ww_courses:
                continue
            visited_ww_courses.add(ww_course_key)

            sets = parse_webwork_course_page(
                html, current_url, fallback_course_name=cname, include_closed=include_closed
            )

            # Also check the course `/grades` page to attach completion % and score per set
            try:
                grades_url = f"{parsed.scheme}://{parsed.netloc}/webwork2/{ww_course_key}/grades"
                if parsed.query:
                    grades_url = f"{grades_url}?{parsed.query}"
                polite_delay(0.5, 1.0)
                page.goto(grades_url, wait_until="domcontentloaded", timeout=30000)
                time.sleep(1.0)
                grades_map = parse_webwork_grades_page(page.content())
                for s in sets:
                    g = grades_map.get(s["title"])
                    if g:
                        s["progress"] = (
                            f"{g['percent']} ({g['score'].replace('Score: ', '')})"
                            if g.get("score")
                            else g.get("percent", "")
                        )
                        s["completed"] = bool(g.get("completed"))
                        if s["completed"]:
                            s["due_display"] = f"{s['due_display']} [Completed: {s['progress']}]"
                        elif s.get("progress"):
                            s["due_display"] = f"{s['due_display']} [{s['progress']}]"
            except Exception as exc:
                log(f"[WEBWORK] Warning: could not fetch grades for {ww_course_key}: {exc}")

            log(f"[WEBWORK] Found {len(sets)} problem set(s) in {cname} ({ww_course_key}).")
            all_sets.extend(sets)

        except Exception as exc:
            log(f"[WEBWORK] Warning: failed to inspect {target_url}: {exc}")

    return all_sets


def _parse_iso_ts(iso_str: str | None) -> int | None:
    if not iso_str:
        return None
    try:
        normalized = iso_str.strip().replace("Z", "+00:00")
        return int(dt.datetime.fromisoformat(normalized).timestamp())
    except Exception:
        return None


def parse_gradescope_course_page(
    html: str,
    page_url: str,
    course_name: str = "",
    course_id: Any = None,
    launch_url: str | None = None,
    include_closed: bool = False,
) -> list[dict[str, Any]]:
    """Parse a Gradescope student course page into normalized assignment dicts."""
    soup = BeautifulSoup(html or "", "html.parser")
    now_ts = int(dt.datetime.now(dt.timezone.utc).timestamp())

    m_cid = re.search(r"/courses/(\d+)", page_url or "")
    gs_course_id = m_cid.group(1) if m_cid else None
    base_course_url = (
        urljoin(page_url, f"/courses/{gs_course_id}") if gs_course_id else page_url
    )

    tbody = soup.find("tbody")
    rows = (tbody or soup).find_all("tr", attrs={"role": "row"})

    results: list[dict[str, Any]] = []
    for row in rows:
        if row.select_one(".dropzonePreview--fileNameHeader"):
            continue
        cells = row.find_all(["th", "td"], recursive=False)
        if len(cells) < 2:
            continue

        col0 = cells[0]
        col1 = cells[1]
        col2 = cells[2] if len(cells) > 2 else None

        title = col0.get_text(" ", strip=True)
        if not title or re.search(r"\bsandbox\b", title, re.IGNORECASE):
            continue

        assign_url = base_course_url
        a_tag = col0.find("a", href=True)
        btn_tag = col0.find("button", attrs={"data-assignment-id": True})
        if a_tag:
            assign_url = urljoin(page_url, a_tag["href"].strip())
        elif btn_tag and gs_course_id:
            assign_id = btn_tag["data-assignment-id"].strip()
            assign_url = urljoin(page_url, f"/courses/{gs_course_id}/assignments/{assign_id}")

        start_ts: int | None = None
        due_ts: int | None = None
        if col2 is not None:
            rel_el = col2.select_one("time.submissionTimeChart--releaseDate")
            if rel_el and rel_el.get("datetime"):
                start_ts = _parse_iso_ts(rel_el["datetime"])
            due_els = col2.select("time.submissionTimeChart--dueDate")
            if due_els and due_els[0].get("datetime"):
                due_ts = _parse_iso_ts(due_els[0]["datetime"])

        raw_status = col1.get_text(" ", strip=True)
        grade_match = re.search(r"(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)", raw_status)
        completed = False
        progress = "Not Submitted"
        if grade_match:
            completed = True
            progress = f"{grade_match.group(1)} / {grade_match.group(2)}"
        elif re.search(r"submitted|graded|complete", raw_status, re.I) and not re.search(
            r"no\s+submission|unsubmitted|not\s+submitted", raw_status, re.I
        ):
            completed = True
            progress = "Submitted"
        elif raw_status:
            progress = raw_status

        open_state = "open"
        if start_ts and now_ts < start_ts:
            open_state = "not_open"
        elif due_ts and now_ts > due_ts:
            open_state = "closed"

        if not include_closed and open_state == "closed":
            continue

        due_iso = (
            dt.datetime.fromtimestamp(due_ts, tz=dt.timezone.utc).astimezone().isoformat()
            if due_ts
            else None
        )
        due_display = (
            dt.datetime.fromtimestamp(due_ts, tz=dt.timezone.utc)
            .astimezone()
            .strftime("%Y-%m-%d %H:%M")
            if due_ts
            else progress
        )

        results.append(
            {
                "source": "Gradescope",
                "course_id": course_id,
                "gradescope_course_id": gs_course_id,
                "course_name": course_name,
                "title": title,
                "open_state": open_state,
                "start_timestamp": start_ts,
                "due_timestamp": due_ts,
                "due_iso": due_iso,
                "due_display": due_display,
                "completed": completed,
                "progress": progress,
                "raw_status": raw_status,
                "url": assign_url,
                "launch_url": launch_url or base_course_url,
            }
        )

    return results


def fetch_gradescope_assignments(
    page: Page,
    gs_links: list[dict[str, Any]],
    include_closed: bool = False,
) -> list[dict[str, Any]]:
    """Follow each discovered Gradescope link from Moodle (LTI 1.3 or direct) and extract tasks."""
    if not gs_links:
        return []

    all_tasks: list[dict[str, Any]] = []
    seen_gs_courses: set[str] = set()

    for idx, link in enumerate(gs_links):
        if idx > 0:
            polite_delay(1.0, 2.0)

        cname = link.get("course_name", "")
        cid = link.get("course_id")
        target_url = link.get("launch_url") or link.get("url")
        if not target_url:
            continue

        log(f"[GRADESCOPE] Opening {cname} via {target_url}...")
        try:
            resp = page.request.get(target_url, timeout=30000)
            current_url = resp.url
            current_html = resp.text()

            for _ in range(8):
                if (
                    "assignments-student-table" in current_html
                    or "submissionTimeChart" in current_html
                    or re.search(r"gradescope\.com/courses/\d+", current_url, re.I)
                ):
                    break

                soup_hop = BeautifulSoup(current_html, "html.parser")
                form = soup_hop.find("form", attrs={"action": True})
                if form:
                    action_url = urljoin(current_url, form["action"])
                    form_data = {
                        inp["name"]: inp.get("value", "")
                        for inp in form.find_all("input", attrs={"name": True})
                    }
                    resp = page.request.post(action_url, form=form_data, timeout=30000)
                    current_url = resp.url
                    current_html = resp.text()
                    continue

                m_redir = re.search(
                    r'let\s+redirect_url\s*=\s*new\s+URL\(\s*"([^"]+)"\s*\)',
                    current_html,
                )
                if m_redir:
                    next_url = json.loads(f'"{m_redir.group(1)}"')
                    resp = page.request.get(next_url, timeout=30000)
                    current_url = resp.url
                    current_html = resp.text()
                    continue

                break

            m_sub = re.match(r"^(https?://[^/]+/courses/\d+)/assignments/", current_url)
            if m_sub and "assignments-student-table" not in current_html:
                resp = page.request.get(m_sub.group(1), timeout=30000)
                current_url = resp.url
                current_html = resp.text()

            if "gradescope.com" not in current_url.lower():
                log(f"[GRADESCOPE] Warning: did not reach gradescope.com for {cname} (landed on {current_url}).")
                continue

            m_cid = re.search(r"/courses/(\d+)", current_url)
            gs_cid = m_cid.group(1) if m_cid else current_url
            if gs_cid in seen_gs_courses:
                continue
            seen_gs_courses.add(gs_cid)

            tasks = parse_gradescope_course_page(
                current_html,
                current_url,
                course_name=cname,
                course_id=cid,
                launch_url=link.get("url") or target_url,
                include_closed=include_closed,
            )
            log(f"[GRADESCOPE] Found {len(tasks)} assignment(s) in {cname}.")
            all_tasks.extend(tasks)
        except Exception as exc:
            log(f"[GRADESCOPE] Warning: failed to inspect {target_url}: {exc}")

    return all_tasks


def format_summary_table(items: list[dict[str, Any]]) -> str:
    """Format assignments into a clean human-readable markdown summary."""
    if not items:
        return "No upcoming assignments or open WeBWorK sets found."

    lines = [
        "| Source | Course | Assignment / Set | Due Date / Status | Link |",
        "| :--- | :--- | :--- | :--- | :--- |",
    ]
    for item in items:
        src = item.get("source", "")
        course = (item.get("course_name") or "").replace("|", "-")
        title = (item.get("title") or "").replace("|", "-")
        due = (item.get("due_display") or item.get("status") or "").replace("|", "-")
        url = item.get("url") or ""
        link_md = f"[Open]({url})" if url else "-"
        lines.append(f"| **{src}** | {course} | {title} | {due} | {link_md} |")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Fetch upcoming assignments from Technion Moodle and WeBWorK."
    )
    parser.add_argument(
        "--include-closed",
        action="store_true",
        help="Include closed or past-due assignments and WeBWorK problem sets.",
    )
    parser.add_argument(
        "--refresh-courses",
        action="store_true",
        help="Re-scan all Moodle course pages for WeBWorK links even if cached.",
    )
    parser.add_argument(
        "--headed",
        action="store_true",
        help="Launch the browser in visible (headed) mode.",
    )
    parser.add_argument(
        "--force-login",
        action="store_true",
        help="Bypass the 60s SSO login cooldown (still blocks known-failed passwords).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="Path to write JSON output (default: output/assignments.json).",
    )
    args = parser.parse_args()

    load_dotenv(ENV_FILE)
    email = (os.getenv("TECHNION_EMAIL") or os.getenv("TECHNION_USERNAME") or "").strip()
    password = os.getenv("TECHNION_PASSWORD") or ""
    moodle_url = (os.getenv("MOODLE_URL") or "https://moodle26.technion.ac.il").rstrip("/")
    webwork_url = (os.getenv("WEBWORK_URL") or "https://webwork.technion.ac.il/webwork2").rstrip("/")
    extra_ww_courses = [
        c.strip() for c in (os.getenv("WEBWORK_COURSES") or "").split(",") if c.strip()
    ]

    if not email:
        log("[ERROR] TECHNION_EMAIL is not set in .env! Please configure .env first.")
        return 1

    with sync_playwright() as p:
        context = launch_persistent_browser(p, headed=args.headed)
        page = context.pages[0] if context.pages else context.new_page()

        try:
            perform_sso_login(
                page, moodle_url, email, password, force_login=args.force_login
            )
            save_session_cookies(context)
            courses, moodle_assignments, ww_links, gs_links = fetch_moodle_data(
                page,
                moodle_url,
                include_closed=args.include_closed,
                refresh_courses=args.refresh_courses,
            )
            ww_assignments = fetch_webwork_assignments(
                page,
                webwork_url,
                ww_links,
                extra_ww_courses,
                email,
                include_closed=args.include_closed,
            )
            gs_assignments = fetch_gradescope_assignments(
                page,
                gs_links,
                include_closed=args.include_closed,
            )
            save_session_cookies(context)
        finally:
            context.close()

    all_assignments = moodle_assignments + ww_assignments + gs_assignments
    all_assignments.sort(
        key=lambda x: (
            x.get("due_timestamp") is None,
            x.get("due_timestamp") or 0,
            x.get("title") or "",
        )
    )

    report = {
        "fetched_at": dt.datetime.now().astimezone().isoformat(),
        "user": email,
        "courses_scanned": len(courses),
        "webwork_links_found": len(ww_links),
        "gradescope_links_found": len(gs_links),
        "total_assignments": len(all_assignments),
        "moodle_count": len(moodle_assignments),
        "webwork_count": len(ww_assignments),
        "gradescope_count": len(gs_assignments),
        "assignments": all_assignments,
    }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    log(f"\n[DONE] Saved {len(all_assignments)} assignment(s) to {args.output}\n")
    log("### Upcoming Assignments Summary\n")
    log(format_summary_table(all_assignments))
    return 0


if __name__ == "__main__":
    sys.exit(main())
