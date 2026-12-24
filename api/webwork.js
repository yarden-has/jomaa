import {
  serializeCookieHeader,
  extractSetCookies,
  mergeCookieJars,
  fetchWithCookieJar
} from "./_lib/cookies.js";
import { filterExcludedTasks } from "./_lib/task-filters.js";
import { assertAllowedWebworkBaseUrl, assertAllowedExternalUrl } from "./_lib/url-safety.js";
import {
  parseLtiLaunchForm,
  parseWebworkSetsPage,
  parseWebworkGradesPage,
  mergeWebworkGrades
} from "./_lib/html-parsers.js";

export async function executeWebworkSync({
  cookies = [],
  link = {},
  webworkBaseUrl = "https://webwork.technion.ac.il/webwork2",
  fetchImpl = globalThis.fetch,
  nowTs = Math.floor(Date.now() / 1000)
}) {
  const safeWebworkBaseUrl = assertAllowedWebworkBaseUrl(webworkBaseUrl);
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  const targetUrl = link.launch_url || link.url;
  if (!targetUrl) {
    return { assignments: [], cookies: cookieJar };
  }
  const safeTargetUrl = assertAllowedExternalUrl(targetUrl);

  // 1. Fetch launch URL (either Moodle LTI launch.php or direct WeBWorK URL)
  let stepRes = await fetchWithCookieJar(fetchImpl, safeTargetUrl, { method: "GET" }, cookieJar);
  cookieJar = stepRes.cookieJar;
  let currentUrl = stepRes.url;
  let currentHtml = stepRes.html;

  // 2. Auto-submit LTI <form> handshakes (supports both 1-step LTI 1.1 and multi-step LTI 1.3)
  //    or follow Moodle mod/url workaround links to webwork.technion.ac.il
  for (let formHop = 0; formHop < 4; formHop++) {
    if (
      currentHtml.includes("set-list-container") ||
      parseWebworkSetsPage(currentHtml, currentUrl, {}, nowTs).length > 0
    ) {
      break;
    }

    const ltiForm = parseLtiLaunchForm(currentHtml);
    const hasAuthFields = ltiForm && Object.keys(ltiForm.fields).some(
      (k) => /^(?:oauth_|lti_|id_token|SAMLResponse|code|state|key|iss)$/i.test(k)
    );
    const isLtiOrTargetForm = ltiForm && ltiForm.actionUrl && (
      /id=["']ltiLaunchForm["']/i.test(currentHtml) ||
      hasAuthFields ||
      /webwork|\/mod\/lti\/|\/auth\//i.test(ltiForm.actionUrl)
    );

    if (isLtiOrTargetForm) {
      const actionUrl = assertAllowedExternalUrl(new URL(ltiForm.actionUrl, currentUrl).toString());
      const formParams = new URLSearchParams();
      for (const [k, v] of Object.entries(ltiForm.fields)) {
        formParams.append(k, v);
      }

      stepRes = await fetchWithCookieJar(
        fetchImpl,
        actionUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: formParams.toString()
        },
        cookieJar
      );
      cookieJar = stepRes.cookieJar;
      currentUrl = stepRes.url;
      currentHtml = stepRes.html;
      continue;
    }

    if (!String(currentUrl || "").toLowerCase().includes("webwork")) {
      const wwAnchorMatch = currentHtml.match(/<a\b[^>]*href=(?:"([^"]*webwork\.technion\.ac\.il[^"]*)"|'([^']*webwork\.technion\.ac\.il[^']*)')/i);
      const wwHref = wwAnchorMatch ? (wwAnchorMatch[1] || wwAnchorMatch[2]) : "";
      if (wwHref) {
        const safeWwHref = assertAllowedExternalUrl(new URL(wwHref, currentUrl).toString());
        stepRes = await fetchWithCookieJar(fetchImpl, safeWwHref, { method: "GET" }, cookieJar);
        cookieJar = stepRes.cookieJar;
        currentUrl = stepRes.url;
        currentHtml = stepRes.html;
        continue;
      }
    }

    break;
  }

  // 3. Extract ww_course_id and ensure we are on the course root page (/webwork2/{ww_course_id}/)
  let wwCourseId = "";
  let queryStr = "";
  try {
    const parsedUrl = new URL(currentUrl);
    queryStr = parsedUrl.search || "";
    const parts = parsedUrl.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("webwork2");
    if (idx !== -1 && parts[idx + 1]) {
      wwCourseId = parts[idx + 1];
      if (parts.length > idx + 2) {
        // Landed inside a specific set; fetch course root
        const rootUrl = assertAllowedExternalUrl(`${safeWebworkBaseUrl}/${wwCourseId}/${queryStr}`);
        const rootRes = await fetchWithCookieJar(fetchImpl, rootUrl, { method: "GET" }, cookieJar);
        cookieJar = rootRes.cookieJar;
        currentUrl = rootRes.url || rootUrl;
        currentHtml = rootRes.html;
      }
    }
  } catch {
    // ignore URL error
  }

  const sets = parseWebworkSetsPage(
    currentHtml,
    currentUrl,
    {
      moodle_course_id: link.course_id ?? null,
      course_name: link.course_name || "",
      webwork_course_id: wwCourseId,
      launch_url: link.launch_url || link.url
    },
    nowTs
  );

  // 4. Fetch WeBWorK /grades page to enrich completion percentage and raw score
  if (!queryStr && sets.length > 0 && sets[0].url) {
    try {
      const firstSetUrl = new URL(sets[0].url);
      if (firstSetUrl.search) {
        queryStr = firstSetUrl.search;
      }
    } catch {
      // ignore
    }
  }
  if (wwCourseId && sets.length > 0) {
    try {
      const gradesUrl = assertAllowedExternalUrl(`${safeWebworkBaseUrl}/${wwCourseId}/grades${queryStr}`);
      const gradesResp = await fetchImpl(gradesUrl, {
        method: "GET",
        headers: { "Cookie": serializeCookieHeader(cookieJar, gradesUrl) }
      });
      cookieJar = mergeCookieJars(cookieJar, extractSetCookies(gradesResp, gradesUrl));
      const gradesHtml = await gradesResp.text();
      const gradesMap = parseWebworkGradesPage(gradesHtml);
      return {
        assignments: filterExcludedTasks(mergeWebworkGrades(sets, gradesMap)),
        cookies: cookieJar
      };
    } catch {
      // Return sets even if grades page fails
    }
  }

  return {
    assignments: filterExcludedTasks(sets),
    cookies: cookieJar
  };
}

export default async function webworkHandler(req, res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }));
    return;
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const result = await executeWebworkSync({
      cookies: body.cookies || [],
      link: body.link || {},
      webworkBaseUrl: body.webworkBaseUrl || "https://webwork.technion.ac.il/webwork2"
    });
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err?.statusCode || 500;
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: err?.message || "WEBWORK_SYNC_ERROR" }));
  }
}
