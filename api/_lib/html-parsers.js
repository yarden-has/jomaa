import { extractCourseKey, parseMoodleActivityDates, parseWebworkDates } from "./dates.js";

export function decodeHtmlEntities(str) {
  if (!str) return "";
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function stripHtmlTags(html) {
  if (!html) return "";
  return decodeHtmlEntities(String(html).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function extractMoodleSesskey(html) {
  const s = String(html ?? "");
  if (/\bnotloggedin\b/i.test(s)) {
    return null;
  }
  const m = s.match(/["']?sesskey["']?\s*:\s*["']([^"']+)["']/);
  if (!m) return null;
  if (!/\bloggedin\b/i.test(s) && !s.includes("/login/logout.php")) {
    return null;
  }
  return m[1];
}

export function applyMicrosoftLoginHint(urlStr, email) {
  if (!urlStr || !email) return null;
  const cleanEmail = String(email).trim();
  if (!cleanEmail) return null;
  try {
    const u = new URL(urlStr);
    if (!u.hostname.toLowerCase().endsWith("login.microsoftonline.com")) {
      return null;
    }
    const p = u.pathname.toLowerCase();
    if (
      !p.includes("/oauth2/authorize") &&
      !p.includes("/oauth2/v2.0/authorize") &&
      !p.includes("/saml2")
    ) {
      return null;
    }
    const existingHint = u.searchParams.get("login_hint");
    if (existingHint && existingHint.toLowerCase() === cleanEmail.toLowerCase() && !u.searchParams.has("prompt")) {
      return null;
    }
    u.searchParams.delete("prompt");
    u.searchParams.set("login_hint", cleanEmail);
    return u.toString();
  } catch {
    return null;
  }
}

export function extractMoodleCalendarExportProp(html) {
  const raw = decodeHtmlEntities(String(html ?? ""));
  const m =
    raw.match(/id=["']calendarexporturl["'][^>]*value=["']([^"']+)["']/i) ||
    raw.match(/value=["']([^"']*export_execute\.php\?[^"']+)["'][^>]*id=["']calendarexporturl["']/i) ||
    raw.match(/export_execute\.php\?([^"'\s<>]+)/i);
  if (!m) return null;
  const urlOrQuery = m[1];
  const userMatch = urlOrQuery.match(/(?:^|[?&])userid=(\d+)/i);
  const tokenMatch = urlOrQuery.match(/(?:^|[?&])authtoken=([a-f0-9]+)/i);
  if (!userMatch || !tokenMatch) return null;
  return `userid=${userMatch[1]}&authtoken=${tokenMatch[1]}`;
}

export function parseMoodleIcsCalendar(
  icsText,
  coursesList = [],
  moodleUrl = "https://moodle26.technion.ac.il",
  nowTs = Math.floor(Date.now() / 1000)
) {
  const raw = String(icsText ?? "");
  if (!raw.includes("BEGIN:VEVENT")) return [];

  const cleanMoodleUrl = moodleUrl.replace(/\/$/, "");
  const courseMap = new Map();
  if (Array.isArray(coursesList)) {
    for (const c of coursesList) {
      if (c?.course_key) {
        courseMap.set(String(c.course_key), c);
      }
    }
  }

  const unfolded = raw.replace(/\r?\n[ \t]/g, "");
  const blocks = unfolded.split("BEGIN:VEVENT").slice(1);
  const results = [];
  const seenIds = new Set();

  for (const block of blocks) {
    const uidMatch = block.match(/UID:(\d+)@/i);
    const catMatch = block.match(/CATEGORIES:([^\r\n]+)/i);
    const sumMatch = block.match(/SUMMARY:([^\r\n]+)/i);
    const dtMatch = block.match(/DTSTART(?:;VALUE=DATE)?:(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/i);

    if (!uidMatch || !catMatch || !sumMatch || !dtMatch) continue;

    const eventId = uidMatch[1];
    if (seenIds.has(eventId)) continue;

    const rawSummary = sumMatch[1]
      .replace(/\\n/g, " ")
      .replace(/\\,/g, ",")
      .replace(/\\;/g, ";")
      .trim();

    // Skip "opens" start-only events (same as Technion++ cal_moodle.ts)
    if (/\bopens\)?$/i.test(rawSummary) || rawSummary.includes("נפתח ב")) {
      continue;
    }

    const year = parseInt(dtMatch[1], 10);
    const month = parseInt(dtMatch[2], 10);
    const day = parseInt(dtMatch[3], 10);
    const hour = dtMatch[4] !== undefined ? parseInt(dtMatch[4], 10) : 21;
    const minute = dtMatch[5] !== undefined ? parseInt(dtMatch[5], 10) : 55;
    const second = dtMatch[6] !== undefined ? parseInt(dtMatch[6], 10) : 0;

    const dueTs = Math.floor(Date.UTC(year, month - 1, day, hour, minute, second) / 1000);
    if (dueTs < nowTs - 14 * 86400) continue;

    seenIds.add(eventId);
    const rawCat = catMatch[1].trim();
    const courseKey = extractCourseKey(rawCat);
    const matchedCourse = courseMap.get(courseKey);
    const courseName = matchedCourse?.fullname || rawCat;
    const moodleCourseId = matchedCourse?.id ?? null;

    const cleanTitle = rawSummary
      .replace(/^יש להגיש את\s+/i, "")
      .replace(/\s+is due$/i, "")
      .trim();

    const isOverdue = dueTs < nowTs;
    const dueIso = new Date(dueTs * 1000).toISOString();

    results.push({
      id: `moodle:cal:${eventId}`,
      cmid: String(eventId),
      source: "Moodle",
      course_key: courseKey,
      moodle_course_id: moodleCourseId,
      webwork_course_id: null,
      course_name: courseName,
      title: cleanTitle || rawSummary,
      module: "assign",
      open_state: isOverdue ? "closed" : "open",
      start_timestamp: null,
      start_iso: null,
      due_timestamp: dueTs,
      due_iso: dueIso,
      completed: false,
      overdue: isOverdue,
      progress_text: isOverdue ? "באיחור / נסגר" : "פתוח להגשה",
      raw_status: rawSummary,
      url: `${cleanMoodleUrl}/calendar/view.php?view=day&course=${moodleCourseId || 1}&time=${dueTs}#event_${eventId}`
    });
  }

  return results;
}

function extractActivityDatesRegion(html) {
  const raw = String(html ?? "");
  const openMatch = raw.match(/<div\b[^>]*\bdata-region=(?:"activity-dates"|'activity-dates')[^>]*>/i);
  if (!openMatch) return "";
  const startIdx = openMatch.index + openMatch[0].length;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = startIdx;
  let depth = 1;
  let m;
  while ((m = tagRe.exec(raw)) !== null) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth === 0) {
        return stripHtmlTags(raw.slice(startIdx, m.index));
      }
    } else if (!m[0].endsWith("/>")) {
      depth++;
    }
  }
  return stripHtmlTags(raw.slice(startIdx));
}

export function parseMoodleCoursePage(html, course, moodleUrl, nowTs = Math.floor(Date.now() / 1000)) {
  const rawHtml = String(html ?? "");
  const cid = course?.id ?? null;
  const cname = decodeHtmlEntities(course?.fullname || course?.shortname || "");
  const courseKey = extractCourseKey(cname || cid);

  const webworkLinks = [];
  const extraAssignments = [];
  const activityDatesByCmid = {};
  const seenWwUrls = new Set();
  const wwKeywords = ["webwork", "וובוורק", "ווב-וורק"];

  // 1. Direct webwork.technion.ac.il links OR /mod/(lti|url)/view.php links mentioning WeBWorK anywhere on page
  const anchorRe = /<a\b[^>]*href=(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi;
  let aMatch;
  while ((aMatch = anchorRe.exec(rawHtml)) !== null) {
    const href = decodeHtmlEntities((aMatch[1] || aMatch[2] || "").trim());
    const text = stripHtmlTags(aMatch[3] || "");
    if (!href) continue;

    if (href.toLowerCase().includes("webwork.technion.ac.il") && !seenWwUrls.has(href)) {
      seenWwUrls.add(href);
      webworkLinks.push({
        course_id: cid,
        course_key: courseKey,
        course_name: cname,
        link_text: text || "WeBWorK",
        url: href,
        launch_url: href,
        type: "direct"
      });
      continue;
    }

    const isLti = href.includes("/mod/lti/view.php");
    const isUrlMod = href.includes("/mod/url/view.php");
    if ((isLti || isUrlMod) && !seenWwUrls.has(href)) {
      const lowText = `${text} ${href}`.toLowerCase();
      if (wwKeywords.some(k => lowText.includes(k))) {
        seenWwUrls.add(href);
        const mId = href.match(/[?&]id=(\d+)/);
        const cmid = mId ? mId[1] : null;
        const launchUrl = isLti && cmid ? `${moodleUrl.replace(/\/$/, "")}/mod/lti/launch.php?id=${cmid}` : href;
        webworkLinks.push({
          course_id: cid,
          course_key: courseKey,
          course_name: cname,
          link_text: text || "WeBWorK",
          url: href,
          launch_url: launchUrl,
          type: isLti ? "lti" : "url_mod"
        });
      }
    }
  }

  // 2. Inspect li.activity blocks
  const liBlocks = rawHtml.split(/<li\b[^>]*class=["'][^"']*activity[^"']*["'][^>]*>/i).slice(1);

  for (const rawBlock of liBlocks) {
    const block = rawBlock;
    const modAnchor =
      block.match(/<a\b[^>]*href=(?:"([^"]*\/mod\/(?:lti|url|assign|quiz|vpl)\/view\.php[^"]*)"|'([^']*\/mod\/(?:lti|url|assign|quiz|vpl)\/view\.php[^']*)')[^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<a\b[^>]*href=(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/i);
    if (!modAnchor) continue;

    const href = decodeHtmlEntities((modAnchor[1] || modAnchor[2] || "").trim());
    const anchorInner = modAnchor[3] || "";
    const instMatch = block.match(/class=["'][^"']*(?:instancename|activityname)[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i);
    let actName = instMatch ? stripHtmlTags(instMatch[1]) : stripHtmlTags(anchorInner);
    // Remove hidden accesshide suffixes if any
    actName = actName.replace(/\s+(מטלה|בוחן|Assignment|Quiz|External tool|כלי חיצוני.*|\(LTI\))$/i, "").trim();

    const blockText = stripHtmlTags(block);
    const lowCombined = `${actName} ${blockText} ${href}`.toLowerCase();

    const isLti = href.includes("/mod/lti/view.php");
    const isUrlMod = href.includes("/mod/url/view.php");

    if ((isLti || isUrlMod) && wwKeywords.some(k => lowCombined.includes(k))) {
      if (!seenWwUrls.has(href)) {
        seenWwUrls.add(href);
        const mId = href.match(/[?&]id=(\d+)/);
        const cmid = mId ? mId[1] : null;
        const launchUrl = isLti && cmid ? `${moodleUrl.replace(/\/$/, "")}/mod/lti/launch.php?id=${cmid}` : href;
        webworkLinks.push({
          course_id: cid,
          course_key: courseKey,
          course_name: cname,
          link_text: actName || "WeBWorK",
          url: href,
          launch_url: launchUrl,
          type: isLti ? "lti" : "url_mod"
        });
      }
    }

    if (
      href.includes("/mod/assign/view.php") ||
      href.includes("/mod/quiz/view.php") ||
      href.includes("/mod/vpl/view.php")
    ) {
      const mId = href.match(/[?&]id=(\d+)/);
      const cmid = mId ? mId[1] : href;
      const datesText = extractActivityDatesRegion(block);
      if (datesText) {
        const parsedDates = parseMoodleActivityDates(datesText, nowTs);
        activityDatesByCmid[cmid] = {
          ...parsedDates,
          raw_dates_text: datesText
        };
        const modType = href.includes("assign") ? "assign" : href.includes("quiz") ? "quiz" : "vpl";
        extraAssignments.push({
          id: `moodle:${cmid}`,
          cmid,
          source: "Moodle",
          course_key: courseKey,
          moodle_course_id: cid,
          webwork_course_id: null,
          course_name: cname,
          title: actName,
          module: modType,
          open_state: parsedDates.open_state,
          start_timestamp: parsedDates.start_timestamp,
          start_iso: parsedDates.start_iso,
          due_timestamp: parsedDates.due_timestamp,
          due_iso: parsedDates.due_iso,
          completed: false,
          overdue: parsedDates.open_state === "closed",
          progress_text: parsedDates.open_state === "not_open" ? "טרם נפתח" : "פתוח להגשה",
          raw_status: datesText,
          url: href
        });
      }
    }
  }

  return { webworkLinks, extraAssignments, activityDatesByCmid };
}

export function parseMoodleSubmissionStatus(html, nowTs = Math.floor(Date.now() / 1000)) {
  const raw = String(html ?? "");
  const text = stripHtmlTags(raw);
  const isSubmitted =
    raw.includes("submissionstatussubmitted") ||
    text.includes("הוגש למתן ציון") ||
    text.includes("Submitted for grading") ||
    text.includes("100 %") ||
    text.includes("100%");

  let datesMeta = {
    start_timestamp: null,
    start_iso: null,
    due_timestamp: null,
    due_iso: null,
    open_state: null
  };

  const regionText = extractActivityDatesRegion(raw);
  if (regionText) {
    datesMeta = parseMoodleActivityDates(regionText, nowTs);
  } else {
    // Fallback: check Moodle assign submission table row for Due date / תאריך הגשה
    const dueRowMatch = raw.match(/<(?:th|td)[^>]*>\s*(?:תאריך הגשה|Due date|הגשה עד)\s*<\/(?:th|td)>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    if (dueRowMatch) {
      const rowText = `מסתיים: ${stripHtmlTags(dueRowMatch[1])}`;
      datesMeta = parseMoodleActivityDates(rowText, nowTs);
    }
  }

  return {
    completed: isSubmitted,
    progress_text: isSubmitted ? "הושלם (הוגש)" : "פתוח להגשה",
    ...datesMeta
  };
}

function matchHtmlAttr(attrs, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`, "i");
  const m = attrs.match(re);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? "";
}

export function parseLtiLaunchForm(html) {
  const raw = String(html ?? "");
  const formMatch =
    raw.match(/<form\b([^>]*\bid=(?:"ltiLaunchForm"|'ltiLaunchForm')[^>]*)>([\s\S]*?)<\/form>/i) ||
    raw.match(/<form\b([^>]*\baction=(?:"[^"]+"|'[^']+')[^>]*)>([\s\S]*?)<\/form>/i);
  if (!formMatch) return null;
  const rawAction = matchHtmlAttr(formMatch[1], "action");
  if (!rawAction) return null;
  const actionUrl = decodeHtmlEntities(rawAction.trim());
  const formBody = formMatch[2];
  const fields = {};
  const inputRe = /<input\b([^>]+)>/gi;
  let m;
  while ((m = inputRe.exec(formBody)) !== null) {
    const attrs = m[1];
    const rawName = matchHtmlAttr(attrs, "name");
    if (rawName === null) continue;
    const rawVal = matchHtmlAttr(attrs, "value");
    const name = decodeHtmlEntities(rawName);
    const val = rawVal !== null ? decodeHtmlEntities(rawVal) : "";
    fields[name] = val;
  }
  return { actionUrl, fields };
}

function resolveRelativeUrl(baseUrl, relativeHref) {
  if (!relativeHref) return baseUrl;
  try {
    return new URL(relativeHref, baseUrl).toString();
  } catch {
    return relativeHref;
  }
}

export function parseWebworkSetsPage(html, pageUrl, courseMeta = {}, nowTs = Math.floor(Date.now() / 1000)) {
  const rawHtml = String(html ?? "");
  let wwCourseId = courseMeta?.webwork_course_id || "";
  try {
    const u = new URL(pageUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    const wwIdx = parts.indexOf("webwork2");
    if (wwIdx !== -1 && parts[wwIdx + 1]) {
      wwCourseId = parts[wwIdx + 1];
    }
  } catch {
    // ignore URL parse error
  }

  const pageTitleMatch = rawHtml.match(/id=["']page-title["'][^>]*>([\s\S]*?)<\/h1>/i);
  const wwPageTitle = pageTitleMatch ? stripHtmlTags(pageTitleMatch[1]) : "";
  const canonicalCourseName = decodeHtmlEntities(
    courseMeta?.course_name || wwPageTitle || wwCourseId || "WeBWorK"
  );
  const courseKey = extractCourseKey(courseMeta?.course_name || wwCourseId || canonicalCourseName);
  const moodleCourseId = courseMeta?.moodle_course_id ?? null;
  const launchUrl = courseMeta?.launch_url || null;

  const results = [];
  const seenSets = new Set();

  // Strategy 1: WeBWorK 2.21+ Bootstrap 5 list-group-item elements
  const liRegex = /<li\b([^>]*class=["'][^"']*list-group-item[^"']*["'][^>]*)>([\s\S]*?)<\/li>/gi;
  let liMatch;
  while ((liMatch = liRegex.exec(rawHtml)) !== null) {
    const liAttrs = liMatch[1];
    const liBody = liMatch[2];
    if (liAttrs.includes("nav-item")) continue;

    const statusAttrMatch = liAttrs.match(/\bdata-set-status=["']([^"']+)["']/i);
    const setStatusAttr = statusAttrMatch ? statusAttrMatch[1].trim() : "";

    let setName = "";
    let setHref = "";
    const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let aMatch;
    while ((aMatch = aRe.exec(liBody)) !== null) {
      const h = decodeHtmlEntities(aMatch[1].trim());
      if (h.includes("hardcopy") || h.includes("grades") || h.includes("options") || h.includes("logout")) {
        continue;
      }
      setHref = h;
      setName = stripHtmlTags(aMatch[2]);
      break;
    }

    if (!setName) {
      const fallbackNameMatch = liBody.match(/<(?:div|span)\b[^>]*(?:dir=["']ltr["']|class=["'][^"']*fw-bold[^"']*["'])[^>]*>([\s\S]*?)<\/(?:div|span)>/i);
      if (fallbackNameMatch) {
        setName = stripHtmlTags(fallbackNameMatch[1]);
      }
    }

    if (!setName || seenSets.has(setName)) continue;

    const fontSmRe = /<div\b[^>]*class=["'][^"']*font-sm[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
    const fontSmParts = [];
    let smMatch;
    while ((smMatch = fontSmRe.exec(liBody)) !== null) {
      const t = stripHtmlTags(smMatch[1]);
      if (t) fontSmParts.push(t);
    }

    const statusText = fontSmParts.length > 0
      ? fontSmParts.join(" | ")
      : stripHtmlTags(liBody).replace(setName, "").trim();

    const parsedDates = parseWebworkDates(statusText, setStatusAttr, nowTs);
    seenSets.add(setName);

    let progressText = "פתוח להגשה";
    if (parsedDates.open_state === "not_open") {
      progressText = "טרם נפתח";
    } else if (parsedDates.open_state === "closed") {
      progressText = "נסגר";
    }

    results.push({
      id: `webwork:${wwCourseId}:${setName}`,
      source: "WeBWorK",
      course_key: courseKey,
      moodle_course_id: moodleCourseId,
      webwork_course_id: wwCourseId,
      course_name: canonicalCourseName,
      title: setName,
      module: "webwork_set",
      open_state: parsedDates.open_state,
      start_timestamp: parsedDates.start_timestamp,
      start_iso: parsedDates.start_iso,
      due_timestamp: parsedDates.due_timestamp,
      due_iso: parsedDates.due_iso,
      completed: false,
      overdue: parsedDates.open_state === "closed",
      progress_text: progressText,
      raw_status: statusText,
      url: setHref ? resolveRelativeUrl(pageUrl, setHref) : pageUrl,
      launch_url: launchUrl
    });
  }

  return results;
}

export function parseWebworkGradesPage(html) {
  const rawHtml = String(html ?? "");
  const gradesBySet = {};
  const blocks = rawHtml.split(/<div\b[^>]*class=["'](?:[^"']*\s)?grade-item(?:\s[^"']*)?["'][^>]*>/i).slice(1);

  for (const block of blocks) {
    const titleMatch = block.match(/class=["'][^"']*grade-item-title[^"']*["'][^>]*>[\s\S]*?<(?:a|h3)\b[^>]*>([\s\S]*?)<\/(?:a|h3)>/i);
    if (!titleMatch) continue;
    const setName = stripHtmlTags(titleMatch[1]);
    if (!setName) continue;

    const pctMatch = block.match(/class=["'][^"']*(?:display-grade|grade-item-percent)[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i);
    const percent = pctMatch ? stripHtmlTags(pctMatch[1]) : "";

    const capMatch = block.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i);
    const score = capMatch ? stripHtmlTags(capMatch[1]) : "";

    const completed = percent.trim() === "100%";
    gradesBySet[setName] = { percent, score, completed };
  }
  return gradesBySet;
}

export function mergeWebworkGrades(sets, gradesBySet = {}) {
  return sets.map((s) => {
    const g = gradesBySet[s.title];
    if (!g) return s;
    const cleanScore = (g.score || "").replace(/^Score:\s*/i, "").trim();
    const scoreSuffix = cleanScore ? ` (${cleanScore})` : "";
    let progressText = s.progress_text;
    if (g.completed) {
      progressText = `הושלם — ${g.percent}${scoreSuffix}`;
    } else if (g.percent && s.open_state === "open") {
      progressText = `פתוח — ${g.percent}${scoreSuffix}`;
    }
    return {
      ...s,
      completed: Boolean(g.completed),
      progress_text: progressText
    };
  });
}
