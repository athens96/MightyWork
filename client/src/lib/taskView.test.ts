import { describe, expect, it } from "vitest";
import type { CustomFieldDef, Task } from "../types";
import { isSavedView, readTaskView, selectTaskView, shareTaskPath, taskViewFilters, taskViewParams } from "./taskView";

const fields: CustomFieldDef[] = [{ id: "a", key: "area", kind: "select", name: "영역", options: ["웹", "앱"] }];
const task = (number: number, overrides: Partial<Task> = {}): Task => ({
  id: String(number), number, project_id: "p", title: "동기화", description: "", tags: ["버그"],
  version: null, milestone_id: null, parent_id: null, cycle_id: null, assignee_id: null, created_by: "me",
  stage: "todo", priority: "medium", created_at: "", updated_at: "", start_date: null, due_date: null,
  estimate: null, checklist: [], comment_count: 0, subtask_count: 0, subtask_done: 0, ...overrides,
});
const tasks = [
  task(1, { due_date: "2026-12-29", blocked_by_count: 1, priority: "high", assignee_id: "me" }),
  task(2, { due_date: "2026-12-30", stage: "review", custom_values: { area: "웹" } }),
  task(3, { due_date: "2026-12-30", stage: "done", blocked_by_count: 1 }),
  task(4, { watcher_ids: ["me"], priority: "urgent" }),
  task(5, { due_date: "2027-01-05", created_by: "other", stage: "qa" }),
  task(6, { due_date: "2027-01-06", assignee_id: "me", stage: "qa" }),
];
function select(query: string, me = "me") {
  const view = readTaskView(new URLSearchParams(query), fields);
  return selectTaskView(tasks, view, "MW", me, "2026-12-30");
}
const numbers = (q: string) => select(q).visible.map((t) => t.number);

describe("일감 보기", () => {
  it("선택 필드와 완료 월별 묶음을 다른 기본값에서도 정확히 복원한다", () => {
    const view = readTaskView(new URLSearchParams("view=list&cf_area=웹&done=monthly&q=동기화&by=reported&other=no"), fields);
    const filters = taskViewFilters(view);
    expect(filters).toEqual({ cf_area: "웹", done: "monthly", q: "동기화", by: "reported" });
    const restored = readTaskView(taskViewParams({ layout: view.layout, filters }), fields, "hide");
    expect(restored).toEqual(view);
    expect(selectTaskView(tasks, restored, "MW", "me", "2026-12-30").visible).toEqual([tasks[1]]);
  });
  it("잘못된 보기·단계·마감 값은 기본값으로 복원한다", () => {
    const view = readTaskView(new URLSearchParams("view=bad&sg=bad&due=weird&done=invalid&sort=no&cf_x=1"));
    expect(view).toMatchObject({ layout: "board", stageGroup: "", dueFilter: "", sort: "number", doneMode: "monthly", custom: [] });
  });
  it("열린 일감만 기한과 차단 개수에 포함하고, 나머지 조건은 유지한다", () => {
    expect(select("").attention).toEqual({ today: 1, overdue: 1, blocked: 1 });
    expect(select("blocked=1").attention).toEqual({ today: 0, overdue: 1, blocked: 1 });
    expect(select("due=today").attention).toEqual({ today: 1, overdue: 1, blocked: 0 });
    expect(numbers("due=today")).toEqual([2]);
    expect(numbers("due=overdue&blocked=1")).toEqual([1]);
    expect(numbers("due=soon")).toEqual([1, 2]);
    expect(numbers("due=next7")).toEqual([2, 5]);
    expect(numbers("due=none")).toEqual([4]);
  });
  it("정렬할 때 마감 없는 일감은 마지막이며 동률은 번호순이다", () => {
    expect(numbers("sort=due")).toEqual([1, 2, 3, 5, 6, 4]);
    expect(numbers("sort=priority&sg=open")).toEqual([4, 1, 2, 5, 6]);
    expect(numbers("by=watching")).toEqual([4]);
    expect(numbers("sg=review_qa&assignee=none&by=reported")).toEqual([2]);
    expect(numbers("sg=qa&assignee=me")).toEqual([6]);
    expect(numbers("cf_area=none&q=MW-1")).toEqual([1]);
    expect(select("by=watching", "other").visible).toHaveLength(0);
  });
  it("완료 숨김은 내보낼 목록에도 적용하지만 명시적 완료 필터가 우선한다", () => {
    const hidden = select("done=hide");
    expect(hidden.visible).toHaveLength(5);
    expect(hidden.hiddenDoneCount).toBe(1);
    expect(hidden.stageCounts.done).toBe(1);
    expect(numbers("done=hide&sg=done")).toEqual([3]);
  });
});

describe("일감 화면 공유", () => {
  it("받는 사람의 표시 설정이 달라도 선택한 날짜와 유효 필터만 전달한다", () => {
    const source = readTaskView(new URLSearchParams("view=calendar&cf_area=웹&q=점검+담당&bad=ignored"), fields, "hide");
    const relative = shareTaskPath("p", source, "2026-12-31");
    const url = new URL(relative, "https://example.test");
    expect(url.pathname).toBe("/projects/p/tasks");
    expect(url.searchParams.has("bad")).toBe(false);
    expect(readTaskView(url.searchParams, fields, "all")).toEqual({ ...source, day: "2026-12-31" });
  });
  it("저장된 달력의 날짜가 있으면 오늘 날짜로 바꾸지 않는다", () => {
    const view = readTaskView(new URLSearchParams("view=calendar&day=2027-02-28&sg=open&done=all"));
    expect(shareTaskPath("p", view, "2026-12-13")).toContain("day=2027-02-28");
    expect(isSavedView(view, { layout: "calendar", filters: { done: "all", day: "2027-02-28", sg: "open" } })).toBe(true);
    expect(isSavedView(view, { layout: "list", filters: { done: "all", day: "2027-02-28", sg: "open" } })).toBe(false);
  });
});
