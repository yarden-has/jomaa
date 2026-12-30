import { extractCourseKey } from "./_lib/dates.js";
import { serializeCookieHeader, extractSetCookies, mergeCookieJars } from "./_lib/cookies.js";
import { filterExcludedTasks, shouldExcludeTask } from "./_lib/task-filters.js";
import {
  assertAllowedMoodleUrl,
  assertAllowedExternalUrl,
  sanitizeMoodleCalProp
} from "./_lib/url-safety.js";
import {
  decodeHtmlEntities,
  detectUpstreamBlockPage,
  extractMoodleSesskey,
  applyMicrosoftLoginHint,
  extractMoodleCalendarExportProp,
  parseMoodleIcsCalendar,
  parseMoodleCoursePage,
  parseMoodleSubmissionStatus,
  parseLtiLaunchForm
} from "./_lib/html-parsers.js";

function getMoodleStatusCheckUrl(url, fallbackCmid = "") {
  if (!url) return "";
  try {
    const u = new URL(url);
    const modMatch = u.pathname.match(/\/mod\/(assign|quiz|vpl)\/[^/]+\.php$/i);
    if (!modMatch) return "";
    const mod = modMatch[1].toLowerCase();
    const id = u.searchParams.get("id") || u.searchParams.get("cmid") || String(fallbackCmid || "");
    if (!id) return "";
    return `${u.origin}/mod/${mod}/view.php?id=${encodeURIComponent(id)}`;
  } catch {
    return "";
  }
}

const TRANSIENT_NETWORK_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EHOSTUNREACH"
]);

export function isTransientNetworkError(err) {
  if (!err || err.statusCode) {
    return false;
  }
  const code = String(err?.cause?.code || err?.code || "").toUpperCase();
  if (code && TRANSIENT_NETWORK_CODES.has(code)) {
    return true;
  }
  if (err?.name === "TypeError" && /fetch failed|networkerror|failed to fetch/i.test(String(err?.message || ""))) {
    return true;
  }
  return false;
}

export async function fetchWithTransientRetry(
  fetchImpl,
  url,
  init,
  { maxAttempts = 3, retryDelaysMs = [1000, 2500] } = {}
) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fetchImpl(url, init);
    } catch (err) {
      if (!isTransientNetworkError(err) || attempt >= maxAttempts - 1) {
        throw err;
      }
      const delay = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 1000;
      if (delay > 0) {
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
}

async function callMoodleAjax(fetchImpl, moodleUrl, sesskey, cookieJar, methodname, args, retryDelaysMs) {
  const endpoint = `${moodleUrl}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(methodname)}`;
  const resp = await fetchWithTransientRetry(
    fetchImpl,
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cookie": serializeCookieHeader(cookieJar, endpoint)
      },
      body: JSON.stringify([{ index: 0, methodname, args }])
    },
    { retryDelaysMs }
  );
  const data = await resp.json();
  if (Array.isArray(data) && data.length > 0) {
    if (data[0].error) {
      throw new Error(data[0].exception?.message || `Moodle AJAX error in ${methodname}`);
    }
    return data[0].data;
  }
  return null;
}

export async function trySilentOidcRefresh({
  fetchImpl = globalThis.fetch,
  moodleUrl = "https://moodle26.technion.ac.il",
  cookies = [],
  email = ""
}) {
  const cleanMoodleUrl = assertAllowedMoodleUrl(moodleUrl);
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  if (cookieJar.length === 0) {
    return { ok: false, cookies: cookieJar, sesskey: null };
  }

  try {
    let currentUrl = `${cleanMoodleUrl}/auth/oidc/?source=loginpage`;
    let method = "GET";
    let body = undefined;
    let extraHeaders = {};
    let html = "";

    for (let hop = 0; hop < 10; hop++) {
      if (method === "GET" && email) {
        const hinted = applyMicrosoftLoginHint(currentUrl, email);
        if (hinted) {
          currentUrl = hinted;
        }
      }

      const reqHeaders = {
        ...extraHeaders,
        Cookie: serializeCookieHeader(cookieJar, currentUrl)
      };
      if (method === "GET") {
        delete reqHeaders["Content-Type"];
      }

      currentUrl = assertAllowedExternalUrl(currentUrl, { allowMicrosoftAuth: true });
      const resp = await fetchImpl(currentUrl, {
        method,
        headers: reqHeaders,
        body: method === "POST" ? body : undefined,
        redirect: "manual"
      });
      if (!resp) break;

      cookieJar = mergeCookieJars(cookieJar, extractSetCookies(resp, resp.url || currentUrl));

      const redirectLoc =
        resp.headers && typeof resp.headers.get === "function"
          ? resp.headers.get("location")
          : null;

      if (redirectLoc) {
        currentUrl = new URL(redirectLoc, currentUrl).toString();
        const status = resp.status || 302;
        if (status !== 307 && status !== 308) {
          method = "GET";
          body = undefined;
        }
        continue;
      }

      if (resp.url) {
        currentUrl = resp.url;
      }
      html = typeof resp.text === "function" ? await resp.text() : "";

      // Handle Microsoft OIDC form_post response back to Moodle
      const form = parseLtiLaunchForm(html);
      if (
        form &&
        form.actionUrl &&
        (form.fields.code || form.fields.id_token || form.fields.SAMLResponse || form.actionUrl.includes("/auth/oidc"))
      ) {
        currentUrl = new URL(form.actionUrl, currentUrl).toString();
        const formParams = new URLSearchParams();
        for (const [k, v] of Object.entries(form.fields)) {
          formParams.append(k, v);
        }
        method = "POST";
        body = formParams.toString();
        extraHeaders = { "Content-Type": "application/x-www-form-urlencoded" };
        continue;
      }

      break;
    }

    if (
      currentUrl.startsWith(cleanMoodleUrl) &&
      !currentUrl.includes("/login/") &&
      !currentUrl.includes("/auth/oidc/")
    ) {
      const sesskey = extractMoodleSesskey(html);
      if (sesskey) {
        return { ok: true, cookies: cookieJar, sesskey, html };
      }
    }

    if (currentUrl.startsWith(cleanMoodleUrl) && !currentUrl.includes("/login/")) {
      const myUrl = `${cleanMoodleUrl}/my/`;
      const myResp = await fetchImpl(myUrl, {
        method: "GET",
        headers: { Cookie: serializeCookieHeader(cookieJar, myUrl) },
        redirect: "manual"
      });
      if (myResp) {
        cookieJar = mergeCookieJars(cookieJar, extractSetCookies(myResp, myResp.url || myUrl));
        const loc = myResp.headers && typeof myResp.headers.get === "function" ? myResp.headers.get("location") : null;
        if (!loc) {
          const myHtml = typeof myResp.text === "function" ? await myResp.text() : "";
          const sesskey = extractMoodleSesskey(myHtml);
          if (sesskey) {
            return { ok: true, cookies: cookieJar, sesskey, html: myHtml };
          }
        }
      }
    }
  } catch {
    // Silent refresh failed; caller will fall back to interactive/Playwright auth
  }

  return { ok: false, cookies: cookieJar, sesskey: null };
}

export async function fetchMoodleCalendarExportProp(fetchImpl, cleanMoodleUrl, sesskey, cookieJar) {
  try {
    const exportUrl = `${cleanMoodleUrl}/calendar/export.php`;
    const postBody =
      `sesskey=${encodeURIComponent(sesskey)}` +
      `&_qf__core_calendar_export_form=1` +
      `&events[exportevents]=all` +
      `&period[timeperiod]=recentupcoming` +
      `&generateurl=${encodeURIComponent("השג את כתובת ה-URL של לוח השנה")}`;

    const resp = await fetchImpl(exportUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Cookie": serializeCookieHeader(cookieJar, exportUrl)
      },
      body: postBody
    });
    if (!resp || typeof resp.text !== "function") return "";
    const html = await resp.text();
    return extractMoodleCalendarExportProp(html) || "";
  } catch {
    return "";
  }
}

export async function executeMoodleSync({
  cookies = [],
  moodleUrl = "https://moodle26.technion.ac.il",
  includeClosed = true,
  email = "",
  moodleCalProp = "",
  cachedCourses = [],
  fetchImpl = globalThis.fetch,
  nowTs = Math.floor(Date.now() / 1000),
  retryDelaysMs = [1000, 2500]
}) {
  const cleanMoodleUrl = assertAllowedMoodleUrl(moodleUrl);
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  let activeCalProp = sanitizeMoodleCalProp(moodleCalProp);

  // 1. Verify Moodle session on /my/ and extract sesskey
  const myUrl = `${cleanMoodleUrl}/my/`;
  const myResp = await fetchWithTransientRetry(
    fetchImpl,
    myUrl,
    {
      method: "GET",
      headers: {
        "Cookie": serializeCookieHeader(cookieJar, myUrl)
      },
      redirect: "follow"
    },
    { retryDelaysMs }
  );
  cookieJar = mergeCookieJars(cookieJar, extractSetCookies(myResp, myUrl));
  const finalMyUrl = myResp.url || myUrl;
  const myHtml = await myResp.text();

  const wafBlock = detectUpstreamBlockPage(myHtml);
  if (wafBlock) {
    const err = new Error(
      "שרת Moodle של הטכניון חסם זמנית את הבקשה מהשרת. אנא נסה שוב בעוד מספר דקות."
    );
    err.statusCode = 503;
    err.code = "UPSTREAM_WAF_REJECTED";
    err.supportId = wafBlock.supportId;
    throw err;
  }

  const isRedirectedToAuth =
    finalMyUrl.includes("/login/") ||
    finalMyUrl.includes("/auth/oidc/") ||
    finalMyUrl.includes("login.microsoftonline.com");

  let sesskey = !isRedirectedToAuth ? extractMoodleSesskey(myHtml) : null;

  // 1b. Fast Path #1: If MoodleSession expired, try pure-fetch silent OIDC refresh using saved Microsoft cookies
  if (!sesskey && cookieJar.length > 0) {
    const refreshed = await trySilentOidcRefresh({
      fetchImpl,
      moodleUrl: cleanMoodleUrl,
      cookies: cookieJar,
      email
    });
    if (refreshed.ok && refreshed.sesskey) {
      cookieJar = refreshed.cookies;
      sesskey = refreshed.sesskey;
    }
  }

  // 1c. Fast Path #2 (Technion++ iCal export_execute.php): If session & silent OIDC both expired, fetch iCal feed
  if (!sesskey) {
    if (activeCalProp) {
      try {
        const icsUrl = `${cleanMoodleUrl}/calendar/export_execute.php?preset_what=all&preset_time=recentupcoming&${activeCalProp}`;
        const icsResp = await fetchImpl(icsUrl, { method: "GET" });
        const icsText = icsResp && typeof icsResp.text === "function" ? await icsResp.text() : "";
        if (icsText && icsText.includes("BEGIN:VCALENDAR") && icsText.trim() !== "Invalid authentication") {
          const icsAssignments = parseMoodleIcsCalendar(icsText, cachedCourses, cleanMoodleUrl, nowTs);
          return {
            courses: Array.isArray(cachedCourses) ? cachedCourses : [],
            assignments: filterExcludedTasks(icsAssignments),
            webworkLinks: [],
            gradescopeLinks: [],
            cookies: cookieJar,
            moodleCalProp: activeCalProp,
            authExpired: true
          };
        }
      } catch {
        // Ignore iCal fallback error and throw SESSION_EXPIRED below
      }
    }

    const err = new Error("SESSION_EXPIRED");
    err.statusCode = 401;
    throw err;
  }

  // 2. Fetch Timeline Action Events, Enrolled Courses, and (if missing) Calendar Export Token in parallel
  const timesortFrom = nowTs - (includeClosed ? 14 * 86400 : 86400);
  const [eventsData, coursesData, fetchedCalProp] = await Promise.all([
    callMoodleAjax(
      fetchImpl,
      cleanMoodleUrl,
      sesskey,
      cookieJar,
      "core_calendar_get_action_events_by_timesort",
      {
        timesortfrom: timesortFrom,
        limitnum: 50
      },
      retryDelaysMs
    ).catch(() => ({ events: [] })),
    callMoodleAjax(
      fetchImpl,
      cleanMoodleUrl,
      sesskey,
      cookieJar,
      "core_course_get_enrolled_courses_by_timeline_classification",
      {
        offset: 0,
        limit: 100,
        classification: "inprogress",
        sort: "fullname"
      },
      retryDelaysMs
    ).catch(() => ({ courses: [] })),
    activeCalProp
      ? Promise.resolve(activeCalProp)
      : fetchMoodleCalendarExportProp(fetchImpl, cleanMoodleUrl, sesskey, cookieJar)
  ]);

  if (fetchedCalProp) {
    activeCalProp = fetchedCalProp;
  }

  const courses = [];
  const seenCourseIds = new Set();
  for (const c of coursesData?.courses || []) {
    if (c?.id && !seenCourseIds.has(c.id)) {
      seenCourseIds.add(c.id);
      const fullname = decodeHtmlEntities(c.fullname || c.shortname || "");
      courses.push({
        id: c.id,
        course_key: extractCourseKey(fullname || c.id),
        fullname,
        shortname: decodeHtmlEntities(c.shortname || ""),
        viewurl: c.viewurl || `${cleanMoodleUrl}/course/view.php?id=${c.id}`
      });
    }
  }

  const moodleAssignments = [];
  const seenEventIds = new Set();

  for (const ev of eventsData?.events || []) {
    if (!ev?.id || seenEventIds.has(ev.id)) continue;
    if (String(ev.modulename || "").toLowerCase() === "zoom") continue;
    seenEventIds.add(ev.id);

    const ts = ev.timesort || ev.timestart || null;
    const dueIso = ts ? new Date(ts * 1000).toISOString() : null;
    const rawCname = decodeHtmlEntities(ev.course?.fullname || ev.course?.shortname || "");
    const courseKey = extractCourseKey(rawCname || ev.course?.id);
    const rawUrl = ev.action?.url || ev.url || "";
    const mId = rawUrl.match(/[?&]id=(\d+)/);
    const cmid = mId ? mId[1] : String(ev.id);
    const isOverdue = Boolean(ev.overdue) || (ts !== null && ts < nowTs);

    const taskObj = {
      id: `moodle:${cmid}`,
      cmid,
      source: "Moodle",
      course_key: courseKey,
      moodle_course_id: ev.course?.id ?? null,
      webwork_course_id: null,
      course_name: rawCname,
      title: decodeHtmlEntities(ev.activityname || ev.name || ""),
      module: ev.modulename || "assign",
      open_state: isOverdue ? "closed" : "open",
      start_timestamp: null,
      start_iso: null,
      due_timestamp: ts,
      due_iso: dueIso,
      completed: false,
      overdue: isOverdue,
      progress_text: isOverdue ? "באיחור / נסגר" : "פתוח להגשה",
      raw_status: decodeHtmlEntities(ev.name || ""),
      url: rawUrl
    };
    if (!shouldExcludeTask(taskObj)) {
      moodleAssignments.push(taskObj);
    }
  }

  // 3. Scan active course pages in batches of 3 to extract Start Dates (נפתח:), WeBWorK/Gradescope links, and extra assignments
  const webworkLinks = [];
  const gradescopeLinks = [];
  const ltiCandidatesByCourse = new Map();
  const seenWwUrls = new Set();
  const seenGsUrls = new Set();
  const batchSize = 3;

  for (let i = 0; i < courses.length; i += batchSize) {
    const batch = courses.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (course) => {
        try {
          const safeCourseUrl = assertAllowedExternalUrl(course.viewurl);
          const cResp = await fetchImpl(safeCourseUrl, {
            method: "GET",
            headers: { "Cookie": serializeCookieHeader(cookieJar, safeCourseUrl) }
          });
          const html = await cResp.text();
          return { course, parsed: parseMoodleCoursePage(html, course, cleanMoodleUrl, nowTs) };
        } catch {
          return { course, parsed: null };
        }
      })
    );

    for (const { parsed } of batchResults) {
      if (!parsed) continue;

      // Enrich existing timeline assignments with course-page start_timestamp / due_timestamp / open_state
      for (const item of moodleAssignments) {
        if (item.cmid && parsed.activityDatesByCmid[item.cmid]) {
          const meta = parsed.activityDatesByCmid[item.cmid];
          if (meta.start_timestamp !== null) {
            item.start_timestamp = meta.start_timestamp;
            item.start_iso = meta.start_iso;
          }
          if (item.due_timestamp === null && meta.due_timestamp !== null) {
            item.due_timestamp = meta.due_timestamp;
            item.due_iso = meta.due_iso;
          }
          if (meta.open_state === "not_open") {
            item.open_state = "not_open";
            item.progress_text = "טרם נפתח";
          }
          if (meta.completed) {
            item.completed = true;
            item.overdue = false;
            if (meta.progress_text) {
              item.progress_text = meta.progress_text;
            }
          }
        }
      }

      for (const link of parsed.webworkLinks) {
        if (!seenWwUrls.has(link.url)) {
          seenWwUrls.add(link.url);
          webworkLinks.push(link);
        }
      }

      for (const link of (parsed.gradescopeLinks || [])) {
        if (!seenGsUrls.has(link.url)) {
          seenGsUrls.add(link.url);
          gradescopeLinks.push(link);
        }
      }

      for (const cand of (parsed.ltiCandidates || [])) {
        const key = String(cand.course_id || cand.course_key || "");
        if (!ltiCandidatesByCourse.has(key)) ltiCandidatesByCourse.set(key, []);
        ltiCandidatesByCourse.get(key).push(cand);
      }

      for (const extra of parsed.extraAssignments) {
        if (shouldExcludeTask(extra)) continue;
        const mId = extra.url.match(/[?&]id=(\d+)/);
        const cmid = mId ? mId[1] : null;
        const alreadyExists = moodleAssignments.some(
          existing => (cmid && existing.cmid === cmid) || existing.url.split("&")[0] === extra.url.split("&")[0]
        );
        if (!alreadyExists) {
          moodleAssignments.push(extra);
        }
      }
    }
  }

  // 3b. Probe unmatched LTI activities for courses missing a Gradescope or WeBWorK link
  const coursesWithGs = new Set(gradescopeLinks.map(l => String(l.course_id || l.course_key || "")));
  const coursesWithWw = new Set(webworkLinks.map(l => String(l.course_id || l.course_key || "")));
  const probeTasks = [];
  for (const [cKey, candidates] of ltiCandidatesByCourse.entries()) {
    const needsGs = !coursesWithGs.has(cKey);
    const needsWw = !coursesWithWw.has(cKey);
    if ((!needsGs && !needsWw) || !candidates.length) continue;
    probeTasks.push(async () => {
      let foundGs = !needsGs;
      let foundWw = !needsWw;
      for (const cand of candidates) {
        if (foundGs && foundWw) break;
        try {
          const safeLaunchUrl = assertAllowedExternalUrl(cand.launch_url);
          const resp = await fetchImpl(safeLaunchUrl, {
            method: "GET",
            headers: { "Cookie": serializeCookieHeader(cookieJar, safeLaunchUrl) }
          });
          const lhtml = await resp.text();
          const probeBlob = `${lhtml}\n${resp.url || ""}`;
          if (!foundGs && /lti\.int\.turnitin\.com\/launch\/gs|gradescope\.com/i.test(probeBlob)) {
            if (!seenGsUrls.has(cand.url)) {
              seenGsUrls.add(cand.url);
              gradescopeLinks.push(cand);
            }
            foundGs = true;
          } else if (!foundWw && /webwork\.technion\.ac\.il/i.test(probeBlob)) {
            if (!seenWwUrls.has(cand.url)) {
              seenWwUrls.add(cand.url);
              webworkLinks.push(cand);
            }
            foundWw = true;
          }
        } catch {
          // ignore LTI probe failure
        }
      }
    });
  }
  if (probeTasks.length > 0) {
    await Promise.all(probeTasks.map(fn => fn()));
  }

  // 4. Check submission/grade status (and any page-level due dates) on all open/closed Moodle activities in batches of 6
  const assignmentsToVerify = moodleAssignments.filter(
    (item) => item.open_state !== "not_open" && Boolean(getMoodleStatusCheckUrl(item.url, item.cmid))
  );
  for (let i = 0; i < assignmentsToVerify.length; i += 6) {
    const batch = assignmentsToVerify.slice(i, i + 6);
    await Promise.all(
      batch.map(async (item) => {
        const statusUrl = getMoodleStatusCheckUrl(item.url, item.cmid);
        if (!statusUrl) return;
        try {
          const safeStatusUrl = assertAllowedExternalUrl(statusUrl);
          const resp = await fetchImpl(safeStatusUrl, {
            method: "GET",
            headers: { "Cookie": serializeCookieHeader(cookieJar, safeStatusUrl) }
          });
          const html = await resp.text();
          const status = parseMoodleSubmissionStatus(html, nowTs);
          if (status.completed) {
            item.completed = true;
            item.overdue = false;
            item.progress_text = status.progress_text;
          }
          if (item.start_timestamp === null && status.start_timestamp !== null) {
            item.start_timestamp = status.start_timestamp;
            item.start_iso = status.start_iso;
          }
          if (item.due_timestamp === null && status.due_timestamp !== null) {
            item.due_timestamp = status.due_timestamp;
            item.due_iso = status.due_iso;
          }
        } catch {
          // ignore individual assignment check error
        }
      })
    );
  }

  return {
    courses,
    assignments: filterExcludedTasks(moodleAssignments),
    webworkLinks,
    gradescopeLinks,
    cookies: cookieJar,
    moodleCalProp: activeCalProp
  };
}

export default async function moodleHandler(req, res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }));
    return;
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const result = await executeMoodleSync({
      cookies: body.cookies || [],
      moodleUrl: body.moodleUrl || "https://moodle26.technion.ac.il",
      includeClosed: body.includeClosed ?? true,
      email: body.email || "",
      moodleCalProp: body.moodleCalProp || "",
      cachedCourses: body.cachedCourses || []
    });
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(result));
  } catch (err) {
    const transientNetErr = isTransientNetworkError(err);
    const status = err?.statusCode || (transientNetErr ? 502 : 500);
    if (status >= 500) {
      const causeCode = err?.cause?.code || err?.code || "";
      const supportSuffix = err?.supportId ? `, supportId=${err.supportId}` : "";
      console.error(
        `[moodle] sync failed (${status}): ${err?.message || "MOODLE_SYNC_ERROR"}${causeCode ? ` (${causeCode}${supportSuffix})` : ""}`
      );
    }
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(
      JSON.stringify({
        error: transientNetErr
          ? "לא ניתן להתחבר לשרתי Moodle של הטכניון כרגע (תם הזמן לחיבור). החיבור שלך נשמר — נסה ללחוץ על 'סנכרן עכשיו' בעוד מספר שניות."
          : (err?.message || "MOODLE_SYNC_ERROR")
      })
    );
  }
}
