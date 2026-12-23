import { executeMoodleSync } from "./scrapers/moodle.js";
import { executeWebworkSync } from "./scrapers/webwork.js";
import { executeDirectGradescopeSync } from "./scrapers/gradescope.js";
import { mergeCookieJars } from "./scrapers/lib/cookies.js";
import { getDefaultBridge, createNativeFetch } from "./native-bridge.js";

const STORAGE_KEYS = {
  COOKIES: "technion_session_cookies_v1",
  CACHE: "technion_assignments_cache_v1",
  CAL_PROP: "technion_moodle_cal_prop_v1",
  LTI_CACHE: "technion_lti_probe_cache_v1",
  USER_EMAIL: "technion_user_email_v1",
  GS_PROMPT_DISMISSED: "technion_gs_prompt_dismissed_v1",
  FILTERS: "technion_filter_prefs_v1",
  THEME: "technion_theme_v1",
  HIDDEN_TASKS: "technion_hidden_tasks_v1"
};

let state = {
  courses: [],
  assignments: [],
  fetchedAt: null,
  userEmail: "",
  technionEmail: "",
  gradescopeConnected: false,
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
  isSyncing: false,
  isAuthenticating: false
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
  getDefaultBridge().setTheme(theme);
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
        if (state.activeStatusChip === "open_incomplete" && (t.open_state !== "open" || t.completed)) return false;
        if (state.activeStatusChip === "not_open" && t.open_state !== "not_open") return false;
        if (state.activeStatusChip === "completed" && !t.completed) return false;
      }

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
      state.courseExpanded[group.course_key] = true;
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

// --- On-Device Sync & Interactive Auth Orchestration ---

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

function formatSyncError(err) {
  const code = err?.code || "";
  if (code === "NETWORK_ERROR") {
    return "אין חיבור לאינטרנט או שלא ניתן להגיע לשרתי הטכניון. בדוק את החיבור ונסה שוב.";
  }
  if (code === "TIMEOUT") {
    return "תם הזמן לתגובה משרתי הטכניון. נסה שוב בעוד רגע.";
  }
  if (code === "DISALLOWED_HOST") {
    return "בקשת רשת נחסמה מטעמי אבטחה.";
  }
  return err?.message || "אירעה שגיאה בעת הסנכרון.";
}

function setGradescopePromptVisible(visible) {
  const banner = document.getElementById("gradescopePromptBanner");
  if (!banner) return;
  const dismissed = localStorage.getItem(STORAGE_KEYS.GS_PROMPT_DISMISSED) === "1";
  banner.setAttribute("data-visible", visible && !dismissed ? "true" : "false");
}

function updateAccountMenuStatus() {
  const moodleStatus = document.getElementById("moodleAccountStatus");
  const gsStatus = document.getElementById("gradescopeAccountStatus");
  const gsBtn = document.getElementById("gradescopeLoginMenuBtn");
  const hasMoodleCookies = loadJson(STORAGE_KEYS.COOKIES, []).some((c) => c?.name === "MoodleSession");

  if (moodleStatus) {
    if (hasMoodleCookies || state.fetchedAt) {
      moodleStatus.textContent = state.userEmail || state.technionEmail || "מחובר";
      moodleStatus.classList.add("connected");
    } else {
      moodleStatus.textContent = "לא מחובר";
      moodleStatus.classList.remove("connected");
    }
  }
  if (gsStatus) {
    if (state.gradescopeConnected) {
      gsStatus.textContent = "מחובר";
      gsStatus.classList.add("connected");
    } else {
      gsStatus.textContent = "לא מחובר";
      gsStatus.classList.remove("connected");
    }
  }
  if (gsBtn) {
    gsBtn.textContent = state.gradescopeConnected ? "החלף חשבון" : "התחבר";
  }
}

function closeAccountMenu() {
  const menu = document.getElementById("accountMenu");
  const btn = document.getElementById("openAuthModalBtn");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function setActionButtonsDisabled(disabled) {
  const syncBtn = document.getElementById("syncNowBtn");
  const authBtn = document.getElementById("openAuthModalBtn");
  if (syncBtn) syncBtn.disabled = disabled;
  if (authBtn) authBtn.disabled = disabled;
}

async function applyAuthSuccessResult(authRes, { triggerSync = true } = {}) {
  const provider = authRes.provider === "gradescope" ? "gradescope" : "moodle";

  if (provider === "gradescope") {
    const existingCookies = loadJson(STORAGE_KEYS.COOKIES, []);
    const baseCookies = authRes.cookiesCleared
      ? existingCookies.filter((c) => !String(c?.domain || "").toLowerCase().includes("gradescope.com"))
      : existingCookies;
    const merged = mergeCookieJars(baseCookies, authRes.cookies || []);
    saveJson(STORAGE_KEYS.COOKIES, merged);
    state.gradescopeConnected = true;
    try {
      localStorage.removeItem(STORAGE_KEYS.GS_PROMPT_DISMISSED);
    } catch {
      // ignore
    }
    setGradescopePromptVisible(false);
    updateAccountMenuStatus();

    if (triggerSync) {
      await runSync({ allowAuthPrompt: false });
    }
    return;
  }

  if (authRes.userEmail && authRes.userEmail.includes("@")) {
    state.technionEmail = authRes.userEmail.trim();
    try {
      localStorage.setItem(STORAGE_KEYS.USER_EMAIL, state.technionEmail);
    } catch {
      // ignore
    }
  }

  if (authRes.cookiesCleared) {
    saveJson(STORAGE_KEYS.COOKIES, authRes.cookies || []);
    try {
      localStorage.removeItem(STORAGE_KEYS.CAL_PROP);
      localStorage.removeItem(STORAGE_KEYS.LTI_CACHE);
      localStorage.removeItem(STORAGE_KEYS.CACHE);
      if (!authRes.userEmail) {
        localStorage.removeItem(STORAGE_KEYS.USER_EMAIL);
        state.technionEmail = "";
      }
    } catch {
      // ignore
    }
    state.courses = [];
    state.assignments = [];
    state.fetchedAt = null;
    state.userEmail = authRes.userLabel || authRes.userEmail || "";
  } else {
    const existingCookies = loadJson(STORAGE_KEYS.COOKIES, []);
    const merged = mergeCookieJars(existingCookies, authRes.cookies || []);
    saveJson(STORAGE_KEYS.COOKIES, merged);
    if (authRes.userLabel || authRes.userEmail) {
      state.userEmail = authRes.userLabel || authRes.userEmail;
      const cached = loadJson(STORAGE_KEYS.CACHE, null);
      if (cached && typeof cached === "object") {
        saveJson(STORAGE_KEYS.CACHE, { ...cached, userEmail: state.userEmail });
      }
    }
  }
  updateHeaderStatus();
  updateAccountMenuStatus();

  if (triggerSync) {
    await runSync({ allowAuthPrompt: false, initialSesskey: authRes.sesskey || "" });
  }
}

async function handleInteractiveAuth({
  provider = "moodle",
  clearCookies = false,
  silentFirst = false,
  triggerSync = true
} = {}) {
  if (state.isAuthenticating || state.isSyncing) return { status: "busy" };
  closeAccountMenu();
  state.isAuthenticating = true;
  setActionButtonsDisabled(true);
  const bridge = getDefaultBridge();
  setErrorBanner(false);

  const emailHint = state.technionEmail || (state.userEmail.includes("@") ? state.userEmail : "");
  let authRes;
  if (silentFirst && provider === "moodle") {
    setSyncBanner(true, "מחדש חיבור אוטומטי מול הטכניון...");
  }
  try {
    authRes = await bridge.openAuth({ provider, clearCookies, silentFirst, emailHint });
  } finally {
    if (silentFirst && provider === "moodle") {
      setSyncBanner(false);
    }
    state.isAuthenticating = false;
    setActionButtonsDisabled(false);
  }

  if (!authRes || authRes.status === "cancelled") {
    return { status: "cancelled" };
  }

  if (authRes.status !== "success") {
    setErrorBanner(true, authRes.error || "אירעה שגיאה בהתחברות.");
    return { status: "error" };
  }

  await applyAuthSuccessResult(authRes, { triggerSync });
  return { status: "success" };
}

async function runSync({ allowAuthPrompt = true, initialSesskey = "" } = {}) {
  if (state.isSyncing || state.isAuthenticating) return;
  state.isSyncing = true;
  setErrorBanner(false);
  setActionButtonsDisabled(true);

  const bridge = getDefaultBridge();
  const fetchImpl = createNativeFetch(bridge);
  let cookies = loadJson(STORAGE_KEYS.COOKIES, []);
  const moodleCalProp = localStorage.getItem(STORAGE_KEYS.CAL_PROP) || "";
  const ltiProbeCache = loadJson(STORAGE_KEYS.LTI_CACHE, {});
  const previousAssignments = [...state.assignments];
  let shouldTriggerInteractiveAuth = false;

  const syncExternalLinks = async (syncFn, links, sourceName, cookieSnapshot) => {
    if (!links.length) return { tasks: [], failedCount: 0, failures: [], cookies: [] };
    const results = await Promise.all(
      links.map(async (link) => {
        try {
          const res = await syncFn({ cookies: cookieSnapshot, link, fetchImpl });
          if (res?.warning && (!Array.isArray(res.assignments) || res.assignments.length === 0)) {
            return { ok: false, link, res, reason: String(res.warning) };
          }
          return { ok: true, link, res, reason: "" };
        } catch (err) {
          const code = err?.code ? String(err.code) : "";
          const msg = err?.message ? String(err.message) : "";
          const reason = code && msg && !msg.includes(code)
            ? `${code}: ${msg}`
            : (code || msg || "UNKNOWN");
          return { ok: false, link, res: { assignments: [], cookies: [] }, reason };
        }
      })
    );
    const tasks = [];
    const seenTaskIds = new Set();
    let failedCount = 0;
    const failures = [];
    let collectedCookies = [];

    const pushUnique = (t) => {
      if (isExcludedClientTask(t)) return;
      const tid = t?.id ? String(t.id) : "";
      if (tid && seenTaskIds.has(tid)) return;
      if (tid) seenTaskIds.add(tid);
      tasks.push(t);
    };

    for (const item of results) {
      if (item.ok) {
        if (Array.isArray(item.res?.assignments)) {
          for (const t of item.res.assignments) pushUnique(t);
        }
        if (Array.isArray(item.res?.cookies) && item.res.cookies.length > 0) {
          collectedCookies = mergeCookieJars(collectedCookies, item.res.cookies);
        }
      } else {
        failedCount += 1;
        if (item.reason) failures.push(item.reason);
        const linkCourseKey = String(item.link?.course_key || "");
        for (const cachedTask of previousAssignments) {
          if (
            cachedTask.source === sourceName &&
            (!linkCourseKey || String(cachedTask.course_key || "") === linkCourseKey)
          ) {
            pushUnique(cachedTask);
          }
        }
      }
    }
    return { tasks, failedCount, failures, cookies: collectedCookies };
  };

  const syncDirectGradescope = async (moodleCoursesList, cookieSnapshot) => {
    try {
      const res = await executeDirectGradescopeSync({
        cookies: cookieSnapshot,
        moodleCourses: moodleCoursesList,
        fetchImpl
      });
      return {
        ok: true,
        authRequired: Boolean(res.authRequired),
        tasks: (res.assignments || []).filter((t) => !isExcludedClientTask(t)),
        courses: Array.isArray(res.courses) ? res.courses : [],
        cookies: Array.isArray(res.cookies) ? res.cookies : [],
        reason: ""
      };
    } catch (err) {
      const code = err?.code ? String(err.code) : "";
      const msg = err?.message ? String(err.message) : "";
      const reason = code && msg && !msg.includes(code)
        ? `${code}: ${msg}`
        : (code || msg || "UNKNOWN");
      const cachedGsTasks = previousAssignments.filter((t) => t.source === "Gradescope" && !isExcludedClientTask(t));
      return {
        ok: false,
        authRequired: false,
        tasks: cachedGsTasks,
        courses: [],
        cookies: [],
        reason
      };
    }
  };

  let overlappedWwPromise = null;
  let overlappedGsPromise = null;

  try {
    setSyncBanner(true, "מסנכרן מטלות וקורסים מול Moodle...");
    const moodleData = await executeMoodleSync({
      cookies,
      includeClosed: true,
      email: state.technionEmail || (state.userEmail.includes("@") ? state.userEmail : ""),
      moodleCalProp,
      cachedCourses: state.courses,
      cachedAssignments: previousAssignments,
      ltiProbeCache,
      initialSesskey,
      discoverGradescopeLti: false,
      onExternalLinksReady: ({ courses: readyCourses, webworkLinks: readyWw, cookies: readyCookies }) => {
        const snapshot = readyCookies || cookies;
        if ((readyWw?.length || 0) > 0) {
          overlappedWwPromise = syncExternalLinks(executeWebworkSync, readyWw, "WeBWorK", snapshot);
        }
        overlappedGsPromise = syncDirectGradescope(readyCourses || state.courses, snapshot);
      },
      fetchImpl
    });

    cookies = mergeCookieJars(cookies, moodleData.cookies || []);
    saveJson(STORAGE_KEYS.COOKIES, cookies);
    if (moodleData.moodleCalProp) {
      try {
        localStorage.setItem(STORAGE_KEYS.CAL_PROP, moodleData.moodleCalProp);
      } catch {
        // ignore storage error
      }
    }
    if (moodleData.ltiProbeCache && typeof moodleData.ltiProbeCache === "object") {
      saveJson(STORAGE_KEYS.LTI_CACHE, moodleData.ltiProbeCache);
    }

    if (Array.isArray(moodleData.courses) && moodleData.courses.length > 0) {
      state.courses = moodleData.courses;
    }
    const moodleTasks = (moodleData.assignments || []).filter(t => !isExcludedClientTask(t));

    if (moodleData.authExpired) {
      const expiredErr = new Error("SESSION_EXPIRED");
      expiredErr.statusCode = 401;
      throw expiredErr;
    }

    const hadCachedTasks = previousAssignments.length > 0;
    const wwLinks = moodleData.webworkLinks || [];

    if (!hadCachedTasks) {
      state.assignments = [...moodleTasks];
      applyCoursePrefsToSelection();
      renderDashboard();
    }

    const externalLabels = [
      wwLinks.length > 0 ? `WeBWorK (${wwLinks.length})` : "",
      "Gradescope"
    ].filter(Boolean).join(" ו-");
    setSyncBanner(true, `טוען מטלות וציונים מ-${externalLabels}...`);

    const [wwRes, gsRes] = await Promise.all([
      overlappedWwPromise || (wwLinks.length > 0
        ? syncExternalLinks(executeWebworkSync, wwLinks, "WeBWorK", cookies)
        : Promise.resolve({ tasks: [], failedCount: 0, failures: [], cookies: [] })),
      overlappedGsPromise || syncDirectGradescope(state.courses, cookies)
    ]);

    cookies = mergeCookieJars(cookies, [...(wwRes.cookies || []), ...(gsRes.cookies || [])]);
    saveJson(STORAGE_KEYS.COOKIES, cookies);

    if (gsRes.authRequired) {
      state.gradescopeConnected = false;
      setGradescopePromptVisible(true);
    } else if (gsRes.ok) {
      state.gradescopeConnected = true;
      setGradescopePromptVisible(false);
    }

    // Add any standalone current-term Gradescope courses not already in Moodle courses
    if (Array.isArray(gsRes.courses) && gsRes.courses.length > 0) {
      const existingKeys = new Set(state.courses.map((c) => String(c.course_key || c.id)));
      for (const gc of gsRes.courses) {
        if (!existingKeys.has(String(gc.course_key))) {
          existingKeys.add(String(gc.course_key));
          state.courses.push(gc);
        }
      }
    }

    state.assignments = [...moodleTasks, ...wwRes.tasks, ...gsRes.tasks];

    let partialWarning = "";
    const failedParts = [];
    if (wwRes.failedCount > 0) {
      const detail = wwRes.failures[0] ? ` (${wwRes.failures[0]})` : "";
      failedParts.push(`WeBWorK${detail}`);
    }
    if (!gsRes.ok && !gsRes.authRequired) {
      const detail = gsRes.reason ? ` (${gsRes.reason})` : "";
      failedParts.push(`Gradescope${detail}`);
    }
    if (failedParts.length > 0) {
      partialWarning = `שגיאה בסנכרון ${failedParts.join(" | ")} — מוצגים נתונים שמורים.`;
    }

    state.fetchedAt = new Date().toISOString();
    saveJson(STORAGE_KEYS.CACHE, {
      courses: state.courses,
      assignments: state.assignments,
      fetchedAt: state.fetchedAt,
      userEmail: state.userEmail,
      gradescopeConnected: state.gradescopeConnected
    });

    updateHeaderStatus();
    updateAccountMenuStatus();
    applyCoursePrefsToSelection();
    renderDashboard();
    if (partialWarning) {
      setErrorBanner(true, partialWarning);
    }
  } catch (err) {
    if (err?.statusCode === 401 || err?.message === "SESSION_EXPIRED") {
      if (allowAuthPrompt) {
        shouldTriggerInteractiveAuth = true;
      } else {
        setErrorBanner(true, "פג תוקף ההתחברות למודל. נסה להתחבר מחדש.");
      }
    } else {
      setErrorBanner(true, formatSyncError(err));
    }
  } finally {
    setSyncBanner(false);
    setActionButtonsDisabled(false);
    state.isSyncing = false;
  }

  if (shouldTriggerInteractiveAuth) {
    await handleInteractiveAuth({ provider: "moodle", silentFirst: true, triggerSync: true });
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

// --- Android Back Button Hook ---

window.__handleAndroidBack = () => {
  const accountMenu = document.getElementById("accountMenu");
  if (accountMenu && !accountMenu.hidden) {
    closeAccountMenu();
    return true;
  }

  const courseFilterMenu = document.getElementById("courseFilterMenu");
  const courseFilterBtn = document.getElementById("courseFilterBtn");
  if (courseFilterMenu && !courseFilterMenu.hidden) {
    courseFilterMenu.hidden = true;
    if (courseFilterBtn) courseFilterBtn.setAttribute("aria-expanded", "false");
    return true;
  }

  const compactSelectsRow = document.getElementById("compactSelectsRow");
  const mobileFiltersToggleBtn = document.getElementById("mobileFiltersToggleBtn");
  if (compactSelectsRow && compactSelectsRow.getAttribute("data-mobile-open") === "true") {
    compactSelectsRow.setAttribute("data-mobile-open", "false");
    if (mobileFiltersToggleBtn) mobileFiltersToggleBtn.setAttribute("aria-expanded", "false");
    return true;
  }

  return false;
};

// --- Event Listeners & Initialization ---

function bindEvents() {
  document.getElementById("syncNowBtn").addEventListener("click", () => runSync());
  document.getElementById("themeToggleBtn").addEventListener("click", () => toggleTheme());

  const accountBtn = document.getElementById("openAuthModalBtn");
  const accountMenu = document.getElementById("accountMenu");
  const accountMenuWrap = document.getElementById("accountMenuWrap");
  if (accountBtn && accountMenu) {
    accountBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const willOpen = accountMenu.hidden;
      if (willOpen) updateAccountMenuStatus();
      accountMenu.hidden = !willOpen;
      accountBtn.setAttribute("aria-expanded", String(willOpen));
    });
    document.addEventListener("click", (ev) => {
      if (accountMenuWrap && !accountMenuWrap.contains(ev.target)) {
        closeAccountMenu();
      }
    });
  }

  document.getElementById("moodleLoginMenuBtn")?.addEventListener("click", () => {
    handleInteractiveAuth({ provider: "moodle", silentFirst: false, triggerSync: true });
  });
  document.getElementById("gradescopeLoginMenuBtn")?.addEventListener("click", () => {
    handleInteractiveAuth({ provider: "gradescope", triggerSync: true });
  });
  document.getElementById("connectGradescopeBannerBtn")?.addEventListener("click", () => {
    try {
      localStorage.removeItem(STORAGE_KEYS.GS_PROMPT_DISMISSED);
    } catch {
      // ignore
    }
    handleInteractiveAuth({ provider: "gradescope", triggerSync: true });
  });
  document.getElementById("dismissGradescopeBannerBtn")?.addEventListener("click", () => {
    try {
      localStorage.setItem(STORAGE_KEYS.GS_PROMPT_DISMISSED, "1");
    } catch {
      // ignore
    }
    setGradescopePromptVisible(false);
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

  state.technionEmail = localStorage.getItem(STORAGE_KEYS.USER_EMAIL) || "";
  const cached = loadJson(STORAGE_KEYS.CACHE, null);
  if (cached && Array.isArray(cached.assignments) && cached.assignments.length > 0) {
    state.courses = cached.courses || [];
    state.assignments = cached.assignments.filter(t => !isExcludedClientTask(t));
    state.fetchedAt = cached.fetchedAt || null;
    state.userEmail = cached.userEmail || "";
    state.gradescopeConnected = Boolean(cached.gradescopeConnected);
    updateHeaderStatus();
    applyCoursePrefsToSelection();
    renderDashboard();
  }
  updateAccountMenuStatus();

  const bridge = getDefaultBridge();
  if (typeof bridge.consumePendingAuth === "function") {
    bridge.consumePendingAuth().then((pending) => {
      if (pending && pending.status === "success") {
        applyAuthSuccessResult(pending, { triggerSync: true });
      }
    }).catch(() => {});
  }
}

initApp();
