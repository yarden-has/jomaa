import json
import sys
from pathlib import Path
from playwright.sync_api import Route, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
INDEX_HTML = ROOT / "public" / "index.html"


def launch_test_chromium(p):
    if sys.platform != "win32":
        return p.chromium.launch(headless=True)
    try:
        return p.chromium.launch(channel="msedge", headless=True)
    except Exception:
        return p.chromium.launch(headless=True)


def test_frontend_desktop_and_mobile():
    assert INDEX_HTML.exists(), f"Missing {INDEX_HTML}"

    mock_moodle_payload = {
        "courses": [
            {"id": 601, "course_key": "01040012", "fullname": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012"},
            {"id": 615, "course_key": "01040064", "fullname": "אלגברה 1מ1 - חורף - 01040064"},
        ],
        "assignments": [
            {
                "id": "moodle:95198",
                "source": "Moodle",
                "course_key": "01040012",
                "moodle_course_id": 601,
                "webwork_course_id": None,
                "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
                "title": "תרגיל פתוח 1 — גבולות",
                "module": "assign",
                "open_state": "open",
                "start_timestamp": 1793664000,
                "start_iso": "2026-11-03T00:00:00+02:00",
                "due_timestamp": 1794866340,
                "due_iso": "2026-11-16T23:59:00+02:00",
                "completed": False,
                "overdue": False,
                "progress_text": "פתוח להגשה",
                "raw_status": "Open",
                "url": "https://moodle26.technion.ac.il/mod/assign/view.php?id=95198",
            },
            {
                "id": "moodle:29806",
                "source": "Moodle",
                "course_key": "01040064",
                "moodle_course_id": 615,
                "webwork_course_id": None,
                "course_name": "אלגברה 1מ1 - חורף - 01040064",
                "title": 'גיליון 1 — מספרים מרוכבים <img src=x onerror="window.__xss=1"> & x < y',
                "module": "assign",
                "open_state": "open",
                "start_timestamp": 1793772000,
                "start_iso": "2026-11-04T08:00:00+02:00",
                "due_timestamp": 1795211940,
                "due_iso": "2026-11-20T23:59:00+02:00",
                "completed": True,
                "overdue": False,
                "progress_text": "הושלם (הוגש)",
                "raw_status": "Submitted",
                "url": "https://moodle26.technion.ac.il/mod/assign/view.php?id=29806",
            },
        ],
        "webworkLinks": [
            {
                "course_id": 601,
                "course_key": "01040012",
                "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
                "url": "https://moodle26.technion.ac.il/mod/lti/view.php?id=68545",
                "launch_url": "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545",
                "type": "lti",
            }
        ],
        "gradescopeLinks": [
            {
                "course_id": 615,
                "course_key": "01040064",
                "course_name": "אלגברה 1מ1 - חורף - 01040064",
                "url": "https://moodle26.technion.ac.il/mod/lti/view.php?id=88123",
                "launch_url": "https://moodle26.technion.ac.il/mod/lti/launch.php?id=88123",
                "type": "lti",
            }
        ],
        "cookies": [{"name": "MoodleSession", "value": "valid123", "domain": "moodle26.technion.ac.il", "path": "/"}],
    }

    mock_gs_payload = {
        "assignments": [
            {
                "id": "gradescope:777111:1001",
                "source": "Gradescope",
                "course_key": "01040064",
                "moodle_course_id": 615,
                "webwork_course_id": None,
                "gradescope_course_id": "777111",
                "course_name": "אלגברה 1מ1 - חורף - 01040064",
                "title": "GS-HW1",
                "module": "gradescope_assignment",
                "open_state": "open",
                "start_timestamp": 1793664000,
                "start_iso": "2026-11-03T00:00:00+02:00",
                "due_timestamp": 1795000000,
                "due_iso": "2026-11-18T11:06:40+02:00",
                "completed": False,
                "overdue": False,
                "progress_text": "פתוח להגשה",
                "raw_status": "No Submission",
                "url": "https://www.gradescope.com/courses/777111/assignments/1001",
                "launch_url": None,
            },
            {
                "id": "gradescope:777111:1003",
                "source": "Gradescope",
                "course_key": "01040064",
                "moodle_course_id": 615,
                "webwork_course_id": None,
                "gradescope_course_id": "777111",
                "course_name": "אלגברה 1מ1 - חורף - 01040064",
                "title": "Sandbox",
                "module": "gradescope_assignment",
                "open_state": "open",
                "start_timestamp": 1793664000,
                "start_iso": "2026-11-03T00:00:00+02:00",
                "due_timestamp": 1796000000,
                "due_iso": "2026-11-30T00:00:00+02:00",
                "completed": False,
                "overdue": False,
                "progress_text": "פתוח להגשה",
                "raw_status": "No Submission",
                "url": "https://www.gradescope.com/courses/777111/assignments/1003",
                "launch_url": None,
            },
        ],
        "cookies": [
            *mock_moodle_payload["cookies"],
            {"name": "_gradescope_session", "value": "gs_sess_ok", "domain": "www.gradescope.com", "path": "/"},
        ],
    }

    mock_ww_payload = {
        "assignments": [
            {
                "id": "webwork:01040012_2627a:HW00",
                "source": "WeBWorK",
                "course_key": "01040012",
                "moodle_course_id": 601,
                "webwork_course_id": "01040012_2627a",
                "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
                "title": "HW00 - Past Due Completed",
                "module": "webwork_set",
                "open_state": "open",
                "start_timestamp": 1700000000,
                "start_iso": "2023-11-14T22:13:20+02:00",
                "due_timestamp": 1700500000,
                "due_iso": "2023-11-20T17:06:40+02:00",
                "completed": True,
                "overdue": False,
                "progress_text": "הושלם — 100% (10 out of 10)",
                "raw_status": "Closed",
                "url": "https://webwork.technion.ac.il/webwork2/01040012_2627a/HW00",
                "launch_url": "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545",
            },
            {
                "id": "webwork:01040012_2627a:HW01",
                "source": "WeBWorK",
                "course_key": "01040012",
                "moodle_course_id": 601,
                "webwork_course_id": "01040012_2627a",
                "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
                "title": "HW01",
                "module": "webwork_set",
                "open_state": "open",
                "start_timestamp": 1793505600,
                "start_iso": "2026-11-01T06:00:00+02:00",
                "due_timestamp": 1794780000,
                "due_iso": "2026-11-15T23:59:00+02:00",
                "completed": True,
                "overdue": False,
                "progress_text": "הושלם — 100% (10 out of 10)",
                "raw_status": "Open",
                "url": "https://webwork.technion.ac.il/webwork2/01040012_2627a/HW01",
                "launch_url": "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545",
            },
            {
                "id": "webwork:01040012_2627a:HW10",
                "source": "WeBWorK",
                "course_key": "01040012",
                "moodle_course_id": 601,
                "webwork_course_id": "01040012_2627a",
                "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
                "title": "HW10",
                "module": "webwork_set",
                "open_state": "not_open",
                "start_timestamp": 1796579200,
                "start_iso": "2026-12-06T06:00:00+02:00",
                "due_timestamp": None,
                "due_iso": None,
                "completed": False,
                "overdue": False,
                "progress_text": "טרם נפתח",
                "raw_status": "ייפתח ב-06.12.2026 @ 06:00.",
                "url": "https://webwork.technion.ac.il/webwork2/01040012_2627a/HW10",
                "launch_url": "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545",
            },
            {
                "id": "webwork:01040012_2627a:HW2",
                "source": "WeBWorK",
                "course_key": "01040012",
                "moodle_course_id": 601,
                "webwork_course_id": "01040012_2627a",
                "course_name": "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
                "title": "HW2",
                "module": "webwork_set",
                "open_state": "not_open",
                "start_timestamp": 1795579200,
                "start_iso": "2026-11-25T06:00:00+02:00",
                "due_timestamp": None,
                "due_iso": None,
                "completed": False,
                "overdue": False,
                "progress_text": "טרם נפתח",
                "raw_status": "ייפתח ב-25.11.2026 @ 06:00.",
                "url": "https://webwork.technion.ac.il/webwork2/01040012_2627a/HW2",
                "launch_url": "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545",
            },
        ],
        "cookies": mock_moodle_payload["cookies"],
    }

    auth_poll_calls = {"count": 0}

    with sync_playwright() as p:
        browser = launch_test_chromium(p)

        # 1. Desktop Viewport Verification (1360x900)
        page = browser.new_page(viewport={"width": 1360, "height": 900}, timezone_id="Asia/Jerusalem")
        page.add_init_script("""
            (() => {
                const realNow = Date.now.bind(Date);
                const realStart = realNow();
                const baseMs = 1794650000000; // 2026-11-14T09:53:20Z so Nov 2026 mock due dates stay within 7d
                Date.now = () => baseMs + (realNow() - realStart);
            })();
        """)

        def handle_route(route: Route):
            url = route.request.url
            path_only = url.split("?", 1)[0]
            if path_only.endswith("/public/") or path_only.endswith("/index.html"):
                route.fulfill(status=200, content_type="text/html; charset=utf-8", body=INDEX_HTML.read_text(encoding="utf-8"))
            elif path_only.endswith("/styles.css"):
                route.fulfill(status=200, content_type="text/css; charset=utf-8", body=(ROOT / "public" / "styles.css").read_text(encoding="utf-8"))
            elif path_only.endswith("/app.js"):
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=(ROOT / "public" / "app.js").read_text(encoding="utf-8"))
            elif "/api/moodle" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(mock_moodle_payload))
            elif "/api/webwork" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(mock_ww_payload))
            elif "/api/gradescope" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(mock_gs_payload))
            elif "/api/auth" in url:
                if route.request.method == "GET":
                    auth_poll_calls["count"] += 1
                    if auth_poll_calls["count"] == 1:
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({"status": "pending"}),
                        )
                    else:
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({"status": "completed", "cookies": mock_moodle_payload["cookies"]}),
                        )
                else:
                    sse_body = (
                        'data: {"type":"2FA_REQUIRED","mode":"number_match","code":"42","timeoutSeconds":40,"attemptId":"att-test"}\n\n'
                        'data: {"type":"SUCCESS","cookies":[{"name":"MoodleSession","value":"valid123","domain":"moodle26.technion.ac.il","path":"/"}]}\n\n'
                    )
                    route.fulfill(status=200, content_type="text/event-stream", body=sse_body)
            else:
                route.continue_()

        page.route("**/*", handle_route)
        page.goto("http://localhost:3000/index.html", wait_until="domcontentloaded")

        # Configure optional Gradescope password via Auth Modal before syncing
        page.locator("#openAuthModalBtn").click()
        page.wait_for_selector('#authModal[data-open="true"]', timeout=5000)
        assert page.locator("#gradescopePasswordInput").get_attribute("required") is None
        assert page.locator("#gradescopePasswordInput").get_attribute("dir") == "ltr"
        page.locator("#techEmailInput").fill("student@campus.technion.ac.il")
        page.locator("#techPasswordInput").fill("moodlepass")
        page.locator("#gradescopePasswordInput").fill("gspass123")
        page.locator("#submitAuthBtn").click()
        page.wait_for_selector(".course-card", timeout=5000)

        course_cards = page.locator(".course-card")
        # Verify DEFAULT filter ('open_incomplete' / פתוחות) ONLY displays open tasks without a submission (תרגיל פתוח 1, GS-HW1),
        # hiding tasks with a submission (HW00, HW01, גיליון 1), tasks not open yet (HW2, HW10), and Sandbox
        assert course_cards.count() == 2
        assert course_cards.nth(0).get_attribute("data-expanded") == "true"
        calc_rows = course_cards.nth(0).locator(".task-table tbody tr")
        assert calc_rows.count() == 1
        default_calc_text = course_cards.nth(0).inner_text()
        assert "תרגיל פתוח 1" in default_calc_text
        assert "HW01" not in default_calc_text
        assert "HW00" not in default_calc_text
        assert "HW2" not in default_calc_text
        assert "HW10" not in default_calc_text
        default_alg_text = course_cards.nth(1).inner_text()
        assert "GS-HW1" in default_alg_text
        assert "Gradescope" in default_alg_text
        assert "Sandbox" not in default_alg_text

        # Verify 'תאריך פתיחה' (open date) has been completely removed from table headers, sort options, and mobile cards
        assert "תאריך פתיחה" not in page.locator("#coursesContainer").inner_text()
        assert course_cards.nth(0).locator(".task-table thead th").count() == 4
        assert course_cards.nth(0).locator('.course-sort-select option[value="start"]').count() == 0

        # Verify 'completed' chip displays submitted tasks (including active ones with future due dates like HW01 and גיליון 1)
        page.locator('.chip[data-chip="completed"]').click()
        assert course_cards.count() == 2
        alg_text = course_cards.nth(1).inner_text()
        assert '<img src=x onerror="window.__xss=1"> & x < y' in alg_text
        assert "20/11/2026 23:59" in alg_text

        # Switch to 'all' chip to verify all 5 Calculus tasks (HW00, HW01, תרגיל פתוח 1, HW2, HW10) and both expanded course cards
        page.locator('.chip[data-chip="all"]').click()
        assert course_cards.count() == 2
        assert course_cards.nth(0).get_attribute("data-expanded") == "true"
        assert course_cards.nth(1).get_attribute("data-expanded") == "true"
        assert calc_rows.count() == 5

        # Verify default sort is End Date ('due' asc) -> HW00 (2023), HW01 (15/11), תרגיל פתוח 1 (16/11), and null due dates last with natural tie-breaker (HW2 before HW10!)
        assert "HW00" in calc_rows.nth(0).inner_text()
        assert "HW01" in calc_rows.nth(1).inner_text()
        assert "HW2" in calc_rows.nth(3).inner_text()
        assert "HW10" in calc_rows.nth(4).inner_text()
        assert "טרם נפתח" in calc_rows.nth(3).inner_text()

        # Verify natural numeric sorting by Name ('title' asc) -> HW00 before HW01 before HW2 before HW10!
        course_cards.nth(0).locator(".course-sort-select").select_option("title")
        row_texts = [calc_rows.nth(i).inner_text() for i in range(calc_rows.count())]
        idx_hw00 = next(i for i, txt in enumerate(row_texts) if "HW00" in txt)
        idx_hw01 = next(i for i, txt in enumerate(row_texts) if "HW01" in txt)
        idx_hw2 = next(i for i, txt in enumerate(row_texts) if "HW2" in txt)
        idx_hw10 = next(i for i, txt in enumerate(row_texts) if "HW10" in txt)
        assert idx_hw00 < idx_hw01 < idx_hw2 < idx_hw10, f"Expected HW00 < HW01 < HW2 < HW10, got: {row_texts}"

        # Verify per-course sorting by Status ('status' asc -> Open incomplete first, then Not Open, then Completed)
        course_cards.nth(0).locator(".course-sort-select").select_option("status")
        assert "תרגיל פתוח 1" in calc_rows.nth(0).inner_text()
        assert "HW2" in calc_rows.nth(1).inner_text()
        assert "HW10" in calc_rows.nth(2).inner_text()
        assert "HW00" in calc_rows.nth(3).inner_text()
        assert "HW01" in calc_rows.nth(4).inner_text()

        # Verify Review Focus #5: sorting by 'due' in DESCENDING order still keeps null due_timestamp (HW2, HW10) last!
        course_cards.nth(0).locator(".course-sort-select").select_option("due")
        course_cards.nth(0).locator(".course-sort-dir-btn").click()
        assert "תרגיל פתוח 1" in calc_rows.nth(0).inner_text()
        assert "HW01" in calc_rows.nth(1).inner_text()
        assert "HW00" in calc_rows.nth(2).inner_text()
        assert "HW2" in calc_rows.nth(3).inner_text()
        assert "HW10" in calc_rows.nth(4).inner_text()

        # Verify status chip filtering ('not_open' -> HW2 and HW10 remain)
        page.locator('.chip[data-chip="not_open"]').click()
        assert page.locator(".course-card").count() == 1
        assert page.locator(".task-table tbody tr").count() == 2
        assert "HW2" in page.locator(".task-table tbody tr").first.inner_text()

        # Switch to 'all' for multi-select course filter test
        page.locator('.chip[data-chip="all"]').click()
        assert page.locator(".course-card").count() == 2
        assert page.evaluate("() => window.__xss || null") is None

        # Verify Multi-Select Course Filter (#courseFilterBtn + #courseFilterMenu)
        page.locator("#courseFilterBtn").click()
        assert page.locator("#courseFilterMenu").is_visible() is True
        # Uncheck Calculus 1t (01040012) -> only Algebra 1m1 (01040064) should be displayed
        page.locator('#courseFilterMenu input[data-course-opt="01040012"]').uncheck()
        assert page.locator(".course-card").count() == 1
        assert page.locator(".course-card").first.get_attribute("data-course-key") == "01040064"
        # Click "בחר הכל" -> both courses displayed again
        page.locator("#courseSelectAllBtn").click()
        assert page.locator(".course-card").count() == 2
        # Close menu
        page.locator("#courseFilterBtn").click()

        # Verify filter preferences persist across page reloads
        page.locator("#dueFilter").select_option("14d")
        page.locator("#courseFilterBtn").click()
        page.locator('#courseFilterMenu input[data-course-opt="01040012"]').uncheck()
        assert page.locator(".course-card").count() == 1
        page.reload(wait_until="domcontentloaded")
        assert page.locator(".course-card").count() == 1
        assert page.locator(".course-card").first.get_attribute("data-course-key") == "01040064"
        assert page.locator('.chip[data-chip="all"]').evaluate("el => el.classList.contains('active')") is True
        assert page.locator("#dueFilter").input_value() == "14d"
        # Verify legacy saved "7d" preference migrates cleanly to "14d"
        page.evaluate("""() => {
            const prefs = JSON.parse(localStorage.getItem('technion_filter_prefs_v1') || '{}');
            prefs.dueFilter = '7d';
            localStorage.setItem('technion_filter_prefs_v1', JSON.stringify(prefs));
        }""")
        page.reload(wait_until="domcontentloaded")
        assert page.locator("#dueFilter").input_value() == "14d"
        # Verify 14d filter includes a task due in 10 days and excludes one due in 15 days
        page.evaluate("""() => {
            const origNow = Date.now;
            Date.now = () => (1795000000 - 10 * 86400) * 1000;
            try {
                document.getElementById('dueFilter').dispatchEvent(new Event('change'));
            } finally { Date.now = origNow; }
        }""")
        assert "GS-HW1" in page.locator("#coursesContainer").inner_text()
        page.evaluate("""() => {
            const origNow = Date.now;
            Date.now = () => (1795000000 - 15 * 86400) * 1000;
            try {
                document.getElementById('dueFilter').dispatchEvent(new Event('change'));
            } finally { Date.now = origNow; }
        }""")
        assert "GS-HW1" not in page.locator("#coursesContainer").inner_text()
        # Reset filters for subsequent checks
        page.locator("#dueFilter").select_option("all")
        page.locator("#courseFilterBtn").click()
        page.locator("#courseSelectAllBtn").click()
        page.locator("#courseFilterBtn").click()

        # Verify Hide / Ignore Task & Hidden View on Desktop
        page.locator('.chip[data-chip="open_incomplete"]').click()
        assert page.locator('.chip[data-chip="hidden"]').count() == 1
        assert page.locator("#countHidden").inner_text() == "0"
        assert page.locator("#countOpen").inner_text() == "2"
        assert page.locator("#countAll").inner_text() == "7"

        # Hide GS-HW1 and verify undo toast + counts
        page.locator('.task-table [data-hide-task="gradescope:777111:1001"]').click()
        assert page.locator("#countHidden").inner_text() == "1"
        assert page.locator("#countOpen").inner_text() == "1"
        assert page.locator("#countAll").inner_text() == "6"
        assert "GS-HW1" not in page.locator("#coursesContainer").inner_text()
        assert page.locator('#undoToast[data-visible="true"]').is_visible() is True

        # Undo via toast button
        page.locator("#undoToastBtn").click()
        assert page.locator("#countHidden").inner_text() == "0"
        assert page.locator("#countOpen").inner_text() == "2"
        assert page.locator("#countAll").inner_text() == "7"
        assert "GS-HW1" in page.locator("#coursesContainer").inner_text()

        # Hide GS-HW1 again, reload page, and verify persistence + restore from Hidden view
        page.locator('.task-table [data-hide-task="gradescope:777111:1001"]').click()
        assert page.locator("#countHidden").inner_text() == "1"
        page.reload(wait_until="domcontentloaded")
        assert page.locator("#countHidden").inner_text() == "1"
        assert page.locator("#countOpen").inner_text() == "1"
        assert page.locator("#countAll").inner_text() == "6"
        assert "GS-HW1" not in page.locator("#coursesContainer").inner_text()

        # Switch to 'hidden' chip and inspect/restore GS-HW1
        page.locator('.chip[data-chip="hidden"]').click()
        assert page.locator("#restoreAllHiddenBtn").is_visible() is True
        assert page.locator(".course-card").count() == 1
        assert page.locator(".course-card").first.get_attribute("data-course-key") == "01040064"
        assert "GS-HW1" in page.locator(".course-card").first.inner_text()

        page.locator('.task-table [data-unhide-task="gradescope:777111:1001"]').click()
        assert page.locator("#countHidden").inner_text() == "0"
        assert "אין מטלות מוסתרות" in page.locator("#coursesContainer").inner_text()

        # Hide two tasks and restore all at once
        page.locator('.chip[data-chip="open_incomplete"]').click()
        page.locator('.task-table [data-hide-task="gradescope:777111:1001"]').click()
        page.locator('.task-table [data-hide-task="moodle:95198"]').click()
        assert page.locator("#countHidden").inner_text() == "2"
        assert page.locator("#countOpen").inner_text() == "0"
        page.locator('.chip[data-chip="hidden"]').click()
        assert page.locator(".course-card").count() == 2
        page.locator("#restoreAllHiddenBtn").click()
        assert page.locator("#countHidden").inner_text() == "0"
        assert page.locator("#countOpen").inner_text() == "2"
        page.locator('.chip[data-chip="open_incomplete"]').click()
        assert "GS-HW1" in page.locator("#coursesContainer").inner_text()
        assert "תרגיל פתוח 1" in page.locator("#coursesContainer").inner_text()

        # Verify XSS safety when hiding a task with HTML payload in its title
        page.locator('.chip[data-chip="completed"]').click()
        page.locator('.task-table [data-hide-task="moodle:29806"]').click()
        assert page.locator('#undoToast[data-visible="true"]').is_visible() is True
        assert '<img src=x onerror="window.__xss=1">' in page.locator("#undoToastText").inner_text()
        assert page.evaluate("() => window.__xss || null") is None
        page.locator("#undoToastBtn").click()
        assert page.locator("#countHidden").inner_text() == "0"
        page.locator('.chip[data-chip="open_incomplete"]').click()

        # Verify Auth Modal requirements (no localStorage mention, no 6-digit OTP input, LTR password, loading box)
        page.locator("#openAuthModalBtn").click()
        modal_desc = page.locator("#authCredentialsView .modal-desc").inner_text()
        assert "localStorage" not in modal_desc
        assert page.locator("#techOtpInput").count() == 0
        assert page.locator("#techPasswordInput").get_attribute("dir") == "ltr"
        pwd_dir = page.locator("#techPasswordInput").evaluate("el => getComputedStyle(el).direction")
        assert pwd_dir == "ltr"
        assert page.locator("#authLoadingBox").count() == 1
        page.locator("#closeAuthModalBtn").click()

        # Verify mobile 2FA recovery retries when first GET /api/auth returns {"status": "pending"}
        page.evaluate("() => window.__tryRecoverMobileAuthAttempt('att-mob-1', { intervalMs: 50, maxAttempts: 4 })")
        assert auth_poll_calls["count"] >= 2, f"Expected mobile recovery to retry after pending, got {auth_poll_calls['count']} calls"

        # 2. Mobile Smartphone Viewport Verification (390x844 — iOS/Android)
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(150)

        # Verify no horizontal overflow on mobile
        scroll_width = page.evaluate("() => document.documentElement.scrollWidth")
        assert scroll_width <= 390, f"Horizontal overflow on mobile: {scroll_width}px"

        # Verify table is hidden and stacked mobile task cards are visible
        assert page.locator(".task-table").first.is_visible() is False
        assert page.locator(".mobile-task-list").first.is_visible() is True

        # Verify inputs/selects have font-size >= 16px on mobile to prevent iOS Safari auto-zoom
        select_font_size = page.locator("#dueFilter").evaluate("el => parseFloat(getComputedStyle(el).fontSize)")
        assert select_font_size >= 16.0

        # Verify Hide / Restore Task on Mobile Viewport (390x844)
        page.locator('.mobile-task-list [data-hide-task="gradescope:777111:1001"]').click()
        assert page.locator("#countHidden").inner_text() == "1"
        assert page.locator("#countOpen").inner_text() == "1"
        assert page.evaluate("() => document.documentElement.scrollWidth") <= 390
        page.locator('.chip[data-chip="hidden"]').click()
        assert "GS-HW1" in page.locator("#coursesContainer").inner_text()
        assert page.evaluate("() => document.documentElement.scrollWidth") <= 390
        page.locator('.mobile-task-list [data-unhide-task="gradescope:777111:1001"]').click()
        assert page.locator("#countHidden").inner_text() == "0"
        assert page.locator("#countOpen").inner_text() == "2"
        page.locator('.chip[data-chip="open_incomplete"]').click()

        # 3. Verify iOS SSE stream drop (done: true without SUCCESS event) triggers automatic recovery and completes login
        auth_post_bodies = []
        auth_mode = {"scenario": "stream_drop_recover"}
        auth_poll_calls["count"] = 0

        def handle_auth_scenarios(route: Route):
            url = route.request.url
            if "/api/auth" in url:
                if route.request.method == "POST":
                    auth_post_bodies.append(json.loads(route.request.post_data or "{}"))
                    if auth_mode["scenario"] == "stream_drop_recover":
                        # Stream emits 2FA_REQUIRED and then closes cleanly (like iOS Safari backgrounding) without SUCCESS/ERROR
                        sse_body = 'data: {"type":"2FA_REQUIRED","mode":"number_match","code":"88","timeoutSeconds":40,"attemptId":"att-ios-drop"}\n\n'
                        route.fulfill(status=200, content_type="text/event-stream", body=sse_body)
                    elif auth_mode["scenario"] == "timeout_expire":
                        # Stream emits 1s 2FA_REQUIRED and closes, and polling returns not_found
                        sse_body = 'data: {"type":"2FA_REQUIRED","mode":"number_match","code":"99","timeoutSeconds":1,"attemptId":"att-ios-timeout"}\n\n'
                        route.fulfill(status=200, content_type="text/event-stream", body=sse_body)
                    return
                elif route.request.method == "GET":
                    auth_poll_calls["count"] += 1
                    if auth_mode["scenario"] == "stream_drop_recover":
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({"status": "completed", "cookies": mock_moodle_payload["cookies"]}),
                        )
                    else:
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({"status": "not_found"}),
                        )
                    return
            handle_route(route)

        page.unroute("**/*")
        page.route("**/*", handle_auth_scenarios)

        # Trigger Scenario A: iOS stream drops after 2FA_REQUIRED, recovery endpoint completes login
        page.evaluate("() => localStorage.removeItem('technion_login_guard_v1')")
        page.locator("#openAuthModalBtn").click()
        page.locator("#techEmailInput").fill("ios@campus.technion.ac.il")
        page.locator("#techPasswordInput").fill("secret123")
        page.locator("#submitAuthBtn").click()

        # Modal should automatically close after stream-drop recovery succeeds
        page.wait_for_function("() => document.getElementById('authModal').getAttribute('data-open') === 'false'", timeout=5000)
        assert len(auth_post_bodies) == 1
        assert "userAgent" in auth_post_bodies[0] and len(auth_post_bodies[0]["userAgent"]) > 10
        assert auth_poll_calls["count"] >= 1

        # Trigger Scenario B: 2FA countdown reaches 0s and recovery returns not_found -> modal shows error and resets to credentials view without cooldown lock
        auth_mode["scenario"] = "timeout_expire"
        page.locator("#openAuthModalBtn").click()
        page.locator("#techEmailInput").fill("ios@campus.technion.ac.il")
        page.locator("#techPasswordInput").fill("secret123")
        page.locator("#submitAuthBtn").click()

        # Wait for 1s countdown + recovery fallback to transition back from #auth2faView to #authCredentialsView with error banner
        page.wait_for_function(
            "() => document.getElementById('authModalError').getAttribute('data-visible') === 'true' && document.getElementById('auth2faView').hidden === true",
            timeout=6000,
        )
        err_banner_text = page.locator("#authModalError").inner_text()
        assert "40" in err_banner_text or "הזמן" in err_banner_text or "נקטע" in err_banner_text
        assert page.locator("#submitAuthBtn").is_disabled() is False

        # 4. Verify Force Login button (#forceAuthBtn) is hidden by default and only appears after a login error
        auth_mode["scenario"] = "stream_drop_recover"
        before_force_count = len(auth_post_bodies)
        page.locator("#closeAuthModalBtn").click()
        page.locator("#openAuthModalBtn").click()
        page.wait_for_selector('#authModal[data-open="true"]')
        assert page.locator("#forceAuthBtn").is_visible() is False

        page.evaluate(
            """async () => {
                const email = "ios@campus.technion.ac.il";
                const password = "secret123";
                const data = new TextEncoder().encode(`${email}:${password}`);
                const hashBuf = await crypto.subtle.digest("SHA-256", data);
                const credHash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");
                localStorage.setItem("technion_login_guard_v1", JSON.stringify({
                    failed_cred_hash: credHash,
                    failed_reason: "Invalid password",
                    last_sso_attempt_ts: Date.now()
                }));
            }"""
        )
        # Normal submit should be blocked by lockout guard and reveal #forceAuthBtn
        page.locator("#submitAuthBtn").click()
        assert len(auth_post_bodies) == before_force_count
        assert "הגנת נעילה" in page.locator("#authModalError").inner_text()
        assert page.locator("#forceAuthBtn").is_visible() is True

        # Clicking Force Login (#forceAuthBtn) must bypass the guard and complete login
        page.locator("#forceAuthBtn").click()
        page.wait_for_function("() => document.getElementById('authModal').getAttribute('data-open') === 'false'", timeout=5000)
        assert len(auth_post_bodies) == before_force_count + 1

        browser.close()


def test_direct_gradescope_auth_modal_and_sync():
    mock_moodle_payload = {
        "courses": [
            {"id": 615, "course_key": "01040064", "fullname": "אלגברה 1מ1 - חורף - 01040064"},
        ],
        "assignments": [
            {
                "id": "moodle:29806",
                "source": "Moodle",
                "course_key": "01040064",
                "moodle_course_id": 615,
                "webwork_course_id": None,
                "course_name": "אלגברה 1מ1 - חורף - 01040064",
                "title": "גיליון 1",
                "module": "assign",
                "open_state": "open",
                "start_timestamp": 1793772000,
                "start_iso": "2026-11-04T08:00:00+02:00",
                "due_timestamp": 1795211940,
                "due_iso": "2026-11-20T23:59:00+02:00",
                "completed": False,
                "overdue": False,
                "progress_text": "פתוח להגשה",
                "raw_status": "Open",
                "url": "https://moodle26.technion.ac.il/mod/assign/view.php?id=29806",
            }
        ],
        "webworkLinks": [],
        "gradescopeLinks": [
            {
                "course_id": 615,
                "course_key": "01040064",
                "course_name": "אלגברה 1מ1 - חורף - 01040064",
                "url": "https://moodle26.technion.ac.il/mod/lti/view.php?id=88123",
                "launch_url": "https://moodle26.technion.ac.il/mod/lti/launch.php?id=88123",
                "type": "lti",
            }
        ],
        "cookies": [{"name": "MoodleSession", "value": "valid123", "domain": "moodle26.technion.ac.il", "path": "/"}],
    }

    gs_requests = []
    gs_mode = {"fail": False}

    with sync_playwright() as p:
        browser = launch_test_chromium(p)
        page = browser.new_page(viewport={"width": 1360, "height": 900}, timezone_id="Asia/Jerusalem")

        def handle_route(route: Route):
            url = route.request.url
            path_only = url.split("?", 1)[0]
            if path_only.endswith("/index.html"):
                route.fulfill(status=200, content_type="text/html; charset=utf-8", body=INDEX_HTML.read_text(encoding="utf-8"))
            elif path_only.endswith("/styles.css"):
                route.fulfill(status=200, content_type="text/css; charset=utf-8", body=(ROOT / "public" / "styles.css").read_text(encoding="utf-8"))
            elif path_only.endswith("/app.js"):
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=(ROOT / "public" / "app.js").read_text(encoding="utf-8"))
            elif "/api/moodle" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(mock_moodle_payload))
            elif "/api/gradescope" in url:
                body = json.loads(route.request.post_data or "{}")
                gs_requests.append(body)
                if gs_mode["fail"]:
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({
                            "assignments": [],
                            "cookies": body.get("cookies", []),
                            "authError": True,
                            "warning": "שגיאה בהתחברות ל-Gradescope. בדוק את סיסמת ה-Gradescope בחלונית ההתחברות."
                        }),
                    )
                else:
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({
                            "assignments": [
                                {
                                    "id": "gs:777111:1001",
                                    "source": "Gradescope",
                                    "course_key": "01040064",
                                    "moodle_course_id": 615,
                                    "webwork_course_id": None,
                                    "gradescope_course_id": "777111",
                                    "course_name": "אלגברה 1מ1 - חורף - 01040064",
                                    "title": "Direct GS Task",
                                    "module": "gradescope",
                                    "open_state": "open",
                                    "start_timestamp": None,
                                    "start_iso": None,
                                    "due_timestamp": 1795300000,
                                    "due_iso": "2026-11-21T23:59:00+02:00",
                                    "completed": False,
                                    "overdue": False,
                                    "progress_text": "טרם הוגש",
                                    "raw_status": "No Submission",
                                    "url": "https://www.gradescope.com/courses/777111/assignments/1001",
                                    "launch_url": None,
                                }
                            ],
                            "cookies": [
                                *body.get("cookies", []),
                                {"name": "_gradescope_session", "value": "gs_direct_cookie", "domain": "www.gradescope.com", "path": "/"},
                            ],
                        }),
                    )
            elif "/api/auth" in url:
                sse_body = 'data: {"type":"SUCCESS","cookies":[{"name":"MoodleSession","value":"valid123","domain":"moodle26.technion.ac.il","path":"/"}]}\n\n'
                route.fulfill(status=200, content_type="text/event-stream", body=sse_body)
            else:
                route.continue_()

        page.route("**/*", handle_route)
        page.goto("http://localhost:3000/index.html", wait_until="domcontentloaded")

        # 1. Without a Gradescope password, syncing MUST NOT call /api/gradescope (even though Moodle returned gradescopeLinks)
        page.locator("#syncNowBtn").click()
        page.wait_for_selector(".course-card", timeout=5000)
        assert len(gs_requests) == 0
        assert "גיליון 1" in page.locator(".course-card").first.inner_text()
        assert "Direct GS Task" not in page.locator("#coursesContainer").inner_text()

        # Verify GitHub link button exists on the main page
        gh_link = page.locator("#githubRepoLink")
        assert gh_link.is_visible() is True
        assert gh_link.get_attribute("href") == "https://github.com/yarden-has/jomaa"
        assert gh_link.get_attribute("target") == "_blank"

        # 2. Open Auth Modal, enter Gradescope password, verify optional & LTR & no Moodle-password fallback text, submit
        page.locator("#openAuthModalBtn").click()
        page.wait_for_selector('#authModal[data-open="true"]', timeout=5000)
        assert "סיסמת Moodle" not in page.locator("#authCredentialsView").inner_text()
        gs_input = page.locator("#gradescopePasswordInput")
        assert gs_input.is_visible() is True
        assert gs_input.get_attribute("required") is None
        assert gs_input.evaluate("el => getComputedStyle(el).direction") == "ltr"
        page.locator("#techEmailInput").fill("student@campus.technion.ac.il")
        page.locator("#techPasswordInput").fill("moodlepass")
        gs_input.fill("gs-pass-99")
        page.locator("#submitAuthBtn").click()

        page.wait_for_function("() => document.body.innerText.includes('Direct GS Task')", timeout=5000)
        assert len(gs_requests) == 1
        assert gs_requests[0]["email"] == "student@campus.technion.ac.il"
        assert gs_requests[0]["password"] == "gs-pass-99"
        assert "link" not in gs_requests[0]
        assert gs_requests[0]["courses"][0]["course_key"] == "01040064"

        # Verify task appears under matching course card with direct link and NO LTI helper link
        assert page.locator(".course-card").count() == 1
        assert page.locator(".course-card").first.get_attribute("data-course-key") == "01040064"
        assert page.locator(".lti-helper-link").count() == 0
        gs_link_href = page.locator('a.task-link', has_text="Direct GS Task").first.get_attribute("href")
        assert gs_link_href == "https://www.gradescope.com/courses/777111/assignments/1001"

        # 3. Reload page and confirm Gradescope password persisted encrypted & prefills modal
        page.reload(wait_until="load")
        page.locator("#openAuthModalBtn").click()
        page.wait_for_selector('#authModal[data-open="true"]', timeout=5000)
        assert page.locator("#gradescopePasswordInput").input_value() == "gs-pass-99"
        page.locator("#closeAuthModalBtn").click()

        # 4. Wrong Gradescope password shows non-blocking error banner while Moodle tasks still render
        gs_mode["fail"] = True
        page.locator("#syncNowBtn").click()
        page.wait_for_function("() => document.getElementById('errorBanner').getAttribute('data-visible') === 'true'", timeout=5000)
        assert "Gradescope" in page.locator("#errorBanner").inner_text()
        assert "גיליון 1" in page.locator("#coursesContainer").inner_text()

        # 5. Clearing Gradescope password removes gradescope.com cookies and stops calling /api/gradescope
        gs_mode["fail"] = False
        before_clear_reqs = len(gs_requests)
        page.evaluate("() => localStorage.removeItem('technion_login_guard_v1')")
        page.locator("#openAuthModalBtn").click()
        page.wait_for_selector('#authModal[data-open="true"]', timeout=5000)
        page.locator("#gradescopePasswordInput").fill("")
        page.locator("#submitAuthBtn").click()
        page.wait_for_function("() => document.getElementById('authModal').getAttribute('data-open') === 'false'", timeout=5000)
        page.wait_for_timeout(300)
        assert len(gs_requests) == before_clear_reqs
        stored_cookies = page.evaluate("() => JSON.parse(localStorage.getItem('technion_session_cookies_v1') || '[]')")
        assert not any("gradescope.com" in str(c.get("domain", "")).lower() for c in stored_cookies)

        # 6. Verify legacy v1 stored credentials (without v:2 / gradescopePassword) still decrypt cleanly
        page.evaluate("""() => {
            localStorage.setItem("technion_local_creds_v1", JSON.stringify({
                email: "legacy@campus.technion.ac.il",
                enc: btoa(encodeURIComponent("legacy-moodle-pass")),
                fallback: true
            }));
        }""")
        page.reload(wait_until="load")
        page.locator("#openAuthModalBtn").click()
        page.wait_for_selector('#authModal[data-open="true"]', timeout=5000)
        assert page.locator("#techEmailInput").input_value() == "legacy@campus.technion.ac.il"
        assert page.locator("#techPasswordInput").input_value() == "legacy-moodle-pass"
        assert page.locator("#gradescopePasswordInput").input_value() == ""
        page.locator("#closeAuthModalBtn").click()

        browser.close()


if __name__ == "__main__":
    test_frontend_desktop_and_mobile()
    print("PASS: test_frontend_desktop_and_mobile")
    test_direct_gradescope_auth_modal_and_sync()
    print("PASS: test_direct_gradescope_auth_modal_and_sync")
