from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def strip_es_syntax(js_code: str) -> str:
    lines = []
    for line in js_code.splitlines():
        s = line.strip()
        if s.startswith("import "):
            continue
        if s.startswith("export async function "):
            line = line.replace("export async function ", "async function ", 1)
        elif s.startswith("export function "):
            line = line.replace("export function ", "function ", 1)
        elif s.startswith("export const "):
            line = line.replace("export const ", "const ", 1)
        elif s.startswith("export default "):
            line = line.replace("export default ", "", 1)
        lines.append(line)
    return "\n".join(lines)


def run_js_module_test(module_paths: list[Path], script_body: str):
    bundle_parts = [strip_es_syntax(p.read_text(encoding="utf-8")) for p in module_paths]
    bundle = "\n".join(bundle_parts) + "\n" + script_body
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        page = browser.new_page()
        res = page.evaluate(f"async () => {{ {bundle} }}")
        browser.close()
        return res


def test_dates_and_cookies():
    res = run_js_module_test(
        [ROOT / "api" / "_lib" / "dates.js", ROOT / "api" / "_lib" / "cookies.js"],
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
            ROOT / "api" / "_lib" / "cookies.js",
            ROOT / "api" / "_lib" / "html-parsers.js",
        ],
        """
        const nowTs = 1794000000;
        const myHtml = `<html><body class="loggedin"><script>window.M = { cfg: { sesskey: "abc123sess" } };</script><a href="/login/logout.php">Logout</a></body></html>`;
        const sesskey = extractMoodleSesskey(myHtml);

        const courseHtml = `
          <ul>
            <li class="activity">
              <div class="activity-item">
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
                <div data-region="activity-dates">
                  נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM
                </div>
              </div>
            </li>
            <li class="activity">
              <div class="activity-item">
                <a href="https://moodle26.technion.ac.il/mod/quiz/view.php?id=95999">
                  <span class="instancename">בוחן עתידי בוחן</span>
                </a>
                <div data-region="activity-dates">
                  ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM מסתיים: יום שלישי, 1 דצמבר 2026, 11:59 PM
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

        const subHtml = `<div class="submissionstatussubmitted">הוגש למתן ציון</div>`;
        const subStatus = parseMoodleSubmissionStatus(subHtml);

        const ltiHtml = `
          <form action="https://webwork.technion.ac.il/webwork2/01040012_2627a/" method="POST">
            <input type="hidden" name="oauth_consumer_key" value="technion" />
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

        return { sesskey, courseParsed, subStatus, ltiForm, mergedSets };
        """,
    )
    assert res["sesskey"] == "abc123sess"
    assert len(res["courseParsed"]["webworkLinks"]) == 1
    assert res["courseParsed"]["webworkLinks"][0]["launch_url"] == "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545"
    assert len(res["courseParsed"]["extraAssignments"]) == 2
    assert res["courseParsed"]["extraAssignments"][0]["title"] == "תרגיל פתוח 1"
    assert res["courseParsed"]["extraAssignments"][0]["open_state"] == "open"
    assert res["courseParsed"]["extraAssignments"][1]["open_state"] == "not_open"
    assert res["subStatus"]["completed"] is True
    assert res["ltiForm"]["actionUrl"] == "https://webwork.technion.ac.il/webwork2/01040012_2627a/"
    assert res["ltiForm"]["fields"]["oauth_consumer_key"] == "technion"
    assert len(res["mergedSets"]) == 2
    hw01 = res["mergedSets"][0]
    hw08 = res["mergedSets"][1]
    assert hw01["completed"] is True
    assert hw01["course_key"] == "01040012"
    assert hw01["course_name"] == "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012"
    assert hw08["open_state"] == "not_open"
    assert hw08["start_timestamp"] is not None
    assert hw08["due_timestamp"] is None


if __name__ == "__main__":
    test_dates_and_cookies()
    print("PASS: test_dates_and_cookies")
    test_html_parsers()
    print("PASS: test_html_parsers")
