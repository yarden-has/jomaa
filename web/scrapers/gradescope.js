import { fetchWithCookieJar } from "./lib/cookies.js";
import { parseLtiLaunchForm, parseGradescopeCoursePage, resolveRelativeUrl } from "./lib/html-parsers.js";
import { filterExcludedTasks } from "./lib/task-filters.js";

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
