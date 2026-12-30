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

export function detectUpstreamBlockPage(html) {
  const s = String(html ?? "");
  if (!/<title>\s*Request Rejected\s*<\/title>/i.test(s) && !/The requested URL was rejected/i.test(s)) {
    return null;
  }
  const m = s.match(/Your support ID is:\s*([0-9A-Za-z-]+)/i);
  return {
    blocked: true,
    supportId: m ? m[1] : null
  };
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

    // Skip "opens" start-only events (same as Technion++ cal_moodle.ts) and Zoom meetings
    if (/\bopens\)?$/i.test(rawSummary) || rawSummary.includes("נפתח ב") || /\bzoom\b|זום/i.test(rawSummary)) {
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

function extractDataRegion(html, regionName) {
  const raw = String(html ?? "");
  const openRe = new RegExp(`<div\\b[^>]*\\bdata-region=(?:"${regionName}"|'${regionName}')[^>]*>`, "i");
  const openMatch = raw.match(openRe);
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

function extractActivityDatesRegion(html) {
  return extractDataRegion(html, "activity-dates");
}

function parseCompletionInfoBadges(html) {
  const completionText = extractDataRegion(html, "completion-info");
  if (!completionText) {
    return { isCompletionGraded: false, isCompletionSubmitted: false };
  }
  const isCompletionGraded =
    /(?:Done|בוצע|הושלם)\s*:\s*(?:Receive a (?:passing )?grade|קבלת ציון(?:\s+עובר)?|לקבל ציון)/i.test(completionText);
  const isCompletionSubmitted =
    /(?:Done|בוצע|הושלם)\s*:\s*(?:Make a submission|(?:ביצוע\s+)?הגשה|הגשת\s+(?:מטלה|בוחן)|השלמת\s+כל\s+הניסיונות|Complete\s+all\s+attempts)/i.test(completionText);
  return { isCompletionGraded, isCompletionSubmitted };
}

export function parseMoodleCoursePage(html, course, moodleUrl, nowTs = Math.floor(Date.now() / 1000)) {
  const rawHtml = String(html ?? "");
  const cid = course?.id ?? null;
  const cname = decodeHtmlEntities(course?.fullname || course?.shortname || "");
  const courseKey = extractCourseKey(cname || cid);

  const webworkLinks = [];
  const gradescopeLinks = [];
  const ltiCandidates = [];
  const extraAssignments = [];
  const activityDatesByCmid = {};
  const seenWwUrls = new Set();
  const seenGsUrls = new Set();
  const seenLtiCandidateUrls = new Set();
  const toolSpecs = [
    {
      links: webworkLinks,
      seen: seenWwUrls,
      domain: "webwork.technion.ac.il",
      keywords: ["webwork", "וובוורק", "ווב-וורק"],
      defaultLabel: "WeBWorK"
    },
    {
      links: gradescopeLinks,
      seen: seenGsUrls,
      domain: "gradescope.com",
      keywords: ["gradescope", "גריידסקופ", "גרייד-סקופ"],
      defaultLabel: "Gradescope"
    }
  ];

  const recordToolLink = (spec, href, label, isLti, isUrlMod, isDirect) => {
    if (!href || spec.seen.has(href)) return false;
    spec.seen.add(href);
    let launchUrl = href;
    let type = "direct";
    if (!isDirect) {
      const mId = href.match(/[?&]id=(\d+)/);
      const cmid = mId ? mId[1] : null;
      launchUrl = isLti && cmid
        ? `${moodleUrl.replace(/\/$/, "")}/mod/lti/launch.php?id=${cmid}`
        : resolveRelativeUrl(moodleUrl, href);
      type = isLti ? "lti" : "url_mod";
    }
    const resolvedHref = isDirect ? href : resolveRelativeUrl(moodleUrl, href);
    spec.links.push({
      course_id: cid,
      course_key: courseKey,
      course_name: cname,
      link_text: label || spec.defaultLabel,
      url: resolvedHref,
      launch_url: launchUrl,
      type
    });
    return true;
  };

  // 1. Direct external tool links OR /mod/(lti|url)/view.php links mentioning WeBWorK/Gradescope anywhere on page
  const anchorRe = /<a\b[^>]*href=(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi;
  let aMatch;
  while ((aMatch = anchorRe.exec(rawHtml)) !== null) {
    const href = decodeHtmlEntities((aMatch[1] || aMatch[2] || "").trim());
    const text = stripHtmlTags(aMatch[3] || "");
    if (!href) continue;

    const lowHref = href.toLowerCase();
    let handledDirect = false;
    for (const spec of toolSpecs) {
      if (lowHref.includes(spec.domain)) {
        recordToolLink(spec, href, text, false, false, true);
        handledDirect = true;
        break;
      }
    }
    if (handledDirect) continue;

    const isLti = href.includes("/mod/lti/view.php");
    const isUrlMod = href.includes("/mod/url/view.php");
    if (isLti || isUrlMod) {
      const lowText = `${text} ${href}`.toLowerCase();
      for (const spec of toolSpecs) {
        if (spec.keywords.some(k => lowText.includes(k))) {
          recordToolLink(spec, href, text, isLti, isUrlMod, false);
        }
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

    if (isLti || isUrlMod) {
      let matchedKnownTool = false;
      for (const spec of toolSpecs) {
        if (spec.keywords.some(k => lowCombined.includes(k))) {
          recordToolLink(spec, href, actName, isLti, isUrlMod, false);
          matchedKnownTool = true;
        }
      }
      if (isLti && !matchedKnownTool && !seenWwUrls.has(href) && !seenGsUrls.has(href) && !seenLtiCandidateUrls.has(href)) {
        const mId = href.match(/[?&]id=(\d+)/);
        if (mId) {
          seenLtiCandidateUrls.add(href);
          ltiCandidates.push({
            course_id: cid,
            course_key: courseKey,
            course_name: cname,
            link_text: actName || "External tool",
            url: href,
            launch_url: `${moodleUrl.replace(/\/$/, "")}/mod/lti/launch.php?id=${mId[1]}`,
            type: "lti"
          });
        }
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
      const { isCompletionGraded, isCompletionSubmitted } = parseCompletionInfoBadges(block);
      const courseBlockCompleted = isCompletionGraded || isCompletionSubmitted;
      if (datesText) {
        const parsedDates = parseMoodleActivityDates(datesText, nowTs);
        activityDatesByCmid[cmid] = {
          ...parsedDates,
          raw_dates_text: datesText,
          completed: courseBlockCompleted,
          progress_text: isCompletionGraded ? "הושלם (ניתן ציון)" : (isCompletionSubmitted ? "הושלם (הוגש)" : null)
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
          completed: courseBlockCompleted,
          overdue: courseBlockCompleted ? false : parsedDates.open_state === "closed",
          progress_text: isCompletionGraded
            ? "הושלם (ניתן ציון)"
            : isCompletionSubmitted
              ? "הושלם (הוגש)"
              : parsedDates.open_state === "not_open"
                ? "טרם נפתח"
                : "פתוח להגשה",
          raw_status: datesText,
          url: href
        });
      } else if (courseBlockCompleted) {
        activityDatesByCmid[cmid] = {
          start_timestamp: null,
          start_iso: null,
          due_timestamp: null,
          due_iso: null,
          open_state: null,
          raw_dates_text: "",
          completed: true,
          progress_text: isCompletionGraded ? "הושלם (ניתן ציון)" : "הושלם (הוגש)"
        };
      }
    }
  }

  return { webworkLinks, gradescopeLinks, ltiCandidates, extraAssignments, activityDatesByCmid };
}

export function parseMoodleSubmissionStatus(html, nowTs = Math.floor(Date.now() / 1000)) {
  const raw = String(html ?? "");
  const text = stripHtmlTags(raw);

  // 1. Moodle Assignment (mod_assign) graded & submitted signals
  const assignGradeRowMatch = raw.match(
    /<(?:th|td)[^>]*>\s*(?:מצב הציון|מצב מתן הציון|Grading status)\s*<\/(?:th|td)>\s*<td[^>]*>([\s\S]*?)<\/td>/i
  );
  const assignGradeRowText = assignGradeRowMatch ? stripHtmlTags(assignGradeRowMatch[1]) : "";
  const isAssignGraded =
    /\bsubmissiongraded\b/i.test(raw) ||
    Boolean(
      assignGradeRowText &&
      !/לא ניתן ציון|טרם ניתן ציון|not\s+graded/i.test(assignGradeRowText) &&
      /(?:הציון ניתן|ניתן ציון|\bgraded\b)/i.test(assignGradeRowText)
    );

  const isAssignSubmitted =
    raw.includes("submissionstatussubmitted") ||
    text.includes("הוגש למתן ציון") ||
    text.includes("Submitted for grading");

  // 2. Moodle Quiz (mod_quiz) exhausted attempts / finished attempt / graded signals
  const isQuizAttemptsExhausted =
    /no\s+more\s+attempts\s+are\s+allowed/i.test(text) ||
    /(?:לא\s+ניתן|אין\s+אפשרות|לא\s+מורשה)\s+(?:ל|לבצע\s+)ניסיונות(?:\s+מענה)?\s+נוספים|אין\s+(?:יותר\s+)?ניסיונות(?:\s+מענה)?\s+נוספים|לא\s+מותרים\s+ניסיונות(?:\s+מענה)?\s+נוספים|ניצלת\s+את\s+כל\s+(?:ה)?ניסיונות/i.test(text);

  let isQuizGraded =
    /your\s+final\s+grade\s+(?:for\s+this\s+quiz\s+)?is/i.test(text) ||
    /הציון\s+הסופי\s+שלך\s+(?:עבור\s+|ב|ל)?בוחן(?:\s+זה)?\s+הוא/i.test(text) ||
    /(?:highest|final)\s+grade\s*:\s*\d/i.test(text) ||
    /(?:הציון\s+הגבוה\s+ביותר|ציון\s+סופי|הציון\s+הסופי)\s*:\s*\d/i.test(text);

  // Moodle <=4.3 uses `quizattemptsummary`; Moodle 4.4/4.5 (list_of_attempts / attempt_summary_information) uses `quizreviewsummary`
  let hasFinishedQuizAttempt = /\/mod\/quiz\/review\.php\?[^"']*attempt=\d+/i.test(raw);
  const quizSummaryTableRe = /<table\b[^>]*quiz(?:attempt|review)summary[^>]*>([\s\S]*?)<\/table>/gi;
  let quizTableMatch;
  while ((quizTableMatch = quizSummaryTableRe.exec(raw)) !== null) {
    const tableInner = quizTableMatch[1];
    const tbodyMatch = tableInner.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
    const bodyHtml = tbodyMatch ? tbodyMatch[1] : tableInner;
    const bodyText = stripHtmlTags(bodyHtml);

    if (/\bFinished\b|הושלם|הסתיים|הסתיימה|הוגש|נשלח|סגור|בוצע/i.test(bodyText)) {
      hasFinishedQuizAttempt = true;
    }

    const gradeCellMatch = bodyHtml.match(
      /<(?:th|td)[^>]*>\s*(?:ציון|Grade|Marks|ניקוד)(?:\s*\/[^<]*)?\s*<\/(?:th|td)>\s*<td[^>]*>([\s\S]*?)<\/td>/i
    );
    if (gradeCellMatch) {
      const gradeCellText = stripHtmlTags(gradeCellMatch[1]);
      if (/\d/.test(gradeCellText) && !/not\s+yet\s+graded|טרם\s+ניתן\s+ציון|לא\s+ניתן\s+ציון/i.test(gradeCellText)) {
        isQuizGraded = true;
        hasFinishedQuizAttempt = true;
      }
    }
  }

  // 3. Moodle 4.x Activity Completion badge (only for submission/grade, never plain "View")
  const { isCompletionGraded, isCompletionSubmitted } = parseCompletionInfoBadges(raw);

  const isGraded = isAssignGraded || isQuizGraded || isCompletionGraded;
  const isSubmitted =
    isGraded ||
    isAssignSubmitted ||
    isQuizAttemptsExhausted ||
    hasFinishedQuizAttempt ||
    isCompletionSubmitted ||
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

  let progressText = "פתוח להגשה";
  if (isGraded) {
    progressText = "הושלם (ניתן ציון)";
  } else if (isSubmitted) {
    progressText = "הושלם (הוגש)";
  }

  return {
    completed: isSubmitted,
    progress_text: progressText,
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

export function resolveRelativeUrl(baseUrl, relativeHref) {
  if (!relativeHref) return baseUrl;
  try {
    return new URL(relativeHref, baseUrl).toString();
  } catch {
    return relativeHref;
  }
}

function extractBalancedElementsByTag(html, tagName, attrPredicate = null) {
  const raw = String(html ?? "");
  const openRe = new RegExp(`<${tagName}\\b([^>]*)>`, "gi");
  const tagRe = new RegExp(`</?${tagName}\\b[^>]*>`, "gi");
  const results = [];
  let openMatch;

  while ((openMatch = openRe.exec(raw)) !== null) {
    const attrs = openMatch[1] || "";
    if (attrPredicate && !attrPredicate(attrs)) {
      continue;
    }
    const startIdx = openMatch.index + openMatch[0].length;
    if (openMatch[0].endsWith("/>")) {
      results.push({ attrs, innerHtml: "", fullHtml: openMatch[0] });
      continue;
    }
    tagRe.lastIndex = startIdx;
    let depth = 1;
    let m;
    let endIdx = raw.length;
    let closeEndIdx = raw.length;
    while ((m = tagRe.exec(raw)) !== null) {
      if (m[0].startsWith("</")) {
        depth--;
        if (depth === 0) {
          endIdx = m.index;
          closeEndIdx = m.index + m[0].length;
          break;
        }
      } else if (!m[0].endsWith("/>")) {
        depth++;
      }
    }
    results.push({
      attrs,
      innerHtml: raw.slice(startIdx, endIdx),
      fullHtml: raw.slice(openMatch.index, closeEndIdx)
    });
    openRe.lastIndex = closeEndIdx;
  }

  return results;
}

function isWebworkUtilityHref(href) {
  if (!href) return true;
  const trimmed = href.trim();
  if (!trimmed || trimmed === "#" || /^javascript:/i.test(trimmed)) return true;
  return /\/(?:hardcopy|grades|options|logout|instructor|achievements)(?:\/|\?|$)/i.test(trimmed);
}

function extractWebworkItemName(itemBody) {
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let aMatch;
  while ((aMatch = aRe.exec(itemBody)) !== null) {
    const rawHref = matchHtmlAttr(aMatch[1], "href");
    if (!rawHref) continue;
    const h = decodeHtmlEntities(rawHref.trim());
    if (isWebworkUtilityHref(h)) continue;
    const candidateName = stripHtmlTags(aMatch[2]);
    if (!candidateName) continue;
    return { setName: candidateName, setHref: h };
  }

  const nameSelectors = [
    { tag: "div", pred: (a) => /\bdir=["']ltr["']/i.test(a) || /\bfw-(?:bold|semibold)\b/i.test(a) },
    { tag: "span", pred: (a) => /\bdir=["']ltr["']/i.test(a) || /\bfw-(?:bold|semibold)\b/i.test(a) },
    { tag: "strong", pred: null }
  ];
  for (const sel of nameSelectors) {
    const els = extractBalancedElementsByTag(itemBody, sel.tag, sel.pred);
    for (const el of els) {
      const text = stripHtmlTags(el.innerHtml);
      if (text) {
        return { setName: text, setHref: "" };
      }
    }
  }

  // Fallback for not-open items without dir="ltr"/fw-bold: strip .font-sm/.badge blocks and extract leading label
  let cleaned = itemBody;
  for (const tag of ["div", "span"]) {
    const statusBlocks = extractBalancedElementsByTag(cleaned, tag, (a) => /\b(?:font-sm|badge)\b/i.test(a));
    for (const b of statusBlocks) {
      cleaned = cleaned.replace(b.fullHtml, " ");
    }
  }
  const plain = stripHtmlTags(cleaned)
    .replace(/\b(?:open|closed|will\s+open|reduced|past\s+due)\b[\s\S]*$/i, "")
    .replace(/(?:פתוח|סגור|נסגר|ייפתח|יפתח)[\s\S]*$/, "")
    .trim();
  return { setName: plain, setHref: "" };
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

  const buildSetTask = (setName, setHref, statusText, setStatusAttr) => {
    const parsedDates = parseWebworkDates(statusText, setStatusAttr, nowTs);
    seenSets.add(setName);

    let progressText = "פתוח להגשה";
    if (parsedDates.open_state === "not_open") {
      progressText = "טרם נפתח";
    } else if (parsedDates.open_state === "closed") {
      progressText = "נסגר";
    }

    return {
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
    };
  };

  // Strategy 1: WeBWorK 2.21+ Bootstrap 5 list-group-item elements (li or div, with balanced nesting)
  const isSetListContainer = (a) => /\bid=["']set-list-container["']/i.test(a);
  const containerEls = [
    ...extractBalancedElementsByTag(rawHtml, "div", isSetListContainer),
    ...extractBalancedElementsByTag(rawHtml, "ul", isSetListContainer),
    ...extractBalancedElementsByTag(rawHtml, "ol", isSetListContainer)
  ];
  const scanScope = containerEls.length > 0 ? containerEls.map((c) => c.innerHtml).join("\n") : rawHtml;

  const isSetListItem = (attrs) => /\blist-group-item\b/i.test(attrs) && !/\bnav-item\b/i.test(attrs);
  const listItems = [
    ...extractBalancedElementsByTag(scanScope, "li", isSetListItem),
    ...extractBalancedElementsByTag(scanScope, "div", isSetListItem)
  ];

  for (const item of listItems) {
    const setStatusAttr = (matchHtmlAttr(item.attrs, "data-set-status") || "").trim();
    const { setName, setHref } = extractWebworkItemName(item.innerHtml);
    if (!setName || seenSets.has(setName)) continue;

    const fontSmBlocks = [
      ...extractBalancedElementsByTag(item.innerHtml, "div", (a) => /\bfont-sm\b/i.test(a)),
      ...extractBalancedElementsByTag(item.innerHtml, "span", (a) => /\bfont-sm\b/i.test(a))
    ];
    const fontSmParts = fontSmBlocks.map((b) => stripHtmlTags(b.innerHtml)).filter(Boolean);

    const statusText = fontSmParts.length > 0
      ? fontSmParts.join(" | ")
      : stripHtmlTags(item.innerHtml).replace(setName, "").trim();

    results.push(buildSetTask(setName, setHref, statusText, setStatusAttr));
  }

  // Strategy 2: Classic WeBWorK 2 table rows fallback
  if (results.length === 0) {
    const rows = extractBalancedElementsByTag(rawHtml, "tr");
    for (const row of rows) {
      const cells = [
        ...extractBalancedElementsByTag(row.innerHtml, "td"),
        ...extractBalancedElementsByTag(row.innerHtml, "th")
      ];
      if (cells.length < 2) continue;

      let setName = "";
      let setHref = "";
      const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let aMatch;
      while ((aMatch = aRe.exec(row.innerHtml)) !== null) {
        const rawHref = matchHtmlAttr(aMatch[1], "href");
        if (!rawHref) continue;
        const h = decodeHtmlEntities(rawHref.trim());
        if (isWebworkUtilityHref(h)) continue;
        const text = stripHtmlTags(aMatch[2]);
        if (text) {
          setName = text;
          setHref = h;
          break;
        }
      }

      if (!setName) {
        // Check first cell for not-open sets rendered without a link
        const firstCellMatch = row.innerHtml.match(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/i);
        const firstCellText = firstCellMatch ? stripHtmlTags(firstCellMatch[1]) : "";
        const restText = stripHtmlTags(row.innerHtml.slice(firstCellMatch ? firstCellMatch[0].length : 0));
        if (firstCellText && /\b(?:open|closed|will\s+open)\b|פתוח|סגור|ייפתח|יפתח|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/i.test(restText)) {
          setName = firstCellText;
        }
      }

      if (!setName || seenSets.has(setName)) continue;
      if (/^(?:set\s*name|name|homework\s*sets|problem\s*sets|שם\s*מטלה)$/i.test(setName)) continue;

      const rowText = stripHtmlTags(row.innerHtml);
      const statusText = rowText.replace(setName, "").trim();
      if (!statusText) continue;

      results.push(buildSetTask(setName, setHref, statusText, ""));
    }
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

function parseIsoTimestamp(isoStr) {
  if (!isoStr) return null;
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

/**
 * Parses a Gradescope student course page (/courses/{id}) into normalized assignment tasks.
 * Mirrors gradescopeapi's student assignment table parsing:
 * - Rows: tr[role="row"] inside <tbody> (excluding header & .dropzonePreview--fileNameHeader)
 * - Col 0: title + assignment link (<a href>, button[data-assignment-id], or plain text)
 * - Col 1: grade ("x / y") or submission status ("Submitted", "No Submission", etc.)
 * - Col 2: <time class="submissionTimeChart--releaseDate" datetime="..."> and
 *          <time class="submissionTimeChart--dueDate" datetime="...">
 */
export function parseGradescopeCoursePage(
  html,
  pageUrl,
  courseMeta = {},
  nowTs = Math.floor(Date.now() / 1000)
) {
  const rawHtml = String(html ?? "");
  const courseKey = courseMeta.course_key || extractCourseKey(courseMeta.course_name || courseMeta.course_id);
  const courseMatch = String(pageUrl || "").match(/\/courses\/(\d+)/);
  const gsCourseId = courseMatch ? courseMatch[1] : null;
  const baseCourseUrl = gsCourseId
    ? resolveRelativeUrl(pageUrl, `/courses/${gsCourseId}`)
    : pageUrl;

  const tbodyMatch = rawHtml.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
  const scanArea = tbodyMatch ? tbodyMatch[1] : rawHtml;

  const results = [];
  const rowRe = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  let rMatch;
  while ((rMatch = rowRe.exec(scanArea)) !== null) {
    const trAttrs = rMatch[1] || "";
    const trInner = rMatch[2] || "";
    if (!/role=["']row["']/i.test(trAttrs)) continue;
    if (/dropzonePreview--fileNameHeader/i.test(trInner)) continue;

    // Extract cells: col 0 can be <th> or <td>, remaining cols are <td>
    const cells = [];
    const cellRe = /<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi;
    let cMatch;
    while ((cMatch = cellRe.exec(trInner)) !== null) {
      cells.push(cMatch[1]);
    }
    if (cells.length < 2) continue;

    const col0 = cells[0];
    const col1 = cells[1];
    const col2 = cells[2] || "";

    const title = stripHtmlTags(col0);
    if (!title) continue;

    // Resolve assignment ID / URL from <a>, <button data-assignment-id="...">, or course root fallback
    let assignId = null;
    let assignUrl = baseCourseUrl;
    const hrefMatch = col0.match(/<a\b[^>]*href=(?:"([^"]+)"|'([^']+)')[^>]*>/i);
    const btnIdMatch = col0.match(/data-assignment-id=["'](\d+)["']/i);
    if (hrefMatch) {
      const rawHref = decodeHtmlEntities(hrefMatch[1] || hrefMatch[2] || "");
      assignUrl = resolveRelativeUrl(pageUrl, rawHref);
      const idFromHref = rawHref.match(/\/assignments\/(\d+)/);
      if (idFromHref) assignId = idFromHref[1];
    } else if (btnIdMatch) {
      assignId = btnIdMatch[1];
      if (gsCourseId) {
        assignUrl = resolveRelativeUrl(pageUrl, `/courses/${gsCourseId}/assignments/${assignId}`);
      }
    }

    // Parse release date and due date(s) from <time datetime="...">
    const relMatch = col2.match(/<time\b[^>]*class=["'][^"']*submissionTimeChart--releaseDate[^"']*["'][^>]*datetime=["']([^"']+)["']/i)
      || col2.match(/<time\b[^>]*datetime=["']([^"']+)["'][^>]*class=["'][^"']*submissionTimeChart--releaseDate[^"']*["']/i);
    const startTs = relMatch ? parseIsoTimestamp(relMatch[1]) : null;
    const startIso = startTs ? new Date(startTs * 1000).toISOString() : null;

    const dueMatches = [];
    const dueRe = /<time\b[^>]*class=["'][^"']*submissionTimeChart--dueDate[^"']*["'][^>]*datetime=["']([^"']+)["']|<time\b[^>]*datetime=["']([^"']+)["'][^>]*class=["'][^"']*submissionTimeChart--dueDate[^"']*["']/gi;
    let dMatch;
    while ((dMatch = dueRe.exec(col2)) !== null) {
      dueMatches.push(dMatch[1] || dMatch[2]);
    }
    const dueTs = dueMatches.length > 0 ? parseIsoTimestamp(dueMatches[0]) : null;
    const dueIso = dueTs ? new Date(dueTs * 1000).toISOString() : null;

    // Parse status / grade from col1
    const rawStatus = stripHtmlTags(col1);
    const gradeMatch = rawStatus.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
    let completed = false;
    let progressText = "טרם הוגש";

    if (gradeMatch) {
      completed = true;
      progressText = `הושלם — ${gradeMatch[1]} / ${gradeMatch[2]}`;
    } else if (/submitted|graded|complete/i.test(rawStatus) && !/no\s+submission|unsubmitted|not\s+submitted/i.test(rawStatus)) {
      completed = true;
      progressText = "הוגש";
    } else if (/no\s+submission|unsubmitted|not\s+submitted/i.test(rawStatus)) {
      completed = false;
      progressText = "טרם הוגש";
    } else if (rawStatus) {
      progressText = rawStatus;
    }

    let openState = "open";
    if (startTs && nowTs < startTs) {
      openState = "not_open";
      if (!completed) progressText = "טרם נפתח";
    } else if (dueTs && nowTs > dueTs) {
      openState = "closed";
    }
    const overdue = Boolean(dueTs && nowTs > dueTs && !completed);

    const stableId = assignId
      ? `gs:${gsCourseId || courseKey || "course"}:${assignId}`
      : `gs:${gsCourseId || courseKey || "course"}:${title}`;

    results.push({
      id: stableId,
      cmid: null,
      source: "Gradescope",
      course_key: courseKey,
      moodle_course_id: courseMeta.course_id ?? null,
      webwork_course_id: null,
      gradescope_course_id: gsCourseId,
      course_name: courseMeta.course_name || "",
      title,
      module: "gradescope",
      open_state: openState,
      start_timestamp: startTs,
      start_iso: startIso,
      due_timestamp: dueTs,
      due_iso: dueIso,
      completed,
      overdue,
      progress_text: progressText,
      raw_status: rawStatus || null,
      url: assignUrl,
      launch_url: courseMeta.launch_url === undefined ? baseCourseUrl : courseMeta.launch_url
    });
  }

  return results;
}

export function parseGradescopeLoginForm(html) {
  const raw = String(html ?? "");
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let m;
  let chosenForm = null;
  while ((m = formRe.exec(raw)) !== null) {
    const attrs = m[1] || "";
    const body = m[2] || "";
    const action = matchHtmlAttr(attrs, "action") || "";
    if (/\/login\b/i.test(action) || /session\[email\]/i.test(body)) {
      chosenForm = { actionUrl: decodeHtmlEntities(action.trim()) || "/login", body };
      break;
    }
  }

  const fields = {};
  let authenticityToken = "";
  if (chosenForm) {
    const inputRe = /<input\b([^>]+)>/gi;
    let im;
    while ((im = inputRe.exec(chosenForm.body)) !== null) {
      const attrs = im[1];
      const rawName = matchHtmlAttr(attrs, "name");
      if (!rawName) continue;
      const name = decodeHtmlEntities(rawName);
      const type = (matchHtmlAttr(attrs, "type") || "").toLowerCase();
      const rawVal = matchHtmlAttr(attrs, "value");
      const val = rawVal !== null ? decodeHtmlEntities(rawVal) : "";
      if (name === "authenticity_token" && val) {
        authenticityToken = val;
      }
      if (type === "hidden" && !(name in fields)) {
        fields[name] = val;
      }
    }
  }

  if (!authenticityToken) {
    const metaMatch =
      raw.match(/<meta\b[^>]*name=["']csrf-token["'][^>]*content=["']([^"']+)["']/i) ||
      raw.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']csrf-token["']/i);
    if (metaMatch) {
      authenticityToken = decodeHtmlEntities(metaMatch[1]);
    }
  }

  if (!authenticityToken) return null;
  return {
    actionUrl: chosenForm?.actionUrl || "/login",
    authenticityToken,
    fields
  };
}

export function parseGradescopeAccountCourses(html, baseUrl = "https://www.gradescope.com/account") {
  const raw = String(html ?? "");
  if (!raw) return [];

  // Identify courseList sections and associate any preceding role heading (Instructor vs Student)
  // Real Gradescope /account uses <h2 class="pageHeading">Student Courses</h2> (and button.js-createNewCourse for staff)
  // as well as courseList--roleHeading in some templates.
  const isStaffPage = /class=["'][^"']*\bjs-createNewCourse\b[^"']*["']/i.test(raw);
  const roleHeadingRe = /<h[1-6]\b[^>]*class=["'][^"']*(?:courseList--roleHeading|pageHeading)[^"']*["'][^>]*>([\s\S]*?)<\/h[1-6]>/gi;
  const roleHeadings = [];
  let rh;
  while ((rh = roleHeadingRe.exec(raw)) !== null) {
    const text = stripHtmlTags(rh[1]).toLowerCase();
    if (text.includes("student") || text.includes("instructor")) {
      roleHeadings.push({
        index: rh.index,
        text
      });
    }
  }

  const listOpenRe = /<div\b([^>]*)>/gi;
  const divTagRe = /<\/?div\b[^>]*>/gi;
  const courseListBlocks = [];
  let lo;
  while ((lo = listOpenRe.exec(raw)) !== null) {
    const attrs = lo[1] || "";
    const cls = matchHtmlAttr(attrs, "class") || "";
    if (!/(?:^|\s)courseList(?:\s|$)/i.test(cls)) continue;
    const startIdx = lo.index + lo[0].length;
    divTagRe.lastIndex = startIdx;
    let depth = 1;
    let dm;
    let endIdx = raw.length;
    let closeEndIdx = raw.length;
    while ((dm = divTagRe.exec(raw)) !== null) {
      if (dm[0].startsWith("</")) {
        depth--;
        if (depth === 0) {
          endIdx = dm.index;
          closeEndIdx = dm.index + dm[0].length;
          break;
        }
      } else if (!dm[0].endsWith("/>")) {
        depth++;
      }
    }
    let role = isStaffPage ? "instructor" : "";
    for (const h of roleHeadings) {
      if (h.index < lo.index) {
        role = h.text;
      } else {
        break;
      }
    }
    courseListBlocks.push({
      role,
      innerHtml: raw.slice(startIdx, endIdx)
    });
    listOpenRe.lastIndex = closeEndIdx;
  }

  let sectionsToScan = [];
  if (courseListBlocks.length > 0) {
    const hasRoleDistinction = roleHeadings.length > 0 || isStaffPage;
    if (hasRoleDistinction) {
      const studentBlocks = courseListBlocks.filter((b) => b.role.includes("student"));
      sectionsToScan = studentBlocks.length > 0
        ? studentBlocks.map((b) => b.innerHtml)
        : courseListBlocks.filter((b) => !b.role.includes("instructor")).map((b) => b.innerHtml);
    } else {
      sectionsToScan = courseListBlocks.map((b) => b.innerHtml);
    }
  } else {
    sectionsToScan = [raw];
  }

  const courses = [];
  const seenIds = new Set();

  for (const sectionHtml of sectionsToScan) {
    const termRe = /<(?:div|h[1-6])\b[^>]*class=["'][^"']*courseList--term[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|h[1-6])>/gi;
    const terms = [];
    let tm;
    while ((tm = termRe.exec(sectionHtml)) !== null) {
      terms.push({ index: tm.index, name: stripHtmlTags(tm[1]) });
    }

    const boxRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let bm;
    while ((bm = boxRe.exec(sectionHtml)) !== null) {
      const attrs = bm[1] || "";
      const cls = matchHtmlAttr(attrs, "class") || "";
      if (!/\bcourseBox\b/i.test(cls)) continue;
      const rawHref = matchHtmlAttr(attrs, "href");
      if (!rawHref) continue;
      const href = decodeHtmlEntities(rawHref.trim());
      const idMatch = href.match(/\/courses\/(\d+)/i);
      if (!idMatch) continue;
      const gsCourseId = idMatch[1];
      if (seenIds.has(gsCourseId)) continue;
      seenIds.add(gsCourseId);

      const inner = bm[2] || "";
      const shortMatch = inner.match(/<([a-z0-9]+)\b[^>]*class=["'][^"']*courseBox--shortname[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i);
      const nameMatch = inner.match(/<([a-z0-9]+)\b[^>]*class=["'][^"']*courseBox--name[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i);
      const shortname = shortMatch ? stripHtmlTags(shortMatch[2]) : "";
      const name = nameMatch ? stripHtmlTags(nameMatch[2]) : stripHtmlTags(inner);

      let term = "";
      let termIndex = 0;
      for (let i = 0; i < terms.length; i++) {
        if (terms[i].index < bm.index) {
          term = terms[i].name;
          termIndex = i;
        } else {
          break;
        }
      }

      courses.push({
        gs_course_id: gsCourseId,
        shortname,
        name,
        term,
        term_index: termIndex,
        url: resolveRelativeUrl(baseUrl, `/courses/${gsCourseId}`)
      });
    }
  }

  return courses;
}

function extractTechnionCourseNumbers(text) {
  const raw = String(text ?? "");
  const nums = new Set();

  for (const m of raw.matchAll(/(?:^|[^0-9])(\d{8})(?:\/(\d{1,3}))?(?=[^0-9]|$)/g)) {
    nums.add(m[1]);
    if (m[2]) {
      nums.add(m[1].slice(0, 8 - m[2].length) + m[2]);
    }
  }
  for (const m of raw.matchAll(/(?:^|[^0-9])(\d{4})[-.\s](\d{4})(?=[^0-9]|$)/g)) {
    nums.add(`${m[1]}${m[2]}`);
  }
  for (const m of raw.matchAll(/(?:^|[^0-9])(\d{7})(?:\/(\d{1,3}))?(?=[^0-9]|$)/g)) {
    const d = m[1];
    const variants = [`0${d}`];
    if (d.startsWith("0")) {
      variants.push(`${d.slice(0, 4)}0${d.slice(4)}`);
    }
    for (const v of variants) {
      nums.add(v);
      if (m[2]) {
        nums.add(v.slice(0, 8 - m[2].length) + m[2]);
      }
    }
  }
  for (const m of raw.matchAll(/(?:^|[^0-9])(\d{6})(?:\/(\d{1,3}))?(?=[^0-9]|$)/g)) {
    const s = m[1];
    const expanded = `0${s.slice(0, 3)}0${s.slice(3)}`;
    nums.add(expanded);
    if (m[2]) {
      nums.add(expanded.slice(0, 8 - m[2].length) + m[2]);
    }
  }
  for (const m of raw.matchAll(/(?:^|[^0-9])(\d{3})[-.\s](\d{3})(?=[^0-9]|$)/g)) {
    nums.add(`0${m[1]}0${m[2]}`);
  }
  for (const m of raw.matchAll(/(?:^|[^0-9])(\d{5})(?=[^0-9]|$)/g)) {
    const s = m[1];
    nums.add(`00${s.slice(0, 2)}0${s.slice(2)}`);
  }
  return nums;
}

function normalizeCourseTitleTokens(str) {
  const cleaned = decodeHtmlEntities(String(str ?? ""))
    .toLowerCase()
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/\b(?:winter|spring|summer|fall|autumn|semester|term|course|technion)\b/g, " ")
    .replace(/(?:חורף|אביב|קיץ|סמסטר|תשפ["״']?[א-ת]?)/g, " ")
    .replace(/[^a-z0-9א-ת]+/g, " ")
    .trim();
  const stopWords = new Set(["to", "in", "of", "the", "and", "for", "a", "an", "של", "על", "ב", "ל", "מ"]);
  const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2 && !stopWords.has(t));
  return { cleaned, tokens };
}

export function matchGradescopeCourseToMoodle(gsCourse, moodleCourses = []) {
  if (!gsCourse || !Array.isArray(moodleCourses) || moodleCourses.length === 0) {
    return null;
  }

  const gsBlob = `${gsCourse.shortname || ""} ${gsCourse.name || ""}`;
  const gsNumbers = extractTechnionCourseNumbers(gsBlob);

  // Pass 1: Match by normalized 8-digit Technion course number
  if (gsNumbers.size > 0) {
    for (const mc of moodleCourses) {
      if (!mc) continue;
      const mcNumbers = extractTechnionCourseNumbers(
        `${mc.course_key || ""} ${mc.fullname || ""} ${mc.shortname || ""}`
      );
      for (const n of gsNumbers) {
        if (mcNumbers.has(n)) {
          return mc;
        }
      }
    }
  }

  // Pass 2: Fallback normalized title similarity (only if strong overlap)
  const gsNorm = normalizeCourseTitleTokens(gsBlob);
  if (!gsNorm.cleaned || gsNorm.tokens.length === 0) return null;

  let bestCourse = null;
  let bestScore = 0;
  for (const mc of moodleCourses) {
    if (!mc) continue;
    const mcNorm = normalizeCourseTitleTokens(`${mc.fullname || ""} ${mc.shortname || ""}`);
    if (!mcNorm.cleaned || mcNorm.tokens.length === 0) continue;

    if (
      gsNorm.cleaned.length >= 5 &&
      mcNorm.cleaned.length >= 5 &&
      (mcNorm.cleaned.includes(gsNorm.cleaned) || gsNorm.cleaned.includes(mcNorm.cleaned))
    ) {
      return mc;
    }

    const mcSet = new Set(mcNorm.tokens);
    let overlap = 0;
    for (const tok of gsNorm.tokens) {
      if (mcSet.has(tok)) overlap++;
    }
    const minLen = Math.min(gsNorm.tokens.length, mcNorm.tokens.length);
    const ratio = minLen > 0 ? overlap / minLen : 0;
    if (overlap >= 2 && ratio >= 0.6 && ratio > bestScore) {
      bestScore = ratio;
      bestCourse = mc;
    }
  }

  return bestCourse;
}
