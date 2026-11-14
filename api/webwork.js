import { serializeCookieHeader, extractSetCookies, mergeCookieJars } from "./_lib/cookies.js";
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
  let cookieJar = Array.isArray(cookies) ? [...cookies] : [];
  const targetUrl = link.launch_url || link.url;
  if (!targetUrl) {
    return { assignments: [], cookies: cookieJar };
  }

  // 1. Fetch launch URL (either Moodle LTI launch.php or direct WeBWorK URL)
  const launchResp = await fetchImpl(targetUrl, {
    method: "GET",
    headers: { "Cookie": serializeCookieHeader(cookieJar, targetUrl) },
    redirect: "follow"
  });
  cookieJar = mergeCookieJars(cookieJar, extractSetCookies(launchResp, launchResp.url || targetUrl));
  let currentUrl = launchResp.url || targetUrl;
  let currentHtml = await launchResp.text();

  // 2. If Moodle returned an LTI auto-submit <form>, POST its OAuth parameters to WeBWorK
  const ltiForm = parseLtiLaunchForm(currentHtml);
  if (ltiForm && ltiForm.actionUrl) {
    const formParams = new URLSearchParams();
    for (const [k, v] of Object.entries(ltiForm.fields)) {
      formParams.append(k, v);
    }
    const ltiResp = await fetchImpl(ltiForm.actionUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Cookie": serializeCookieHeader(cookieJar, ltiForm.actionUrl)
      },
      body: formParams.toString(),
      redirect: "manual"
    });
    cookieJar = mergeCookieJars(cookieJar, extractSetCookies(ltiResp, ltiResp.url || ltiForm.actionUrl));
    const redirectLoc = ltiResp.headers && typeof ltiResp.headers.get === "function"
      ? ltiResp.headers.get("location")
      : null;
    if (redirectLoc) {
      const nextUrl = new URL(redirectLoc, ltiForm.actionUrl).toString();
      const followResp = await fetchImpl(nextUrl, {
        method: "GET",
        headers: { "Cookie": serializeCookieHeader(cookieJar, nextUrl) },
        redirect: "follow"
      });
      cookieJar = mergeCookieJars(cookieJar, extractSetCookies(followResp, followResp.url || nextUrl));
      currentUrl = followResp.url || nextUrl;
      currentHtml = await followResp.text();
    } else {
      currentUrl = ltiResp.url || ltiForm.actionUrl;
      currentHtml = await ltiResp.text();
    }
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
        const rootUrl = `${webworkBaseUrl.replace(/\/$/, "")}/${wwCourseId}/${queryStr}`;
        const rootResp = await fetchImpl(rootUrl, {
          method: "GET",
          headers: { "Cookie": serializeCookieHeader(cookieJar, rootUrl) }
        });
        cookieJar = mergeCookieJars(cookieJar, extractSetCookies(rootResp, rootUrl));
        currentUrl = rootResp.url || rootUrl;
        currentHtml = await rootResp.text();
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
  if (wwCourseId && sets.length > 0) {
    try {
      const gradesUrl = `${webworkBaseUrl.replace(/\/$/, "")}/${wwCourseId}/grades${queryStr}`;
      const gradesResp = await fetchImpl(gradesUrl, {
        method: "GET",
        headers: { "Cookie": serializeCookieHeader(cookieJar, gradesUrl) }
      });
      cookieJar = mergeCookieJars(cookieJar, extractSetCookies(gradesResp, gradesUrl));
      const gradesHtml = await gradesResp.text();
      const gradesMap = parseWebworkGradesPage(gradesHtml);
      return {
        assignments: mergeWebworkGrades(sets, gradesMap),
        cookies: cookieJar
      };
    } catch {
      // Return sets even if grades page fails
    }
  }

  return {
    assignments: sets,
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
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: err?.message || "WEBWORK_SYNC_ERROR" }));
  }
}
