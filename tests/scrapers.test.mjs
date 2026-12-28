import test from "node:test";
import assert from "node:assert/strict";

import {
  extractCourseKey,
  parseMoodleActivityDates,
  parseWebworkDates
} from "../web/scrapers/lib/dates.js";
import {
  serializeCookieHeader,
  parseSetCookieHeaders,
  mergeCookieJars
} from "../web/scrapers/lib/cookies.js";
import { filterExcludedTasks } from "../web/scrapers/lib/task-filters.js";
import {
  extractMoodleSesskey,
  applyMicrosoftLoginHint,
  extractMoodleCalendarExportProp,
  parseMoodleIcsCalendar,
  parseMoodleCoursePage,
  parseMoodleSubmissionStatus,
  parseLtiLaunchForm,
  parseWebworkSetsPage,
  parseWebworkGradesPage,
  mergeWebworkGrades,
  parseGradescopeCoursePage
} from "../web/scrapers/lib/html-parsers.js";
import { executeMoodleSync } from "../web/scrapers/moodle.js";
import { executeWebworkSync } from "../web/scrapers/webwork.js";
import {
  executeGradescopeSync,
  executeDirectGradescopeSync,
  matchGradescopeCourseToMoodle
} from "../web/scrapers/gradescope.js";
import { parseGradescopeDashboardPage } from "../web/scrapers/lib/html-parsers.js";

test("dates and cookies parsing", () => {
  const nowTs = 1794000000; // 2026-11-06
  const m1 = parseMoodleActivityDates(
    "נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM",
    nowTs
  );
  const mFuture = parseMoodleActivityDates(
    "ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM מסתיים: יום שלישי, 1 דצמבר 2026, 11:59 PM",
    nowTs
  );
  const mOnlyOpen = parseMoodleActivityDates("נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM", nowTs);
  const mOnlyFutureOpen = parseMoodleActivityDates("ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM", nowTs);
  const wwFuture = parseWebworkDates("ייפתח ב-25.11.2026 @ 06:00.", "not-open", nowTs);
  const wwOpen = parseWebworkDates("Open. Due 08.11.2026 @ 23:59.", "open", nowTs);
  const wwClosed = parseWebworkDates("Closed. Due 01.11.2026 @ 23:59.", "past-due", nowTs);
  const key1 = extractCourseKey("חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012 (01040012_2627a)");

  const jar = mergeCookieJars(
    [{ name: "MoodleSession", value: "old", domain: "moodle26.technion.ac.il", path: "/" }],
    parseSetCookieHeaders(
      ["MoodleSession=newval; Path=/; Secure; HttpOnly"],
      "https://moodle26.technion.ac.il/my/"
    )
  );
  const hdr = serializeCookieHeader(jar, "https://moodle26.technion.ac.il/lib/ajax/service.php");

  assert.notEqual(m1.start_timestamp, null);
  assert.notEqual(m1.due_timestamp, null);
  assert.ok(m1.due_timestamp > m1.start_timestamp);
  assert.equal(m1.open_state, "open");
  assert.equal(mFuture.open_state, "not_open");
  assert.notEqual(mFuture.start_timestamp, null);
  assert.notEqual(mFuture.due_timestamp, null);
  assert.notEqual(mOnlyOpen.start_timestamp, null);
  assert.equal(mOnlyOpen.due_timestamp, null);
  assert.equal(mOnlyOpen.open_state, "open");
  assert.notEqual(mOnlyFutureOpen.start_timestamp, null);
  assert.equal(mOnlyFutureOpen.due_timestamp, null);
  assert.equal(mOnlyFutureOpen.open_state, "not_open");
  assert.equal(wwFuture.open_state, "not_open");
  assert.notEqual(wwFuture.start_timestamp, null);
  assert.equal(wwFuture.due_timestamp, null);
  assert.equal(wwOpen.open_state, "open");
  assert.notEqual(wwOpen.due_timestamp, null);
  assert.equal(wwClosed.open_state, "closed");
  assert.equal(key1, "01040012");
  assert.equal(hdr, "MoodleSession=newval");
});

test("html parsers: sesskey, login_hint, ICS, course page, submission, LTI, WeBWorK", () => {
  const nowTs = 1794000000;
  const myHtml = `<html><body class="loggedin"><script>window.M = { cfg: { sesskey: "abc123sess" } };</script><a href="/login/logout.php">Logout</a></body></html>`;
  assert.equal(extractMoodleSesskey(myHtml), "abc123sess");

  const guestHtml = `<html><body class="notloggedin"><script>window.M = { cfg: { sesskey: "guestsess" } };</script></body></html>`;
  assert.equal(extractMoodleSesskey(guestHtml), null);

  const hintedUrl = applyMicrosoftLoginHint(
    "https://login.microsoftonline.com/f1502c4c-ee2e-411c-9715-c855f6753b84/oauth2/authorize?client_id=abc&prompt=login",
    "student@campus.technion.ac.il"
  );
  assert.ok(hintedUrl.includes("login_hint=student%40campus.technion.ac.il"));
  assert.ok(!hintedUrl.includes("prompt="));
  assert.equal(applyMicrosoftLoginHint(hintedUrl, "student@campus.technion.ac.il"), null);
  // Display names without '@' must never be sent as login_hint
  assert.equal(
    applyMicrosoftLoginHint(
      "https://login.microsoftonline.com/f1502c4c-ee2e-411c-9715-c855f6753b84/oauth2/authorize?client_id=abc&prompt=login",
      "Student Name"
    ),
    null
  );

  const exportHtml = `<input type="text" id="calendarexporturl" value="https://moodle26.technion.ac.il/calendar/export_execute.php?userid=54321&amp;authtoken=deadbeef123456&amp;preset_what=all&amp;preset_time=recentupcoming" />`;
  assert.equal(extractMoodleCalendarExportProp(exportHtml), "userid=54321&authtoken=deadbeef123456");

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
  ].join("\r\n");
  const icsParsed = parseMoodleIcsCalendar(
    icsSample,
    [{ id: 601, course_key: "01040012", fullname: 'חדו"א 1ת - 01040012' }],
    "https://moodle26.technion.ac.il",
    nowTs
  );
  assert.equal(icsParsed.length, 1);
  assert.equal(icsParsed[0].title, "תרגיל בית 3");
  assert.equal(icsParsed[0].course_key, "01040012");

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
  assert.equal(courseParsed.webworkLinks.length, 1);
  assert.equal(
    courseParsed.webworkLinks[0].launch_url,
    "https://moodle26.technion.ac.il/mod/lti/launch.php?id=68545"
  );
  assert.equal(courseParsed.extraAssignments.length, 2);
  assert.equal(courseParsed.extraAssignments[0].title, "תרגיל פתוח 1");
  assert.equal(courseParsed.extraAssignments[0].open_state, "open");
  assert.notEqual(courseParsed.extraAssignments[0].start_timestamp, null);
  assert.notEqual(courseParsed.extraAssignments[0].due_timestamp, null);
  assert.equal(courseParsed.extraAssignments[1].open_state, "not_open");
  assert.notEqual(courseParsed.extraAssignments[1].due_timestamp, null);

  const subHtml = `
    <div data-region="activity-dates">
      <div><strong>נפתח:</strong> יום שלישי, 3 נובמבר 2026, 1:00 PM</div>
      <div><strong>מסתיים:</strong> יום שלישי, 24 נובמבר 2026, 11:59 PM</div>
    </div>
    <div class="submissionstatussubmitted">הוגש למתן ציון</div>
  `;
  const subStatus = parseMoodleSubmissionStatus(subHtml, nowTs);
  assert.equal(subStatus.completed, true);
  assert.notEqual(subStatus.due_timestamp, null);

  const ltiHtml = `
    <form action="https://webwork.technion.ac.il/webwork2/01040012_2627a/" method="POST">
      <input type="hidden" name="oauth_consumer_key" value="technion" />
      <input type="hidden" name="context_title" value="חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012" />
      <input type="hidden" name="lis_person_contact_email_primary" value="student@campus.technion.ac.il" />
    </form>
  `;
  const ltiForm = parseLtiLaunchForm(ltiHtml);
  assert.equal(ltiForm.actionUrl, "https://webwork.technion.ac.il/webwork2/01040012_2627a/");
  assert.equal(ltiForm.fields.oauth_consumer_key, "technion");
  assert.equal(ltiForm.fields.context_title, "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012");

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
  const mergedSets = mergeWebworkGrades(wwSets, parseWebworkGradesPage(gradesHtml));
  assert.equal(mergedSets.length, 2);
  assert.equal(mergedSets[0].completed, true);
  assert.equal(mergedSets[0].course_key, "01040012");
  assert.equal(mergedSets[0].course_name, "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012");
  assert.equal(mergedSets[1].open_state, "not_open");
  assert.notEqual(mergedSets[1].start_timestamp, null);
  assert.equal(mergedSets[1].due_timestamp, null);
});

test("moodle, silent OIDC refresh, SESSION_EXPIRED, and WeBWorK sync", async () => {
  const mockFetchMoodle = async (url) => {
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
        text: async () =>
          '<input id="calendarexporturl" value="https://moodle26.technion.ac.il/calendar/export_execute.php?userid=777&authtoken=abc999def&preset_what=all" />'
      };
    }
    if (u.includes("core_calendar_get_action_events_by_timesort")) {
      return {
        json: async () => [
          {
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
                  course: { id: 601, fullname: 'חדו"א 1ת - 01040012' },
                  action: {
                    actionable: true,
                    url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=95198"
                  }
                },
                {
                  id: 11,
                  modulename: "assign",
                  name: "יש להגיש את בקשת מילואים",
                  activityname: "בקשה להפחתת מספר גיליונות מחושבים לציון הסופי (עבור משרתי מילואים)",
                  timesort: 1807012800,
                  overdue: false,
                  course: { id: 678, fullname: "פיסיקה 1מ - חורף - 01140071" },
                  action: {
                    actionable: true,
                    url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=11297"
                  }
                },
                {
                  id: 12,
                  modulename: "assign",
                  name: "Miluim exemptions",
                  activityname: "טופס הקלות מילואים / Miluim",
                  timesort: 1807012800,
                  overdue: false,
                  course: { id: 700, fullname: "מבוא למדעי המחשב - 02340114" },
                  action: {
                    actionable: true,
                    url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=77777"
                  }
                }
              ]
            }
          }
        ]
      };
    }
    if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
      return {
        json: async () => [
          {
            error: false,
            data: {
              courses: [
                {
                  id: 601,
                  fullname: 'חדו"א 1ת - 01040012',
                  viewurl: "https://moodle26.technion.ac.il/course/view.php?id=601"
                }
              ]
            }
          }
        ]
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
  assert.equal(moodleResult.assignments.length, 1);
  assert.equal(moodleResult.moodleCalProp, "userid=777&authtoken=abc999def");
  assert.notEqual(moodleResult.assignments[0].start_timestamp, null);
  assert.equal(moodleResult.webworkLinks.length, 1);

  // Silent OIDC refresh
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
          get: (k) =>
            k.toLowerCase() === "location"
              ? "https://login.microsoftonline.com/f1502c4c/oauth2/authorize?client_id=1&prompt=login"
              : null,
          getSetCookie: () => []
        },
        text: async () => ""
      };
    }
    if (u.includes("login.microsoftonline.com")) {
      assert.ok(u.includes("login_hint=student%40campus.technion.ac.il"));
      assert.ok(!u.includes("prompt="));
      return {
        status: 200,
        url: u,
        headers: { get: () => null, getSetCookie: () => [] },
        text: async () =>
          '<form action="https://moodle26.technion.ac.il/auth/oidc/" method="POST"><input name="code" value="oidc_code_123"/><input name="state" value="st1"/></form>'
      };
    }
    if (u === "https://moodle26.technion.ac.il/auth/oidc/" && opts.method === "POST") {
      return {
        status: 302,
        url: u,
        headers: {
          get: (k) => (k.toLowerCase() === "location" ? "https://moodle26.technion.ac.il/my/" : null),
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
  assert.equal(silentRefreshSync.assignments.length, 1);
  assert.ok(
    silentRefreshSync.cookies.some((c) => c.name === "MoodleSession" && c.value === "fresh_moodle")
  );

  // SESSION_EXPIRED error when redirected to login without iCal fallback
  await assert.rejects(
    () =>
      executeMoodleSync({
        cookies: [],
        moodleUrl: "https://moodle26.technion.ac.il",
        fetchImpl: async () => ({
          url: "https://moodle26.technion.ac.il/login/index.php",
          headers: { get: () => null, getSetCookie: () => [] },
          text: async () => '<body class="notloggedin"></body>'
        }),
        nowTs: 1794000000
      }),
    (err) => err.message === "SESSION_EXPIRED" && err.statusCode === 401
  );

  // WeBWorK LTI launch + Sets & Grades
  const mockFetchWw = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("/mod/lti/launch.php")) {
      return {
        status: 200,
        url: u,
        headers: { get: () => null, getSetCookie: () => [] },
        text: async () =>
          '<form action="https://webwork.technion.ac.il/webwork2/01040012_2627a/" method="POST"><input name="key" value="k1"/></form>'
      };
    }
    if (opts.method === "POST") {
      assert.equal(opts.redirect, "manual");
      return {
        status: 302,
        url: u,
        headers: {
          get: (name) =>
            String(name).toLowerCase() === "location"
              ? "https://webwork.technion.ac.il/webwork2/01040012_2627a/?effectiveUser=s"
              : null,
          getSetCookie: () => ["WeBWorKCourseAuthen=ww1; Path=/"]
        },
        text: async () => ""
      };
    }
    const cookieHeader = (opts.headers && (opts.headers.Cookie || opts.headers.cookie)) || "";
    assert.ok(cookieHeader.includes("WeBWorKCourseAuthen=ww1"));
    if (u.includes("/grades")) {
      return {
        status: 200,
        url: u,
        headers: { get: () => null, getSetCookie: () => [] },
        text: async () =>
          '<div class="grade-item"><div class="grade-item-title"><h3>HW01</h3></div><div class="display-grade">100%</div><table class="problem-table"><caption>Score: 5 out of 5</caption></table></div>'
      };
    }
    return {
      status: 200,
      url: "https://webwork.technion.ac.il/webwork2/01040012_2627a/?effectiveUser=s",
      headers: { get: () => null, getSetCookie: () => [] },
      text: async () =>
        '<div id="set-list-container"><ol class="list-group"><li class="list-group-item" data-set-status="open"><div dir="ltr"><a href="/webwork2/01040012_2627a/HW01">HW01</a></div><div class="font-sm">Open. Due 08.11.2026 @ 23:59.</div></li></ol></div>'
    };
  };

  const wwResult = await executeWebworkSync({
    cookies: moodleResult.cookies,
    link: moodleResult.webworkLinks[0],
    fetchImpl: mockFetchWw,
    nowTs: 1794000000
  });
  assert.equal(wwResult.assignments.length, 1);
  assert.equal(wwResult.assignments[0].completed, true);
  assert.equal(wwResult.assignments[0].course_key, "01040012");
});

test("gradescope parsing and LTI 1.3 multi-step sync", async () => {
  const nowTs = 1794000000;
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
  assert.equal(courseParsed.gradescopeLinks.length, 2);
  assert.equal(
    courseParsed.gradescopeLinks[0].launch_url,
    "https://moodle26.technion.ac.il/mod/lti/launch.php?id=88123"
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
  assert.equal(parsedGs.length, 4);
  assert.equal(filteredGs.length, 3);
  assert.ok(filteredGs.every((t) => !t.title.toLowerCase().includes("sandbox")));

  const [hw1, hw2, hw3] = filteredGs;
  assert.equal(hw1.source, "Gradescope");
  assert.equal(hw1.course_key, "02340114");
  assert.equal(hw1.completed, true);
  assert.ok(hw1.progress_text.includes("10.0 / 10.0"));
  assert.equal(hw2.completed, false);
  assert.equal(hw2.open_state, "open");
  assert.equal(hw2.url, "https://www.gradescope.com/courses/777111/assignments/1002");
  assert.equal(hw3.open_state, "not_open");
  assert.equal(hw3.progress_text, "טרם נפתח");

  const mockFetchGs = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("/mod/lti/launch.php")) {
      return {
        status: 200,
        url: u,
        headers: { get: () => null, getSetCookie: () => [] },
        text: async () =>
          '<form id="ltiLaunchForm" action="https://www.gradescope.com/lti/v1_3/login" method="POST"><input name="iss" value="https://moodle26.technion.ac.il"/></form>'
      };
    }
    if (u.includes("/lti/v1_3/login")) {
      return {
        status: 200,
        url: u,
        headers: { get: () => null, getSetCookie: () => [] },
        text: async () =>
          '<form action="https://moodle26.technion.ac.il/mod/lti/auth.php" method="POST"><input name="state" value="s123"/></form>'
      };
    }
    if (u.includes("/mod/lti/auth.php")) {
      return {
        status: 200,
        url: u,
        headers: { get: () => null, getSetCookie: () => [] },
        text: async () =>
          '<form action="https://www.gradescope.com/lti/v1_3/launch" method="POST"><input name="id_token" value="jwt.tok"/></form>'
      };
    }
    if (u.includes("/lti/v1_3/launch")) {
      return {
        status: 302,
        url: u,
        headers: {
          get: (k) =>
            String(k).toLowerCase() === "location"
              ? "https://www.gradescope.com/courses/777111/assignments/1002"
              : null,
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
      assert.ok(hdr.includes("_gradescope_session=gs_sess_1"));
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
  assert.equal(syncRes.assignments.length, 3);
  assert.ok(syncRes.cookies.some((c) => c.name === "_gradescope_session"));
});

test("moodle quiz locked and graded completion status", async () => {
  const nowTs = 1794000000;
  const lockedQuizHtml = `
    <div class="quizinfo"><p>מספר ניסיונות המענה המותר: 3</p></div>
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
  const sebGradedQuizHtml = `
    <div data-region="completion-info">
      <span class="badge rounded-pill alert-success"><strong>בוצע:</strong> קבלת ציון</span>
    </div>
    <div id="feedback"><h3>הציון הסופי שלך בבוחן זה הוא 95.00/100.00.</h3></div>
  `;
  const assignGradedHtml = `
    <table class="generaltable">
      <tr><th>מצב הציון</th><td class="submissiongraded cell c1 lastcol">הציון ניתן</td></tr>
    </table>
  `;
  const inProgressQuizHtml = `
    <table class="generaltable quizattemptsummary">
      <tbody><tr><td>1</td><td>בתהליך</td><td></td></tr></tbody>
    </table>
  `;
  const ungradedAssignHtml = `
    <div data-region="completion-info">
      <span class="badge rounded-pill alert-success"><strong>בוצע:</strong> צפייה</span>
      <span class="badge rounded-pill bg-secondary"><strong>לביצוע:</strong> קבלת ציון</span>
    </div>
    <table class="generaltable">
      <tr><th>מצב הציון</th><td class="submissionnotgraded cell c1">לא ניתן ציון</td></tr>
    </table>
  `;

  assert.equal(parseMoodleSubmissionStatus(lockedQuizHtml, nowTs).completed, true);
  assert.equal(parseMoodleSubmissionStatus(sebGradedQuizHtml, nowTs).completed, true);
  assert.equal(parseMoodleSubmissionStatus(assignGradedHtml, nowTs).completed, true);
  assert.equal(parseMoodleSubmissionStatus(inProgressQuizHtml, nowTs).completed, false);
  assert.equal(parseMoodleSubmissionStatus(ungradedAssignHtml, nowTs).completed, false);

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
        json: async () => [
          {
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
                  action: {
                    actionable: true,
                    url: "https://moodle26.technion.ac.il/mod/quiz/view.php?id=11306"
                  }
                },
                {
                  id: 502,
                  modulename: "assign",
                  name: "יש להגיש את SEB simulation",
                  activityname: "SEB simulation",
                  timesort: nowTs + 86400 * 5,
                  overdue: false,
                  course: { id: 757, fullname: "מבוא למדעי המחשב מ'/ח' - 02340114/7" },
                  action: {
                    actionable: true,
                    url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=70999&action=editsubmission"
                  }
                }
              ]
            }
          }
        ]
      };
    }
    if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
      return { json: async () => [{ error: false, data: { courses: [] } }] };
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

  assert.ok(fetchedUrls.includes("https://moodle26.technion.ac.il/mod/assign/view.php?id=70999"));
  assert.ok(fetchedUrls.every((u) => !u.includes("action=editsubmission")));
  const byId = Object.fromEntries(syncRes.assignments.map((t) => [t.id, t]));
  assert.equal(byId["moodle:11306"].completed, true);
  assert.equal(byId["moodle:70999"].completed, true);
});

test("webwork missing, reduced-credit, nested, classic table, and unnamed LTI discovery", async () => {
  const nowTs = 1797753600; // 2026-12-20T08:00:00Z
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
  assert.equal(wwReducedFuture.open_state, "open");
  assert.ok(wwReducedFuture.start_timestamp === null || wwReducedFuture.due_timestamp > wwReducedFuture.start_timestamp);
  assert.equal(wwAnswersOpen.open_state, "open");
  assert.ok(wwAnswersOpen.due_iso.startsWith("2026-12-25"));
  assert.equal(wwActiveReduced.open_state, "open");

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
  assert.deepEqual(parsedNested.map((s) => s.title), ["HW05", "HW06", "HW07"]);
  assert.equal(parsedNested[0].open_state, "open");
  assert.equal(parsedNested[1].open_state, "not_open");
  assert.equal(parsedNested[2].open_state, "not_open");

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
  const classicSync = await executeWebworkSync({
    cookies: [],
    link: {
      course_id: 615,
      course_name: "אלגברה 1מ1 - 01040064",
      url: "https://moodle26.technion.ac.il/mod/url/view.php?id=9001",
      launch_url: "https://moodle26.technion.ac.il/mod/url/view.php?id=9001"
    },
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("/mod/url/view.php")) {
        return {
          status: 200,
          url: u,
          headers: { get: () => null, getSetCookie: () => [] },
          text: async () =>
            '<div class="urlworkaround"><a href="https://webwork.technion.ac.il/webwork2/01040064_2627a/">WeBWorK</a></div>'
        };
      }
      assert.notEqual(opts.method, "POST", "Should not POST classic WeBWorK options form");
      if (u.includes("/grades")) {
        return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => "" };
      }
      return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => classicHtml };
    },
    nowTs
  });
  assert.deepEqual(classicSync.assignments.map((s) => s.title), ["HW08", "HW09"]);
  assert.equal(classicSync.assignments[0].open_state, "open");
  assert.equal(classicSync.assignments[1].open_state, "not_open");

  const moodleUnnamedRes = await executeMoodleSync({
    cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
    moodleUrl: "https://moodle26.technion.ac.il",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/my/")) {
        return {
          url: u,
          headers: { getSetCookie: () => [] },
          text: async () => '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk2"}};</script></body>'
        };
      }
      if (u.endsWith("/calendar/export.php")) {
        return { url: u, headers: { getSetCookie: () => [] }, text: async () => "" };
      }
      if (u.includes("core_calendar_get_action_events_by_timesort")) {
        return { json: async () => [{ error: false, data: { events: [] } }] };
      }
      if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
        return {
          json: async () => [
            {
              error: false,
              data: {
                courses: [
                  {
                    id: 615,
                    fullname: "אלגברה 1מ1 - 01040064",
                    viewurl: "https://moodle26.technion.ac.il/course/view.php?id=615"
                  }
                ]
              }
            }
          ]
        };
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
          text: async () =>
            '<form id="ltiLaunchForm" action="https://webwork.technion.ac.il/webwork2/01040064_2627a/" method="POST"></form>'
        };
      }
      return { text: async () => "" };
    },
    nowTs
  });
  assert.equal(moodleUnnamedRes.gradescopeLinks.length, 1);
  assert.equal(moodleUnnamedRes.webworkLinks.length, 1);
  assert.ok(moodleUnnamedRes.webworkLinks[0].launch_url.includes("88999"));
});

test("executeMoodleSync deduplicates Gradescope links per course preferring LTI over direct anchor", async () => {
  const res = await executeMoodleSync({
    cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
    moodleUrl: "https://moodle26.technion.ac.il",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/my/")) {
        return {
          url: u,
          headers: { getSetCookie: () => [] },
          text: async () => '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk_dedup"}};</script></body>'
        };
      }
      if (u.endsWith("/calendar/export.php")) {
        return { url: u, headers: { getSetCookie: () => [] }, text: async () => "" };
      }
      if (u.includes("core_calendar_get_action_events_by_timesort")) {
        return { json: async () => [{ error: false, data: { events: [] } }] };
      }
      if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
        return {
          json: async () => [
            {
              error: false,
              data: {
                courses: [
                  {
                    id: 700,
                    fullname: "מבוא למדעי המחשב ח' - 02340114",
                    viewurl: "https://moodle26.technion.ac.il/course/view.php?id=700"
                  }
                ]
              }
            }
          ]
        };
      }
      if (u.includes("/course/view.php?id=700")) {
        return {
          text: async () => `
            <ul>
              <li class="activity">
                <a href="https://www.gradescope.com/courses/777111">גריידסקופ ישיר</a>
              </li>
              <li class="activity">
                <a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=88123"><span class="instancename">Gradescope</span></a>
              </li>
            </ul>
          `
        };
      }
      return { text: async () => "" };
    },
    nowTs: 1794000000
  });
  assert.equal(res.gradescopeLinks.length, 1);
  assert.equal(res.gradescopeLinks[0].type, "lti");
  assert.equal(res.gradescopeLinks[0].launch_url, "https://moodle26.technion.ac.il/mod/lti/launch.php?id=88123");
});

test("faster sync Task 1: initialSesskey skips GET /my/ and falls back cleanly if stale", async () => {
  const seenUrls = [];
  const resFast = await executeMoodleSync({
    cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
    initialSesskey: "sk_fast_123",
    fetchImpl: async (url) => {
      const u = String(url);
      seenUrls.push(u);
      if (u.includes("core_calendar_get_action_events_by_timesort")) {
        assert.ok(u.includes("sesskey=sk_fast_123"));
        return { json: async () => [{ error: false, data: { events: [] } }] };
      }
      if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
        return { json: async () => [{ error: false, data: { courses: [] } }] };
      }
      if (u.endsWith("/calendar/export.php")) {
        return { text: async () => "" };
      }
      throw new Error(`Unexpected URL: ${u}`);
    },
    nowTs: 1794000000
  });
  assert.ok(seenUrls.every((u) => !u.endsWith("/my/")), `Should skip /my/, got: ${seenUrls}`);
  assert.deepEqual(resFast.courses, []);

  // Fallback when initialSesskey is rejected by Moodle AJAX
  const fallbackUrls = [];
  const resFallback = await executeMoodleSync({
    cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
    initialSesskey: "sk_stale",
    fetchImpl: async (url) => {
      const u = String(url);
      fallbackUrls.push(u);
      if (u.includes("sesskey=sk_stale")) {
        return {
          json: async () => [{ error: true, exception: { errorcode: "invalidsesskey", message: "Invalid sesskey" } }]
        };
      }
      if (u.endsWith("/my/")) {
        return {
          url: u,
          headers: { getSetCookie: () => [] },
          text: async () => '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk_fresh"}};</script></body>'
        };
      }
      if (u.includes("sesskey=sk_fresh") && u.includes("core_calendar")) {
        return { json: async () => [{ error: false, data: { events: [] } }] };
      }
      if (u.includes("sesskey=sk_fresh") && u.includes("core_course")) {
        return { json: async () => [{ error: false, data: { courses: [] } }] };
      }
      return { text: async () => "" };
    },
    nowTs: 1794000000
  });
  assert.ok(fallbackUrls.some((u) => u.endsWith("/my/")), "Must fall back to /my/ when initialSesskey fails");
  assert.deepEqual(resFallback.courses, []);
});

test("faster sync Task 2: fetches 6 course pages in a single parallel batch", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const courses = Array.from({ length: 6 }, (_, i) => ({
    id: 700 + i,
    fullname: `Course ${i} - 0104000${i}`,
    viewurl: `https://moodle26.technion.ac.il/course/view.php?id=${700 + i}`
  }));

  await executeMoodleSync({
    cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
    initialSesskey: "sk_batch",
    moodleCalProp: "userid=1&authtoken=abc",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("core_calendar")) return { json: async () => [{ error: false, data: { events: [] } }] };
      if (u.includes("core_course")) return { json: async () => [{ error: false, data: { courses } }] };
      if (u.includes("/course/view.php")) {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return { text: async () => "<ul></ul>" };
      }
      return { text: async () => "" };
    },
    nowTs: 1794000000
  });

  assert.equal(maxInFlight, 6, `Expected all 6 courses fetched concurrently, got maxInFlight=${maxInFlight}`);
});

test("faster sync Task 3: skips Phase 4 status checks for already-completed tasks", async () => {
  const nowTs = 1794000000;
  const fetchedStatusIds = [];
  const res = await executeMoodleSync({
    cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
    initialSesskey: "sk_skip",
    moodleCalProp: "userid=1&authtoken=abc",
    cachedAssignments: [
      {
        id: "moodle:1001",
        source: "Moodle",
        completed: true,
        due_timestamp: nowTs + 86400,
        progress_text: "הושלם (הוגש)"
      }
    ],
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("core_calendar")) {
        return {
          json: async () => [
            {
              error: false,
              data: {
                events: [
                  {
                    id: 1,
                    modulename: "assign",
                    name: "HW1",
                    activityname: "HW1",
                    timesort: nowTs + 86400,
                    overdue: false,
                    course: { id: 601, fullname: "Course - 01040012" },
                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=1001" }
                  },
                  {
                    id: 2,
                    modulename: "assign",
                    name: "HW2",
                    activityname: "HW2",
                    timesort: nowTs + 86400 * 2,
                    overdue: false,
                    course: { id: 601, fullname: "Course - 01040012" },
                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=1002" }
                  }
                ]
              }
            }
          ]
        };
      }
      if (u.includes("core_course")) return { json: async () => [{ error: false, data: { courses: [] } }] };
      if (u.includes("/mod/assign/view.php")) {
        fetchedStatusIds.push(u);
        return { text: async () => "<div>Not submitted</div>" };
      }
      return { text: async () => "" };
    },
    nowTs
  });

  assert.deepEqual(fetchedStatusIds, ["https://moodle26.technion.ac.il/mod/assign/view.php?id=1002"]);
  const hw1 = res.assignments.find((t) => t.id === "moodle:1001");
  assert.equal(hw1.completed, true);
  assert.equal(hw1.progress_text, "הושלם (הוגש)");
});

test("faster sync Task 4 & Task 5: caches LTI probes (7-day TTL) and fires onExternalLinksReady before Phase 4", async () => {
  const nowTs = 1794000000;
  const eventsOrder = [];
  const probedUrls = [];

  const res = await executeMoodleSync({
    cookies: [{ name: "MoodleSession", value: "s1", domain: "moodle26.technion.ac.il", path: "/" }],
    initialSesskey: "sk_lti",
    moodleCalProp: "userid=1&authtoken=abc",
    ltiProbeCache: {
      "8001": { kind: "other", checkedAt: nowTs - 3600 }, // fresh other -> skip probe
      "8002": { kind: "webwork", checkedAt: nowTs - 3600 }, // fresh webwork -> use without probing
      "8003": { kind: "other", checkedAt: nowTs - 8 * 86400 } // expired (>7d) -> must re-probe
    },
    onExternalLinksReady: ({ webworkLinks, gradescopeLinks }) => {
      eventsOrder.push(`external_ready:ww=${webworkLinks.length}:gs=${gradescopeLinks.length}`);
    },
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("core_calendar")) {
        return {
          json: async () => [
            {
              error: false,
              data: {
                events: [
                  {
                    id: 9,
                    modulename: "assign",
                    name: "HW9",
                    activityname: "HW9",
                    timesort: nowTs + 86400,
                    overdue: false,
                    course: { id: 601, fullname: "Course - 01040012" },
                    action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=9009" }
                  }
                ]
              }
            }
          ]
        };
      }
      if (u.includes("core_course")) {
        return {
          json: async () => [
            {
              error: false,
              data: {
                courses: [
                  {
                    id: 601,
                    fullname: "Course - 01040012",
                    viewurl: "https://moodle26.technion.ac.il/course/view.php?id=601"
                  }
                ]
              }
            }
          ]
        };
      }
      if (u.includes("/course/view.php?id=601")) {
        return {
          text: async () => `
            <ul>
              <li class="activity"><a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=8001"><span class="instancename">Panopto</span></a></li>
              <li class="activity"><a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=8002"><span class="instancename">שיעורי בית</span></a></li>
              <li class="activity"><a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=8003"><span class="instancename">הגשות</span></a></li>
            </ul>
          `
        };
      }
      if (u.includes("/mod/lti/launch.php")) {
        probedUrls.push(u);
        return {
          url: u,
          text: async () => '<form action="https://www.gradescope.com/lti/v1_3/login"></form>'
        };
      }
      if (u.includes("/mod/assign/view.php?id=9009")) {
        eventsOrder.push("phase4_status_check");
        return { text: async () => "<div>Open</div>" };
      }
      return { text: async () => "" };
    },
    nowTs
  });

  assert.deepEqual(probedUrls, ["https://moodle26.technion.ac.il/mod/lti/launch.php?id=8003"]);
  assert.equal(res.webworkLinks.length, 1);
  assert.equal(res.gradescopeLinks.length, 1);
  assert.equal(res.ltiProbeCache["8003"].kind, "gradescope");
  assert.equal(eventsOrder[0], "external_ready:ww=1:gs=1");
  assert.equal(eventsOrder[1], "phase4_status_check");
});

test("direct Gradescope dashboard parsing, 6-to-8-digit Technion course matching, and direct sync", async () => {
  const nowTs = 1794000000;
  const dashboardHtml = `
    <html>
      <body>
        <h1 class="pageHeading">Your Courses</h1>
        <h2 class="courseList--term">Winter 2026</h2>
        <div class="courseList--coursesForTerm">
          <a class="courseBox" href="/courses/1435821">
            <h3 class="courseBox--shortname">234114</h3>
            <div class="courseBox--name">Intro to CS</div>
          </a>
          <a class="courseBox" href="/courses/1435999">
            <h3 class="courseBox--shortname">01040064</h3>
            <div class="courseBox--name">Algebra 1m</div>
          </a>
          <a class="courseBox courseBox-new" href="/courses/new">Add a course</a>
        </div>
        <h2 class="courseList--term">Spring 2025</h2>
        <div class="courseList--coursesForTerm">
          <a class="courseBox" href="/courses/1110001">
            <h3 class="courseBox--shortname">234124</h3>
            <div class="courseBox--name">Old Semester Course</div>
          </a>
        </div>
      </body>
    </html>
  `;

  const parsedCourses = parseGradescopeDashboardPage(dashboardHtml, "https://www.gradescope.com/");
  assert.equal(parsedCourses.length, 3);
  assert.equal(parsedCourses[0].courseId, "1435821");
  assert.equal(parsedCourses[0].shortName, "234114");
  assert.equal(parsedCourses[0].term, "Winter 2026");

  const moodleCourses = [
    { id: 757, course_key: "02340114", fullname: "מבוא למדעי המחשב ח' - 02340114" },
    { id: 615, course_key: "01040064", fullname: "אלגברה 1מ1 - 01040064" }
  ];

  // 6-digit Technion code 234114 must match 8-digit Moodle course 02340114
  const matchedCs = matchGradescopeCourseToMoodle(parsedCourses[0], moodleCourses);
  assert.equal(matchedCs.course_key, "02340114");
  assert.equal(matchedCs.course_name, "מבוא למדעי המחשב ח' - 02340114");
  assert.equal(matchedCs.course_id, 757);

  // Unauthenticated redirect -> authRequired: true
  const unauthRes = await executeDirectGradescopeSync({
    cookies: [],
    moodleCourses,
    fetchImpl: async () => ({
      status: 200,
      url: "https://www.gradescope.com/login",
      headers: { get: () => null, getSetCookie: () => [] },
      text: async () => '<form action="/login"><input name="session[email]" /></form>'
    }),
    nowTs
  });
  assert.equal(unauthRes.authRequired, true);
  assert.deepEqual(unauthRes.assignments, []);

  // Authenticated direct sync scrapes latest term courses only (skipping Spring 2025 unmatched course)
  const fetchedCourseIds = [];
  const authRes = await executeDirectGradescopeSync({
    cookies: [{ name: "signed_token", value: "tok1", domain: "gradescope.com", path: "/" }],
    moodleCourses,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u === "https://www.gradescope.com/") {
        return { status: 200, url: u, headers: { get: () => null, getSetCookie: () => [] }, text: async () => dashboardHtml };
      }
      const m = u.match(/\/courses\/(\d+)$/);
      if (m) {
        fetchedCourseIds.push(m[1]);
        return {
          status: 200,
          url: u,
          headers: { get: () => null, getSetCookie: () => [] },
          text: async () => `
            <table id="assignments-student-table">
              <tbody>
                <tr role="row">
                  <th class="table--primaryLink"><a href="/courses/${m[1]}/assignments/501">HW1</a></th>
                  <td class="submissionStatus">No Submission</td>
                  <td><div class="submissionTimeChart"><time class="submissionTimeChart--dueDate" datetime="2026-11-18T23:59:00+02:00"></time></div></td>
                </tr>
              </tbody>
            </table>
          `
        };
      }
      throw new Error(`Unexpected URL: ${u}`);
    },
    nowTs
  });

  assert.equal(authRes.authRequired, false);
  assert.deepEqual(fetchedCourseIds.sort(), ["1435821", "1435999"]);
  assert.equal(authRes.assignments.length, 2);
  const csTask = authRes.assignments.find((t) => t.gradescope_course_id === "1435821");
  assert.equal(csTask.course_key, "02340114");
  assert.equal(csTask.course_name, "מבוא למדעי המחשב ח' - 02340114");
  assert.equal(csTask.launch_url, "https://www.gradescope.com/courses/1435821/assignments/501");
});
