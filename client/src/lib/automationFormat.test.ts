import { describe, expect, it } from "vitest";
import { formatAutomationSummary, formatRecurringSchedule } from "./automationFormat";

describe("automationFormat", () => {
  it("formats recurring schedules cleanly", () => {
    expect(formatRecurringSchedule({ frequency: "daily", interval: 1, day_of_week: null, day_of_month: null })).toBe("매일");
    expect(formatRecurringSchedule({ frequency: "weekly", interval: 2, day_of_week: 0, day_of_month: null })).toBe("2주마다 월요일");
    expect(formatRecurringSchedule({ frequency: "monthly", interval: 1, day_of_week: null, day_of_month: 15 })).toBe("매월 15일");
  });

  it("formats If-Then automation summaries", () => {
    const users = new Map([["u1", "영수"]]);
    expect(
      formatAutomationSummary(
        { trigger: "all_subtasks_done", trigger_value: null, action: "move_stage", action_value: "review" },
        users,
      ),
    ).toBe("IF 하위 일감 전원 완료 시 → THEN 단계 → 코드 리뷰");
    expect(
      formatAutomationSummary(
        { trigger: "task_created_urgent", trigger_value: null, action: "assign_user", action_value: "u1" },
        users,
      ),
    ).toBe("IF 긴급 일감 생성 시 → THEN 담당자 → 영수");
  });
});
