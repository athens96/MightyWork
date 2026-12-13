import type { CustomFieldDef, PipelineStage, Priority, SavedView, Task } from "../types";
import { matchesQuickQuery, matchesStageGroup, type DoneDisplayMode, type GroupBy, type StageGroupKey } from "./taskGrouping";
import { calendarDay } from "./taskCalendar";
import { addDays } from "./timelineUtils";

export const DONE_MODES: readonly DoneDisplayMode[] = ["version", "monthly", "recent7", "hide", "all"];
const GROUPS: readonly GroupBy[] = ["none", "stage", "priority", "version", "assignee", "milestone", "cycle"];
const STAGE_GROUPS: readonly StageGroupKey[] = ["open", "in_progress", "review_qa", "todo_backlog", "done", "backlog", "todo", "review", "qa"];
const LAYOUTS: readonly SavedView["layout"][] = ["board", "list", "timeline", "calendar"];
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
export const DUE_LABELS = {
  overdue: "마감 지남",
  today: "오늘 마감",
  next7: "오늘부터 7일 이내",
  soon: "마감 임박 (2일 이내·지연 포함)",
  has_due: "마감일 있음",
  none: "마감일 미지정",
};

function choice<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.find((candidate) => candidate === value) ?? fallback;
}

/** URL, 저장된 뷰, 위키가 같은 필터와 기본값을 사용한다. */
export function readTaskView(params: URLSearchParams, fields: CustomFieldDef[] = [], defaultDone: DoneDisplayMode = "monthly") {
  const value = (key: string) => params.get(key) ?? "";
  const layout = choice(value("view"), LAYOUTS, "board");
  const stageGroup = choice(value("sg"), STAGE_GROUPS, "");
  const done = choice(value("done"), DONE_MODES, defaultDone);
  const custom = fields.flatMap(({ kind, key }) => {
    const filter = value(`cf_${key}`);
    return kind === "select" && filter ? [{ key, filter }] : [];
  });
  return {
    layout,
    hierarchy: layout === "list" && value("group") === "hierarchy",
    day: calendarDay(value("day")),
    assignee: value("assignee") || "all",
    priority: choice(value("priority"), Object.keys(PRIORITY_RANK) as Priority[], ""),
    tag: value("tag"),
    dueFilter: choice(value("due"), Object.keys(DUE_LABELS) as (keyof typeof DUE_LABELS)[], ""),
    blocked: value("blocked") === "1",
    involvement: choice(value("by"), ["watching", "reported"], ""),
    cycleFilter: value("cycle"),
    milestoneFilter: value("milestone"),
    versionFilter: value("ver"),
    sort: choice(value("sort"), ["number", "updated", "priority", "due"], "number"),
    quickQuery: value("q"),
    stageGroup,
    doneMode: stageGroup === "done" && done === "hide" ? "all" as const : done,
    group: choice(value("group"), GROUPS, ""),
    custom,
  };
}

export type TaskView = ReturnType<typeof readTaskView>;

export function taskViewFilters(view: TaskView): Record<string, string> {
  const filters: Record<string, string> = {
    assignee: view.assignee === "all" ? "" : view.assignee,
    priority: view.priority,
    tag: view.tag,
    due: view.dueFilter,
    blocked: view.blocked ? "1" : "",
    by: view.involvement,
    cycle: view.cycleFilter,
    milestone: view.milestoneFilter,
    ver: view.versionFilter,
    sort: view.sort === "number" ? "" : view.sort,
    q: view.quickQuery,
    sg: view.stageGroup,
    done: view.doneMode,
    group: view.hierarchy ? "hierarchy" : view.group,
    day: view.layout === "calendar" ? view.day : "",
  };
  for (const { key, filter } of view.custom) filters[`cf_${key}`] = filter;
  return Object.fromEntries(Object.entries(filters).filter(([, val]) => val !== ""));
}

export function taskViewParams({ layout, filters }: Pick<SavedView, "layout" | "filters">): URLSearchParams {
  const params = new URLSearchParams();
  if (layout !== "board") params.set("view", layout);
  for (const [key, val] of Object.entries(filters)) {
    if (key !== "view" && typeof val === "string" && val) params.set(key, val);
  }
  return params;
}

/** 화면에 반영된 설정만 전달한다. 로컬 완료 표시 설정과 선택일도 주소에 붙인다. */
export function shareTaskPath(projectId: string, view: TaskView, today: string) {
  const filters = taskViewFilters(view);
  if (view.layout === "calendar" && !filters.day) filters.day = today;
  const params = taskViewParams({ layout: view.layout, filters });
  return `/projects/${encodeURIComponent(projectId)}/tasks?${params.toString()}`;
}

export function isSavedView(view: TaskView, saved: Pick<SavedView, "layout" | "filters">) {
  if (view.layout !== saved.layout) return false;
  const current = taskViewFilters(view);
  return Object.keys(current).length === Object.keys(saved.filters).length &&
    Object.entries(current).every(([key, value]) => saved.filters[key] === value);
}

function matchesOptionalId(actual: string | null, wanted: string): boolean {
  return !wanted || (wanted === "none" ? !actual : actual === wanted);
}

function matchesDue(task: Task, due: TaskView["dueFilter"], today: string, cutoff: string): boolean {
  if (!due) return true;
  if (due === "none") return !task.due_date;
  if (due === "has_due") return !!task.due_date;
  if (task.stage === "done" || !task.due_date) return false;
  if (due === "overdue") return task.due_date < today;
  if (due === "today") return task.due_date === today;
  return task.due_date <= cutoff && (due === "soon" || task.due_date >= today);
}

/** 단계·마감·차단 수치는 자기 조건만 빼고 센다. 다른 필터는 그대로 유지한다. */
export function selectTaskView(tasks: Task[], view: TaskView, projectKey: string, meId: string | undefined, today: string) {
  const stageCounts: Record<PipelineStage, number> = { backlog: 0, todo: 0, in_progress: 0, review: 0, qa: 0, done: 0 };
  const attention = { today: 0, overdue: 0, blocked: 0 };
  const cutoff = addDays(today, view.dueFilter === "next7" ? 6 : 2);
  const visible: Task[] = [];
  let hiddenDoneCount = 0;
  for (const t of tasks) {
    if (view.assignee === "me" ? !meId || t.assignee_id !== meId :
      view.assignee !== "all" && !matchesOptionalId(t.assignee_id, view.assignee)) continue;
    if (view.involvement === "watching" && (!meId || !t.watcher_ids?.includes(meId))) continue;
    if (view.involvement === "reported" && (!meId || t.created_by !== meId)) continue;
    if (view.priority && t.priority !== view.priority) continue;
    if (view.tag && !t.tags.includes(view.tag)) continue;
    if (!matchesOptionalId(t.cycle_id, view.cycleFilter) || !matchesOptionalId(t.milestone_id, view.milestoneFilter)
      || !matchesOptionalId(t.version, view.versionFilter)) continue;
    if (!view.custom.every(({ key, filter }) => matchesOptionalId(String(t.custom_values?.[key] ?? ""), filter))) continue;
    if (view.quickQuery && !matchesQuickQuery(t, projectKey, view.quickQuery)) continue;
    const blocked = t.stage !== "done" && (t.blocked_by_count ?? 0) > 0;
    const dueMatch = matchesDue(t, view.dueFilter, today, cutoff);
    const stageMatch = matchesStageGroup(t.stage, view.stageGroup);
    if (stageMatch && dueMatch && blocked) attention.blocked++;
    if (view.blocked && !blocked) continue;
    if (stageMatch && t.stage !== "done" && t.due_date) {
      if (t.due_date === today) attention.today++;
      if (t.due_date < today) attention.overdue++;
    }
    if (!dueMatch) continue;
    stageCounts[t.stage]++;
    if (!stageMatch) continue;
    if (t.stage === "done" && view.doneMode === "hide") hiddenDoneCount++;
    else visible.push(t);
  }
  visible.sort((a, b) => {
    const byNumber = a.number - b.number;
    if (view.sort === "updated") return b.updated_at.localeCompare(a.updated_at) || byNumber;
    if (view.sort === "priority") return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || byNumber;
    if (view.sort === "due") {
      if (!a.due_date || !b.due_date) return Number(!!b.due_date) - Number(!!a.due_date) || byNumber;
      return a.due_date.localeCompare(b.due_date) || byNumber;
    }
    return byNumber;
  });
  return { visible, stageCounts, attention, hiddenDoneCount };
}
