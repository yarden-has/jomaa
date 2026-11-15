/**
 * Extensible rule-based task exclusion engine.
 * Each rule specifies an `id`, `description`, and a `matches(task)` predicate.
 * If any rule returns `true`, the task is excluded from the dashboard response.
 */
export const TASK_EXCLUSION_RULES = [
  {
    id: "exclude-zoom-module",
    description: "Never display Zoom meeting calendar events as assignments",
    matches(task) {
      return String(task?.module || "").trim().toLowerCase() === "zoom";
    }
  },
  {
    id: "exclude-miluim",
    description: "Never display tasks/forms regarding reserve duty (מילואים / miluim)",
    matches(task) {
      const combined = [
        task?.title,
        task?.raw_status,
        task?.event_name
      ]
        .filter(Boolean)
        .join(" ");
      return /מילואים|מלואים|miluim|reserve\s+duty/i.test(combined);
    }
  },
  {
    id: "exclude-sandbox",
    description: "Hide Sandbox practice/demo tasks (e.g., Gradescope Sandbox)",
    matches(task) {
      return /\bsandbox\b/i.test(String(task?.title || ""));
    }
  }
];

export function shouldExcludeTask(task, rules = TASK_EXCLUSION_RULES) {
  if (!task || typeof task !== "object") return true;
  return rules.some((rule) => {
    try {
      return Boolean(rule.matches(task));
    } catch {
      return false;
    }
  });
}

export function filterExcludedTasks(tasks = [], rules = TASK_EXCLUSION_RULES) {
  if (!Array.isArray(tasks)) return [];
  return tasks.filter((task) => !shouldExcludeTask(task, rules));
}
