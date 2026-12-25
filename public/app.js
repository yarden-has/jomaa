const STORAGE_KEYS = {
  COOKIES: "technion_session_cookies_v1",
  CACHE: "technion_assignments_cache_v1",
  GUARD: "technion_login_guard_v1",
  CREDS: "technion_local_creds_v1",
  CAL_PROP: "technion_moodle_cal_prop_v1",
  FILTERS: "technion_filter_prefs_v1",
  THEME: "technion_theme_v1",
  HIDDEN_TASKS: "technion_hidden_tasks_v1"
};

const SSO_COOLDOWN_MS = 60_000;

let state = {
  courses: [],
  assignments: [],
  fetchedAt: null,
  userEmail: "",
  gradescopePassword: "",
  activeStatusChip: "open_incomplete", // Default: only open tasks without a submission
  selectedCourses: null, // null = all courses selected; Set<string> = specific course_keys selected
  dueFilter: "all",
  customDueDate: "",
  courseSort: {}, // { [course_key]: { field: 'due'|'title'|'source'|'status', dir: 'asc'|'desc' } }
  courseExpanded: {}, // { [course_key]: boolean } — defaults to true
  excludedCourses: new Set(),
  selectNoneCourses: false,
  hiddenTaskIds: new Set(),
  lastHiddenTaskId: null,
  undoToastTimer: null,
  activeAttemptId: null,
  twoFaCountdownInterval: null
};

const naturalTitleCollator = new Intl.Collator("he", {
  numeric: true,
  sensitivity: "base"
});

function compareTaskTitlesNatural(a, b) {
  return naturalTitleCollator.compare(String(a || ""), String(b || ""));
}

function isExcludedClientTask(task) {
  if (!task || typeof task !== "object") return true;
  if (String(task.module || task.modname || "").toLowerCase() === "zoom") return true;
  if (/\bsandbox\b/i.test(String(task.title || ""))) return true;
  const text = `${task.title || ""} ${task.raw_status || ""}`;
  return /מילואים|מלואים|miluim|reserve\s+duty/i.test(text);
}

function getTaskId(task) {
  if (task && task.id) return String(task.id);
  return `${task?.source || "task"}:${task?.course_key || ""}:${task?.title || ""}:${task?.url || ""}`;
}

function isTaskHidden(task) {
  return state.hiddenTaskIds.has(getTaskId(task));
}

function loadHiddenTasks() {
  const arr = loadJson(STORAGE_KEYS.HIDDEN_TASKS, []);
  state.hiddenTaskIds = Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
}

function saveHiddenTasks() {
  saveJson(STORAGE_KEYS.HIDDEN_TASKS, Array.from(state.hiddenTaskIds));
}

function hideUndoToast() {
  clearTimeout(state.undoToastTimer);
  state.undoToastTimer = null;
  state.lastHiddenTaskId = null;
  const toast = document.getElementById("undoToast");
  if (toast) toast.setAttribute("data-visible", "false");
}

function showUndoToast(task) {
  clearTimeout(state.undoToastTimer);
  state.lastHiddenTaskId = getTaskId(task);
  const textEl = document.getElementById("undoToastText");
  const toast = document.getElementById("undoToast");
  if (textEl) {
    textEl.textContent = `המטלה "${task?.title || ""}" הוסתרה`;
  }
  if (toast) {
    toast.setAttribute("data-visible", "true");
  }
  state.undoToastTimer = setTimeout(() => {
    hideUndoToast();
  }, 5000);
}

function hideTask(taskId) {
  if (!taskId) return;
  const idStr = String(taskId);
  state.hiddenTaskIds.add(idStr);
  saveHiddenTasks();
  const task = state.assignments.find((t) => getTaskId(t) === idStr);
  renderDashboard();
  showUndoToast(task || { id: idStr, title: "" });
}

function unhideTask(taskId) {
  if (!taskId) return;
  const idStr = String(taskId);
  state.hiddenTaskIds.delete(idStr);
  saveHiddenTasks();
  if (state.lastHiddenTaskId === idStr) {
    hideUndoToast();
  }
  renderDashboard();
}

function restoreAllHiddenTasks() {
  state.hiddenTaskIds.clear();
  saveHiddenTasks();
  hideUndoToast();
  renderDashboard();
}

// --- Storage Helpers ---

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  if (globalThis.crypto?.subtle) {
    const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hashBuf))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Fallback simple hash if Web Crypto unavailable in non-HTTPS test context
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  }
  return String(h >>> 0);
}

function isGradescopeCookie(cookie) {
  const dom = String(cookie?.domain || "").toLowerCase().replace(/^\./, "");
  return dom === "gradescope.com" || dom.endsWith(".gradescope.com");
}

function stripGradescopeCookiesFromList(cookies = []) {
  if (!Array.isArray(cookies)) return [];
  return cookies.filter((c) => !isGradescopeCookie(c));
}

function mergeClientCookieJars(existing = [], incoming = []) {
  const map = new Map();
  for (const c of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    if (!c || !c.name) continue;
    const domain = String(c.domain || "").toLowerCase().replace(/^\./, "");
    const path = c.path || "/";
    const key = `${domain}|${path}|${c.name}`;
    map.set(key, {
      ...c,
      domain: c.domain || domain,
      path
    });
  }
  return Array.from(map.values());
}

function parseDecryptedCredsPayload(plainText, stored) {
  if (stored?.v === 2) {
    try {
      const parsed = JSON.parse(plainText);
      if (parsed && typeof parsed === "object") {
        return {
          email: stored.email,
          password: typeof parsed.password === "string" ? parsed.password : "",
          gradescopePassword: typeof parsed.gradescopePassword === "string" ? parsed.gradescopePassword : ""
        };
      }
    } catch {
      // Fall through to legacy plain-password handling
    }
  }
  return { email: stored.email, password: plainText, gradescopePassword: "" };
}

async function encryptLocalCreds(email, password, gradescopePassword = "") {
  const secretPayload = JSON.stringify({
    password: String(password || ""),
    gradescopePassword: String(gradescopePassword || "")
  });
  if (!globalThis.crypto?.subtle) {
    return { v: 2, email, enc: btoa(encodeURIComponent(secretPayload)), fallback: true };
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`technion-local-key:${location.origin}`),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: new TextEncoder().encode("technion-assignments-salt-v1"),
      iterations: 10000,
      hash: "SHA-256"
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(secretPayload)
  );
  return {
    v: 2,
    email,
    iv: Array.from(iv),
    cipher: Array.from(new Uint8Array(cipherBuf))
  };
}

async function decryptLocalCreds(stored) {
  if (!stored || !stored.email) return null;
  if (stored.fallback && stored.enc) {
    return parseDecryptedCredsPayload(decodeURIComponent(atob(stored.enc)), stored);
  }
  if (!globalThis.crypto?.subtle || !Array.isArray(stored.iv) || !Array.isArray(stored.cipher)) {
    return { email: stored.email, password: "", gradescopePassword: "" };
  }
  try {
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(`technion-local-key:${location.origin}`),
      { name: "PBKDF2" },
      false,
      ["deriveKey"]
    );
    const key = await crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: new TextEncoder().encode("technion-assignments-salt-v1"),
        iterations: 10000,
        hash: "SHA-256"
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(stored.iv) },
      key,
      new Uint8Array(stored.cipher)
    );
    return parseDecryptedCredsPayload(new TextDecoder().decode(plainBuf), stored);
  } catch {
    return { email: stored.email, password: "", gradescopePassword: "" };
  }
}

// --- Theme Management ---

function applyThemeVisuals(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const labelEl = document.getElementById("themeToggleLabel");
  if (labelEl) {
    labelEl.textContent = theme === "dark" ? "בהיר" : "כהה";
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", theme === "dark" ? "#0E1014" : "#161920");
  }
}

function initTheme() {
  const saved = localStorage.getItem(STORAGE_KEYS.THEME);
  const theme = saved === "light" || saved === "dark" ? saved : "dark";
  applyThemeVisuals(theme);
}

function toggleTheme() {
  const curr = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  const next = curr === "dark" ? "light" : "dark";
  applyThemeVisuals(next);
  try {
    localStorage.setItem(STORAGE_KEYS.THEME, next);
  } catch {
    // ignore
  }
}

// --- Formatting & Grouping Helpers ---

function formatTimestampDisplay(ts, isFutureOpenState = false, isDueColumn = false) {
  if (!ts) {
    return isDueColumn && isFutureOpenState ? "— (טרם פורסם)" : "—";
  }
  const d = new Date(ts * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isLtrString(str) {
  const s = String(str || "").trim();
  return /^[A-Za-z0-9_.\-\s()]+$/.test(s);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isDueWithinHours(task, hours, nowSec = Math.floor(Date.now() / 1000)) {
  if (!task.due_timestamp || task.completed || task.open_state === "not_open") return false;
  const diff = task.due_timestamp - nowSec;
  return diff >= -86400 && diff <= hours * 3600;
}

function getStatusRank(task) {
  // 1: Open & incomplete, 2: Not opened yet, 3: Completed
  if (task.completed) return 3;
  if (task.open_state === "not_open") return 2;
  return 1;
}

function getTaskVisualState(task, nowSec) {
  if (task.completed) return "done";
  if (task.open_state === "not_open") return "future";
  if (task.overdue) return "overdue";
  if (isDueWithinHours(task, 72, nowSec)) return "urgent";
  return "open";
}

function getSourceBadgeHtml(source) {
  if (source === "WeBWorK") {
    return '<span class="source-tag source-ww">WeBWorK</span>';
  }
  if (source === "Gradescope") {
    return '<span class="source-tag source-gs">Gradescope</span>';
  }
  return '<span class="source-tag source-moodle">Moodle</span>';
}

function formatDateCellHtml(displayStr, visualState = "open") {
  if (displayStr === "—" || displayStr.includes("טרם")) {
    return `<span class="due-empty">${displayStr}</span>`;
  }
  const stateClass = visualState === "overdue" ? " due-overdue" : (visualState === "urgent" ? " due-urgent" : "");
  return `<span class="due-flap${stateClass} mono-num">${displayStr}</span>`;
}

function getSortSvg(dir, isActive = true) {
  if (!isActive) {
    return '<svg class="sort-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/></svg>';
  }
  if (dir === "desc") {
    return '<svg class="sort-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  }
  return '<svg class="sort-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>';
}

function getHideTaskSvg() {
  return '<svg class="task-action-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';
}

function getRestoreTaskSvg() {
  return '<svg class="task-action-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
}

function setCountWithFlap(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  const nextText = String(value);
  if (el.textContent !== nextText) {
    el.textContent = nextText;
    el.classList.remove("flap-tick");
    void el.offsetWidth;
    el.classList.add("flap-tick");
  }
}

// --- Sorting & Filtering ---

function sortCourseTasks(tasks, courseKey) {
  const sortCfg = state.courseSort[courseKey] || { field: "due", dir: "asc" };
  const mult = sortCfg.dir === "asc" ? 1 : -1;

  return [...tasks].sort((a, b) => {
    let cmp = 0;
    if (sortCfg.field === "title") {
      cmp = compareTaskTitlesNatural(a.title, b.title);
    } else if (sortCfg.field === "source") {
      cmp = String(a.source || "").localeCompare(String(b.source || ""));
    } else if (sortCfg.field === "status") {
      cmp = getStatusRank(a) - getStatusRank(b);
    } else {
      // 'due' (End Date) — null due timestamps always go last regardless of asc/desc
      if (a.due_timestamp === null && b.due_timestamp !== null) return 1;
      if (a.due_timestamp !== null && b.due_timestamp === null) return -1;
      if (a.due_timestamp === null && b.due_timestamp === null) {
        return compareTaskTitlesNatural(a.title, b.title);
      }
      cmp = (a.due_timestamp || 0) - (b.due_timestamp || 0);
      return cmp !== 0 ? cmp * mult : compareTaskTitlesNatural(a.title, b.title);
    }
    return cmp !== 0 ? cmp * mult : compareTaskTitlesNatural(a.title, b.title);
  });
}

function updateSummaryCounts() {
  const nonExcluded = state.assignments.filter(t => !isExcludedClientTask(t));
  const visible = nonExcluded.filter(t => !isTaskHidden(t));
  const hidden = nonExcluded.filter(t => isTaskHidden(t));
  const openIncomplete = visible.filter(t => t.open_state === "open" && !t.completed).length;
  const notOpen = visible.filter(t => t.open_state === "not_open").length;
  const completed = visible.filter(t => t.completed).length;

  setCountWithFlap("countAll", visible.length);
  setCountWithFlap("countOpen", openIncomplete);
  setCountWithFlap("countNotOpen", notOpen);
  setCountWithFlap("countCompleted", completed);
  setCountWithFlap("countHidden", hidden.length);
}

function updateMobileFilterIndicator(totalCourses) {
  const dot = document.getElementById("mobileFilterActiveDot");
  if (!dot) return;
  const hasCourseFilter = state.selectedCourses !== null && state.selectedCourses.size !== totalCourses;
  const hasDueFilter = state.dueFilter !== "all";
  dot.hidden = !(hasCourseFilter || hasDueFilter);
}

function populateCourseFilterOptions(courseGroups) {
  const listEl = document.getElementById("courseFilterOptionsList");
  const labelEl = document.getElementById("courseFilterBtnLabel");
  if (!listEl || !labelEl) return;

  const total = courseGroups.length;
  const allSelected = state.selectedCourses === null;

  listEl.innerHTML = courseGroups.map((g) => {
    const isChecked = allSelected || state.selectedCourses.has(g.course_key);
    const safeKey = escapeHtml(g.course_key);
    const safeName = escapeHtml(g.course_name);
    return `
      <label class="course-multiselect-item">
        <input type="checkbox" data-course-opt="${safeKey}" ${isChecked ? "checked" : ""} />
        <span class="course-multiselect-name">${safeName}</span>
        <span class="course-code-badge">${safeKey}</span>
      </label>
    `;
  }).join("");

  if (allSelected || (state.selectedCourses && state.selectedCourses.size === total && total > 0)) {
    labelEl.textContent = `קורסים: הכל (${total})`;
  } else if (!state.selectedCourses || state.selectedCourses.size === 0) {
    labelEl.textContent = "קורסים: ללא (0)";
  } else {
    labelEl.textContent = `קורסים: ${state.selectedCourses.size} נבחרו`;
  }
}

function buildCourseGroups() {
  const groupsMap = new Map();

  for (const c of state.courses) {
    const key = c.course_key || String(c.id);
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        course_key: key,
        course_name: c.fullname || String(c.id),
        tasks: []
      });
    }
  }

  for (const task of state.assignments) {
    if (isExcludedClientTask(task)) continue;
    const key = task.course_key || String(task.moodle_course_id || task.webwork_course_id || "other");
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        course_key: key,
        course_name: task.course_name || key,
        tasks: []
      });
    }
    const g = groupsMap.get(key);
    // Prefer Hebrew course name if current group name is just an ID
    if (task.course_name && /[א-ת]/.test(task.course_name) && !/[א-ת]/.test(g.course_name)) {
      g.course_name = task.course_name;
    }
    g.tasks.push(task);
  }

  return Array.from(groupsMap.values()).filter(g => g.tasks.length > 0);
}

function renderDashboard() {
  updateSummaryCounts();
  const courseGroups = buildCourseGroups();
  populateCourseFilterOptions(courseGroups);
  updateMobileFilterIndicator(courseGroups.length);

  const nowSec = Math.floor(Date.now() / 1000);
  const customMaxSec = state.customDueDate
    ? Math.floor(new Date(`${state.customDueDate}T23:59:59`).getTime() / 1000)
    : null;

  const container = document.getElementById("coursesContainer");
  container.innerHTML = "";

  const isHiddenView = state.activeStatusChip === "hidden";
  const totalHiddenCount = state.assignments.filter(t => !isExcludedClientTask(t) && isTaskHidden(t)).length;

  if (isHiddenView && totalHiddenCount > 0) {
    const bar = document.createElement("div");
    bar.className = "hidden-tasks-bar";
    bar.innerHTML = `
      <span>מוצגות מטלות שהסתרת ידנית. ניתן לשחזר כל מטלה חזרה ללוח.</span>
      <button type="button" class="btn btn-secondary btn-sm" id="restoreAllHiddenBtn" data-restore-all-hidden>שחזר הכל</button>
    `;
    container.appendChild(bar);
  }

  let renderedCount = 0;

  for (const group of courseGroups) {
    if (state.selectedCourses !== null && !state.selectedCourses.has(group.course_key)) {
      continue;
    }

    const filteredTasks = group.tasks.filter((t) => {
      if (isHiddenView) {
        if (!isTaskHidden(t)) return false;
      } else {
        if (isTaskHidden(t)) return false;
        // Status chip filter
        if (state.activeStatusChip === "open_incomplete" && (t.open_state !== "open" || t.completed)) return false;
        if (state.activeStatusChip === "not_open" && t.open_state !== "not_open") return false;
        if (state.activeStatusChip === "completed" && !t.completed) return false;
      }

      // End Date filter
      if (state.dueFilter === "72h" && !isDueWithinHours(t, 72, nowSec)) return false;
      if (state.dueFilter === "14d" && !isDueWithinHours(t, 14 * 24, nowSec)) return false;
      if (state.dueFilter === "custom" && customMaxSec !== null) {
        if (!t.due_timestamp || t.due_timestamp > customMaxSec) return false;
      }

      return true;
    });

    if (filteredTasks.length === 0) continue;
    renderedCount++;

    if (!state.courseSort[group.course_key]) {
      state.courseSort[group.course_key] = { field: "due", dir: "asc" };
    }
    if (state.courseExpanded[group.course_key] === undefined) {
      state.courseExpanded[group.course_key] = true; // Start expanded per spec
    }

    const sortState = state.courseSort[group.course_key];
    const dirIconSvg = getSortSvg(sortState.dir, true);
    const sortedTasks = sortCourseTasks(filteredTasks, group.course_key);

    const urgentCount = filteredTasks.filter(t => !t.completed && t.open_state === "open" && (t.overdue || isDueWithinHours(t, 72, nowSec))).length;
    const openCount = filteredTasks.filter(t => t.open_state === "open" && !t.completed).length;
    const doneCount = filteredTasks.filter(t => t.completed).length;
    const futureCount = filteredTasks.filter(t => t.open_state === "not_open").length;

    const summaryParts = [];
    if (isHiddenView) {
      summaryParts.push(`<span class="summary-hidden">${filteredTasks.length === 1 ? "מוסתרת אחת" : `${filteredTasks.length} מוסתרות`}</span>`);
    } else {
      if (urgentCount > 0) {
        summaryParts.push(`<span class="summary-urgent">${urgentCount === 1 ? "דחופה אחת" : `${urgentCount} דחופות`}</span>`);
      } else if (openCount > 0) {
        summaryParts.push(`<span>${openCount === 1 ? "פתוחה אחת" : `${openCount} פתוחות`}</span>`);
      }
      if (doneCount > 0 && state.activeStatusChip !== "open_incomplete") {
        summaryParts.push(`<span class="summary-done">${doneCount === 1 ? "הושלמה אחת" : `${doneCount} הושלמו`}</span>`);
      }
      if (futureCount > 0 && state.activeStatusChip !== "open_incomplete") {
        summaryParts.push(`<span>${futureCount === 1 ? "עתידית אחת" : `${futureCount} עתידיות`}</span>`);
      }
    }

    const thButtonHtml = (fieldKey, label) => {
      const isActive = sortState.field === fieldKey;
      const icon = getSortSvg(sortState.dir, isActive);
      return `
        <button type="button" class="th-sort-btn ${isActive ? "active" : ""}" data-sort-course="${group.course_key}" data-sort-field="${fieldKey}">
          <span>${label}</span>
          <span class="sort-indicator">${icon}</span>
        </button>
      `;
    };

    const rowsHtml = sortedTasks.map((t) => {
      const dueDisp = formatTimestampDisplay(t.due_timestamp, t.open_state === "not_open", true);
      const visualState = getTaskVisualState(t, nowSec);
      const rowStateClass = isHiddenView ? "row-hidden" : (visualState !== "open" ? `row-${visualState}` : "");
      const lampStateClass = `lamp-${visualState}`;
      const statusStateClass = `status-${visualState}`;
      const ltrClass = isLtrString(t.title) ? "ltr-title" : "";
      const safeTitle = escapeHtml(t.title);
      const safeTaskId = escapeHtml(getTaskId(t));
      const safeUrl = escapeHtml(t.url);
      const safeLaunchUrl = escapeHtml(t.launch_url);
      const safeProgress = escapeHtml(t.progress_text || "פתוח");
      const ltiLink = t.launch_url && t.launch_url !== t.url
        ? `<a href="${safeLaunchUrl}" target="_blank" rel="noopener" class="lti-helper-link" title="פתיחה ישירה דרך חיבור Moodle LTI">(כניסה דרך Moodle)</a>`
        : "";
      const actionBtnHtml = isHiddenView
        ? `<button type="button" class="task-action-btn task-restore-btn" data-unhide-task="${safeTaskId}" aria-label="שחזר מטלה: ${safeTitle}" title="שחזר מטלה ללוח">${getRestoreTaskSvg()}<span>שחזר</span></button>`
        : `<button type="button" class="task-action-btn task-hide-btn" data-hide-task="${safeTaskId}" aria-label="הסתר מטלה: ${safeTitle}" title="הסתר מטלה">${getHideTaskSvg()}</button>`;
      return `
        <tr class="${rowStateClass}">
          <td>
            <div class="task-title-cell">
              <span class="row-lamp ${lampStateClass}" aria-hidden="true"></span>
              <div class="task-link-wrap">
                <a href="${safeUrl}" target="_blank" rel="noopener" class="task-link ${ltrClass}">${safeTitle}</a>
                ${ltiLink}
              </div>
            </div>
          </td>
          <td>${formatDateCellHtml(dueDisp, visualState)}</td>
          <td>${getSourceBadgeHtml(t.source)}</td>
          <td>
            <div class="status-cell-wrap">
              <span class="status-label ${statusStateClass}">${safeProgress}</span>
              ${actionBtnHtml}
            </div>
          </td>
        </tr>
      `;
    }).join("");

    const mobileCardsHtml = sortedTasks.map((t) => {
      const dueDisp = formatTimestampDisplay(t.due_timestamp, t.open_state === "not_open", true);
      const visualState = getTaskVisualState(t, nowSec);
      const rowStateClass = isHiddenView ? "row-hidden" : (visualState !== "open" ? `row-${visualState}` : "");
      const lampStateClass = `lamp-${visualState}`;
      const statusStateClass = `status-${visualState}`;
      const ltrClass = isLtrString(t.title) ? "ltr-title" : "";
      const primaryHref = escapeHtml(t.launch_url || t.url);
      const safeTitle = escapeHtml(t.title);
      const safeTaskId = escapeHtml(getTaskId(t));
      const safeProgress = escapeHtml(t.progress_text || "פתוח");
      const actionBtnHtml = isHiddenView
        ? `<button type="button" class="task-action-btn task-restore-btn" data-unhide-task="${safeTaskId}" aria-label="שחזר מטלה: ${safeTitle}" title="שחזר מטלה ללוח">${getRestoreTaskSvg()}<span>שחזר</span></button>`
        : `<button type="button" class="task-action-btn task-hide-btn" data-hide-task="${safeTaskId}" aria-label="הסתר מטלה: ${safeTitle}" title="הסתר מטלה">${getHideTaskSvg()}</button>`;
      return `
        <div class="mobile-task-card ${rowStateClass}">
          <div class="mobile-task-top">
            <div class="mobile-task-title-group">
              <span class="row-lamp ${lampStateClass}" aria-hidden="true"></span>
              <a href="${primaryHref}" target="_blank" rel="noopener" class="task-link ${ltrClass}">${safeTitle}</a>
            </div>
            <div class="mobile-task-top-actions">
              ${getSourceBadgeHtml(t.source)}
              ${actionBtnHtml}
            </div>
          </div>
          <div class="mobile-task-bottom">
            ${formatDateCellHtml(dueDisp, visualState)}
            <span class="status-label ${statusStateClass}">${safeProgress}</span>
          </div>
        </div>
      `;
    }).join("");

    const safeCourseKey = escapeHtml(group.course_key);
    const cleanedCourseName = String(group.course_name || "")
      .replace(new RegExp(`\\s*[-–—]\\s*${group.course_key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`), "")
      .trim() || group.course_name;
    const safeCourseName = escapeHtml(cleanedCourseName);
    const section = document.createElement("section");
    section.className = "course-card";
    section.setAttribute("data-course-key", group.course_key);
    section.setAttribute("data-expanded", state.courseExpanded[group.course_key] ? "true" : "false");
    section.innerHTML = `
      <div class="course-header-bar">
        <button type="button" class="course-toggle-btn" data-toggle-course="${safeCourseKey}" aria-expanded="${state.courseExpanded[group.course_key] ? "true" : "false"}">
          <svg class="course-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9" />
          </svg>
          <span class="course-code-badge mono-num">${safeCourseKey}</span>
          <h2 class="course-name">${safeCourseName}</h2>
        </button>

        <div class="course-header-meta">
          <div class="course-summary-inline">${summaryParts.join('<span class="meta-sep">·</span>')}</div>

          <div class="course-sort-group" aria-label="מיון מטלות בקורס">
            <select class="course-sort-select" aria-label="שדה מיון" data-sort-select="${group.course_key}">
              <option value="due" ${sortState.field === "due" ? "selected" : ""}>תאריך סיום</option>
              <option value="title" ${sortState.field === "title" ? "selected" : ""}>שם מטלה</option>
              <option value="source" ${sortState.field === "source" ? "selected" : ""}>מקור</option>
              <option value="status" ${sortState.field === "status" ? "selected" : ""}>סטטוס השלמה</option>
            </select>
            <button type="button" class="course-sort-dir-btn" title="הפוך כיוון מיון" aria-label="הפוך כיוון מיון" data-sort-dir="${group.course_key}">${dirIconSvg}</button>
          </div>
        </div>
      </div>

      <div class="course-body">
        <table class="task-table">
          <thead>
            <tr>
              <th style="width: 42%;">${thButtonHtml("title", "מטלה")}</th>
              <th style="width: 23%;">${thButtonHtml("due", "תאריך סיום")}</th>
              <th style="width: 12%;">${thButtonHtml("source", "מקור")}</th>
              <th style="width: 23%;">${thButtonHtml("status", "סטטוס והתקדמות")}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="mobile-task-list">${mobileCardsHtml}</div>
      </div>
    `;
    container.appendChild(section);
  }

  if (renderedCount === 0) {
    const emptyCard = document.createElement("div");
    emptyCard.className = "empty-state-card";
    if (isHiddenView && totalHiddenCount === 0) {
      emptyCard.innerHTML = `
        <p class="empty-state-title">אין מטלות מוסתרות.</p>
        <p class="empty-state-sub">ניתן להסתיר מטלות שאינן רלוונטיות באמצעות כפתור ההסתרה בכל שורת מטלה.</p>
      `;
    } else if (isHiddenView && totalHiddenCount > 0) {
      emptyCard.innerHTML = `
        <p class="empty-state-title">לא נמצאו מטלות מוסתרות התואמות את הסינון הנוכחי.</p>
        <p class="empty-state-sub">נסה לבחור קורסים נוספים או להרחיב את טווח התאריכים.</p>
      `;
    } else {
      emptyCard.innerHTML = `
        <p class="empty-state-title">לא נמצאו מטלות התואמות את הסינון הנוכחי.</p>
        <p class="empty-state-sub">נסה להחליף סטטוס, לבחור קורסים נוספים או להרחיב את טווח התאריכים.</p>
      `;
    }
    container.appendChild(emptyCard);
  }
}

// --- Sync Orchestration (Approach B: /api/moodle -> parallel /api/webwork) ---

function setSyncBanner(visible, text = "") {
  const banner = document.getElementById("syncBanner");
  const txtEl = document.getElementById("syncBannerText");
  banner.setAttribute("data-visible", visible ? "true" : "false");
  if (text) txtEl.textContent = text;
}

function setErrorBanner(visible, text = "") {
  const banner = document.getElementById("errorBanner");
  banner.setAttribute("data-visible", visible ? "true" : "false");
  banner.textContent = text;
}

async function runSync() {
  setErrorBanner(false);
  const syncBtn = document.getElementById("syncNowBtn");
  syncBtn.disabled = true;

  let cookies = loadJson(STORAGE_KEYS.COOKIES, []);
  const moodleCalProp = localStorage.getItem(STORAGE_KEYS.CAL_PROP) || "";
  const savedCreds = await decryptLocalCreds(loadJson(STORAGE_KEYS.CREDS, null));
  const hintEmail = state.userEmail || savedCreds?.email || "";
  const gradescopePassword = state.gradescopePassword || savedCreds?.gradescopePassword || "";
  let gradescopeWarning = "";

  try {
    setSyncBanner(true, "מסנכרן מטלות וקורסים מול Moodle...");
    const moodleResp = await fetch("/api/moodle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cookies,
        includeClosed: true,
        email: hintEmail,
        moodleCalProp,
        cachedCourses: state.courses
      })
    });

    if (moodleResp.status === 401) {
      setSyncBanner(false);
      await openAuthModal({ autoSubmit: true });
      return;
    }

    if (!moodleResp.ok) {
      const errObj = await moodleResp.json().catch(() => ({}));
      throw new Error(errObj.error || `שגיאה בסנכרון מול Moodle (${moodleResp.status})`);
    }

    const moodleData = await moodleResp.json();
    cookies = mergeClientCookieJars(cookies, moodleData.cookies || []);
    saveJson(STORAGE_KEYS.COOKIES, cookies);
    if (moodleData.moodleCalProp) {
      try {
        localStorage.setItem(STORAGE_KEYS.CAL_PROP, moodleData.moodleCalProp);
      } catch {
        // ignore storage error
      }
    }

    if (Array.isArray(moodleData.courses) && moodleData.courses.length > 0) {
      state.courses = moodleData.courses;
    }
    const moodleTasks = (moodleData.assignments || []).filter(t => !isExcludedClientTask(t));

    if (moodleData.authExpired) {
      // Session expired: keep any cached tasks steady instead of flashing unverified iCal events before re-auth
      setSyncBanner(false);
      await openAuthModal({ autoSubmit: true });
      return;
    }

    const hadCachedTasks = state.assignments.length > 0;
    const wwLinks = moodleData.webworkLinks || [];
    const hasDirectGradescope = Boolean(gradescopePassword && hintEmail);

    // On a cold start (empty dashboard), render verified Moodle tasks immediately so subsequent external tasks are only added.
    // On a reload (cached tasks already visible), wait for external tools and commit atomically to prevent flicker/disappearing rows.
    if (!hadCachedTasks) {
      state.assignments = [...moodleTasks];
      applyCoursePrefsToSelection();
      renderDashboard();
    }

    // Step 2: Fetch WeBWorK & direct Gradescope courses in parallel
    const syncExternalTool = async (endpoint, links) => {
      if (!links.length) return { tasks: [], cookies: [] };
      const results = await Promise.all(
        links.map(async (link) => {
          try {
            const resp = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ cookies, link })
            });
            if (!resp.ok) return { assignments: [] };
            return await resp.json();
          } catch {
            return { assignments: [] };
          }
        })
      );
      const tasks = [];
      let mergedCookies = [];
      const seenTaskIds = new Set();
      for (const res of results) {
        if (Array.isArray(res.assignments)) {
          for (const t of res.assignments) {
            if (isExcludedClientTask(t)) continue;
            const tid = t?.id ? String(t.id) : "";
            if (tid && seenTaskIds.has(tid)) continue;
            if (tid) seenTaskIds.add(tid);
            tasks.push(t);
          }
        }
        if (Array.isArray(res.cookies) && res.cookies.length > 0) {
          mergedCookies = mergeClientCookieJars(mergedCookies, res.cookies);
        }
      }
      return { tasks, cookies: mergedCookies };
    };

    const syncDirectGradescope = async () => {
      if (!hasDirectGradescope) return { tasks: [], cookies: [], warning: "" };
      try {
        const resp = await fetch("/api/gradescope", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cookies,
            email: hintEmail,
            password: gradescopePassword,
            courses: state.courses
          })
        });
        if (!resp.ok) {
          return {
            tasks: [],
            cookies: [],
            warning: `שגיאה בסנכרון מול Gradescope (${resp.status})`
          };
        }
        const res = await resp.json();
        const tasks = [];
        const seenTaskIds = new Set();
        if (Array.isArray(res.assignments)) {
          for (const t of res.assignments) {
            if (isExcludedClientTask(t)) continue;
            const tid = t?.id ? String(t.id) : "";
            if (tid && seenTaskIds.has(tid)) continue;
            if (tid) seenTaskIds.add(tid);
            tasks.push(t);
          }
        }
        return {
          tasks,
          cookies: Array.isArray(res.cookies) ? res.cookies : [],
          authError: Boolean(res.authError),
          warning: res.warning || ""
        };
      } catch {
        return {
          tasks: [],
          cookies: [],
          warning: "שגיאה בהתחברות ל-Gradescope. המטלות מ-Moodle ו-WeBWorK סונכרנו כרגיל."
        };
      }
    };

    if (wwLinks.length > 0 || hasDirectGradescope) {
      const sourcesLabel = [
        wwLinks.length > 0 ? `WeBWorK (${wwLinks.length})` : "",
        hasDirectGradescope ? "Gradescope" : ""
      ].filter(Boolean).join(" ו-");
      setSyncBanner(true, `טוען מטלות וציונים מ-${sourcesLabel}...`);

      const [wwRes, gsRes] = await Promise.all([
        syncExternalTool("/api/webwork", wwLinks),
        syncDirectGradescope()
      ]);
      if (wwRes.cookies.length > 0) {
        cookies = mergeClientCookieJars(cookies, wwRes.cookies);
      }
      if (gsRes.authError) {
        cookies = stripGradescopeCookiesFromList(cookies);
      } else if (gsRes.cookies.length > 0) {
        cookies = mergeClientCookieJars(cookies, gsRes.cookies);
      }
      if (gsRes.warning) {
        gradescopeWarning = gsRes.warning;
      }
      saveJson(STORAGE_KEYS.COOKIES, cookies);
      state.assignments = [...moodleTasks, ...wwRes.tasks, ...gsRes.tasks];
    } else {
      state.assignments = [...moodleTasks];
    }

    state.fetchedAt = new Date().toISOString();
    saveJson(STORAGE_KEYS.CACHE, {
      courses: state.courses,
      assignments: state.assignments,
      fetchedAt: state.fetchedAt,
      userEmail: state.userEmail
    });

    updateHeaderStatus();
    applyCoursePrefsToSelection();
    renderDashboard();
    if (gradescopeWarning) {
      setErrorBanner(true, gradescopeWarning);
    }
  } catch (err) {
    setErrorBanner(true, err?.message || "אירעה שגיאה בעת הסנכרון.");
  } finally {
    setSyncBanner(false);
    syncBtn.disabled = false;
  }
}

function updateHeaderStatus() {
  const userEl = document.getElementById("userStatusText");
  const syncEl = document.getElementById("lastSyncedText");
  const dotEl = document.getElementById("headerStatusDot");
  userEl.textContent = state.userEmail ? `מחובר: ${state.userEmail}` : "חיבור פעיל";
  if (dotEl) dotEl.classList.add("connected");
  if (state.fetchedAt) {
    const d = new Date(state.fetchedAt);
    const pad = (n) => String(n).padStart(2, "0");
    syncEl.textContent = `עודכן: ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}

// --- Auth & 40-Second 2FA Flow (With Mobile App-Switch Recovery) ---

function setAuthLoading(visible, text = "מתחבר לשרתי הטכניון ומייצר בקשת אימות... נא להמתין") {
  const box = document.getElementById("authLoadingBox");
  const txt = document.getElementById("authLoadingText");
  if (box) box.hidden = !visible;
  if (txt && text) txt.textContent = text;
}

async function openAuthModal(opts = {}) {
  const savedCreds = await decryptLocalCreds(loadJson(STORAGE_KEYS.CREDS, null));
  if (savedCreds?.email) {
    document.getElementById("techEmailInput").value = savedCreds.email;
  }
  if (savedCreds?.password) {
    document.getElementById("techPasswordInput").value = savedCreds.password;
  }
  const gsPassInput = document.getElementById("gradescopePasswordInput");
  if (gsPassInput) {
    gsPassInput.value = savedCreds?.gradescopePassword || state.gradescopePassword || "";
  }
  setAuthLoading(false);
  const forceBtn = document.getElementById("forceAuthBtn");
  if (forceBtn) forceBtn.hidden = true;
  document.getElementById("authCredentialsView").hidden = false;
  document.getElementById("auth2faView").hidden = true;
  document.getElementById("authModalError").setAttribute("data-visible", "false");
  document.getElementById("authModal").setAttribute("data-open", "true");

  if (opts?.autoSubmit && savedCreds?.email && savedCreds?.password) {
    const guard = loadJson(STORAGE_KEYS.GUARD, {});
    const credHash = await sha256Hex(`${savedCreds.email.trim().toLowerCase()}:${savedCreds.password}`);
    const elapsedMs = Date.now() - (guard.last_sso_attempt_ts || 0);
    if (
      (!guard.failed_cred_hash || guard.failed_cred_hash !== credHash) &&
      (!guard.last_sso_attempt_ts || elapsedMs >= SSO_COOLDOWN_MS)
    ) {
      await executeAuthSubmission(
        savedCreds.email.trim(),
        savedCreds.password,
        document.getElementById("rememberCredsCheckbox").checked,
        { gradescopePassword: savedCreds.gradescopePassword || state.gradescopePassword || "" }
      );
    }
  }
}

function closeAuthModal() {
  clearInterval(state.twoFaCountdownInterval);
  state.activeAttemptId = null;
  setAuthLoading(false);
  document.title = "ריכוז מטלות — הטכניון";
  document.getElementById("authModal").setAttribute("data-open", "false");
}

function showAuthModalError(msg) {
  clearInterval(state.twoFaCountdownInterval);
  setAuthLoading(false);
  const submitBtn = document.getElementById("submitAuthBtn");
  if (submitBtn) submitBtn.disabled = false;
  const forceBtn = document.getElementById("forceAuthBtn");
  if (forceBtn) {
    forceBtn.disabled = false;
    forceBtn.hidden = false;
  }
  const el = document.getElementById("authModalError");
  el.textContent = msg;
  el.setAttribute("data-visible", "true");
  document.getElementById("authCredentialsView").hidden = false;
  document.getElementById("auth2faView").hidden = true;
}

function clearSsoCooldownOnTimeout() {
  const guard = loadJson(STORAGE_KEYS.GUARD, {});
  if (guard && guard.last_sso_attempt_ts) {
    delete guard.last_sso_attempt_ts;
    saveJson(STORAGE_KEYS.GUARD, guard);
  }
}

function start2faCountdown(code, timeoutSeconds = 40) {
  setAuthLoading(false);
  state.twoFaCountdownExpired = false;
  document.getElementById("authCredentialsView").hidden = true;
  document.getElementById("auth2faView").hidden = false;
  document.getElementById("auth2faCodeBox").textContent = code;
  document.title = `[${code}] אימות טכניון`;

  // Request Screen WakeLock on mobile so screen doesn't sleep during 2FA
  globalThis.navigator?.wakeLock?.request?.("screen")?.catch?.(() => {});

  const startMs = Date.now();
  const totalMs = timeoutSeconds * 1000;
  const fillEl = document.getElementById("auth2faCountdownFill");
  const timerTextEl = document.getElementById("auth2faTimerText");

  clearInterval(state.twoFaCountdownInterval);
  state.twoFaCountdownInterval = setInterval(() => {
    const elapsed = Date.now() - startMs;
    const remSec = Math.max(0, Math.ceil((totalMs - elapsed) / 1000));
    const ratio = Math.max(0, (totalMs - elapsed) / totalMs);
    fillEl.style.transform = `scaleX(${ratio})`;
    timerTextEl.textContent = `${remSec}s / ${timeoutSeconds}s`;
    if (remSec <= 0) {
      clearInterval(state.twoFaCountdownInterval);
      state.twoFaCountdownExpired = true;
      timerTextEl.textContent = "מאמת אישור מול השרת...";
      if (state.activeAttemptId) {
        tryRecoverMobileAuthAttempt(state.activeAttemptId, { onExhaustedShowTimeout: true });
      }
    }
  }, 250);
}

async function handleAuthSubmit(ev) {
  ev.preventDefault();
  const email = document.getElementById("techEmailInput").value.trim();
  const password = document.getElementById("techPasswordInput").value;
  const gradescopePassword = document.getElementById("gradescopePasswordInput")?.value || "";
  const remember = document.getElementById("rememberCredsCheckbox").checked;
  await executeAuthSubmission(email, password, remember, { force: false, gradescopePassword });
}

async function handleForceAuthClick() {
  const form = document.getElementById("authForm");
  if (form && typeof form.reportValidity === "function" && !form.reportValidity()) {
    return;
  }
  const email = document.getElementById("techEmailInput").value.trim();
  const password = document.getElementById("techPasswordInput").value;
  const gradescopePassword = document.getElementById("gradescopePasswordInput")?.value || "";
  const remember = document.getElementById("rememberCredsCheckbox").checked;
  if (!email || !password) return;
  localStorage.removeItem(STORAGE_KEYS.GUARD);
  await executeAuthSubmission(email, password, remember, { force: true, gradescopePassword });
}

async function executeAuthSubmission(email, password, remember, opts = {}) {
  const force = Boolean(opts?.force);
  const gradescopePassword = String(opts?.gradescopePassword ?? "");
  // 1. Anti-Lockout Pre-Checks (Circuit Breaker & 60s Cooldown)
  const guard = force ? {} : loadJson(STORAGE_KEYS.GUARD, {});
  const credHash = await sha256Hex(`${email.toLowerCase()}:${password}`);

  // Ignore false-positive empty-password errors caused by Microsoft slide-in transition
  if (
    guard.failed_reason &&
    /please enter your password|enter your password|נא להזין|הזן את הסיסמה|הזן סיסמה|להזין סיסמה/i.test(guard.failed_reason)
  ) {
    delete guard.failed_cred_hash;
    delete guard.failed_reason;
    saveJson(STORAGE_KEYS.GUARD, guard);
  }

  if (!force && guard.failed_cred_hash && guard.failed_cred_hash === credHash) {
    showAuthModalError(
      `[הגנת נעילה] הסיסמה שהוזנה נדחתה בעבר על ידי Microsoft (${guard.failed_reason || "שגיאת אימות"}). כדי למנוע נעילת חשבון בטכניון, אנא עדכן את הסיסמה או לחץ על "כפה התחברות".`
    );
    return;
  }

  const elapsedMs = Date.now() - (guard.last_sso_attempt_ts || 0);
  if (!force && guard.last_sso_attempt_ts && elapsedMs < SSO_COOLDOWN_MS) {
    const waitSec = Math.ceil((SSO_COOLDOWN_MS - elapsedMs) / 1000);
    showAuthModalError(`נא להמתין ${waitSec} שניות בין ניסיונות התחברות כדי למנוע חסימת אבטחה (או לחץ על "כפה התחברות").`);
    return;
  }

  const prevCreds = await decryptLocalCreds(loadJson(STORAGE_KEYS.CREDS, null));
  const prevGsPassword = state.gradescopePassword || prevCreds?.gradescopePassword || "";
  if (!gradescopePassword || gradescopePassword !== prevGsPassword) {
    const existingCookies = loadJson(STORAGE_KEYS.COOKIES, []);
    saveJson(STORAGE_KEYS.COOKIES, stripGradescopeCookiesFromList(existingCookies));
  }
  state.gradescopePassword = gradescopePassword;

  saveJson(STORAGE_KEYS.GUARD, {
    ...guard,
    last_sso_attempt_ts: Date.now()
  });

  if (remember) {
    saveJson(STORAGE_KEYS.CREDS, await encryptLocalCreds(email, password, gradescopePassword));
  } else {
    localStorage.removeItem(STORAGE_KEYS.CREDS);
  }

  state.userEmail = email;
  const attemptId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  state.activeAttemptId = attemptId;
  state.twoFaCountdownExpired = false;

  const submitBtn = document.getElementById("submitAuthBtn");
  const forceBtn = document.getElementById("forceAuthBtn");
  submitBtn.disabled = true;
  if (forceBtn) forceBtn.disabled = true;
  document.getElementById("authModalError").setAttribute("data-visible", "false");
  setAuthLoading(true, "מתחבר לשרתי הטכניון ומייצר בקשת אימות... נא להמתין");

  let handledTerminalEvent = false;

  try {
    const cookies = loadJson(STORAGE_KEYS.COOKIES, []);
    const userAgent = globalThis.navigator?.userAgent || "";
    const resp = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId, email, password, cookies, userAgent })
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`שגיאת שרת בהתחברות (${resp.status})`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";

      for (const chunk of parts) {
        const line = chunk.split("\n").find(l => l.startsWith("data: "));
        if (!line) continue;
        const event = JSON.parse(line.slice(6));

        if (event.type === "STATUS" && event.message) {
          setAuthLoading(true, event.message);
        } else if (event.type === "2FA_REQUIRED") {
          start2faCountdown(event.code || "אשר בנייד", event.timeoutSeconds || 40);
        } else if (event.type === "OTP_REQUIRED") {
          handledTerminalEvent = true;
          clearSsoCooldownOnTimeout();
          showAuthModalError(event.message || "לא ניתן היה להפעיל אימות מספר ב-Microsoft Authenticator.");
          return;
        } else if (event.type === "ERROR") {
          handledTerminalEvent = true;
          if (Array.isArray(event.partialCookies) && event.partialCookies.length > 0) {
            saveJson(STORAGE_KEYS.COOKIES, event.partialCookies);
          }
          if (event.isCredentialError) {
            saveJson(STORAGE_KEYS.GUARD, {
              failed_cred_hash: credHash,
              failed_at: new Date().toISOString(),
              failed_reason: event.error,
              last_sso_attempt_ts: Date.now()
            });
          } else {
            clearSsoCooldownOnTimeout();
          }
          showAuthModalError(event.error || "שגיאה באימות מול הטכניון.");
          return;
        } else if (event.type === "SUCCESS") {
          handledTerminalEvent = true;
          await finalizeSuccessfulAuth(event.cookies || []);
          return;
        }
      }
    }

    // If SSE stream closed cleanly (done: true) without a terminal event (common on iOS Safari app-switch), recover via polling
    if (!handledTerminalEvent && state.activeAttemptId === attemptId) {
      await tryRecoverMobileAuthAttempt(attemptId);
    }
  } catch {
    // If stream dropped on mobile during app-switch to Authenticator, try recovery endpoint
    if (!handledTerminalEvent && state.activeAttemptId === attemptId) {
      await tryRecoverMobileAuthAttempt(attemptId);
    }
  } finally {
    setAuthLoading(false);
    submitBtn.disabled = false;
    if (forceBtn) forceBtn.disabled = false;
  }
}

async function finalizeSuccessfulAuth(newCookies) {
  if (Array.isArray(newCookies) && newCookies.length > 0) {
    const existingCookies = loadJson(STORAGE_KEYS.COOKIES, []);
    saveJson(STORAGE_KEYS.COOKIES, mergeClientCookieJars(existingCookies, newCookies));
  }
  localStorage.removeItem(STORAGE_KEYS.GUARD);
  closeAuthModal();
  await runSync();
}

let activeRecoveryAttemptId = null;

async function tryRecoverMobileAuthAttempt(attemptId, opts = {}) {
  if (!attemptId) return;
  if (activeRecoveryAttemptId === attemptId) {
    if (opts.onExhaustedShowTimeout) {
      state.twoFaCountdownExpired = true;
    }
    return;
  }
  activeRecoveryAttemptId = attemptId;
  const intervalMs = opts.intervalMs ?? 1500;
  const maxAttempts = opts.maxAttempts ?? 8;

  try {
    for (let i = 0; i < maxAttempts; i++) {
      const resp = await fetch(`/api/auth?attemptId=${encodeURIComponent(attemptId)}`);
      if (!resp.ok) break;
      const data = await resp.json();
      if (data.status === "completed" && Array.isArray(data.cookies)) {
        await finalizeSuccessfulAuth(data.cookies);
        return;
      }
      if (data.status === "error" && data.error) {
        if (Array.isArray(data.partialCookies) && data.partialCookies.length > 0) {
          saveJson(STORAGE_KEYS.COOKIES, data.partialCookies);
        }
        clearSsoCooldownOnTimeout();
        showAuthModalError(data.error);
        return;
      }
      if (data.status !== "pending" && data.status !== "2fa_required") {
        break;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }

    if (opts.onExhaustedShowTimeout || state.twoFaCountdownExpired) {
      clearSsoCooldownOnTimeout();
      showAuthModalError(
        "תם הזמן לאישור האימות הדו-שלבי (40 שניות) או שהחיבור נקטע במעבר לאפליקציה. אם כבר אישרת ב-Authenticator, לחץ על 'התחבר וסנכרן' לחידוש מיידי."
      );
    }
  } catch {
    if (opts.onExhaustedShowTimeout || state.twoFaCountdownExpired) {
      clearSsoCooldownOnTimeout();
      showAuthModalError(
        "תם הזמן לאישור האימות הדו-שלבי (40 שניות) או שהחיבור נקטע במעבר לאפליקציה. אם כבר אישרת ב-Authenticator, לחץ על 'התחבר וסנכרן' לחידוש מיידי."
      );
    }
  } finally {
    if (activeRecoveryAttemptId === attemptId) {
      activeRecoveryAttemptId = null;
    }
  }
}

window.__tryRecoverMobileAuthAttempt = tryRecoverMobileAuthAttempt;

// --- Event Listeners & Initialization ---

function bindEvents() {
  document.getElementById("syncNowBtn").addEventListener("click", () => runSync());
  document.getElementById("themeToggleBtn").addEventListener("click", () => toggleTheme());
  document.getElementById("openAuthModalBtn").addEventListener("click", () => openAuthModal({ autoSubmit: false }));
  document.getElementById("closeAuthModalBtn").addEventListener("click", () => closeAuthModal());
  document.getElementById("cancel2faBtn").addEventListener("click", () => closeAuthModal());
  document.getElementById("authForm").addEventListener("submit", handleAuthSubmit);
  document.getElementById("forceAuthBtn")?.addEventListener("click", handleForceAuthClick);

  document.getElementById("copy2faCodeBtn").addEventListener("click", () => {
    const code = document.getElementById("auth2faCodeBox").textContent.trim();
    globalThis.navigator?.clipboard?.writeText?.(code);
  });

  // Status filter chips
  document.querySelectorAll(".status-chips-row .chip").forEach((chipBtn) => {
    chipBtn.addEventListener("click", () => {
      state.activeStatusChip = chipBtn.getAttribute("data-chip") || "all";
      document.querySelectorAll(".status-chips-row .chip").forEach(b => b.classList.remove("active"));
      chipBtn.classList.add("active");
      saveFilterPrefs();
      renderDashboard();
    });
  });

  // Mobile filter drawer toggle
  const mobileFiltersToggleBtn = document.getElementById("mobileFiltersToggleBtn");
  const compactSelectsRow = document.getElementById("compactSelectsRow");
  if (mobileFiltersToggleBtn && compactSelectsRow) {
    mobileFiltersToggleBtn.addEventListener("click", () => {
      const isOpen = compactSelectsRow.getAttribute("data-mobile-open") === "true";
      compactSelectsRow.setAttribute("data-mobile-open", String(!isOpen));
      mobileFiltersToggleBtn.setAttribute("aria-expanded", String(!isOpen));
    });
  }

  // Multi-select Course filter dropdown
  const courseFilterBtn = document.getElementById("courseFilterBtn");
  const courseFilterMenu = document.getElementById("courseFilterMenu");
  const courseMultiselect = document.getElementById("courseMultiselect");

  courseFilterBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const isHidden = courseFilterMenu.hidden;
    courseFilterMenu.hidden = !isHidden;
    courseFilterBtn.setAttribute("aria-expanded", String(isHidden));
  });

  document.addEventListener("click", (ev) => {
    if (courseMultiselect && !courseMultiselect.contains(ev.target)) {
      courseFilterMenu.hidden = true;
      courseFilterBtn.setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("courseSelectAllBtn").addEventListener("click", () => {
    state.selectedCourses = null;
    state.excludedCourses = new Set();
    state.selectNoneCourses = false;
    saveFilterPrefs();
    renderDashboard();
  });

  document.getElementById("courseClearAllBtn").addEventListener("click", () => {
    state.selectedCourses = new Set();
    state.excludedCourses = new Set();
    state.selectNoneCourses = true;
    saveFilterPrefs();
    renderDashboard();
  });

  document.getElementById("courseFilterOptionsList").addEventListener("change", (ev) => {
    const checkbox = ev.target.closest("input[data-course-opt]");
    if (!checkbox) return;
    const key = checkbox.getAttribute("data-course-opt");
    const allGroups = buildCourseGroups();

    if (state.selectedCourses === null) {
      state.selectedCourses = new Set(allGroups.map(g => g.course_key));
    }

    if (checkbox.checked) {
      state.selectedCourses.add(key);
      state.excludedCourses.delete(key);
    } else {
      state.selectedCourses.delete(key);
      state.excludedCourses.add(key);
    }

    state.selectNoneCourses = state.selectedCourses.size === 0 && allGroups.length > 0;
    if (state.selectedCourses.size === allGroups.length && allGroups.length > 0) {
      state.selectedCourses = null;
      state.excludedCourses = new Set();
      state.selectNoneCourses = false;
    }

    saveFilterPrefs();
    renderDashboard();
  });

  // End Date filter
  document.getElementById("dueFilter").addEventListener("change", (ev) => {
    state.dueFilter = ev.target.value;
    const customInput = document.getElementById("customDueDate");
    customInput.hidden = state.dueFilter !== "custom";
    saveFilterPrefs();
    renderDashboard();
  });

  document.getElementById("customDueDate").addEventListener("change", (ev) => {
    state.customDueDate = ev.target.value;
    saveFilterPrefs();
    renderDashboard();
  });

  // Delegated events for Course Accordion Toggle & Per-Course Sorting
  document.getElementById("coursesContainer").addEventListener("click", (ev) => {
    const toggleBtn = ev.target.closest("[data-toggle-course]");
    if (toggleBtn) {
      const key = toggleBtn.getAttribute("data-toggle-course");
      state.courseExpanded[key] = !(state.courseExpanded[key] !== false);
      saveFilterPrefs();
      renderDashboard();
      return;
    }

    const thSortBtn = ev.target.closest("[data-sort-course]");
    if (thSortBtn) {
      const key = thSortBtn.getAttribute("data-sort-course");
      const field = thSortBtn.getAttribute("data-sort-field");
      const curr = state.courseSort[key] || { field: "due", dir: "asc" };
      if (curr.field === field) {
        curr.dir = curr.dir === "asc" ? "desc" : "asc";
      } else {
        curr.field = field;
        curr.dir = "asc";
      }
      state.courseSort[key] = curr;
      saveFilterPrefs();
      renderDashboard();
      return;
    }

    const dirBtn = ev.target.closest("[data-sort-dir]");
    if (dirBtn) {
      const key = dirBtn.getAttribute("data-sort-dir");
      const curr = state.courseSort[key] || { field: "due", dir: "asc" };
      curr.dir = curr.dir === "asc" ? "desc" : "asc";
      state.courseSort[key] = curr;
      saveFilterPrefs();
      renderDashboard();
      return;
    }

    const hideBtn = ev.target.closest("[data-hide-task]");
    if (hideBtn) {
      hideTask(hideBtn.getAttribute("data-hide-task"));
      return;
    }

    const unhideBtn = ev.target.closest("[data-unhide-task]");
    if (unhideBtn) {
      unhideTask(unhideBtn.getAttribute("data-unhide-task"));
      return;
    }

    const restoreAllBtn = ev.target.closest("[data-restore-all-hidden]");
    if (restoreAllBtn) {
      restoreAllHiddenTasks();
    }
  });

  document.getElementById("undoToastBtn")?.addEventListener("click", () => {
    if (state.lastHiddenTaskId) {
      unhideTask(state.lastHiddenTaskId);
    }
  });

  document.getElementById("coursesContainer").addEventListener("change", (ev) => {
    const sortSelect = ev.target.closest("[data-sort-select]");
    if (sortSelect) {
      const key = sortSelect.getAttribute("data-sort-select");
      const curr = state.courseSort[key] || { field: "due", dir: "asc" };
      curr.field = sortSelect.value;
      state.courseSort[key] = curr;
      saveFilterPrefs();
      renderDashboard();
    }
  });

  // Mobile App-Switch Recovery when returning from Microsoft Authenticator
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.activeAttemptId) {
      tryRecoverMobileAuthAttempt(state.activeAttemptId);
    }
  });
}

function saveFilterPrefs() {
  saveJson(STORAGE_KEYS.FILTERS, {
    activeStatusChip: state.activeStatusChip,
    dueFilter: state.dueFilter,
    customDueDate: state.customDueDate,
    excludedCourses: Array.from(state.excludedCourses || []),
    selectNoneCourses: Boolean(state.selectNoneCourses),
    courseSort: state.courseSort || {},
    courseExpanded: state.courseExpanded || {}
  });
}

function applyCoursePrefsToSelection() {
  if (state.selectNoneCourses) {
    state.selectedCourses = new Set();
    return;
  }
  if (!state.excludedCourses || state.excludedCourses.size === 0) {
    return;
  }
  const allKeys = buildCourseGroups().map(g => g.course_key);
  if (allKeys.length === 0) return;
  const kept = allKeys.filter(k => !state.excludedCourses.has(k));
  if (kept.length === allKeys.length) {
    state.selectedCourses = null;
  } else {
    state.selectedCourses = new Set(kept);
  }
}

function restoreFilterPrefs() {
  const prefs = loadJson(STORAGE_KEYS.FILTERS, null);
  if (!prefs || typeof prefs !== "object") return;

  if (typeof prefs.activeStatusChip === "string") {
    state.activeStatusChip = prefs.activeStatusChip;
  }
  if (typeof prefs.dueFilter === "string") {
    state.dueFilter = prefs.dueFilter === "7d" ? "14d" : prefs.dueFilter;
  }
  if (typeof prefs.customDueDate === "string") {
    state.customDueDate = prefs.customDueDate;
  }
  if (Array.isArray(prefs.excludedCourses)) {
    state.excludedCourses = new Set(prefs.excludedCourses.map(String));
  }
  state.selectNoneCourses = Boolean(prefs.selectNoneCourses);
  if (prefs.courseSort && typeof prefs.courseSort === "object") {
    const normalizedSort = {};
    for (const [k, cfg] of Object.entries(prefs.courseSort)) {
      if (cfg && typeof cfg === "object") {
        normalizedSort[k] = {
          field: cfg.field === "start" ? "due" : (cfg.field || "due"),
          dir: cfg.dir === "desc" ? "desc" : "asc"
        };
      }
    }
    state.courseSort = normalizedSort;
  }
  if (prefs.courseExpanded && typeof prefs.courseExpanded === "object") {
    state.courseExpanded = prefs.courseExpanded;
  }

  document.querySelectorAll(".status-chips-row .chip").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-chip") === state.activeStatusChip);
  });
  const dueEl = document.getElementById("dueFilter");
  if (dueEl) dueEl.value = state.dueFilter;
  const customEl = document.getElementById("customDueDate");
  if (customEl) {
    customEl.value = state.customDueDate;
    customEl.hidden = state.dueFilter !== "custom";
  }
}

function initApp() {
  initTheme();
  loadHiddenTasks();
  restoreFilterPrefs();
  bindEvents();

  const cached = loadJson(STORAGE_KEYS.CACHE, null);
  if (cached && Array.isArray(cached.assignments) && cached.assignments.length > 0) {
    state.courses = cached.courses || [];
    state.assignments = cached.assignments.filter(t => !isExcludedClientTask(t));
    state.fetchedAt = cached.fetchedAt || null;
    state.userEmail = cached.userEmail || "";
    updateHeaderStatus();
    applyCoursePrefsToSelection();
    renderDashboard();
  }
}

initApp();
