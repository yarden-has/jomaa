import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "web");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8"
};

function startWebServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      const relPath = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const fullPath = path.resolve(WEB_DIR, relPath);
      if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function launchBrowser() {
  for (const channel of ["msedge", "chrome", undefined]) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch {
      continue;
    }
  }
  throw new Error("Could not launch Chromium/Edge for E2E tests");
}

function buildMockBridgeScript(config = {}) {
  return `
    (() => {
      const cfg = ${JSON.stringify(config)};
      const state = {
        authCalls: [],
        themeCalls: [],
        httpCalls: [],
        mode: cfg.initialMode || "authenticated"
      };
      window.__TEST_STATE__ = state;

      const nowSec = Math.floor(Date.now() / 1000);
      const dueIn48h = nowSec + 48 * 3600;
      const dueIn10d = nowSec + 10 * 86400;
      const dueIn25d = nowSec + 25 * 86400;

      const fmtWwDate = (ts) => {
        const d = new Date(ts * 1000);
        const pad = (n) => String(n).padStart(2, "0");
        return pad(d.getDate()) + "." + pad(d.getMonth() + 1) + "." + d.getFullYear() + " @ " + pad(d.getHours()) + ":" + pad(d.getMinutes());
      };

      window.__JOMAA_MOCK_BRIDGE__ = {
        isNativeAvailable: () => true,
        setTheme(theme) {
          state.themeCalls.push(theme);
        },
        async openAuth(opts = {}) {
          state.authCalls.push(opts);
          if (opts.provider === "gradescope") {
            state.gsAuthenticated = true;
            return {
              status: "success",
              provider: "gradescope",
              cookies: [{ name: "signed_token", value: "gs_tok_1", domain: "gradescope.com", path: "/" }],
              userLabel: "",
              cookiesCleared: false
            };
          }
          if (state.mode === "cancel_auth") {
            return { status: "cancelled", provider: "moodle", cookies: [], userLabel: "" };
          }
          if (state.mode === "stay_expired") {
            return {
              status: "success",
              provider: "moodle",
              cookies: [{ name: "MoodleSession", value: "still_bad", domain: "moodle26.technion.ac.il", path: "/" }],
              userLabel: "Student"
            };
          }
          if (state.mode === "switch_account") {
            state.mode = "authenticated_second_user";
            return {
              status: "success",
              provider: "moodle",
              cookies: [{ name: "MoodleSession", value: "user2_sess", domain: "moodle26.technion.ac.il", path: "/" }],
              userLabel: "Second Student",
              userEmail: "second@campus.technion.ac.il",
              cookiesCleared: true
            };
          }
          state.mode = "authenticated";
          return {
            status: "success",
            provider: "moodle",
            cookies: [{ name: "MoodleSession", value: "valid_sess", domain: "moodle26.technion.ac.il", path: "/" }],
            userLabel: "Student Name",
            userEmail: "student@campus.technion.ac.il",
            cookiesCleared: false
          };
        },
        async httpRequest({ url, method = "GET", headers = {}, body = undefined, redirect = "follow" }) {
          state.httpCalls.push({ url, method, redirect });
          if (state.mode === "offline") {
            const err = new Error("No internet connection");
            err.code = "NETWORK_ERROR";
            throw err;
          }

          const u = String(url);
          const cookieHdr = headers.Cookie || headers.cookie || "";

          if (u.endsWith("/my/")) {
            if (state.mode === "authenticated_second_user") {
              if (!cookieHdr.includes("MoodleSession=user2_sess") || cookieHdr.includes("valid_sess")) {
                throw new Error("Expected old cookies cleared on switch account: " + cookieHdr);
              }
              return {
                ok: true,
                status: 200,
                url: "https://moodle26.technion.ac.il/my/",
                headers: [],
                body: '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk_u2"}};</script></body>'
              };
            }
            if (state.mode === "expired" || state.mode === "cancel_auth" || state.mode === "stay_expired" || !cookieHdr.includes("MoodleSession=valid_sess")) {
              return {
                ok: true,
                status: 200,
                url: "https://moodle26.technion.ac.il/login/index.php",
                headers: [],
                body: '<body class="notloggedin"></body>'
              };
            }
            return {
              ok: true,
              status: 200,
              url: "https://moodle26.technion.ac.il/my/",
              headers: [],
              body: '<body class="loggedin"><script>window.M={cfg:{sesskey:"sk_e2e"}};</script></body>'
            };
          }

          if (u.includes("/auth/oidc/")) {
            return {
              ok: true,
              status: 200,
              url: "https://login.microsoftonline.com/common/oauth2/authorize",
              headers: [],
              body: "<html>Sign in</html>"
            };
          }

          if (u.endsWith("/calendar/export.php")) {
            return { ok: true, status: 200, url: u, headers: [], body: "" };
          }

          if (u.includes("core_calendar_get_action_events_by_timesort")) {
            return {
              ok: true,
              status: 200,
              url: u,
              headers: [["Content-Type", "application/json"]],
              body: JSON.stringify([{
                error: false,
                data: {
                  events: [
                    {
                      id: 101,
                      modulename: "assign",
                      name: "תרגיל פתוח 1",
                      activityname: "תרגיל פתוח 1 — גבולות",
                      timesort: dueIn48h,
                      overdue: false,
                      course: { id: 601, fullname: "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012" },
                      action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=95198" }
                    },
                    {
                      id: 102,
                      modulename: "assign",
                      name: "גיליון 1",
                      activityname: 'גיליון 1 <img src=x onerror="window.__xss=1"> & x < y',
                      timesort: dueIn10d,
                      overdue: false,
                      course: { id: 615, fullname: "אלגברה 1מ1 - חורף - 01040064" },
                      action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/assign/view.php?id=29806" }
                    },
                    {
                      id: 103,
                      modulename: "zoom",
                      name: "Zoom Lecture",
                      activityname: "Zoom Lecture",
                      timesort: dueIn48h,
                      overdue: false,
                      course: { id: 601, fullname: "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012" },
                      action: { actionable: true, url: "https://moodle26.technion.ac.il/mod/zoom/view.php?id=999" }
                    }
                  ]
                }
              }])
            };
          }

          if (u.includes("core_course_get_enrolled_courses_by_timeline_classification")) {
            return {
              ok: true,
              status: 200,
              url: u,
              headers: [["Content-Type", "application/json"]],
              body: JSON.stringify([{
                error: false,
                data: {
                  courses: [
                    { id: 601, fullname: "חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012", viewurl: "https://moodle26.technion.ac.il/course/view.php?id=601" },
                    { id: 615, fullname: "אלגברה 1מ1 - חורף - 01040064", viewurl: "https://moodle26.technion.ac.il/course/view.php?id=615" }
                  ]
                }
              }])
            };
          }

          if (u.includes("/course/view.php?id=601")) {
            return {
              ok: true,
              status: 200,
              url: u,
              headers: [],
              body: '<ul><li class="activity"><a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=68545"><span class="instancename">WeBWorK</span></a></li></ul>'
            };
          }

          if (u.includes("/course/view.php?id=615")) {
            return {
              ok: true,
              status: 200,
              url: u,
              headers: [],
              body: '<ul><li class="activity"><a href="https://moodle26.technion.ac.il/mod/lti/view.php?id=88123"><span class="instancename">Gradescope</span></a></li></ul>'
            };
          }

          if (u.includes("/mod/assign/view.php?id=29806")) {
            return {
              ok: true,
              status: 200,
              url: u,
              headers: [],
              body: '<div class="submissionstatussubmitted">הוגש למתן ציון</div>'
            };
          }

          if (u.includes("/mod/lti/launch.php?id=68545")) {
            if (state.mode === "ww_fail") {
              const err = new Error("WeBWorK timeout");
              err.code = "TIMEOUT";
              throw err;
            }
            return {
              ok: true,
              status: 200,
              url: "https://webwork.technion.ac.il/webwork2/01040012_2627a/",
              headers: [],
              body: '<div id="set-list-container"><ol class="list-group">'
                + '<li class="list-group-item" data-set-status="open"><div dir="ltr"><a href="/webwork2/01040012_2627a/HW10">HW10</a></div><div class="font-sm">Open. Due ' + fmtWwDate(dueIn25d) + '.</div></li>'
                + '<li class="list-group-item" data-set-status="open"><div dir="ltr"><a href="/webwork2/01040012_2627a/HW2">HW2</a></div><div class="font-sm">Open. Due ' + fmtWwDate(dueIn10d) + '.</div></li>'
                + '<li class="list-group-item" data-set-status="not-open"><div dir="ltr"><a href="/webwork2/01040012_2627a/HW12">HW12</a></div><div class="font-sm">ייפתח ב-' + fmtWwDate(dueIn25d) + '.</div></li>'
                + '</ol></div>'
            };
          }

          if (u.includes("/webwork2/01040012_2627a/grades")) {
            return { ok: true, status: 200, url: u, headers: [], body: "" };
          }

          if (u === "https://www.gradescope.com/") {
            if (!state.gsAuthenticated && !cookieHdr.includes("signed_token=gs_tok_1")) {
              return {
                ok: true,
                status: 200,
                url: "https://www.gradescope.com/login",
                headers: [],
                body: '<form action="/login"><input name="session[email]" /></form>'
              };
            }
            return {
              ok: true,
              status: 200,
              url: u,
              headers: [],
              body: '<h2 class="courseList--term">Winter 2026</h2><div class="courseList--coursesForTerm">'
                + '<a class="courseBox" href="/courses/777111"><h3 class="courseBox--shortname">104064</h3><div class="courseBox--name">Algebra 1m</div></a>'
                + '</div>'
            };
          }

          if (u === "https://www.gradescope.com/courses/777111") {
            return {
              ok: true,
              status: 200,
              url: u,
              headers: [],
              body: '<table id="assignments-student-table"><tbody>'
                + '<tr role="row"><th class="table--primaryLink"><a href="/courses/777111/assignments/1001">GS-HW1</a></th><td class="submissionStatus">No Submission</td><td><div class="submissionTimeChart"><time class="submissionTimeChart--dueDate" datetime="' + new Date(dueIn10d * 1000).toISOString() + '"></time></div></td></tr>'
                + '<tr role="row"><th class="table--primaryLink"><button class="js-submitAssignment" data-assignment-id="1003">Sandbox</button></th><td class="submissionStatus">No Submission</td><td><div class="submissionTimeChart"><time class="submissionTimeChart--dueDate" datetime="' + new Date(dueIn10d * 1000).toISOString() + '"></time></div></td></tr>'
                + '</tbody></table>'
            };
          }

          return { ok: true, status: 200, url: u, headers: [], body: "" };
        }
      };
    })();
  `;
}

test("Android mobile UI E2E: sync, auth handoff, filters, sorting, hide/undo, theme, back button, and error resilience", async () => {
  assert.ok(fs.existsSync(path.join(WEB_DIR, "index.html")), "web/index.html must exist");

  const { server, baseUrl } = await startWebServer();
  const browser = await launchBrowser();

  try {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
    await context.addInitScript(buildMockBridgeScript({ initialMode: "expired" }));
    const page = await context.newPage();

    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

    // 1. Empty state, removed modal & Vercel analytics
    assert.equal(await page.locator("#authModal").count(), 0);
    assert.equal(await page.locator('script[src*="insights"]').count(), 0);
    const emptySub = await page.locator(".empty-state-sub").innerText();
    assert.ok(emptySub.includes("במכשיר שלך בלבד"), `Unexpected empty subtext: ${emptySub}`);

    // 2. Sync when expired -> triggers openAuth once (with silentFirst: true) -> loads Moodle + WeBWorK, shows slim Gradescope prompt
    await page.click("#syncNowBtn");
    try {
      await page.waitForSelector('.course-card[data-course-key="01040012"]', { timeout: 5000 });
    } catch (e) {
      const diag = await page.evaluate(() => ({
        testState: window.__TEST_STATE__,
        err: document.getElementById("errorBanner")?.textContent,
        sync: document.getElementById("syncBannerText")?.textContent,
        html: document.getElementById("coursesContainer")?.innerHTML?.slice(0, 300)
      }));
      throw new Error(`Sync timed out. pageErrors=${JSON.stringify(pageErrors)} diag=${JSON.stringify(diag)}`);
    }

    // Gradescope not yet connected -> slim prompt banner visible, NO error banner
    assert.equal(await page.locator("#errorBanner").getAttribute("data-visible"), "false");
    assert.equal(await page.locator("#gradescopePromptBanner").getAttribute("data-visible"), "true");

    // Connect Gradescope directly from the slim prompt banner -> loads GS-HW1 inside Moodle course 01040064 & hides banner
    await page.click("#connectGradescopeBannerBtn");
    await page.waitForSelector('.course-card[data-course-key="01040064"]', { timeout: 5000 });
    assert.equal(await page.locator("#gradescopePromptBanner").getAttribute("data-visible"), "false");

    const testStateAfterSync = await page.evaluate(() => window.__TEST_STATE__);
    assert.equal(testStateAfterSync.authCalls.length, 2);
    assert.equal(testStateAfterSync.authCalls[0].silentFirst, true);
    assert.equal(testStateAfterSync.authCalls[1].provider, "gradescope");
    assert.equal(testStateAfterSync.authCalls[1].emailHint, "student@campus.technion.ac.il");
    assert.equal(await page.evaluate(() => window.__xss || 0), 0);

    // Header updated with userLabel from AuthActivity
    const statusText = await page.locator("#userStatusText").innerText();
    assert.ok(statusText.includes("Student Name"), `Expected user label in header, got: ${statusText}`);

    // Verify excluded tasks (Zoom & Sandbox) never appear and open counts are accurate
    const allText = await page.locator("#coursesContainer").innerText();
    assert.ok(!allText.includes("Zoom Lecture"));
    assert.ok(!allText.includes("Sandbox"));
    assert.ok(allText.includes("GS-HW1"));
    assert.ok(allText.includes("HW2"));
    assert.ok(allText.includes("HW10"));
    assert.equal(await page.locator("#countOpen").innerText(), "4");
    assert.equal(await page.locator("#countCompleted").innerText(), "1");
    assert.equal(await page.locator("#countNotOpen").innerText(), "1");
    assert.equal(await page.locator("#countAll").innerText(), "6");

    // 3. Per-course natural sort by title (HW2 before HW10)
    await page.selectOption('select[data-sort-select="01040012"]', "title");
    const titlesAsc = await page.locator('.course-card[data-course-key="01040012"] .mobile-task-card .task-link').allInnerTexts();
    assert.ok(titlesAsc.indexOf("HW2") < titlesAsc.indexOf("HW10"), `Expected HW2 before HW10: ${titlesAsc}`);

    // Sort direction toggle
    await page.click('button[data-sort-dir="01040012"]');
    const titlesDesc = await page.locator('.course-card[data-course-key="01040012"] .mobile-task-card .task-link').allInnerTexts();
    assert.ok(titlesDesc.indexOf("HW10") < titlesDesc.indexOf("HW2"), `Expected HW10 before HW2: ${titlesDesc}`);

    // 4. Hide task + Undo toast + Hidden chip + Restore all
    await page.locator('.course-card[data-course-key="01040064"] .mobile-task-card .task-hide-btn').first().click();
    assert.equal(await page.locator("#countHidden").innerText(), "1");
    assert.equal(await page.locator("#undoToast").getAttribute("data-visible"), "true");
    await page.click("#undoToastBtn");
    assert.equal(await page.locator("#countHidden").innerText(), "0");

    // Hide again and verify hidden view + restore all
    await page.locator('.course-card[data-course-key="01040064"] .mobile-task-card .task-hide-btn').first().click();
    await page.click('.chip[data-chip="hidden"]');
    assert.equal(await page.locator("#restoreAllHiddenBtn").count(), 1);
    await page.click("#restoreAllHiddenBtn");
    assert.equal(await page.locator("#countHidden").innerText(), "0");

    // 5. Status chips switching
    await page.click('.chip[data-chip="completed"]');
    assert.ok((await page.locator("#coursesContainer").innerText()).includes("גיליון 1"));
    await page.click('.chip[data-chip="not_open"]');
    assert.ok((await page.locator("#coursesContainer").innerText()).includes("HW12"));
    await page.click('.chip[data-chip="open_incomplete"]');

    // 6. Mobile filter drawer + course multi-select + due filter + Android Back dismissal
    await page.click("#mobileFiltersToggleBtn");
    assert.equal(await page.locator("#compactSelectsRow").getAttribute("data-mobile-open"), "true");

    await page.click("#courseFilterBtn");
    assert.equal(await page.locator("#courseFilterMenu").isHidden(), false);

    // Android back closes course menu first, then mobile drawer, then returns false
    assert.equal(await page.evaluate(() => window.__handleAndroidBack()), true);
    assert.equal(await page.locator("#courseFilterMenu").isHidden(), true);
    assert.equal(await page.evaluate(() => window.__handleAndroidBack()), true);
    assert.equal(await page.locator("#compactSelectsRow").getAttribute("data-mobile-open"), "false");
    assert.equal(await page.evaluate(() => window.__handleAndroidBack()), false);

    // Due-date filter 72h narrows to the 48h task only
    await page.click("#mobileFiltersToggleBtn");
    await page.selectOption("#dueFilter", "72h");
    assert.equal(await page.locator(".mobile-task-card").count(), 1);
    await page.selectOption("#dueFilter", "all");

    // 7. Theme toggle syncs with native bridge
    await page.click("#themeToggleBtn");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    const themeCalls = await page.evaluate(() => window.__TEST_STATE__.themeCalls);
    assert.ok(themeCalls.includes("light"));

    // 8. Offline network error preserves cached tasks and shows Hebrew error banner (Review Focus #5)
    await page.evaluate(() => { window.__TEST_STATE__.mode = "offline"; });
    await page.click("#syncNowBtn");
    await page.waitForFunction(() => document.getElementById("errorBanner").getAttribute("data-visible") === "true");
    assert.equal(await page.locator("#syncNowBtn").isDisabled(), false);
    assert.ok((await page.locator(".course-card").count()) >= 1, "Cached course cards must stay visible on offline error");

    // 9. Cancelled auth stops cleanly without error banner or loop (Review Focus #4)
    await page.evaluate(() => {
      window.__TEST_STATE__.mode = "cancel_auth";
      window.__TEST_STATE__.authCalls.length = 0;
    });
    await page.click("#syncNowBtn");
    await page.waitForFunction(() => !document.getElementById("syncNowBtn").disabled);
    assert.equal(await page.evaluate(() => window.__TEST_STATE__.authCalls.length), 1);
    assert.equal(await page.locator("#errorBanner").getAttribute("data-visible"), "false");

    // 10. Post-login SESSION_EXPIRED does not loop infinitely (Review Focus #4)
    await page.evaluate(() => {
      window.__TEST_STATE__.mode = "stay_expired";
      window.__TEST_STATE__.authCalls.length = 0;
    });
    await page.click("#syncNowBtn");
    await page.waitForFunction(() => !document.getElementById("syncNowBtn").disabled);
    assert.equal(await page.evaluate(() => window.__TEST_STATE__.authCalls.length), 1);
    assert.equal(await page.locator("#errorBanner").getAttribute("data-visible"), "true");

    // 10b. Transient WeBWorK failure preserves cached WeBWorK tasks and shows warning banner (Important #11)
    await page.evaluate(() => {
      localStorage.setItem(
        "technion_session_cookies_v1",
        JSON.stringify([{ name: "MoodleSession", value: "valid_sess", domain: "moodle26.technion.ac.il", path: "/" }])
      );
      window.__TEST_STATE__.mode = "ww_fail";
    });
    await page.click("#syncNowBtn");
    await page.waitForFunction(() => document.getElementById("errorBanner").getAttribute("data-visible") === "true");
    await page.waitForFunction(() => !document.getElementById("syncNowBtn").disabled);
    const textAfterWwFail = await page.locator("#coursesContainer").innerText();
    assert.ok(textAfterWwFail.includes("HW2"), "Cached WeBWorK HW2 must be preserved on transient WeBWorK failure");
    assert.equal(await page.locator("#errorBanner").getAttribute("data-visible"), "true");
    const wwBannerText = await page.locator("#errorBanner").innerText();
    assert.ok(wwBannerText.includes("WeBWorK"), `Expected failing source name in error banner, got: ${wwBannerText}`);
    assert.ok(wwBannerText.includes("TIMEOUT"), `Expected error code in error banner, got: ${wwBannerText}`);

    // 10c. Account menu popover opens, closes via Android Back, and Switch Account (cookiesCleared: true) clears old session
    await page.click("#openAuthModalBtn");
    assert.equal(await page.locator("#accountMenu").isHidden(), false);
    assert.equal(await page.evaluate(() => window.__handleAndroidBack()), true);
    assert.equal(await page.locator("#accountMenu").isHidden(), true);

    await page.evaluate(() => {
      window.__TEST_STATE__.mode = "switch_account";
      window.__TEST_STATE__.authCalls.length = 0;
    });
    await page.click("#openAuthModalBtn");
    await page.click("#moodleLoginMenuBtn");
    await page.waitForFunction(() => document.getElementById("userStatusText")?.textContent?.includes("Second Student"));
    const storedCookiesAfterSwitch = await page.evaluate(() => JSON.parse(localStorage.getItem("technion_session_cookies_v1") || "[]"));
    assert.ok(storedCookiesAfterSwitch.every((c) => c.value !== "valid_sess"), "Old session cookie must not remain after switch account");

    // 11. Reload restores cached tasks immediately
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('.course-card[data-course-key="01040012"]', { timeout: 3000 });
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
