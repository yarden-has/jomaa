import { extractCourseKey } from "./_lib/dates.js";
import { serializeCookieHeader, extractSetCookies, mergeCookieJars } from "./_lib/cookies.js";
import { filterExcludedTasks, shouldExcludeTask } from "./_lib/task-filters.js";
import {
  decodeHtmlEntities,
  extractMoodleSesskey,
  parseMoodleCoursePage,
  parseMoodleSubmissionStatus
} from "./_lib/html-parsers.js";

async function callMoodleAjax(fetchImpl, moodleUrl, sesskey, cookieJar, methodname, args) {
  const endpoint = `${moodleUrl}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(methodname)}`;
  const resp = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Cookie": serializeCookieHeader(cookieJar, endpoint)
    },
    body: JSON.stringify([{ index: 0, methodname, args }])
  });
  const data = await resp.json();
  if (Array.isArray(data) && data.length > 0) {
    if (data[0].error) {
      throw new Error(data[0].exception?.message || `Moodle AJAX error in ${methodname}`);
    }
    return data[0].data;
  }
  return null;
}

export async function executeMoodleSync({
  cookies = [],
  moodleUrl = "https://moodle26.technion.ac.il",
  includeClosed = true,
  fetchImpl = globalThis.fetch,
  nowTs = Math.floor(Date.now() / 1000)
}) {
  const cleanMoodleUrl = moodleUrl.replace(/\/$/, "");
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];

  // 1. Verify Moodle session on /my/ and extract sesskey
  const myUrl = `${cleanMoodleUrl}/my/`;
  const myResp = await fetchImpl(myUrl, {
    method: "GET",
    headers: {
      "Cookie": serializeCookieHeader(cookieJar, myUrl)
    },
    redirect: "follow"
  });
  cookieJar = mergeCookieJars(cookieJar, extractSetCookies(myResp, myUrl));
  const finalMyUrl = myResp.url || myUrl;
  const myHtml = await myResp.text();

  if (
    finalMyUrl.includes("/login/") ||
    finalMyUrl.includes("/auth/oidc/") ||
    finalMyUrl.includes("login.microsoftonline.com")
  ) {
    const err = new Error("SESSION_EXPIRED");
    err.statusCode = 401;
    throw err;
  }

  const sesskey = extractMoodleSesskey(myHtml);
  if (!sesskey) {
    const err = new Error("SESSION_EXPIRED");
    err.statusCode = 401;
    throw err;
  }

  // 2. Fetch Timeline Action Events & Enrolled Courses in parallel
  const timesortFrom = nowTs - (includeClosed ? 14 * 86400 : 86400);
  const [eventsData, coursesData] = await Promise.all([
    callMoodleAjax(fetchImpl, cleanMoodleUrl, sesskey, cookieJar, "core_calendar_get_action_events_by_timesort", {
      timesortfrom: timesortFrom,
      limitnum: 50
    }).catch(() => ({ events: [] })),
    callMoodleAjax(fetchImpl, cleanMoodleUrl, sesskey, cookieJar, "core_course_get_enrolled_courses_by_timeline_classification", {
      offset: 0,
      limit: 100,
      classification: "inprogress",
      sort: "fullname"
    }).catch(() => ({ courses: [] }))
  ]);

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

  // 3. Scan active course pages in batches of 3 to extract Start Dates (נפתח:), WeBWorK links, and extra assignments
  const webworkLinks = [];
  const seenWwUrls = new Set();
  const extraAssignmentsToVerify = [];
  const batchSize = 3;

  for (let i = 0; i < courses.length; i += batchSize) {
    const batch = courses.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (course) => {
        try {
          const cResp = await fetchImpl(course.viewurl, {
            method: "GET",
            headers: { "Cookie": serializeCookieHeader(cookieJar, course.viewurl) }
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
        }
      }

      for (const link of parsed.webworkLinks) {
        if (!seenWwUrls.has(link.url)) {
          seenWwUrls.add(link.url);
          webworkLinks.push(link);
        }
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
          extraAssignmentsToVerify.push(extra);
        }
      }
    }
  }

  // 4. Check submission status (and any page-level due dates) on extra course-page assignments in batches of 4
  for (let i = 0; i < extraAssignmentsToVerify.length; i += 4) {
    const batch = extraAssignmentsToVerify.slice(i, i + 4);
    await Promise.all(
      batch.map(async (item) => {
        if (item.open_state === "not_open") return;
        try {
          const resp = await fetchImpl(item.url, {
            method: "GET",
            headers: { "Cookie": serializeCookieHeader(cookieJar, item.url) }
          });
          const html = await resp.text();
          const status = parseMoodleSubmissionStatus(html, nowTs);
          item.completed = status.completed;
          if (status.completed) {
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
    cookies: cookieJar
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
      includeClosed: body.includeClosed ?? true
    });
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err?.statusCode || 500;
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: err?.message || "MOODLE_SYNC_ERROR" }));
  }
}
