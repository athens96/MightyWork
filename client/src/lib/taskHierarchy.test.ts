import { describe, expect, it } from "vitest";
import type { Task } from "../types";
import { buildTaskHierarchy, flattenTaskHierarchy, parentOptions } from "./taskHierarchy";
import { readTaskView, taskViewFilters, taskViewParams } from "./taskView";
import { buildInverseTaskPatch } from "./undoToast";

const item = (id: string, parent_id: string | null = null, done = false) => ({
  id, parent_id, title: id, number: Number(id), project_id: "p", stage: done ? "done" : "todo",
}) as Task;

const tasks = [item("1"), item("2", "1"), item("3", "2"), item("4", "1", true), item("5")];

describe("일감 상하위 구조", () => {
  it("검색에서 제외된 조상도 경로로 표시하고 진척은 모든 하위 일감 기준으로 센다", () => {
    const tree = buildTaskHierarchy(tasks, [tasks[2]]);
    const rows = flattenTaskHierarchy(tree, new Set());
    expect(rows.map((r) => [r.task.id, r.depth, r.matched])).toEqual([["1", 0, false], ["2", 1, false], ["3", 2, true]]);
    expect(rows[0]).toMatchObject({ total: 3, done: 1, matchedBelow: 1 });
    expect(rows[1]).toMatchObject({ total: 1, done: 0, matchedBelow: 1 });
    expect(flattenTaskHierarchy(tree, new Set(["2"])).map((r) => r.task.id)).toEqual(["1", "2"]);
  });
  it("같은 상위 일감의 하위 작업은 현재 정렬을 따르고 각 일감을 한 번만 표시한다", () => {
    const rows = flattenTaskHierarchy(buildTaskHierarchy(tasks, [...tasks].reverse()), new Set());
    expect(rows.map((r) => r.task.id)).toEqual(["5", "1", "4", "2", "3"]);
    expect(rows[1].matchedBelow).toBe(3);
  });
  it("누락된 부모, 자기 참조, 잘못된 순환을 만나도 멈추지 않는다", () => {
    const damaged = [item("1", "2"), item("2", "1"), item("3", "3"), item("4", "unknown")];
    const tree = buildTaskHierarchy(damaged, damaged);
    const rows = flattenTaskHierarchy(tree, new Set());
    expect(rows.map((r) => r.task.id).sort()).toEqual(["1", "2", "3", "4"]);
    expect(rows.filter((r) => r.depth === 0)).toHaveLength(3);
  });
  it("매우 깊은 구조도 스택 오버플로 없이 처리한다", () => {
    const long = Array.from({ length: 12000 }, (_, i) => item(String(i), i ? String(i - 1) : null));
    const rows = flattenTaskHierarchy(buildTaskHierarchy(long, [long.at(-1)!]), new Set());
    expect(rows[0].total).toBe(11999);
    expect(rows.at(-1)?.depth).toBe(11999);
  });
  it("상위 일감 후보에서 자신·자손·다른 프로젝트를 제외하고 연결을 되돌릴 수 있다", () => {
    const others: Task[] = [...tasks, { ...item("6"), project_id: "q" }];
    expect(parentOptions(others, tasks[1]).map((t) => t.id)).toEqual(["1", "4", "5"]);
    expect(buildInverseTaskPatch(tasks[1], { parent_id: "5" })).toEqual({ parent_id: "1" });
    expect(buildInverseTaskPatch(tasks[4], { parent_id: "1" })).toEqual({ parent_id: null });
  });
  it("리스트에 저장하고 복원하되 보드에는 계층 그룹을 적용하지 않는다", () => {
    const view = readTaskView(new URLSearchParams("view=list&group=hierarchy&done=hide&q=기획"));
    const filters = taskViewFilters(view);
    expect(filters.group).toBe("hierarchy");
    expect(readTaskView(taskViewParams({ layout: "list", filters })).hierarchy).toBe(true);
    expect(readTaskView(taskViewParams({ layout: "board", filters })).hierarchy).toBe(false);
  });
});
