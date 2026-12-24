import { fetchWithCookieJar } from "./_lib/cookies.js";
import { parseLtiLaunchForm, parseGradescopeCoursePage, resolveRelativeUrl } from "./_lib/html-parsers.js";
import { filterExcludedTasks } from "./_lib/task-filters.js";
import { assertAllowedExternalUrl } from "./_lib/url-safety.js";

function looksLikeGradescopeCoursePage(html) {
  const s = String(html || "");
  return s.includes("assignments-student-table") || s.includes("submissionTimeChart");
}

function isOnGradescopeCourseUrl(url) {
  return /gradescope\.com\/courses\/\d+/i.test(String(url || ""));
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
    const { cookies = [], link = null } = body;
    if (!link) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "MISSING_LINK" }));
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
