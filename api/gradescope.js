import { fetchWithCookieJar } from "./_lib/cookies.js";
import {
  parseLtiLaunchForm,
  parseGradescopeCoursePage,
  parseGradescopeLoginForm,
  parseGradescopeAccountCourses,
  matchGradescopeCourseToMoodle,
  resolveRelativeUrl
} from "./_lib/html-parsers.js";
import { filterExcludedTasks } from "./_lib/task-filters.js";
import { assertAllowedExternalUrl } from "./_lib/url-safety.js";

const GRADESCOPE_ORIGIN = "https://www.gradescope.com";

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
  if (u.includes("/login")) return true;
  return /name=["']session\[email\]["']|id=["']session_email["']/i.test(s);
}

function hasGradescopeSessionCookies(cookies = []) {
  return Array.isArray(cookies) && cookies.some((c) => {
    if (!c || !c.name || !c.value) return false;
    const dom = String(c.domain || "").toLowerCase();
    return dom === "gradescope.com" || dom.endsWith(".gradescope.com");
  });
}

function stripGradescopeCookies(cookies = []) {
  if (!Array.isArray(cookies)) return [];
  return cookies.filter((c) => {
    const dom = String(c?.domain || "").toLowerCase();
    return dom !== "gradescope.com" && !dom.endsWith(".gradescope.com");
  });
}

export async function executeDirectGradescopeSync({
  cookies = [],
  email = "",
  password = "",
  courses = [],
  fetchImpl = globalThis.fetch,
  nowTs = Math.floor(Date.now() / 1000)
}) {
  const cleanEmail = String(email || "").trim();
  const cleanPassword = String(password || "");
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  let accountHtml = "";
  let accountUrl = `${GRADESCOPE_ORIGIN}/account`;

  if (!cleanEmail || !cleanPassword) {
    return {
      assignments: [],
      cookies: stripGradescopeCookies(cookieJar),
      authError: true,
      warning: "נדרשים אימייל טכניוני וסיסמת Gradescope כדי לסנכרן מטלות מ-Gradescope."
    };
  }

  // 1. Fast path: reuse existing Gradescope cookies if still authenticated
  if (hasGradescopeSessionCookies(cookieJar)) {
    const accRes = await fetchWithCookieJar(
      fetchImpl,
      `${GRADESCOPE_ORIGIN}/account`,
      { method: "GET" },
      cookieJar
    );
    cookieJar = accRes.cookieJar;
    if (
      accRes.status < 400 &&
      !looksLikeGradescopeLoginPage(accRes.html, accRes.url) &&
      (String(accRes.url || "").includes("/account") || /courseList|courseBox/i.test(accRes.html))
    ) {
      accountHtml = accRes.html;
      accountUrl = accRes.url || accountUrl;
    }
  }

  // 2. Direct login via gradescope.com/login when session is missing or expired
  if (!accountHtml) {
    cookieJar = stripGradescopeCookies(cookieJar);
    const loginUrl = `${GRADESCOPE_ORIGIN}/login`;
    const loginPageRes = await fetchWithCookieJar(fetchImpl, loginUrl, { method: "GET" }, cookieJar);
    cookieJar = loginPageRes.cookieJar;

    const form = parseGradescopeLoginForm(loginPageRes.html);
    if (!form || !form.authenticityToken) {
      return {
        assignments: [],
        cookies: cookieJar,
        authError: true,
        warning: "לא ניתן היה לטעון את טופס ההתחברות של Gradescope."
      };
    }

    const postUrl = assertAllowedExternalUrl(resolveRelativeUrl(loginPageRes.url || loginUrl, form.actionUrl));
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(form.fields || {})) {
      if (k !== "session[remember_me]") {
        params.append(k, v);
      }
    }
    if (!params.has("authenticity_token")) {
      params.append("authenticity_token", form.authenticityToken);
    }
    params.set("session[email]", cleanEmail);
    params.set("session[password]", cleanPassword);
    params.set("session[remember_me]", "1");
    params.set("commit", "Log In");

    const postRes = await fetchWithCookieJar(
      fetchImpl,
      postUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: GRADESCOPE_ORIGIN,
          Referer: loginUrl
        },
        body: params.toString()
      },
      cookieJar
    );
    cookieJar = postRes.cookieJar;

    if (postRes.status >= 400 || looksLikeGradescopeLoginPage(postRes.html, postRes.url)) {
      return {
        assignments: [],
        cookies: stripGradescopeCookies(cookieJar),
        authError: true,
        warning: "ההתחברות ל-Gradescope נכשלה. בדוק שסיסמת ה-Gradescope והאימייל הטכניוני נכונים."
      };
    }

    if (String(postRes.url || "").includes("/account") || /courseList|courseBox/i.test(postRes.html)) {
      accountHtml = postRes.html;
      accountUrl = postRes.url || accountUrl;
    } else {
      const accRes = await fetchWithCookieJar(
        fetchImpl,
        `${GRADESCOPE_ORIGIN}/account`,
        { method: "GET" },
        cookieJar
      );
      cookieJar = accRes.cookieJar;
      if (accRes.status >= 400 || looksLikeGradescopeLoginPage(accRes.html, accRes.url)) {
        return {
          assignments: [],
          cookies: stripGradescopeCookies(cookieJar),
          authError: true,
          warning: "ההתחברות ל-Gradescope נכשלה. בדוק שסיסמת ה-Gradescope והאימייל הטכניוני נכונים."
        };
      }
      accountHtml = accRes.html;
      accountUrl = accRes.url || accountUrl;
    }
  }

  // 3. Parse student courses & match against active Moodle courses (newest term wins; skip unmatched)
  const gsCourses = parseGradescopeAccountCourses(accountHtml, accountUrl);
  const matchedPairs = [];
  const seenMoodleKeys = new Set();

  for (const gsCourse of gsCourses) {
    const matchedMoodle = matchGradescopeCourseToMoodle(gsCourse, courses);
    if (!matchedMoodle) continue;
    const moodleKey = String(matchedMoodle.course_key || matchedMoodle.id || "");
    if (!moodleKey || seenMoodleKeys.has(moodleKey)) continue;
    seenMoodleKeys.add(moodleKey);
    matchedPairs.push({ gsCourse, moodleCourse: matchedMoodle });
  }

  // 4. Fetch matched Gradescope course pages in batches of 4
  const allAssignments = [];
  const seenTaskIds = new Set();
  const batchSize = 4;
  let failedCourses = 0;

  for (let i = 0; i < matchedPairs.length; i += batchSize) {
    const batch = matchedPairs.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async ({ gsCourse, moodleCourse }) => {
        try {
          const safeUrl = assertAllowedExternalUrl(gsCourse.url);
          const cRes = await fetchWithCookieJar(fetchImpl, safeUrl, { method: "GET" }, cookieJar);
          if (cRes.status >= 400 || looksLikeGradescopeLoginPage(cRes.html, cRes.url)) {
            return { assignments: [], cookies: cRes.cookieJar, failed: true };
          }
          const parsed = parseGradescopeCoursePage(
            cRes.html,
            cRes.url || safeUrl,
            {
              course_id: moodleCourse.id ?? null,
              course_key: moodleCourse.course_key,
              course_name: moodleCourse.fullname || moodleCourse.shortname || gsCourse.name || "",
              launch_url: null
            },
            nowTs
          );
          return { assignments: filterExcludedTasks(parsed), cookies: cRes.cookieJar, failed: false };
        } catch {
          return { assignments: [], cookies: [], failed: true };
        }
      })
    );

    for (const res of batchResults) {
      if (res.failed) failedCourses += 1;
      for (const task of res.assignments) {
        const tid = task?.id ? String(task.id) : "";
        if (tid && seenTaskIds.has(tid)) continue;
        if (tid) seenTaskIds.add(tid);
        allAssignments.push(task);
      }
      if (Array.isArray(res.cookies) && res.cookies.length > 0) {
        cookieJar = res.cookies;
      }
    }
  }

  let warning;
  if (gsCourses.length > 0 && Array.isArray(courses) && courses.length > 0 && matchedPairs.length === 0) {
    warning = "החיבור ל-Gradescope הצליח, אך לא נמצאו קורסים תואמים לקורסים הפעילים ב-Moodle.";
  } else if (failedCourses > 0 && allAssignments.length === 0) {
    warning = "החיבור ל-Gradescope הצליח, אך טעינת המטלות מעמוד הקורס נכשלה.";
  }

  if (typeof console !== "undefined" && typeof console.log === "function") {
    const gsSummary = gsCourses.slice(0, 10).map((c) => `${c.gs_course_id}:${c.shortname || c.name}`).join(", ");
    console.log(
      `[gradescope] direct sync: accountCourses=${gsCourses.length} matched=${matchedPairs.length}/${Array.isArray(courses) ? courses.length : 0} assignments=${allAssignments.length}${gsSummary ? ` courses=[${gsSummary}]` : ""}`
    );
  }

  return {
    assignments: allAssignments,
    cookies: cookieJar,
    ...(warning ? { warning } : {}),
    matchedCourses: matchedPairs.map(({ gsCourse, moodleCourse }) => ({
      gs_course_id: gsCourse.gs_course_id,
      course_key: moodleCourse.course_key,
      course_name: moodleCourse.fullname || moodleCourse.shortname || gsCourse.name || ""
    }))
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
  const startUrl = assertAllowedExternalUrl(link.launch_url || link.url);

  const first = await fetchWithCookieJar(fetchImpl, startUrl, { method: "GET" }, cookieJar);
  cookieJar = first.cookieJar;
  let currentHtml = first.html;
  let currentUrl = first.url;

  // Follow up to 8 LTI 1.3 hops (auto-submit <form>s + Turnitin JS redirect_url) until we reach Gradescope
  for (let hop = 0; hop < 8; hop++) {
    if (looksLikeGradescopeCoursePage(currentHtml) || isOnGradescopeCourseUrl(currentUrl)) break;

    const form = parseLtiLaunchForm(currentHtml);
    if (form) {
      const actionUrl = assertAllowedExternalUrl(resolveRelativeUrl(currentUrl, form.actionUrl));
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
        const safeNextUrl = assertAllowedExternalUrl(nextUrl);
        const getRes = await fetchWithCookieJar(fetchImpl, safeNextUrl, { method: "GET" }, cookieJar);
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
    const safeCourseUrl = assertAllowedExternalUrl(subCourseMatch[1]);
    const courseRes = await fetchWithCookieJar(fetchImpl, safeCourseUrl, { method: "GET" }, cookieJar);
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

export default async function gradescopeHandler(req, res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }));
    return;
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const { cookies = [], link = null, email = "", password = "", courses = [] } = body;

    if (email && password) {
      const result = await executeDirectGradescopeSync({ cookies, email, password, courses });
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(result));
      return;
    }

    if (!link) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "MISSING_CREDENTIALS_OR_LINK" }));
      return;
    }

    const result = await executeGradescopeSync({ cookies, link });
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err?.statusCode || 500;
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({
      error: status === 400 ? "INVALID_URL" : "GRADESCOPE_SYNC_FAILED",
      message: err?.message || "Unknown Gradescope sync error"
    }));
  }
}
