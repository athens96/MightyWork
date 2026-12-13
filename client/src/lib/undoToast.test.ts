import { describe, expect, it } from "vitest";
import type { Task } from "../types";
import { buildInverseTaskPatch, bulkInverse, canUndoTask, describeTaskPatch, nextMondayYmd, offsetLocalYmd } from "./undoToast";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    project_id: "p1",
    number: 46,
    title: "테스트 일감",
    description: "",
    stage: "todo",
    priority: "medium",
    parent_id: null,
    cycle_id: null,
    milestone_id: null,
    version: "v0.1.0",
    assignee_id: "u1",
    tags: ["ux", "board"],
    start_date: null,
    due_date: "2026-12-15",
    estimate: null,
    checklist: [],
    comment_count: 0,
    subtask_count: 0,
    subtask_done: 0,
    created_by: "u1",
    created_at: "2026-12-11T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
    ...overrides,
  };
}

describe("buildInverseTaskPatch", () => {
  it("builds inverse patch only for fields that actually changed", () => {
    const prev = makeTask();
    expect(buildInverseTaskPatch(prev, { stage: "in_progress", priority: "medium" })).toEqual({
      stage: "todo",
    });
    expect(buildInverseTaskPatch(prev, { tags: ["ux", "board", "linear"] })).toEqual({
      tags: ["ux", "board"],
    });
    expect(buildInverseTaskPatch(prev, { assignee_id: null, version: null })).toEqual({
      assignee_id: "u1",
      version: "v0.1.0",
    });
  });

  it("returns null when no field changed", () => {
    const prev = makeTask();
    expect(buildInverseTaskPatch(prev, { stage: "todo", tags: ["ux", "board"] })).toBeNull();
  });
});

describe("describeTaskPatch", () => {
  it("formats clear Korean toast descriptions", () => {
    expect(
      describeTaskPatch("MW-46", { stage: "done" }, { stages: [{ key: "done", label: "완료" }] }),
    ).toBe("MW-46 → '완료' 단계로 이동했습니다");
    expect(describeTaskPatch("MW-46", { priority: "urgent" })).toBe("MW-46 우선순위를 '긴급'(으)로 변경했습니다");
    expect(describeTaskPatch("MW-46", { assignee_id: null })).toBe("MW-46 담당자 지정을 해제했습니다");
    expect(describeTaskPatch("MW-46", { due_date: "2026-12-20" })).toBe("MW-46 마감일을 2026-12-20(으)로 변경했습니다");
  });
});

describe("date helpers", () => {
  it("computes local offset and next Monday reliably", () => {
    // 2026-12-11 is Friday
    const fri = new Date(2026, 11, 11);
    expect(offsetLocalYmd(0, fri)).toBe("2026-12-11");
    expect(offsetLocalYmd(1, fri)).toBe("2026-12-12");
    expect(nextMondayYmd(fri)).toBe("2026-12-14");
  });
});

describe("일괄 편집 실행 취소", () => {
  it("마감일만 변경했다면 다른 사람이 바꾼 단계와 담당자는 유지한다", () => {
    const before = makeTask();
    const after = makeTask({ due_date: null });
    const inverse = bulkInverse(before, after, { due_date: null });
    expect(inverse).toEqual({ due_date: before.due_date });
    expect(canUndoTask(after, { ...after, stage: "qa", assignee_id: "b" }, inverse!)).toBe(true);
    expect(canUndoTask(after, { ...after, due_date: "2027-02-04" }, inverse!)).toBe(false);
  });
  it("전송한 필드만 복원하고 실제로 달라진 값이 없다면 취소를 만들지 않는다", () => {
    const before = makeTask();
    const after = makeTask({ priority: "high", tags: ["ux", "board", "기획"], version: "v2" });
    expect(bulkInverse(before, after, { add_tags: ["기획"] })).toEqual({ tags: before.tags });
    expect(bulkInverse(before, after, { priority: "high" })).toEqual({ priority: "medium" });
    expect(bulkInverse(before, after, { assignee_id: "u1" })).toBeNull();
    expect(canUndoTask(after, undefined, { priority: "medium" })).toBe(false);
  });
});
