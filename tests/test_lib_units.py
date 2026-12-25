import re
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def launch_test_chromium(p):
    if sys.platform != "win32":
        return p.chromium.launch(headless=True)
    try:
        return p.chromium.launch(channel="msedge", headless=True)
    except Exception:
        return p.chromium.launch(headless=True)


def strip_es_syntax(js_code: str) -> str:
    js_code = re.sub(r"^\s*import\s+[\s\S]*?from\s+['\"][^'\"]+['\"];?\s*$", "", js_code, flags=re.M)
    js_code = re.sub(r"^\s*export\s+default\s+", "", js_code, flags=re.M)
    js_code = re.sub(r"^\s*export\s+(async\s+function|function|const|let|var)\s+", r"\1 ", js_code, flags=re.M)
    return js_code


def run_js_module_test(module_paths: list[Path], script_body: str):
    bundle_parts = [strip_es_syntax(p.read_text(encoding="utf-8")) for p in module_paths]
    bundle = "\n".join(bundle_parts) + "\n" + script_body
    with sync_playwright() as p:
        browser = launch_test_chromium(p)
        page = browser.new_page(timezone_id="Asia/Jerusalem")
        res = page.evaluate(f"async () => {{ {bundle} }}")
        browser.close()
        return res


def test_dates_and_cookies():
    res = run_js_module_test(
        [ROOT / "api" / "_lib" / "dates.js", ROOT / "api" / "_lib" / "url-safety.js", ROOT / "api" / "_lib" / "cookies.js"],
        """
        const nowTs = 1794000000; // 2026-11-06
        const m1 = parseMoodleActivityDates(
            "נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM",
            nowTs
        );
        const mFuture = parseMoodleActivityDates(
            "ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM מסתיים: יום שלישי, 1 דצמבר 2026, 11:59 PM",
            nowTs
        );
        const mOnlyOpen = parseMoodleActivityDates(
            "נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM",
            nowTs
        );
        const mOnlyFutureOpen = parseMoodleActivityDates(
            "ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM",
            nowTs
        );
        const wwFuture = parseWebworkDates("ייפתח ב-25.11.2026 @ 06:00.", "not-open", nowTs);
        const wwOpen = parseWebworkDates("Open. Due 08.11.2026 @ 23:59.", "open", nowTs);
        const wwClosed = parseWebworkDates("Closed. Due 01.11.2026 @ 23:59.", "past-due", nowTs);
        const key1 = extractCourseKey("חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012 (01040012_2627a)");

        const jar = mergeCookieJars(
            [{ name: "MoodleSession", value: "old", domain: "moodle26.technion.ac.il", path: "/" }],
            parseSetCookieHeaders(["MoodleSession=newval; Path=/; Secure; HttpOnly"], "https://moodle26.technion.ac.il/my/")
        );
        const hdr = serializeCookieHeader(jar, "https://moodle26.technion.ac.il/lib/ajax/service.php");

        return { m1, mFuture, mOnlyOpen, mOnlyFutureOpen, wwFuture, wwOpen, wwClosed, key1, hdr };
        """,
    )
    assert res["m1"]["start_timestamp"] is not None
    assert res["m1"]["due_timestamp"] is not None
    assert res["m1"]["due_timestamp"] > res["m1"]["start_timestamp"]
    assert res["m1"]["open_state"] == "open"
    assert res["mFuture"]["open_state"] == "not_open"
    assert res["mFuture"]["start_timestamp"] is not None
    assert res["mFuture"]["due_timestamp"] is not None
    assert res["mOnlyOpen"]["start_timestamp"] is not None
    assert res["mOnlyOpen"]["due_timestamp"] is None
    assert res["mOnlyOpen"]["open_state"] == "open"
    assert res["mOnlyFutureOpen"]["start_timestamp"] is not None
    assert res["mOnlyFutureOpen"]["due_timestamp"] is None
    assert res["mOnlyFutureOpen"]["open_state"] == "not_open"
    assert res["wwFuture"]["open_state"] == "not_open"
    assert res["wwFuture"]["start_timestamp"] is not None
    assert res["wwFuture"]["due_timestamp"] is None
    assert res["wwOpen"]["open_state"] == "open"
    assert res["wwOpen"]["due_timestamp"] is not None
    assert res["wwClosed"]["open_state"] == "closed"
    assert res["key1"] == "01040012"
    assert res["hdr"] == "MoodleSession=newval"


def test_html_parsers():
    res = run_js_module_test(
        [
            ROOT / "api" / "_lib" / "dates.js",
            ROOT / "api" / "_lib" / "url-safety.js",
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
        ],
        """
        const nowTs = 1794000000;
        const myHtml = `<html><body class="loggedin"><script>window.M = { cfg: { sesskey: "abc123sess" } };</script><a href="/login/logout.php">Logout</a></body></html>`;
        const sesskey = extractMoodleSesskey(myHtml);
        const guestHtml = `<html><body class="notloggedin"><script>window.M = { cfg: { sesskey: "guestsess" } };</script></body></html>`;
        const guestSesskey = extractMoodleSesskey(guestHtml);

        const hintedUrl = applyMicrosoftLoginHint(
            "https://login.microsoftonline.com/f1502c4c-ee2e-411c-9715-c855f6753b84/oauth2/authorize?client_id=abc&prompt=login",
            "student@campus.technion.ac.il"
        );
        const alreadyHinted = applyMicrosoftLoginHint(hintedUrl, "student@campus.technion.ac.il");

        const exportHtml = `<input type="text" id="calendarexporturl" value="https://moodle26.technion.ac.il/calendar/export_execute.php?userid=54321&amp;authtoken=deadbeef123456&amp;preset_what=all&amp;preset_time=recentupcoming" />`;
        const calProp = extractMoodleCalendarExportProp(exportHtml);

        const icsSample = [
            "BEGIN:VCALENDAR",
            "BEGIN:VEVENT",
            "UID:99901@moodle26.technion.ac.il",
            "SUMMARY:יש להגיש את תרגיל בית 3",
            "CATEGORIES:01040012_2627a",
            "DTSTART:20261118T215900Z",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:99902@moodle26.technion.ac.il",
            "SUMMARY:בוחן 1 opens",
            "CATEGORIES:01040012_2627a",
            "DTSTART:20261118T100000Z",
            "END:VEVENT",
            "END:VCALENDAR"
        ].join("\\r\\n");
        const icsParsed = parseMoodleIcsCalendar(
            icsSample,
            [{ id: 601, course_key: "01040012", fullname: "חדו\\"א 1ת - 01040012" }],
            "https://moodle26.technion.ac.il",
            nowTs
        );

        const courseHtml = `
          <ul>
            <li class="activity">
              <div class="activity-item">
                <a href="#">תפריט</a>
                <a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=68545">
                  <span class="instancename">מערכת וובוורק</span>
                </a>
              </div>
            </li>
            <li class="activity">
              <div class="activity-item">
                <a href="https://moodle26.technion.ac.il/mod/assign/view.php?id=95198">
                  <span class="instancename">תרגיל פתוח 1 מטלה</span>
                </a>
                <div data-region="activity-dates" class="activity-dates">
                  <div class="description-inner">
                    <div><strong>נפתח:</strong> יום שלישי, 3 נובמבר 2026, 12:00 AM</div>
                    <div><strong>מסתיים:</strong> יום חמישי, 12 נובמבר 2026, 11:59 PM</div>
                  </div>
                </div>
              </div>
            </li>
            <li class="activity">
              <div class="activity-item">
                <a href="https://moodle26.technion.ac.il/mod/quiz/view.php?id=95999">
                  <span class="instancename">בוחן עתידי בוחן</span>
                </a>
                <div class="description"><ul><li>סעיף פנימי ברשימה</li></ul></div>
                <div data-region="activity-dates">
                  <div>ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM</div>
                  <div>מסתיים: יום שלישי, 1 דצמבר 2026, 11:59 PM</div>
                </div>
              </div>
            </li>
          </ul>
        `;
        const courseParsed = parseMoodleCoursePage(
            courseHtml,
            { id: 601, fullname: "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012" },
            "https://moodle26.technion.ac.il",
            nowTs
        );

        const subHtml = `
          <div data-region="activity-dates">
            <div><strong>נפתח:</strong> יום שלישי, 3 נובמבר 2026, 1:00 PM</div>
            <div><strong>מסתיים:</strong> יום שלישי, 24 נובמבר 2026, 11:59 PM</div>
          </div>
          <div class="submissionstatussubmitted">הוגש למתן ציון</div>
        `;
        const subStatus = parseMoodleSubmissionStatus(subHtml, nowTs);

        const ltiHtml = `
          <form action="https://webwork.technion.ac.il/webwork2/01040012_2627a/" method="POST">
            <input type="hidden" name="oauth_consumer_key" value="technion" />
            <input type="hidden" name="context_title" value="חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012" />
            <input type="hidden" name="lis_person_contact_email_primary" value="student@campus.technion.ac.il" />
          </form>
        `;
        const ltiForm = parseLtiLaunchForm(ltiHtml);

        const wwHtml = `
          <h1 id="page-title">חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף תשפ"ז</h1>
          <div id="set-list-container">
            <ol class="list-group">
              <li class="list-group-item" data-set-status="open">
                <div dir="ltr"><a class="fw-bold" href="/webwork2/01040012_2627a/HW01?effectiveUser=s">HW01</a></div>
                <div class="font-sm">Open. Due 08.11.2026 @ 23:59.</div>
              </li>
              <li class="list-group-item" data-set-status="not-open">
                <div dir="ltr"><a class="fw-bold" href="/webwork2/01040012_2627a/HW08?effectiveUser=s">HW08</a></div>
                <div class="font-sm">ייפתח ב-23.12.2026 @ 06:00.</div>
              </li>
            </ol>
          </div>
        `;
        const wwSets = parseWebworkSetsPage(
            wwHtml,
            "https://webwork.technion.ac.il/webwork2/01040012_2627a/?effectiveUser=s",
            {
              moodle_course_id: 601,
              course_name: "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012",
              launch_url: "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545"
            },
            nowTs
        );

        const gradesHtml = `
          <div class="grade-item">
            <div class="grade-item-title"><a href="#">HW01</a></div>
            <div class="display-grade">100%</div>
            <table class="problem-table"><caption>Score: 10 out of 10</caption></table>
          </div>
        `;
        const gradesMap = parseWebworkGradesPage(gradesHtml);
        const mergedSets = mergeWebworkGrades(wwSets, gradesMap);

        return { sesskey, guestSesskey, hintedUrl, alreadyHinted, calProp, icsParsed, courseParsed, subStatus, ltiForm, mergedSets };
        """,
    )
    assert res["sesskey"] == "abc123sess"
    assert res["guestSesskey"] is None
    assert "login_hint=student%40campus.technion.ac.il" in res["hintedUrl"]
    assert "prompt=" not in res["hintedUrl"]
    assert res["alreadyHinted"] is None
    assert res["calProp"] == "userid=54321&authtoken=deadbeef123456"
    assert len(res["icsParsed"]) == 1
    assert res["icsParsed"][0]["title"] == "תרגיל בית 3"
    assert res["icsParsed"][0]["course_key"] == "01040012"
    assert len(res["courseParsed"]["webworkLinks"]) == 1
    assert res["courseParsed"]["webworkLinks"][0]["launch_url"] == "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545"
    assert len(res["courseParsed"]["extraAssignments"]) == 2
    assert res["courseParsed"]["extraAssignments"][0]["title"] == "תרגיל פתוח 1"
    assert res["courseParsed"]["extraAssignments"][0]["open_state"] == "open"
    assert res["courseParsed"]["extraAssignments"][0]["start_timestamp"] is not None
    assert res["courseParsed"]["extraAssignments"][0]["due_timestamp"] is not None
    assert res["courseParsed"]["extraAssignments"][1]["open_state"] == "not_open"
    assert res["courseParsed"]["extraAssignments"][1]["due_timestamp"] is not None
    assert res["subStatus"]["completed"] is True
    assert res["subStatus"]["due_timestamp"] is not None
    assert res["ltiForm"]["actionUrl"] == "https://webwork.technion.ac.il/webwork2/01040012_2627a/"
    assert res["ltiForm"]["fields"]["oauth_consumer_key"] == "technion"
    assert res["ltiForm"]["fields"]["context_title"] == "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012"
    assert len(res["mergedSets"]) == 2
    hw01 = res["mergedSets"][0]
    hw08 = res["mergedSets"][1]
    assert hw01["completed"] is True
    assert hw01["course_key"] == "01040012"
    assert hw01["course_name"] == "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012"
    assert hw08["open_state"] == "not_open"
    assert hw08["start_timestamp"] is not None
    assert hw08["due_timestamp"] is None


def test_serverless_handlers():
    res = run_js_module_test(
        [
            ROOT / "api" / "_lib" / "dates.js",
            ROOT / "api" / "_lib" / "url-safety.js",
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "task-filters.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
            ROOT / "api" / "auth.js",
            ROOT / "api" / "moodle.js",
            ROOT / "api" / "webwork.js",
        ],
        """
        // 1. Test auth attemptStore mobile app-switch recovery (GET /api/auth?attemptId=...)
        storeAuthAttempt("att-123", {
            status: "completed",
            cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }]
        });
        const recovered1 = consumeAuthAttempt("att-123");
        const recovered2 = consumeAuthAttempt("att-123"); // Should be deleted after consumption!

        // 2. Test Moodle sync orchestration with mocked fetch
        const mockFetchMoodle = async (url, opts) => {
            const u = String(url);
            if (u.endsWith("/my/")) {
                return {
                    url: "https://moodle26.technion.ac.il/my/",
                    headers: { getSetCookie: () => [] },
                    text: async () => '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk99"}};</script></body>'
                };
            }
            if (u.endsWith("/calendar/export.php")) {
                return {
                    url: u,
                    headers: { getSetCookie: () => [] },
                    text: async () => '<input id="calendarexporturl" value="https://moodle26.technion.ac.il/calendar/export_execute.php?userid=777&authtoken=abc999def&preset_what=all" />'
                };
            }
            if (u.includes("core_calendar_get_action_events_by_timesort")) {
                return {
                    json: async () => ([{
                        error: false,
                        data: {
                            events: [
                                {
                                    id: 10,
                                    modulename: "assign",
                                    name: "יש להגיש תרגיל 1",
                                    activityname: "תרגיל פתוח 1",
                                    timesort: 1794520740,
                                    overdue: false,
                                    course: { id: 601, fullname: "חדו\\"א 1ת - 01040012" },
                                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=95198" }
                                },
                                {
                                    id: 11,
                                    modulename: "assign",
                                    name: "יש להגיש את בקשת מילואים",
                                    activityname: "בקשה להפחתת מספר גיליונות מחושבים לציון הסופי (עבור משרתי מילואים)",
                                    timesort: 1807012800,
                                    overdue: false,
                                    course: { id: 678, fullname: "פיסיקה 1מ - חורף - 01140071" },
                                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=11297" }
                                },
                                {
                                    id: 12,
                                    modulename: "assign",
                                    name: "Miluim exemptions",
                                    activityname: "טופס הקלות מילואים / Miluim",
                                    timesort: 1807012800,
                                    overdue: false,
                                    course: { id: 700, fullname: "מבוא למדעי המחשב - 02340114" },
                                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=77777" }
                                }
                            ]
                        }
                    }])
                };
            }
            if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
                return {
                    json: async () => ([{
                        error: false,
                        data: {
                            courses: [{
                                id: 601,
                                fullname: "חדו\\"א 1ת - 01040012",
                                viewurl: "https://moodle26.technion.ac.il/course/view.php?id=601"
                            }]
                        }
                    }])
                };
            }
            if (u.includes("/course/view.php?id=601")) {
                return {
                    text: async () => `
                      <ul>
                        <li class="activity">
                          <a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=68545">
                            <span class="instancename">WeBWorK</span>
                          </a>
                        </li>
                        <li class="activity">
                          <a href="https://moodle26.technion.ac.il/mod/assign/view.php?id=95198">
                            <span class="instancename">תרגיל פתוח 1</span>
                          </a>
                          <div data-region="activity-dates">
                            נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM
                          </div>
                        </li>
                      </ul>
                    `
                };
            }
            return { text: async () => "" };
        };

        const moodleResult = await executeMoodleSync({
            cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
            moodleUrl: "https://moodle26.technion.ac.il",
            fetchImpl: mockFetchMoodle,
            nowTs: 1794000000
        });

        // 2b. Test pure-fetch silent OIDC refresh when MoodleSession is expired but ESTSAUTHPersistent is valid
        const mockFetchSilentOidc = async (url, opts = {}) => {
            const u = String(url);
            if (u.endsWith("/my/")) {
                const cookieHdr = opts.headers?.Cookie || "";
                if (cookieHdr.includes("MoodleSession=fresh_moodle")) {
                    return {
                        url: "https://moodle26.technion.ac.il/my/",
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk_refreshed"}};</script></body>'
                    };
                }
                return {
                    url: "https://moodle26.technion.ac.il/login/index.php",
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<body class="notloggedin"></body>'
                };
            }
            if (u.includes("/auth/oidc/?source=loginpage")) {
                return {
                    status: 302,
                    url: u,
                    headers: {
                        get: (k) => k.toLowerCase() === "location"
                            ? "https://login.microsoftonline.com/f1502c4c/oauth2/authorize?client_id=1&prompt=login"
                            : null,
                        getSetCookie: () => []
                    },
                    text: async () => ""
                };
            }
            if (u.includes("login.microsoftonline.com")) {
                if (!u.includes("login_hint=student%40campus.technion.ac.il") || u.includes("prompt=")) {
                    throw new Error("Expected login_hint to be injected and prompt removed on Microsoft OAuth URL: " + u);
                }
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<form action="https://moodle26.technion.ac.il/auth/oidc/" method="POST"><input name="code" value="oidc_code_123"/><input name="state" value="st1"/></form>'
                };
            }
            if (u === "https://moodle26.technion.ac.il/auth/oidc/" && opts.method === "POST") {
                return {
                    status: 302,
                    url: u,
                    headers: {
                        get: (k) => k.toLowerCase() === "location" ? "https://moodle26.technion.ac.il/my/" : null,
                        getSetCookie: () => ["MoodleSession=fresh_moodle; Path=/; Secure; HttpOnly"]
                    },
                    text: async () => ""
                };
            }
            return mockFetchMoodle(url, opts);
        };

        const silentRefreshSync = await executeMoodleSync({
            cookies: [{ name: "ESTSAUTHPersistent", value: "ms_pers_1", domain: "login.microsoftonline.com", path: "/" }],
            email: "student@campus.technion.ac.il",
            moodleUrl: "https://moodle26.technion.ac.il",
            fetchImpl: mockFetchSilentOidc,
            nowTs: 1794000000
        });

        // 3. Test WeBWorK LTI launch + Sets & Grades orchestration (including 302 Set-Cookie on manual redirect)
        const mockFetchWw = async (url, opts = {}) => {
            const u = String(url);
            if (u.includes("/mod/lti/launch.php")) {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<form action="https://webwork.technion.ac.il/webwork2/01040012_2627a/" method="POST"><input name="key" value="k1"/></form>'
                };
            }
            if (opts.method === "POST") {
                if (opts.redirect !== "manual") {
                    throw new Error("Expected redirect: 'manual' on LTI POST so Set-Cookie is captured before following 302");
                }
                return {
                    status: 302,
                    url: u,
                    headers: {
                        get: (name) => String(name).toLowerCase() === "location"
                            ? "https://webwork.technion.ac.il/webwork2/01040012_2627a/?effectiveUser=s"
                            : null,
                        getSetCookie: () => ["WeBWorKCourseAuthen=ww1; Path=/"]
                    },
                    text: async () => ""
                };
            }
            const cookieHeader = (opts.headers && (opts.headers.Cookie || opts.headers.cookie)) || "";
            if (!cookieHeader.includes("WeBWorKCourseAuthen=ww1")) {
                throw new Error("Missing WeBWorKCourseAuthen cookie after 302 redirect: " + cookieHeader);
            }
            if (u.includes("/grades")) {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<div class="grade-item"><div class="grade-item-title"><h3>HW01</h3></div><div class="display-grade">100%</div><table class="problem-table"><caption>Score: 5 out of 5</caption></table></div>'
                };
            }
            return {
                status: 200,
                url: "https://webwork.technion.ac.il/webwork2/01040012_2627a/?effectiveUser=s",
                headers: { get: () => null, getSetCookie: () => [] },
                text: async () => '<div id="set-list-container"><ol class="list-group"><li class="list-group-item" data-set-status="open"><div dir="ltr"><a href="/webwork2/01040012_2627a/HW01">HW01</a></div><div class="font-sm">Open. Due 08.11.2026 @ 23:59.</div></li></ol></div>'
            };
        };

        const wwResult = await executeWebworkSync({
            cookies: moodleResult.cookies,
            link: moodleResult.webworkLinks[0],
            fetchImpl: mockFetchWw,
            nowTs: 1794000000
        });

        return { recovered1, recovered2, moodleResult, silentRefreshSync, wwResult };
        """,
    )
    assert res["recovered1"]["status"] == "completed"
    assert res["recovered2"]["status"] == "not_found"
    assert len(res["moodleResult"]["assignments"]) == 1
    assert res["moodleResult"]["moodleCalProp"] == "userid=777&authtoken=abc999def"
    # Timeline assignment enriched with start_timestamp from course page!
    assert res["moodleResult"]["assignments"][0]["start_timestamp"] is not None
    assert len(res["moodleResult"]["webworkLinks"]) == 1
    assert len(res["silentRefreshSync"]["assignments"]) == 1
    assert any(c["name"] == "MoodleSession" and c["value"] == "fresh_moodle" for c in res["silentRefreshSync"]["cookies"])
    assert len(res["wwResult"]["assignments"]) == 1
    assert res["wwResult"]["assignments"][0]["completed"] is True
    assert res["wwResult"]["assignments"][0]["course_key"] == "01040012"


def test_ios_auth_mitigations_and_deadline_grace():
    res = run_js_module_test(
        [
            ROOT / "api" / "_lib" / "dates.js",
            ROOT / "api" / "_lib" / "url-safety.js",
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "task-filters.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
            ROOT / "api" / "auth.js",
        ],
        """
        const iosUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
        const ctxOptsFromHeader = buildAuthContextOptions(
            { headers: { "user-agent": iosUa } },
            {}
        );
        const ctxOptsFromBody = buildAuthContextOptions(
            { headers: {} },
            { userAgent: iosUa }
        );
        const ctxOptsSanitized = buildAuthContextOptions(
            { headers: { "user-agent": "Mozilla/5.0 HeadlessChrome/131.0.0.0 Safari/537.36" } },
            {}
        );

        // Step D1 guard: should NOT click #signInAnotherWay while #idDiv_SAOTCAS_Description or #idTxtBx_SAOTCC_OTC is present
        const d1WhenPushDescPresent = shouldClickSignInAnotherWay({
            anotherWayVisible: true,
            anotherWayClicked: false,
            mfaProofSelected: false,
            signCount: 0,
            proofsCount: 0,
            pushDescCount: 1,
            otcCount: 0
        });
        const d1WhenFidoStuck = shouldClickSignInAnotherWay({
            anotherWayVisible: true,
            anotherWayClicked: false,
            mfaProofSelected: false,
            signCount: 0,
            proofsCount: 0,
            pushDescCount: 0,
            otcCount: 0
        });

        // Step D2 proof selection: must skip Email verification ("אימות באמצעות אימייל" / data-value="Email") and pick Authenticator
        const chosenIdx = chooseMfaProofCandidateIndex([
            { text: "שלח קוד אימות אל user@campus.technion.ac.il", value: "Email" },
            { text: "אשר בקשה באפליקציית Microsoft Authenticator", value: "PhoneAppNotification" }
        ]);
        const chosenFallbackIdx = chooseMfaProofCandidateIndex([
            { text: "אימות באמצעות דואר אלקטרוני", value: "Email" },
            { text: "Windows Hello or security key", value: "Fido" },
            { text: "השתמש בקוד אימות מאפליקציה", value: "PhoneAppOTP" }
        ]);

        // Deadline grace calculation: if 2FA was shown and user approved near deadline (sign disappeared or KMSI accepted), extend deadline to hard ceiling
        const extendedDeadline = computePostApprovalDeadline({
            currentDeadline: 1000,
            functionHardDeadline: 9000,
            nowMs: 950,
            twoFaWasShown: true,
            signVisible: false,
            pushVisible: false,
            kmsiAccepted: true
        });
        const unapprovedDeadline = computePostApprovalDeadline({
            currentDeadline: 1000,
            functionHardDeadline: 9000,
            nowMs: 950,
            twoFaWasShown: true,
            signVisible: true,
            pushVisible: false,
            kmsiAccepted: false
        });

        // Verify Microsoft's hidden .moveOffScreen prefill input is ignored by ACTIVE_PASSWORD_INPUT_SELECTOR
        document.body.innerHTML = `
          <input type="email" name="loginfmt" id="i0116" class="form-control ltr_override input ext-input text-box ext-text-box" />
          <input name="passwd" type="password" id="i0118" class="moveOffScreen" tabindex="-1" aria-hidden="true" />
        `;
        const emailMatchOnEmailScreen = document.querySelectorAll(ACTIVE_EMAIL_INPUT_SELECTOR).length;
        const passwdMatchOnEmailScreen = document.querySelectorAll(ACTIVE_PASSWORD_INPUT_SELECTOR).length;

        // Now simulate transition to the real Password screen
        document.body.innerHTML = `
          <input type="email" name="loginfmt" id="i0116" class="moveOffScreen" tabindex="-1" aria-hidden="true" />
          <input name="passwd" type="password" id="i0118" class="form-control input ext-input text-box ext-text-box" />
        `;
        const emailMatchOnPasswdScreen = document.querySelectorAll(ACTIVE_EMAIL_INPUT_SELECTOR).length;
        const passwdMatchOnPasswdScreen = document.querySelectorAll(ACTIVE_PASSWORD_INPUT_SELECTOR).length;

        return {
            ctxOptsFromHeader,
            ctxOptsFromBody,
            ctxOptsSanitized,
            d1WhenPushDescPresent,
            d1WhenFidoStuck,
            chosenIdx,
            chosenFallbackIdx,
            extendedDeadline,
            unapprovedDeadline,
            emailMatchOnEmailScreen,
            passwdMatchOnEmailScreen,
            emailMatchOnPasswdScreen,
            passwdMatchOnPasswdScreen
        };
        """,
    )
    assert "iPhone" in res["ctxOptsFromHeader"]["userAgent"]
    assert res["ctxOptsFromHeader"]["locale"] == "he-IL"
    assert res["ctxOptsFromHeader"]["timezoneId"] == "Asia/Jerusalem"
    assert "iPhone" in res["ctxOptsFromBody"]["userAgent"]
    assert "HeadlessChrome" not in res["ctxOptsSanitized"]["userAgent"]
    assert res["d1WhenPushDescPresent"] is False
    assert res["d1WhenFidoStuck"] is True
    assert res["chosenIdx"] == 1
    assert res["chosenFallbackIdx"] == 2
    assert res["extendedDeadline"] == 9000
    assert res["unapprovedDeadline"] == 1000
    assert res["emailMatchOnEmailScreen"] == 1
    assert res["passwdMatchOnEmailScreen"] == 0
    assert res["emailMatchOnPasswdScreen"] == 0
    assert res["passwdMatchOnPasswdScreen"] == 1


def test_gradescope_parsing_and_sync():
    res = run_js_module_test(
        [
            ROOT / "api" / "_lib" / "dates.js",
            ROOT / "api" / "_lib" / "url-safety.js",
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "task-filters.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
            ROOT / "api" / "gradescope.js",
        ],
        """
        const nowTs = 1794000000; // 2026-11-06T22:40:00Z -> ~2026-11-07T00:40+02:00
        const moodleCourseHtml = `
          <ul>
            <li class="activity">
              <div class="activity-item">
                <a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=88123">
                  <span class="instancename">Gradescope</span>
                </a>
              </div>
            </li>
            <li class="activity">
              <div class="activity-item">
                <a href="https://www.gradescope.com/courses/777111">גריידסקופ</a>
              </div>
            </li>
          </ul>
        `;
        const courseParsed = parseMoodleCoursePage(
            moodleCourseHtml,
            { id: 700, fullname: "מבוא למדעי המחשב ח' - 02340114" },
            "https://moodle26.technion.ac.il",
            nowTs
        );

        const gsHtml = `
          <html>
            <body>
              <h1 class="courseHeader--title">Intro to CS (02340114)</h1>
              <table id="assignments-student-table">
                <thead>
                  <tr role="row"><th>Name</th><th>Status</th><th>Released / Due</th></tr>
                </thead>
                <tbody>
                  <tr role="row">
                    <th class="table--primaryLink" scope="row">
                      <a href="/courses/777111/assignments/1001/submissions/555">HW1 - Basics</a>
                    </th>
                    <td class="submissionStatus">10.0 / 10.0</td>
                    <td>
                      <div class="submissionTimeChart">
                        <time class="submissionTimeChart--releaseDate" datetime="2026-11-01T08:00:00+02:00">Nov 01</time>
                        <time class="submissionTimeChart--dueDate" datetime="2026-11-10T23:59:00+02:00">Nov 10</time>
                      </div>
                    </td>
                  </tr>
                  <tr role="row">
                    <th class="table--primaryLink" scope="row">
                      <button class="js-submitAssignment" data-assignment-id="1002">HW2 - Recursion</button>
                    </th>
                    <td class="submissionStatus">No Submission</td>
                    <td>
                      <div class="submissionTimeChart">
                        <time class="submissionTimeChart--releaseDate" datetime="2026-11-05T08:00:00+02:00">Nov 05</time>
                        <time class="submissionTimeChart--dueDate" datetime="2026-11-18T23:59:00+02:00">Nov 18</time>
                      </div>
                    </td>
                  </tr>
                  <tr role="row">
                    <th class="table--primaryLink" scope="row">
                      <button class="js-submitAssignment" data-assignment-id="1003">Sandbox</button>
                    </th>
                    <td class="submissionStatus">No Submission</td>
                    <td>
                      <div class="submissionTimeChart">
                        <time class="submissionTimeChart--releaseDate" datetime="2026-11-01T08:00:00+02:00">Nov 01</time>
                        <time class="submissionTimeChart--dueDate" datetime="2026-12-30T23:59:00+02:00">Dec 30</time>
                      </div>
                    </td>
                  </tr>
                  <tr role="row">
                    <th class="table--primaryLink" scope="row">HW3 - Trees</th>
                    <td class="submissionStatus">No Submission</td>
                    <td>
                      <div class="submissionTimeChart">
                        <time class="submissionTimeChart--releaseDate" datetime="2026-11-25T08:00:00+02:00">Nov 25</time>
                        <time class="submissionTimeChart--dueDate" datetime="2026-12-05T23:59:00+02:00">Dec 05</time>
                      </div>
                    </td>
                  </tr>
                  <tr role="row" class="dropzonePreview--fileNameHeader"><th colspan="3"></th></tr>
                </tbody>
              </table>
            </body>
          </html>
        `;

        const parsedGs = parseGradescopeCoursePage(
            gsHtml,
            "https://www.gradescope.com/courses/777111",
            {
                moodle_course_id: 700,
                course_name: "מבוא למדעי המחשב ח' - 02340114",
                launch_url: "https://moodle26.technion.ac.il/mod/lti/launch.php?id=88123"
            },
            nowTs
        );
        const filteredGs = filterExcludedTasks(parsedGs);

        // Test executeGradescopeSync LTI 1.3 multi-step form handshake
        const mockFetchGs = async (url, opts = {}) => {
            const u = String(url);
            if (u.includes("/mod/lti/launch.php")) {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<form id="ltiLaunchForm" action="https://www.gradescope.com/lti/v1_3/login" method="POST"><input name="iss" value="https://moodle26.technion.ac.il"/></form>'
                };
            }
            if (u.includes("/lti/v1_3/login")) {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<form action="https://moodle26.technion.ac.il/mod/lti/auth.php" method="POST"><input name="state" value="s123"/></form>'
                };
            }
            if (u.includes("/mod/lti/auth.php")) {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<form action="https://www.gradescope.com/lti/v1_3/launch" method="POST"><input name="id_token" value="jwt.tok"/></form>'
                };
            }
            if (u.includes("/lti/v1_3/launch")) {
                return {
                    status: 302,
                    url: u,
                    headers: {
                        get: (k) => String(k).toLowerCase() === "location" ? "https://www.gradescope.com/courses/777111/assignments/1002" : null,
                        getSetCookie: () => ["_gradescope_session=gs_sess_1; Path=/; HttpOnly"]
                    },
                    text: async () => ""
                };
            }
            if (u === "https://www.gradescope.com/courses/777111/assignments/1002") {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => "<html><body>Assignment 1002 detail page</body></html>"
                };
            }
            if (u === "https://www.gradescope.com/courses/777111") {
                const hdr = (opts.headers && (opts.headers.Cookie || opts.headers.cookie)) || "";
                if (!hdr.includes("_gradescope_session=gs_sess_1")) {
                    throw new Error("Missing _gradescope_session cookie: " + hdr);
                }
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => gsHtml
                };
            }
            return { status: 404, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => "" };
        };

        const syncRes = await executeGradescopeSync({
            cookies: [{ name: "MoodleSession", value: "m1", domain: "moodle26.technion.ac.il", path: "/" }],
            link: courseParsed.gradescopeLinks[0],
            fetchImpl: mockFetchGs,
            nowTs
        });

        return { courseParsed, parsedGs, filteredGs, syncRes };
        """,
    )
    assert len(res["courseParsed"]["gradescopeLinks"]) == 2
    assert res["courseParsed"]["gradescopeLinks"][0]["launch_url"] == "https://moodle26.technion.ac.il/mod/lti/launch.php?id=88123"
    assert len(res["parsedGs"]) == 4  # Includes Sandbox before filtering
    assert len(res["filteredGs"]) == 3  # Sandbox excluded!
    assert all("sandbox" not in t["title"].lower() for t in res["filteredGs"])

    hw1, hw2, hw3 = res["filteredGs"]
    assert hw1["source"] == "Gradescope"
    assert hw1["course_key"] == "02340114"
    assert hw1["completed"] is True
    assert "10.0 / 10.0" in hw1["progress_text"]
    assert hw1["start_timestamp"] is not None
    assert hw1["due_timestamp"] is not None

    assert hw2["completed"] is False
    assert hw2["open_state"] == "open"
    assert hw2["url"] == "https://www.gradescope.com/courses/777111/assignments/1002"

    assert hw3["open_state"] == "not_open"
    assert hw3["progress_text"] == "טרם נפתח"

    assert len(res["syncRes"]["assignments"]) == 3
    assert any(c["name"] == "_gradescope_session" for c in res["syncRes"]["cookies"])

    # Also test Python scraper's parse_gradescope_course_page directly
    import sys
    sys.path.insert(0, str(ROOT / ".agents" / "skills" / "technion-assignments" / "scripts"))
    import fetch_assignments as fa
    py_gs_html = """
      <table id="assignments-student-table">
        <thead><tr role="row"><th>Name</th><th>Status</th><th>Dates</th></tr></thead>
        <tbody>
          <tr role="row">
            <th class="table--primaryLink"><a href="/courses/777111/assignments/1001">HW1</a></th>
            <td>10.0 / 10.0</td>
            <td>
              <time class="submissionTimeChart--releaseDate" datetime="2026-11-01T08:00:00+02:00"></time>
              <time class="submissionTimeChart--dueDate" datetime="2026-11-18T23:59:00+02:00"></time>
            </td>
          </tr>
          <tr role="row">
            <th class="table--primaryLink"><button class="js-submitAssignment" data-assignment-id="1003">Sandbox</button></th>
            <td>No Submission</td>
            <td><time class="submissionTimeChart--dueDate" datetime="2026-12-30T23:59:00+02:00"></time></td>
          </tr>
        </tbody>
      </table>
    """
    py_sets = fa.parse_gradescope_course_page(
        py_gs_html,
        "https://www.gradescope.com/courses/777111",
        "מבוא למדעי המחשב ח' - 02340114",
        include_closed=True,
    )
    assert len(py_sets) == 1
    assert py_sets[0]["title"] == "HW1"
    assert py_sets[0]["source"] == "Gradescope"
    assert py_sets[0]["completed"] is True


def test_moodle_quiz_locked_and_graded_status():
    res = run_js_module_test(
        [
            ROOT / "api" / "_lib" / "dates.js",
            ROOT / "api" / "_lib" / "url-safety.js",
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "task-filters.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
            ROOT / "api" / "moodle.js",
        ],
        """
        const nowTs = 1794000000;

        // 1. Physics 1140071 task 4: Quiz submitted 3/3 times (locked, grade < 100%)
        const lockedQuizHtml = `
          <div class="quizinfo">
            <p>מספר ניסיונות המענה המותר: 3</p>
          </div>
          <table class="generaltable quizattemptsummary">
            <thead><tr><th>ניסיון</th><th>מצב</th><th>ציון / 10.00</th></tr></thead>
            <tbody>
              <tr><td>1</td><td>הושלם<span class="statedetails">הוגש יום שני, 23 נובמבר 2026</span></td><td>7.00</td></tr>
              <tr><td>2</td><td>הושלם<span class="statedetails">הוגש יום שלישי, 24 נובמבר 2026</span></td><td>8.00</td></tr>
              <tr><td>3</td><td>הושלם<span class="statedetails">הוגש יום רביעי, 25 נובמבר 2026</span></td><td>8.50</td></tr>
            </tbody>
          </table>
          <p>לא ניתן לבצע ניסיונות מענה נוספים</p>
        `;
        const lockedQuizStatus = parseMoodleSubmissionStatus(lockedQuizHtml, nowTs);

        // 2. CS Intro 02340114/7 SEB simulation: Quiz already graded
        const sebGradedQuizHtml = `
          <div data-region="completion-info">
            <span class="badge rounded-pill alert-success"><strong>בוצע:</strong> קבלת ציון</span>
          </div>
          <div id="feedback"><h3>הציון הסופי שלך בבוחן זה הוא 95.00/100.00.</h3></div>
        `;
        const sebGradedStatus = parseMoodleSubmissionStatus(sebGradedQuizHtml, nowTs);

        // 3. Moodle Assignment graded (submissiongraded)
        const assignGradedHtml = `
          <table class="generaltable">
            <tr><th>מצב הציון</th><td class="submissiongraded cell c1 lastcol">הציון ניתן</td></tr>
          </table>
        `;
        const assignGradedStatus = parseMoodleSubmissionStatus(assignGradedHtml, nowTs);

        // 4. Negative cases: in-progress quiz, ungraded assign, view-only completion
        const inProgressQuizHtml = `
          <table class="generaltable quizattemptsummary">
            <tbody><tr><td>1</td><td>בתהליך</td><td></td></tr></tbody>
          </table>
        `;
        const inProgressStatus = parseMoodleSubmissionStatus(inProgressQuizHtml, nowTs);

        const ungradedAssignHtml = `
          <div data-region="completion-info">
            <span class="badge rounded-pill alert-success"><strong>בוצע:</strong> צפייה</span>
            <span class="badge rounded-pill bg-secondary"><strong>לביצוע:</strong> קבלת ציון</span>
          </div>
          <table class="generaltable">
            <tr><th>מצב הציון</th><td class="submissionnotgraded cell c1">לא ניתן ציון</td></tr>
          </table>
        `;
        const ungradedAssignStatus = parseMoodleSubmissionStatus(ungradedAssignHtml, nowTs);

        // 5. executeMoodleSync must verify timeline events (stripping &action=editsubmission) and mark locked/graded quizzes completed
        const fetchedUrls = [];
        const mockFetch = async (url) => {
            const u = String(url);
            fetchedUrls.push(u);
            if (u.endsWith("/my/")) {
                return {
                    url: "https://moodle26.technion.ac.il/my/",
                    headers: { getSetCookie: () => [] },
                    text: async () => '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk1"}};</script></body>'
                };
            }
            if (u.endsWith("/calendar/export.php")) {
                return { url: u, headers: { getSetCookie: () => [] }, text: async () => "" };
            }
            if (u.includes("core_calendar_get_action_events_by_timesort")) {
                return {
                    json: async () => ([{
                        error: false,
                        data: {
                            events: [
                                {
                                    id: 501,
                                    modulename: "quiz",
                                    name: "תרגיל בית 4 מסתיים",
                                    activityname: "תרגיל בית 4",
                                    timesort: nowTs + 86400 * 5,
                                    overdue: false,
                                    course: { id: 678, fullname: "פיסיקה 1מ - חורף - 01140071" },
                                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/quiz/view.php?id=11306" }
                                },
                                {
                                    id: 502,
                                    modulename: "assign",
                                    name: "יש להגיש את SEB simulation",
                                    activityname: "SEB simulation",
                                    timesort: nowTs + 86400 * 5,
                                    overdue: false,
                                    course: { id: 757, fullname: "מבוא למדעי המחשב מ'/ח' - 02340114/7" },
                                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=70999&action=editsubmission" }
                                }
                            ]
                        }
                    }])
                };
            }
            if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
                return { json: async () => ([{ error: false, data: { courses: [] } }]) };
            }
            if (u === "https://moodle26.technion.ac.il/mod/quiz/view.php?id=11306") {
                return { text: async () => lockedQuizHtml };
            }
            if (u === "https://moodle26.technion.ac.il/mod/assign/view.php?id=70999") {
                return { text: async () => assignGradedHtml };
            }
            return { text: async () => "" };
        };

        const syncRes = await executeMoodleSync({
            cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
            moodleUrl: "https://moodle26.technion.ac.il",
            fetchImpl: mockFetch,
            nowTs
        });

        return {
            lockedQuizStatus,
            sebGradedStatus,
            assignGradedStatus,
            inProgressStatus,
            ungradedAssignStatus,
            fetchedUrls,
            syncRes
        };
        """,
    )
    assert res["lockedQuizStatus"]["completed"] is True
    assert res["sebGradedStatus"]["completed"] is True
    assert res["assignGradedStatus"]["completed"] is True
    assert res["inProgressStatus"]["completed"] is False
    assert res["ungradedAssignStatus"]["completed"] is False
    assert "https://moodle26.technion.ac.il/mod/assign/view.php?id=70999" in res["fetchedUrls"]
    assert all("action=editsubmission" not in u for u in res["fetchedUrls"])
    tasks_by_id = {t["id"]: t for t in res["syncRes"]["assignments"]}
    assert tasks_by_id["moodle:11306"]["completed"] is True
    assert tasks_by_id["moodle:70999"]["completed"] is True


def test_webwork_missing_and_advance_tasks():
    res = run_js_module_test(
        [
            ROOT / "api" / "_lib" / "dates.js",
            ROOT / "api" / "_lib" / "url-safety.js",
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "task-filters.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
            ROOT / "api" / "moodle.js",
            ROOT / "api" / "webwork.js",
        ],
        """
        const nowTs = 1797753600; // 2026-12-20T08:00:00Z

        // 1. Open sets with 2 future dates (reduced credit / answers-will-open) must stay 'open'
        const wwReducedFuture = parseWebworkDates(
            "Open, reduced credit starts 25.12.2026 @ 23:59, due 30.12.2026 @ 23:59.",
            "open",
            nowTs
        );
        const wwAnswersOpen = parseWebworkDates(
            "פתוח, הגשה עד 25.12.2026 @ 23:59. התשובות ייפתחו ב-26.12.2026 @ 00:00.",
            "",
            nowTs
        );
        const wwActiveReduced = parseWebworkDates(
            "Open, reduced credit. Due 18.12.2026 @ 23:59.",
            "reduced",
            nowTs
        );

        // 2. Bootstrap 5 sets with nested <li>, empty <a> icon, empty inner <span> in dir=ltr, and plain not-open item
        const wwHtmlNested = `
          <div id="set-list-container">
            <ul class="list-group">
              <li class="list-group-item" data-set-status="open">
                <a href="#"></a>
                <div dir="ltr"><a href="/webwork2/01040064_2627a/HW05">HW05</a></div>
                <ul><li>Sub-note</li></ul>
                <div class="font-sm">Open, reduced credit starts 25.12.2026 @ 23:59, due 30.12.2026 @ 23:59.</div>
              </li>
              <li class="list-group-item" data-set-status="not-open">
                <div dir="ltr"><span class="badge"></span> HW06</div>
                <div class="font-sm">ייפתח ב-27.12.2026 @ 06:00.</div>
              </li>
              <li class="list-group-item" data-set-status="not-open">
                <div>HW07</div>
                <div class="font-sm">Will open on 03.01.2027 @ 06:00.</div>
              </li>
            </ul>
          </div>
        `;
        const parsedNested = parseWebworkSetsPage(
            wwHtmlNested,
            "https://webwork.technion.ac.il/webwork2/01040064_2627a/",
            { moodle_course_id: 615, course_name: "אלגברה 1מ1 - 01040064" },
            nowTs
        );

        // 3. Classic WeBWorK 2 table layout fallback + executeWebworkSync (must not submit WeBWorK <form>)
        const classicHtml = `
          <html><body>
            <form action="/webwork2/01040064_2627a/" method="POST"><input name="displayMode" value="MathJax"/></form>
            <table>
              <tr><th>Name</th><th>Status</th></tr>
              <tr><td><a href="/webwork2/01040064_2627a/HW08">HW08</a></td><td>Open. Due 28.12.2026 @ 23:59.</td></tr>
              <tr><td>HW09</td><td>ייפתח ב-04.01.2027 @ 06:00.</td></tr>
            </table>
          </body></html>
        `;
        const mockFetchClassic = async (url, opts = {}) => {
            const u = String(url);
            if (u.includes("/mod/url/view.php")) {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '<div class="urlworkaround"><a href="https://webwork.technion.ac.il/webwork2/01040064_2627a/">WeBWorK</a></div>'
                };
            }
            if (opts.method === "POST") {
                throw new Error("Should not POST classic WeBWorK options form");
            }
            if (u.includes("/grades")) {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => "" };
            }
            return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => classicHtml };
        };
        const classicSync = await executeWebworkSync({
            cookies: [],
            link: {
                course_id: 615,
                course_name: "אלגברה 1מ1 - 01040064",
                url: "https://moodle26.technion.ac.il/mod/url/view.php?id=9001",
                launch_url: "https://moodle26.technion.ac.il/mod/url/view.php?id=9001"
            },
            fetchImpl: mockFetchClassic,
            nowTs
        });

        // 4. Unnamed WeBWorK LTI discovery even when course already has Gradescope
        const mockFetchMoodleWithUnnamedWw = async (url) => {
            const u = String(url);
            if (u.endsWith("/my/")) {
                return { url: u, headers: { getSetCookie: () => [] }, text: async () => '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk2"}};</script></body>' };
            }
            if (u.endsWith("/calendar/export.php")) {
                return { url: u, headers: { getSetCookie: () => [] }, text: async () => "" };
            }
            if (u.includes("core_calendar_get_action_events_by_timesort")) {
                return { json: async () => ([{ error: false, data: { events: [] } }]) };
            }
            if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
                return { json: async () => ([{ error: false, data: { courses: [{ id: 615, fullname: "אלגברה 1מ1 - 01040064", viewurl: "https://moodle26.technion.ac.il/course/view.php?id=615" }] } }]) };
            }
            if (u.includes("/course/view.php?id=615")) {
                return {
                    text: async () => `
                      <ul>
                        <li class="activity">
                          <a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=88123"><span class="instancename">Gradescope</span></a>
                        </li>
                        <li class="activity">
                          <a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=88999"><span class="instancename">שיעורי בית מקוונים</span></a>
                        </li>
                      </ul>
                    `
                };
            }
            if (u.includes("/mod/lti/launch.php?id=88999")) {
                return {
                    url: u,
                    text: async () => '<form id="ltiLaunchForm" action="https://webwork.technion.ac.il/webwork2/01040064_2627a/" method="POST"></form>'
                };
            }
            return { text: async () => "" };
        };
        const moodleUnnamedRes = await executeMoodleSync({
            cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
            moodleUrl: "https://moodle26.technion.ac.il",
            fetchImpl: mockFetchMoodleWithUnnamedWw,
            nowTs
        });

        return { wwReducedFuture, wwAnswersOpen, wwActiveReduced, parsedNested, classicSync, moodleUnnamedRes };
        """,
    )
    assert res["wwReducedFuture"]["open_state"] == "open"
    assert res["wwReducedFuture"]["start_timestamp"] is None or res["wwReducedFuture"]["due_timestamp"] > res["wwReducedFuture"]["start_timestamp"]
    assert res["wwAnswersOpen"]["open_state"] == "open"
    assert res["wwAnswersOpen"]["due_iso"].startswith("2026-12-25")
    assert res["wwActiveReduced"]["open_state"] == "open"

    assert [s["title"] for s in res["parsedNested"]] == ["HW05", "HW06", "HW07"]
    assert res["parsedNested"][0]["open_state"] == "open"
    assert res["parsedNested"][1]["open_state"] == "not_open"
    assert res["parsedNested"][2]["open_state"] == "not_open"

    assert [s["title"] for s in res["classicSync"]["assignments"]] == ["HW08", "HW09"]
    assert res["classicSync"]["assignments"][0]["open_state"] == "open"
    assert res["classicSync"]["assignments"][1]["open_state"] == "not_open"

    assert len(res["moodleUnnamedRes"]["gradescopeLinks"]) == 1
    assert len(res["moodleUnnamedRes"]["webworkLinks"]) == 1
    assert "88999" in res["moodleUnnamedRes"]["webworkLinks"][0]["launch_url"]


def test_direct_gradescope_login_matching_and_sync():
    res = run_js_module_test(
        [
            ROOT / "api" / "_lib" / "dates.js",
            ROOT / "api" / "_lib" / "url-safety.js",
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "task-filters.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
            ROOT / "api" / "gradescope.js",
        ],
        """
        const nowTs = 1794000000;

        const loginHtml = `
          <html><body>
            <form action="/login" accept-charset="UTF-8" method="post">
              <input name="utf8" type="hidden" value="&#x2713;" autocomplete="off" />
              <input type="hidden" name="authenticity_token" value="csrf_tok_123+abc==" autocomplete="off" />
              <input type="email" name="session[email]" id="session_email" />
              <input type="password" name="session[password]" id="session_password" />
              <input name="session[remember_me]" type="hidden" value="0" />
              <input type="checkbox" value="1" name="session[remember_me]" />
              <input type="submit" name="commit" value="Log In" />
            </form>
          </body></html>
        `;
        const loginForm = parseGradescopeLoginForm(loginHtml);

        const accountHtml = `
          <html><body>
            <h1 class="pageHeading">Your Courses</h1>
            <h2 class="courseList--roleHeading">Instructor Courses</h2>
            <div class="courseList">
              <div class="courseList--term">Fall 2026</div>
              <div class="courseList--coursesForTerm">
                <a class="courseBox" href="/courses/999000">
                  <h3 class="courseBox--shortname">02340114</h3>
                  <div class="courseBox--name">TA Course Should Be Ignored</div>
                </a>
              </div>
            </div>
            <h2 class="courseList--roleHeading">Student Courses</h2>
            <div class="courseList">
              <div class="courseList--term">Winter 2026</div>
              <div class="courseList--coursesForTerm">
                <a class="courseBox" href="/courses/777111">
                  <h3 class="courseBox--shortname">234114</h3>
                  <div class="courseBox--name">Intro to CS</div>
                </a>
                <a class="courseBox" href="/courses/777222">
                  <h3 class="courseBox--shortname">01040064</h3>
                  <div class="courseBox--name">Algebra 1m1</div>
                </a>
                <a class="courseBox" href="/courses/777333">
                  <h3 class="courseBox--shortname">CS-ALGO</h3>
                  <div class="courseBox--name">Data Structures 234218</div>
                </a>
                <a class="courseBox" href="/courses/777444">
                  <h3 class="courseBox--shortname">OLD-999</h3>
                  <div class="courseBox--name">Unrelated Elective</div>
                </a>
              </div>
              <div class="courseList--term">Spring 2025</div>
              <div class="courseList--coursesForTerm">
                <a class="courseBox" href="/courses/555111">
                  <h3 class="courseBox--shortname">02340114</h3>
                  <div class="courseBox--name">Intro to CS (Old Semester)</div>
                </a>
              </div>
            </div>
          </body></html>
        `;
        const parsedCourses = parseGradescopeAccountCourses(accountHtml, "https://www.gradescope.com/account");

        const moodleCourses = [
            { id: 757, course_key: "02340114", fullname: "מבוא למדעי המחשב מ'/ח' - 02340114" },
            { id: 615, course_key: "01040064", fullname: "אלגברה 1מ1 - חורף - 01040064" },
            { id: 801, course_key: "02340218", fullname: "מבני נתונים - 02340218" }
        ];

        const m6 = matchGradescopeCourseToMoodle(parsedCourses[0], moodleCourses);
        const m8 = matchGradescopeCourseToMoodle(parsedCourses[1], moodleCourses);
        const mNameNum = matchGradescopeCourseToMoodle(parsedCourses[2], moodleCourses);
        const mUnmatched = matchGradescopeCourseToMoodle(parsedCourses[3], moodleCourses);
        const mPrefixed6 = matchGradescopeCourseToMoodle({ shortname: "CS234114", name: "Intro" }, moodleCourses);
        const crossListedMoodle = [
            { id: 757, course_key: "02340114", fullname: "מבוא למדעי המחשב מ'/ח' - 02340114/7" },
            { id: 901, course_key: "00440252", fullname: "מערכות ספרתיות - 00440252" }
        ];
        const mCrossListed = matchGradescopeCourseToMoodle({ shortname: "234117", name: "Intro to CS H" }, crossListedMoodle);
        const mSpaced6 = matchGradescopeCourseToMoodle({ shortname: "234 114", name: "Intro" }, crossListedMoodle);
        const mFiveDigit = matchGradescopeCourseToMoodle({ shortname: "44252", name: "Digital Systems" }, crossListedMoodle);
        const mSevenDigitLeadingZero = matchGradescopeCourseToMoodle(
            { shortname: "0234114/7 Winter 2026-27", name: "Introduction to CS in C" },
            crossListedMoodle
        );
        const mSevenDigitSlashVariant = matchGradescopeCourseToMoodle(
            { shortname: "0234114/7 Winter 2026-27", name: "Introduction to CS in C" },
            [{ id: 758, course_key: "02340117", fullname: "מבוא למדעי המחשב ח' - 02340117" }]
        );

        // Real Gradescope /account markup uses h2.pageHeading + button.js-createNewCourse for staff+student users
        const realGsAccountHtml = `
          <div id="account-show">
            <h1 class="pageHeading">Your Courses</h1>
            <button class="js-createNewCourse">Create Course</button>
            <div class="courseList">
              <div class="courseList--term">Winter 2026</div>
              <div class="courseList--coursesForTerm">
                <a class="courseBox" href="/courses/888001">
                  <h3 class="courseBox--shortname">02340114</h3>
                  <div class="courseBox--name">TA Section</div>
                </a>
              </div>
            </div>
            <h2 class="pageHeading">Student Courses</h2>
            <div class="courseList">
              <div class="courseList--term">Winter 2026</div>
              <div class="courseList--coursesForTerm">
                <a class="courseBox" href="/courses/888002">
                  <h3 class="courseBox--shortname">01040064</h3>
                  <div class="courseBox--name">Algebra 1m1</div>
                </a>
              </div>
            </div>
          </div>
        `;
        const parsedRealAccount = parseGradescopeAccountCourses(realGsAccountHtml, "https://www.gradescope.com/account");

        const coursePage777111 = `
          <table id="assignments-student-table">
            <tbody>
              <tr role="row">
                <th class="table--primaryLink"><a href="/courses/777111/assignments/1001">HW1</a></th>
                <td>No Submission</td>
                <td><time class="submissionTimeChart--dueDate" datetime="2026-11-18T23:59:00+02:00"></time></td>
              </tr>
              <tr role="row">
                <th class="table--primaryLink"><a href="/courses/777111/assignments/1002">Sandbox</a></th>
                <td>No Submission</td>
                <td><time class="submissionTimeChart--dueDate" datetime="2026-11-25T23:59:00+02:00"></time></td>
              </tr>
            </tbody>
          </table>
        `;
        const coursePage777222 = `
          <table id="assignments-student-table">
            <tbody>
              <tr role="row">
                <th class="table--primaryLink"><a href="/courses/777222/assignments/2001">Sheet 1</a></th>
                <td>9.5 / 10.0</td>
                <td><time class="submissionTimeChart--dueDate" datetime="2026-11-12T23:59:00+02:00"></time></td>
              </tr>
            </tbody>
          </table>
        `;
        const coursePage777333 = `<table id="assignments-student-table"><tbody></tbody></table>`;

        // 1. Fresh login flow (no existing GS cookies)
        const freshCalls = [];
        let capturedPostBody = "";
        let capturedPostHeaders = null;
        const mockFetchFresh = async (url, opts = {}) => {
            const u = String(url);
            freshCalls.push(`${opts.method || "GET"} ${u}`);
            if (u === "https://www.gradescope.com/login" && (opts.method || "GET") === "GET") {
                return {
                    status: 200,
                    url: u,
                    headers: {
                        get: () => null,
                        getSetCookie: () => ["_gradescope_session=prelogin_sess; Path=/; HttpOnly"]
                    },
                    text: async () => loginHtml
                };
            }
            if (u === "https://www.gradescope.com/login" && opts.method === "POST") {
                capturedPostBody = String(opts.body || "");
                capturedPostHeaders = opts.headers || {};
                return {
                    status: 302,
                    url: u,
                    headers: {
                        get: (k) => String(k).toLowerCase() === "location" ? "/account" : null,
                        getSetCookie: () => [
                            "_gradescope_session=authed_sess_1; Path=/; HttpOnly",
                            "signed_token=signed_tok_1; Path=/; HttpOnly"
                        ]
                    },
                    text: async () => ""
                };
            }
            if (u === "https://www.gradescope.com/account") {
                const hdr = (opts.headers && (opts.headers.Cookie || opts.headers.cookie)) || "";
                if (!hdr.includes("_gradescope_session=authed_sess_1")) {
                    throw new Error("Missing authed session on /account: " + hdr);
                }
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => accountHtml };
            }
            if (u === "https://www.gradescope.com/courses/777111") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => coursePage777111 };
            }
            if (u === "https://www.gradescope.com/courses/777222") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => coursePage777222 };
            }
            if (u === "https://www.gradescope.com/courses/777333") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => coursePage777333 };
            }
            throw new Error("Unexpected URL fetched: " + u);
        };

        const freshRes = await executeDirectGradescopeSync({
            cookies: [],
            email: "student@campus.technion.ac.il",
            password: "gs-secret-password",
            courses: moodleCourses,
            fetchImpl: mockFetchFresh,
            nowTs
        });

        // 2. Cookie reuse fast path (skips /login completely)
        const reuseCalls = [];
        const mockFetchReuse = async (url, opts = {}) => {
            const u = String(url);
            reuseCalls.push(`${opts.method || "GET"} ${u}`);
            if (u === "https://www.gradescope.com/account") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => accountHtml };
            }
            if (u === "https://www.gradescope.com/courses/777111") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => coursePage777111 };
            }
            if (u === "https://www.gradescope.com/courses/777222") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => coursePage777222 };
            }
            if (u === "https://www.gradescope.com/courses/777333") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => coursePage777333 };
            }
            throw new Error("Unexpected URL on reuse: " + u);
        };
        const reuseRes = await executeDirectGradescopeSync({
            cookies: freshRes.cookies,
            email: "student@campus.technion.ac.il",
            password: "gs-secret-password",
            courses: moodleCourses,
            fetchImpl: mockFetchReuse,
            nowTs
        });

        // 3. Invalid password handling
        const mockFetchBadPass = async (url, opts = {}) => {
            const u = String(url);
            if (u === "https://www.gradescope.com/login" && (opts.method || "GET") === "GET") {
                return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => ["_gradescope_session=pre2; Path=/"] }, text: async () => loginHtml };
            }
            if (u === "https://www.gradescope.com/login" && opts.method === "POST") {
                return {
                    status: 200,
                    url: u,
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => `<div class="alert alert-error">Invalid email/password combination.</div>` + loginHtml
                };
            }
            throw new Error("Unexpected URL on bad pass: " + u);
        };
        const badPassRes = await executeDirectGradescopeSync({
            cookies: [],
            email: "student@campus.technion.ac.il",
            password: "wrong-password",
            courses: moodleCourses,
            fetchImpl: mockFetchBadPass,
            nowTs
        });

        // 4. Missing password must refuse to sync even if Gradescope cookies exist
        let noPassFetchCalled = false;
        const noPassRes = await executeDirectGradescopeSync({
            cookies: freshRes.cookies,
            email: "student@campus.technion.ac.il",
            password: "",
            courses: moodleCourses,
            fetchImpl: async () => { noPassFetchCalled = true; throw new Error("Should not fetch without password"); },
            nowTs
        });

        // 5. Unmatched courses must surface a clear non-blocking warning instead of failing silently
        const unmatchedSyncRes = await executeDirectGradescopeSync({
            cookies: freshRes.cookies,
            email: "student@campus.technion.ac.il",
            password: "gs-secret-password",
            courses: [{ id: 999, course_key: "09990999", fullname: "קורס אחר לגמרי - 09990999" }],
            fetchImpl: mockFetchReuse,
            nowTs
        });

        return {
            loginForm,
            parsedCourses,
            parsedRealAccount,
            m6,
            m8,
            mNameNum,
            mUnmatched,
            mPrefixed6,
            mCrossListed,
            mSpaced6,
            mFiveDigit,
            mSevenDigitLeadingZero,
            mSevenDigitSlashVariant,
            freshCalls,
            capturedPostBody,
            capturedPostHeaders,
            freshRes,
            reuseCalls,
            reuseRes,
            badPassRes,
            noPassRes,
            noPassFetchCalled,
            unmatchedSyncRes
        };
        """,
    )

    assert res["loginForm"]["authenticityToken"] == "csrf_tok_123+abc=="
    assert len(res["parsedCourses"]) == 5  # Only Student Courses (Instructor course 999000 excluded!)
    assert all(c["gs_course_id"] != "999000" for c in res["parsedCourses"])
    assert res["parsedCourses"][0]["gs_course_id"] == "777111"
    assert res["parsedCourses"][0]["term"] == "Winter 2026"
    assert res["parsedCourses"][4]["gs_course_id"] == "555111"
    assert res["parsedCourses"][4]["term"] == "Spring 2025"

    assert res["m6"]["course_key"] == "02340114"
    assert res["m8"]["course_key"] == "01040064"
    assert res["mNameNum"]["course_key"] == "02340218"
    assert res["mUnmatched"] is None
    assert res["mPrefixed6"]["course_key"] == "02340114"
    assert res["mCrossListed"]["course_key"] == "02340114"
    assert res["mSpaced6"]["course_key"] == "02340114"
    assert res["mFiveDigit"]["course_key"] == "00440252"
    assert res["mSevenDigitLeadingZero"]["course_key"] == "02340114"
    assert res["mSevenDigitSlashVariant"]["course_key"] == "02340117"
    assert len(res["parsedRealAccount"]) == 1
    assert res["parsedRealAccount"][0]["gs_course_id"] == "888002"

    assert "POST https://www.gradescope.com/login" in res["freshCalls"]
    assert "authenticity_token=csrf_tok_123%2Babc%3D%3D" in res["capturedPostBody"]
    assert "session%5Bemail%5D=student%40campus.technion.ac.il" in res["capturedPostBody"]
    assert "session%5Bpassword%5D=gs-secret-password" in res["capturedPostBody"]
    assert "session%5Bremember_me%5D=1" in res["capturedPostBody"]
    assert res["capturedPostHeaders"].get("Origin") == "https://www.gradescope.com"
    assert "https://www.gradescope.com/courses/555111" not in " ".join(res["freshCalls"])  # Old duplicate term skipped
    assert "https://www.gradescope.com/courses/777444" not in " ".join(res["freshCalls"])  # Unmatched course skipped

    assert len(res["freshRes"]["assignments"]) == 2  # HW1 + Sheet 1 (Sandbox excluded)
    by_title = {a["title"]: a for a in res["freshRes"]["assignments"]}
    assert by_title["HW1"]["course_key"] == "02340114"
    assert by_title["HW1"]["course_name"] == "מבוא למדעי המחשב מ'/ח' - 02340114"
    assert by_title["HW1"]["url"] == "https://www.gradescope.com/courses/777111/assignments/1001"
    assert by_title["HW1"]["launch_url"] is None
    assert by_title["Sheet 1"]["course_key"] == "01040064"
    assert by_title["Sheet 1"]["completed"] is True
    assert by_title["Sheet 1"]["launch_url"] is None
    assert any(c["name"] == "signed_token" for c in res["freshRes"]["cookies"])

    assert all("/login" not in c for c in res["reuseCalls"])
    assert len(res["reuseRes"]["assignments"]) == 2

    assert res["badPassRes"]["authError"] is True
    assert res["badPassRes"]["assignments"] == []
    assert res["noPassFetchCalled"] is False
    assert res["noPassRes"]["assignments"] == []
    assert res["unmatchedSyncRes"]["assignments"] == []
    assert res["unmatchedSyncRes"].get("warning")
    assert "Gradescope" in res["unmatchedSyncRes"]["warning"]


if __name__ == "__main__":
    test_dates_and_cookies()
    print("PASS: test_dates_and_cookies")
    test_html_parsers()
    print("PASS: test_html_parsers")
    test_serverless_handlers()
    print("PASS: test_serverless_handlers")
    test_ios_auth_mitigations_and_deadline_grace()
    print("PASS: test_ios_auth_mitigations_and_deadline_grace")
    test_gradescope_parsing_and_sync()
    print("PASS: test_gradescope_parsing_and_sync")
    test_moodle_quiz_locked_and_graded_status()
    print("PASS: test_moodle_quiz_locked_and_graded_status")
    test_webwork_missing_and_advance_tasks()
    print("PASS: test_webwork_missing_and_advance_tasks")
    test_direct_gradescope_login_matching_and_sync()
    print("PASS: test_direct_gradescope_login_matching_and_sync")
