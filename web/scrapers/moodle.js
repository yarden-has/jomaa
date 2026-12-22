import { extractCourseKey } from "./lib/dates.js";
import { serializeCookieHeader, extractSetCookies, mergeCookieJars } from "./lib/cookies.js";
import { filterExcludedTasks, shouldExcludeTask } from "./lib/task-filters.js";
import {
  decodeHtmlEntities,
  extractMoodleSesskey,
  applyMicrosoftLoginHint,
  extractMoodleCalendarExportProp,
  parseMoodleIcsCalendar,
  parseMoodleCoursePage,
  parseMoodleSubmissionStatus,
  parseLtiLaunchForm
} from "./lib/html-parsers.js";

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

export async function trySilentOidcRefresh({
  fetchImpl = globalThis.fetch,
  moodleUrl = "https://moodle26.technion.ac.il",
  cookies = [],
  email = ""
}) {
  const cleanMoodleUrl = moodleUrl.replace(/\/$/, "");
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

const LTI_PROBE_TTL_SECONDS = 7 * 86400;

function extractCmidFromUrl(url) {
  const m = String(url || "").match(/[?&]id=(\d+)/);
  return m ? m[1] : "";
}

function dedupeToolLinksByCourse(links = []) {
  const byCourse = new Map();
  for (const link of links) {
    if (!link) continue;
    const key = String(link.course_id || link.course_key || link.url || "");
    if (!key) continue;
    const existing = byCourse.get(key);
    if (!existing || (link.type === "lti" && existing.type !== "lti")) {
      byCourse.set(key, link);
    }
  }
  return Array.from(byCourse.values());
}

export async function executeMoodleSync({
  cookies = [],
  moodleUrl = "https://moodle26.technion.ac.il",
  includeClosed = true,
  email = "",
  moodleCalProp = "",
  cachedCourses = [],
  cachedAssignments = [],
  ltiProbeCache = {},
  initialSesskey = "",
  discoverGradescopeLti = true,
  onExternalLinksReady = null,
  fetchImpl = globalThis.fetch,
  nowTs = Math.floor(Date.now() / 1000)
}) {
  const cleanMoodleUrl = moodleUrl.replace(/\/$/, "");
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  let activeCalProp = String(moodleCalProp || "").trim();
  const timesortFrom = nowTs - (includeClosed ? 14 * 86400 : 86400);

  const resolveSesskeyViaMy = async () => {
    // 1. Verify Moodle session on /my/ and extract sesskey
    const myUrl = `${cleanMoodleUrl}/my/`;
    const myResp = await fetchImpl(myUrl, {
      method: "GET",
      headers: {
        "Cookie": serializeCookieHeader(cookieJar, myUrl)
      },
      redirect: "follow"
    });
    cookieJar = mergeCookieJars(cookieJar, extractSetCookies(myResp, myResp.url || myUrl));
    const finalMyUrl = myResp.url || myUrl;
    const myHtml = await myResp.text();

    const isRedirectedToAuth =
      finalMyUrl.includes("/login/") ||
      finalMyUrl.includes("/auth/oidc/") ||
      finalMyUrl.includes("login.microsoftonline.com");

    let resolvedKey = !isRedirectedToAuth ? extractMoodleSesskey(myHtml) : null;

    // 1b. Fast Path #1: If MoodleSession expired, try pure-fetch silent OIDC refresh using saved Microsoft cookies
    if (!resolvedKey && cookieJar.length > 0) {
      const refreshed = await trySilentOidcRefresh({
        fetchImpl,
        moodleUrl: cleanMoodleUrl,
        cookies: cookieJar,
        email
      });
      if (refreshed.ok && refreshed.sesskey) {
        cookieJar = refreshed.cookies;
        resolvedKey = refreshed.sesskey;
      }
    }

    // 1c. Fast Path #2 (Technion++ iCal export_execute.php): If session & silent OIDC both expired, fetch iCal feed
    if (!resolvedKey) {
      if (activeCalProp) {
        try {
          const icsUrl = `${cleanMoodleUrl}/calendar/export_execute.php?preset_what=all&preset_time=recentupcoming&${activeCalProp}`;
          const icsResp = await fetchImpl(icsUrl, { method: "GET" });
          const icsText = icsResp && typeof icsResp.text === "function" ? await icsResp.text() : "";
          if (icsText && icsText.includes("BEGIN:VCALENDAR") && icsText.trim() !== "Invalid authentication") {
            const icsAssignments = parseMoodleIcsCalendar(icsText, cachedCourses, cleanMoodleUrl, nowTs);
            return {
              icalFallback: {
                courses: Array.isArray(cachedCourses) ? cachedCourses : [],
                assignments: filterExcludedTasks(icsAssignments),
                webworkLinks: [],
                gradescopeLinks: [],
                cookies: cookieJar,
                moodleCalProp: activeCalProp,
                ltiProbeCache,
                authExpired: true
              }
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

    return { sesskey: resolvedKey };
  };

  let sesskey = String(initialSesskey || "").trim();
  let eventsData = null;
  let coursesData = null;
  let fetchedCalProp = "";

  // 2. Fetch Timeline Action Events, Enrolled Courses, and (if missing) Calendar Export Token in parallel.
  //    If initialSesskey was supplied, try AJAX directly first; fall back to GET /my/ if Moodle rejects the sesskey.
  if (sesskey) {
    try {
      [eventsData, coursesData, fetchedCalProp] = await Promise.all([
        callMoodleAjax(fetchImpl, cleanMoodleUrl, sesskey, cookieJar, "core_calendar_get_action_events_by_timesort", {
          timesortfrom: timesortFrom,
          limitnum: 50
        }),
        callMoodleAjax(fetchImpl, cleanMoodleUrl, sesskey, cookieJar, "core_course_get_enrolled_courses_by_timeline_classification", {
          offset: 0,
          limit: 100,
          classification: "inprogress",
          sort: "fullname"
        }),
        activeCalProp
          ? Promise.resolve(activeCalProp)
          : fetchMoodleCalendarExportProp(fetchImpl, cleanMoodleUrl, sesskey, cookieJar)
      ]);
    } catch {
      sesskey = "";
      eventsData = null;
      coursesData = null;
    }
  }

  if (!sesskey) {
    const resolved = await resolveSesskeyViaMy();
    if (resolved.icalFallback) {
      return resolved.icalFallback;
    }
    sesskey = resolved.sesskey;

    [eventsData, coursesData, fetchedCalProp] = await Promise.all([
      callMoodleAjax(fetchImpl, cleanMoodleUrl, sesskey, cookieJar, "core_calendar_get_action_events_by_timesort", {
        timesortfrom: timesortFrom,
        limitnum: 50
      }).catch(() => ({ events: [] })),
      callMoodleAjax(fetchImpl, cleanMoodleUrl, sesskey, cookieJar, "core_course_get_enrolled_courses_by_timeline_classification", {
        offset: 0,
        limit: 100,
        classification: "inprogress",
        sort: "fullname"
      }).catch(() => ({ courses: [] })),
      activeCalProp
        ? Promise.resolve(activeCalProp)
        : fetchMoodleCalendarExportProp(fetchImpl, cleanMoodleUrl, sesskey, cookieJar)
    ]);
  }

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

  // 3. Scan active course pages in batches of 6 to extract Start Dates (נפתח:), WeBWorK/Gradescope links, and extra assignments
  const webworkLinks = [];
  const gradescopeLinks = [];
  const ltiCandidatesByCourse = new Map();
  const seenWwUrls = new Set();
  const seenGsUrls = new Set();
  const batchSize = 6;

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

  // 3b. Probe unmatched LTI activities for courses missing a Gradescope or WeBWorK link (with 7-day cmid cache)
  const nextLtiProbeCache = {};
  if (ltiProbeCache && typeof ltiProbeCache === "object") {
    for (const [k, entry] of Object.entries(ltiProbeCache)) {
      if (entry && typeof entry === "object" && typeof entry.checkedAt === "number" && (nowTs - entry.checkedAt) < LTI_PROBE_TTL_SECONDS) {
        nextLtiProbeCache[String(k)] = entry;
      }
    }
  }

  const coursesWithGs = new Set(gradescopeLinks.map(l => String(l.course_id || l.course_key || "")));
  const coursesWithWw = new Set(webworkLinks.map(l => String(l.course_id || l.course_key || "")));
  const probeTasks = [];
  for (const [cKey, candidates] of ltiCandidatesByCourse.entries()) {
    const needsGs = discoverGradescopeLti && !coursesWithGs.has(cKey);
    const needsWw = !coursesWithWw.has(cKey);
    if ((!needsGs && !needsWw) || !candidates.length) continue;
    probeTasks.push(async () => {
      let foundGs = !needsGs;
      let foundWw = !needsWw;
      for (const cand of candidates) {
        if (foundGs && foundWw) break;
        const cmid = extractCmidFromUrl(cand.url || cand.launch_url);
        const cachedProbe = cmid ? nextLtiProbeCache[cmid] : null;
        if (cachedProbe) {
          if (cachedProbe.kind === "gradescope" && !foundGs) {
            if (!seenGsUrls.has(cand.url)) {
              seenGsUrls.add(cand.url);
              gradescopeLinks.push(cand);
            }
            foundGs = true;
          } else if (cachedProbe.kind === "webwork" && !foundWw) {
            if (!seenWwUrls.has(cand.url)) {
              seenWwUrls.add(cand.url);
              webworkLinks.push(cand);
            }
            foundWw = true;
          }
          continue;
        }
        try {
          const resp = await fetchImpl(cand.launch_url, {
            method: "GET",
            headers: { "Cookie": serializeCookieHeader(cookieJar, cand.launch_url) }
          });
          const lhtml = await resp.text();
          const probeBlob = `${lhtml}\n${resp.url || ""}`;
          let detectedKind = "other";
          if (/lti\.int\.turnitin\.com\/launch\/gs|gradescope\.com/i.test(probeBlob)) {
            detectedKind = "gradescope";
            if (!foundGs) {
              if (!seenGsUrls.has(cand.url)) {
                seenGsUrls.add(cand.url);
                gradescopeLinks.push(cand);
              }
              foundGs = true;
            }
          } else if (/webwork\.technion\.ac\.il/i.test(probeBlob)) {
            detectedKind = "webwork";
            if (!foundWw) {
              if (!seenWwUrls.has(cand.url)) {
                seenWwUrls.add(cand.url);
                webworkLinks.push(cand);
              }
              foundWw = true;
            }
          }
          if (cmid) {
            nextLtiProbeCache[cmid] = { kind: detectedKind, checkedAt: nowTs };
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

  const finalWebworkLinks = dedupeToolLinksByCourse(webworkLinks);
  const finalGradescopeLinks = discoverGradescopeLti ? dedupeToolLinksByCourse(gradescopeLinks) : [];

  // Notify caller immediately so external WeBWorK & Gradescope scrapes overlap with Phase 4 submission checks
  if (typeof onExternalLinksReady === "function") {
    try {
      onExternalLinksReady({
        courses: [...courses],
        webworkLinks: finalWebworkLinks,
        gradescopeLinks: finalGradescopeLinks,
        cookies: [...cookieJar]
      });
    } catch {
      // Never let callback errors interrupt Moodle sync
    }
  }

  // 4. Check submission/grade status on incomplete Moodle activities in batches of 8,
  //    skipping tasks already confirmed completed on the course page or in cache (with known due_timestamp).
  const cachedCompletedById = new Map();
  if (Array.isArray(cachedAssignments)) {
    for (const prev of cachedAssignments) {
      if (prev && prev.source === "Moodle" && prev.completed === true && prev.due_timestamp !== null && prev.id) {
        cachedCompletedById.set(String(prev.id), prev);
      }
    }
  }

  for (const item of moodleAssignments) {
    if (!item.completed && item.open_state !== "not_open") {
      const cachedDone = cachedCompletedById.get(String(item.id));
      if (cachedDone) {
        item.completed = true;
        item.overdue = false;
        if (cachedDone.progress_text) {
          item.progress_text = cachedDone.progress_text;
        }
        if (item.due_timestamp === null && cachedDone.due_timestamp !== null) {
          item.due_timestamp = cachedDone.due_timestamp;
          item.due_iso = cachedDone.due_iso || null;
        }
      }
    }
  }

  const assignmentsToVerify = moodleAssignments.filter(
    (item) =>
      item.open_state !== "not_open" &&
      !(item.completed && (item.due_timestamp !== null || item.open_state === "closed")) &&
      Boolean(getMoodleStatusCheckUrl(item.url, item.cmid))
  );
  for (let i = 0; i < assignmentsToVerify.length; i += 8) {
    const batch = assignmentsToVerify.slice(i, i + 8);
    await Promise.all(
      batch.map(async (item) => {
        const statusUrl = getMoodleStatusCheckUrl(item.url, item.cmid);
        if (!statusUrl) return;
        try {
          const resp = await fetchImpl(statusUrl, {
            method: "GET",
            headers: { "Cookie": serializeCookieHeader(cookieJar, statusUrl) }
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
    webworkLinks: finalWebworkLinks,
    gradescopeLinks: finalGradescopeLinks,
    cookies: cookieJar,
    moodleCalProp: activeCalProp,
    ltiProbeCache: nextLtiProbeCache
  };
}
