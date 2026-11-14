export const HEBREW_MONTHS = {
  "ינואר": 1,
  "פברואר": 2,
  "מרץ": 3,
  "מרס": 3,
  "אפריל": 4,
  "מאי": 5,
  "יוני": 6,
  "יולי": 7,
  "אוגוסט": 8,
  "ספטמבר": 9,
  "אוקטובר": 10,
  "נובמבר": 11,
  "דצמבר": 12
};

const ENGLISH_MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12
};

export function extractCourseKey(courseNameOrId) {
  const raw = String(courseNameOrId ?? "").trim();
  const m = raw.match(/\b(\d{8})\b/);
  if (m) return m[1];
  const mPrefix = raw.match(/^(\d{6,8})_/);
  if (mPrefix) return mPrefix[1];
  return raw || "unknown";
}

function buildIsraelDate(year, month, day, hour, minute) {
  // Israel timezone offset (+02:00 standard, +03:00 DST approx Apr-Oct)
  // Using Intl.DateTimeFormat in Asia/Jerusalem for exact offset calculation
  const approxUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let offsetHours = 2;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Jerusalem",
      timeZoneName: "shortOffset"
    });
    const parts = fmt.formatToParts(new Date(approxUtc));
    const tzPart = parts.find(p => p.type === "timeZoneName")?.value || "";
    const mOff = tzPart.match(/GMT([+-]\d+)/);
    if (mOff) offsetHours = parseInt(mOff[1], 10);
  } catch {
    offsetHours = 2;
  }
  const unixMs = Date.UTC(year, month - 1, day, hour - offsetHours, minute, 0);
  const ts = Math.floor(unixMs / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const sign = offsetHours >= 0 ? "+" : "-";
  const iso = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00${sign}${pad(Math.abs(offsetHours))}:00`;
  return { ts, iso };
}

function parseSingleMoodleDateClause(clauseText) {
  if (!clauseText) return { ts: null, iso: null };
  const text = clauseText.replace(/\s+/g, " ").trim();

  // 1. Hebrew format: '<day> [ב]<HebrewMonth> <year>, <HH>:<MM> [AM|PM]'
  const mHeb = text.match(/(\d{1,2})\s+ב?([א-ת]+)\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (mHeb) {
    const day = parseInt(mHeb[1], 10);
    const month = HEBREW_MONTHS[mHeb[2]];
    const year = parseInt(mHeb[3], 10);
    let hour = parseInt(mHeb[4], 10);
    const minute = parseInt(mHeb[5], 10);
    const ampm = mHeb[6] ? mHeb[6].toUpperCase() : null;
    if (month) {
      if (ampm === "PM" && hour < 12) hour += 12;
      if (ampm === "AM" && hour === 12) hour = 0;
      return buildIsraelDate(year, month, day, hour, minute);
    }
  }

  // 2. English format: '<day> <EnglishMonth> <year>, <HH>:<MM> [AM|PM]'
  const mEng = text.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (mEng) {
    const day = parseInt(mEng[1], 10);
    const month = ENGLISH_MONTHS[mEng[2].toLowerCase()];
    const year = parseInt(mEng[3], 10);
    let hour = parseInt(mEng[4], 10);
    const minute = parseInt(mEng[5], 10);
    const ampm = mEng[6] ? mEng[6].toUpperCase() : null;
    if (month) {
      if (ampm === "PM" && hour < 12) hour += 12;
      if (ampm === "AM" && hour === 12) hour = 0;
      return buildIsraelDate(year, month, day, hour, minute);
    }
  }

  return { ts: null, iso: null };
}

export function parseMoodleActivityDates(datesText, nowTs = Math.floor(Date.now() / 1000)) {
  const text = String(datesText ?? "").replace(/\s+/g, " ").trim();
  const startMarkers = ["ייפתח:", "יפתח:", "נפתח:", "Opens:", "Opened:"];
  const dueMarkers = ["מסתיים:", "הגשה עד:", "נסגר:", "Due:", "Closes:"];

  let startIdx = -1;
  let startMarkerUsed = "";
  for (const m of startMarkers) {
    const idx = text.indexOf(m);
    if (idx !== -1 && (startIdx === -1 || idx < startIdx)) {
      startIdx = idx;
      startMarkerUsed = m;
    }
  }

  let dueIdx = -1;
  let dueMarkerUsed = "";
  for (const m of dueMarkers) {
    const idx = text.indexOf(m);
    if (idx !== -1 && (dueIdx === -1 || idx < dueIdx)) {
      dueIdx = idx;
      dueMarkerUsed = m;
    }
  }

  let startClause = "";
  let dueClause = "";

  if (startIdx !== -1 && dueIdx !== -1) {
    if (startIdx < dueIdx) {
      startClause = text.slice(startIdx + startMarkerUsed.length, dueIdx).trim();
      dueClause = text.slice(dueIdx + dueMarkerUsed.length).trim();
    } else {
      dueClause = text.slice(dueIdx + dueMarkerUsed.length, startIdx).trim();
      startClause = text.slice(startIdx + startMarkerUsed.length).trim();
    }
  } else if (startIdx !== -1) {
    startClause = text.slice(startIdx + startMarkerUsed.length).trim();
  } else if (dueIdx !== -1) {
    dueClause = text.slice(dueIdx + dueMarkerUsed.length).trim();
  } else {
    dueClause = text;
  }

  const startParsed = parseSingleMoodleDateClause(startClause);
  const dueParsed = parseSingleMoodleDateClause(dueClause);

  const isFutureMarker = startMarkerUsed === "ייפתח:" || startMarkerUsed === "יפתח:" || startMarkerUsed === "Opens:";
  let openState = "open";
  if (isFutureMarker || (startParsed.ts !== null && startParsed.ts > nowTs)) {
    openState = "not_open";
  } else if (dueParsed.ts !== null && dueParsed.ts < nowTs) {
    openState = "closed";
  }

  return {
    start_timestamp: startParsed.ts,
    start_iso: startParsed.iso,
    due_timestamp: dueParsed.ts,
    due_iso: dueParsed.iso,
    open_state: openState
  };
}

export function parseWebworkDates(statusText, setStatusAttr = "", nowTs = Math.floor(Date.now() / 1000)) {
  const text = String(statusText ?? "").replace(/\s+/g, " ").trim();
  const low = text.toLowerCase();
  const attrLow = String(setStatusAttr ?? "").trim().toLowerCase();

  const isFuture =
    attrLow === "not-open" ||
    low.includes("ייפתח") ||
    low.includes("יפתח") ||
    low.includes("will open");

  const isClosed =
    attrLow === "past-due" ||
    low.startsWith("closed") ||
    low.includes("סגור") ||
    low.includes("past due");

  const isOpen = (attrLow === "open" || attrLow === "reduced") || (!isClosed && !isFuture);

  const reDate = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\s*(?:@|at|ב-?)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?/gi;
  const matches = [...text.matchAll(reDate)];

  const parsedDates = matches.map((m) => {
    const n1 = parseInt(m[1], 10);
    const n2 = parseInt(m[2], 10);
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    const day = n2 > 12 ? n2 : n1;
    const month = n2 > 12 ? n1 : n2;
    let hour = parseInt(m[4], 10);
    const minute = parseInt(m[5], 10);
    const ampm = m[6] ? m[6].toLowerCase() : null;
    if (ampm === "pm" && hour < 12) hour += 12;
    if (ampm === "am" && hour === 12) hour = 0;
    return buildIsraelDate(year, month, day, hour, minute);
  });

  let startTimestamp = null;
  let startIso = null;
  let dueTimestamp = null;
  let dueIso = null;

  if (isFuture) {
    if (parsedDates.length >= 1) {
      startTimestamp = parsedDates[0].ts;
      startIso = parsedDates[0].iso;
    }
    if (parsedDates.length >= 2) {
      dueTimestamp = parsedDates[1].ts;
      dueIso = parsedDates[1].iso;
    }
  } else {
    if (parsedDates.length === 1) {
      dueTimestamp = parsedDates[0].ts;
      dueIso = parsedDates[0].iso;
    } else if (parsedDates.length >= 2) {
      startTimestamp = parsedDates[0].ts;
      startIso = parsedDates[0].iso;
      dueTimestamp = parsedDates[parsedDates.length - 1].ts;
      dueIso = parsedDates[parsedDates.length - 1].iso;
    }
  }

  let openState = "open";
  if (isFuture || (startTimestamp !== null && startTimestamp > nowTs)) {
    openState = "not_open";
  } else if (isClosed || (dueTimestamp !== null && dueTimestamp < nowTs)) {
    openState = "closed";
  }

  return {
    start_timestamp: startTimestamp,
    start_iso: startIso,
    due_timestamp: dueTimestamp,
    due_iso: dueIso,
    open_state: openState,
    is_open: openState === "open",
    is_future: openState === "not_open",
    is_closed: openState === "closed"
  };
}
