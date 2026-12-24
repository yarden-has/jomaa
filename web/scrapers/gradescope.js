import { fetchWithCookieJar, mergeCookieJars } from "./lib/cookies.js";
import { extractCourseKey } from "./lib/dates.js";
import {
  parseLtiLaunchForm,
  parseGradescopeDashboardPage,
  parseGradescopeCoursePage,
  resolveRelativeUrl
} from "./lib/html-parsers.js";
import { filterExcludedTasks } from "./lib/task-filters.js";

function looksLikeGradescopeCoursePage(html) {
  const s = String(html || "");
  return s.includes("assignments-student-table") || s.includes("submissionTimeChart");
}

function isOnGradescopeCourseUrl(url) {
  return /gradescope\.com\/courses\/\d+/i.test(String(url || ""));
}

function looksLikeGradescopeLoginPage(html, url) {
  const u = String(url || "").toLowerCase();
  const s = String(html || "");
  if (u.includes("/login") || u.includes("/saml")) return true;
  const hasLoginInput = /name=["']session\[email\]["']/i.test(s) || /<form\b[^>]*action=["'][^"']*\/login["']/i.test(s);
  const hasCourses = /courseBox|courseList|assignments-student-table/i.test(s);
  return hasLoginInput && !hasCourses;
}

/**
 * Extracts all plausible 8-digit Technion course codes from a text string,
 * expanding legacy 6-digit Technion numbers (e.g. 234114 -> 02340114, 104012 -> 01040012)
 * and 7-digit leading-zero-dropped numbers (e.g. 1040064 -> 01040064).
 */
export function extractTechnionCourseCodeCandidates(text) {
  const raw = String(text || "");
  const codes = new Set();

  for (const m of raw.matchAll(/\b(\d{8})\b/g)) {
    codes.add(m[1]);
  }
  for (const m of raw.matchAll(/\b(\d{7})\b/g)) {
    codes.add(`0${m[1]}`);
  }
  for (const m of raw.matchAll(/\b(\d{6})\b/g)) {
    const six = m[1];
    codes.add(`0${six.slice(0, 3)}0${six.slice(3)}`);
  }

  return Array.from(codes);
}

function normalizeCourseTitle(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchGradescopeCourseToMoodle(gsCourse, moodleCourses = []) {
  const combined = `${gsCourse?.shortName || ""} ${gsCourse?.fullName || ""}`.trim();
  const candidates = extractTechnionCourseCodeCandidates(combined);
  const activeCourses = Array.isArray(moodleCourses) ? moodleCourses : [];

  // 1. Exact or 6->8-digit Technion code match against enrolled Moodle courses
  for (const code of candidates) {
    const match = activeCourses.find((mc) => String(mc?.course_key || "") === code);
    if (match) {
      return {
        matched: true,
        course_id: match.id ?? null,
        course_key: String(match.course_key),
        course_name: match.fullname || match.shortname || gsCourse.fullName
      };
    }
  }

  // 2. Normalized title substring match fallback
  const gsNorm = normalizeCourseTitle(gsCourse?.fullName || gsCourse?.shortName || "");
  if (gsNorm.length >= 4) {
    for (const mc of activeCourses) {
      const mNorm = normalizeCourseTitle(mc?.fullname || mc?.shortname || "");
      if (mNorm.length >= 4 && (mNorm.includes(gsNorm) || gsNorm.includes(mNorm))) {
        return {
          matched: true,
          course_id: mc.id ?? null,
          course_key: String(mc.course_key || extractCourseKey(mc.fullname || mc.id)),
          course_name: mc.fullname || mc.shortname || gsCourse.fullName
        };
      }
    }
  }

  // 3. Unmatched standalone Gradescope course
  const fallbackKey = candidates[0] || `gs:${gsCourse?.courseId || "course"}`;
  const fallbackName = gsCourse?.fullName || gsCourse?.shortName || fallbackKey;
  return {
    matched: false,
    course_id: null,
    course_key: fallbackKey,
    course_name: fallbackName
  };
}

export async function executeDirectGradescopeSync({
  cookies = [],
  moodleCourses = [],
  baseUrl = "https://www.gradescope.com/",
  fetchImpl = globalThis.fetch,
  nowTs = Math.floor(Date.now() / 1000)
}) {
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  const dashboardUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;

  const dashRes = await fetchWithCookieJar(fetchImpl, dashboardUrl, { method: "GET" }, cookieJar);
  cookieJar = dashRes.cookieJar;

  if (looksLikeGradescopeLoginPage(dashRes.html, dashRes.url)) {
    return {
      authRequired: true,
      assignments: [],
      courses: [],
      cookies: cookieJar
    };
  }

  const allGsCourses = parseGradescopeDashboardPage(dashRes.html, dashRes.url || dashboardUrl);
  if (allGsCourses.length === 0) {
    return {
      authRequired: false,
      assignments: [],
      courses: [],
      cookies: cookieJar
    };
  }

  const latestTerm = allGsCourses.find((c) => c.term)?.term || "";
  const matchedList = allGsCourses.map((gsCourse) => ({
    gsCourse,
    match: matchGradescopeCourseToMoodle(gsCourse, moodleCourses)
  }));

  // Scrape courses from the latest term PLUS any course explicitly matching an active Moodle course
  const targetCourses = matchedList.filter(({ gsCourse, match }) => {
    if (match.matched) return true;
    if (!latestTerm) return true;
    return gsCourse.term === latestTerm;
  });

  const perCourseResults = await Promise.all(
    targetCourses.map(async ({ gsCourse, match }) => {
      try {
        const res = await fetchWithCookieJar(fetchImpl, gsCourse.url, { method: "GET" }, cookieJar);
        if (looksLikeGradescopeLoginPage(res.html, res.url)) {
          return { authRequired: true, assignments: [], cookies: res.cookieJar };
        }
        const parsed = parseGradescopeCoursePage(
          res.html,
          res.url || gsCourse.url,
          {
            course_id: match.course_id,
            course_key: match.course_key,
            course_name: match.course_name,
            launch_url: gsCourse.url
          },
          nowTs
        ).map((task) => ({
          ...task,
          launch_url: task.url || gsCourse.url
        }));
        return {
          authRequired: false,
          assignments: filterExcludedTasks(parsed),
          cookies: res.cookieJar
        };
      } catch {
        return { authRequired: false, assignments: [], cookies: [] };
      }
    })
  );

  if (perCourseResults.length > 0 && perCourseResults.every((r) => r.authRequired)) {
    return {
      authRequired: true,
      assignments: [],
      courses: [],
      cookies: cookieJar
    };
  }

  const assignments = [];
  const seenIds = new Set();
  for (const r of perCourseResults) {
    if (Array.isArray(r.cookies) && r.cookies.length > 0) {
      cookieJar = mergeCookieJars(cookieJar, r.cookies);
    }
    for (const t of r.assignments || []) {
      if (t.id && seenIds.has(t.id)) continue;
      if (t.id) seenIds.add(t.id);
      assignments.push(t);
    }
  }

  return {
    authRequired: false,
    assignments,
    courses: targetCourses.map(({ gsCourse, match }) => ({
      id: match.course_id || `gs:${gsCourse.courseId}`,
      course_key: match.course_key,
      fullname: match.course_name,
      gradescope_course_id: gsCourse.courseId
    })),
    cookies: cookieJar
  };
}

export async function executeGradescopeSync({
  cookies = [],
  link,
  fetchImpl = globalThis.fetch,
  nowTs = Math.floor(Date.now() / 1000)
}) {
  if (!link || (!link.launch_url && !link.url)) {
    return { assignments: [], cookies };
  }

  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  const startUrl = link.launch_url || link.url;

  const first = await fetchWithCookieJar(fetchImpl, startUrl, { method: "GET" }, cookieJar);
  cookieJar = first.cookieJar;
  let currentHtml = first.html;
  let currentUrl = first.url;

  // Follow up to 8 LTI 1.3 hops (auto-submit <form>s + Turnitin JS redirect_url) until we reach Gradescope
  for (let hop = 0; hop < 8; hop++) {
    if (looksLikeGradescopeCoursePage(currentHtml) || isOnGradescopeCourseUrl(currentUrl)) break;

    const form = parseLtiLaunchForm(currentHtml);
    if (form) {
      const actionUrl = resolveRelativeUrl(currentUrl, form.actionUrl);
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(form.fields)) {
        params.append(k, v);
      }

      const postRes = await fetchWithCookieJar(
        fetchImpl,
        actionUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString()
        },
        cookieJar
      );
      cookieJar = postRes.cookieJar;
      currentHtml = postRes.html;
      currentUrl = postRes.url;
      continue;
    }

    // Turnitin LTI 1.3 (/launch) uses `let redirect_url = new URL("...")` to bounce to gradescope.com
    const jsUrlMatch = String(currentHtml || "").match(/let\s+redirect_url\s*=\s*new\s+URL\(\s*"([^"]+)"\s*\)/);
    if (jsUrlMatch) {
      let nextUrl = "";
      try {
        nextUrl = JSON.parse(`"${jsUrlMatch[1]}"`);
      } catch {
        nextUrl = jsUrlMatch[1].replace(/\\\//g, "/").replace(/\\u0026/g, "&");
      }
      if (nextUrl) {
        const getRes = await fetchWithCookieJar(fetchImpl, nextUrl, { method: "GET" }, cookieJar);
        cookieJar = getRes.cookieJar;
        currentHtml = getRes.html;
        currentUrl = getRes.url;
        continue;
      }
    }

    break;
  }

  // If LTI landed on a specific assignment subpage (/courses/{id}/assignments/...), fetch the course root
  const subCourseMatch = String(currentUrl || "").match(/^(https?:\/\/[^/]+\/courses\/\d+)\/assignments\//i);
  if (subCourseMatch && !looksLikeGradescopeCoursePage(currentHtml)) {
    const courseRes = await fetchWithCookieJar(fetchImpl, subCourseMatch[1], { method: "GET" }, cookieJar);
    cookieJar = courseRes.cookieJar;
    currentHtml = courseRes.html;
    currentUrl = courseRes.url;
  }

  if (!String(currentUrl || "").toLowerCase().includes("gradescope.com") && !looksLikeGradescopeCoursePage(currentHtml)) {
    return {
      assignments: [],
      cookies: cookieJar,
      warning: `Could not reach Gradescope for ${link.course_name} (landed on ${currentUrl})`
    };
  }

  const parsed = parseGradescopeCoursePage(
    currentHtml,
    currentUrl,
    {
      course_id: link.course_id,
      course_key: link.course_key,
      course_name: link.course_name,
      launch_url: link.url || link.launch_url
    },
    nowTs
  );

  return {
    assignments: filterExcludedTasks(parsed),
    cookies: cookieJar,
    gradescope_url: currentUrl
  };
}
