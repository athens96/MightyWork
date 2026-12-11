import { describe, expect, it } from "vitest";
import { applyBarDrag, buildTimelineRows, computeDependencyPath } from "./timelineUtils";
import type { Milestone, Task, User } from "../types";

describe("timelineUtils", () => {
  it("moves and resizes task bars while keeping start <= due", () => {
    expect(applyBarDrag("2026-04-01", "2026-04-05", "move", 3)).toEqual({
      start_date: "2026-04-04",
      due_date: "2026-04-08",
    });
    expect(applyBarDrag("2026-04-01", "2026-04-05", "resize-start", 10)).toEqual({
      start_date: "2026-04-05",
      due_date: "2026-04-05",
    });
    expect(applyBarDrag("2026-04-01", "2026-04-05", "resize-end", -10)).toEqual({
      start_date: "2026-04-01",
      due_date: "2026-04-01",
    });
  });

  it("groups rows by milestone/assignee and collapses selected groups", () => {
    const tasks = [
      { id: "t1", milestone_id: "m1", assignee_id: "u1" },
      { id: "t2", milestone_id: null, assignee_id: "u1" },
    ] as Task[];
    const milestones = [{ id: "m1", name: "베타 출시" }] as Milestone[];
    const users = new Map<string, User>([["u1", { id: "u1", name: "영수", email: "y@a.com" } as User]]);

    const collapsed = new Set(["m1"]);
    const rows = buildTimelineRows(tasks, "milestone", milestones, users, collapsed);
    expect(rows.map((r) => (r.kind === "group" ? `G:${r.label}:${r.collapsed}` : `T:${r.task.id}`))).toEqual([
      "G:베타 출시:true",
      "G:마일스톤 미지정:false",
      "T:t2",
    ]);
  });

  it("generates orthogonal SVG paths for forward and backward dependencies", () => {
    expect(computeDependencyPath(100, 20, 200, 60)).toBe("M 100 20 L 150 20 L 150 60 L 200 60");
    expect(computeDependencyPath(200, 20, 100, 60)).toContain("M 200 20 L 212 20");
  });
});
