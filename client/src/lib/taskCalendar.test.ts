import { describe, expect, it } from "vitest";
import { calendarDay, calendarMonth, dateChangeError, dayFromKey, moveMonth, taskCalendar } from "./taskCalendar";
import { readTaskView, taskViewFilters } from "./taskView";

describe("월간 마감 달력", () => {
  it("주소의 유효하지 않은 날짜는 무시하며 달력에서만 선택 날짜를 저장한다", () => {
    expect(calendarDay("2025-02-29")).toBe("");
    expect(calendarDay("2024-02-29")).toBe("2024-02-29");
    expect(calendarDay("2026-02-30")).toBe("");
    expect(calendarDay("bad")).toBe("");
    const params = new URLSearchParams("view=calendar&day=2024-02-29&done=hide");
    expect(taskViewFilters(readTaskView(params))).toEqual({ day: "2024-02-29", done: "hide" });
    params.set("view", "board");
    expect(taskViewFilters(readTaskView(params))).toEqual({ done: "hide" });
  });
  it("일요일부터 토요일까지 빠짐없이 표시하고 윤년·연도를 넘긴다", () => {
    const feb = calendarMonth("2024-02-14");
    expect(feb).toHaveLength(35);
    expect(feb[0]).toBe("2024-01-28");
    expect(feb).toContain("2024-02-29");
    expect(feb.at(-1)).toBe("2024-03-02");
    expect(calendarMonth("2026-02-01")).toHaveLength(28);
    expect(calendarMonth("2026-08-31")).toHaveLength(42);
    expect(calendarMonth("2026-12-31").at(-1)).toBe("2027-01-02");
    expect(moveMonth("2024-01-31", 1)).toBe("2024-02-29");
    expect(moveMonth("2025-03-31", -1)).toBe("2025-02-28");
    expect(moveMonth("2026-12-31", 1)).toBe("2027-01-31");
  });
  it("시작일만 있는 일감을 포함해 미지정을 분리하고 목록 정렬을 유지한다", () => {
    const tasks = [
      { id: "2", due_date: "2026-12-31" }, { id: "1", due_date: "2026-12-31" },
      { id: "3", due_date: null, start_date: "2026-12-30" },
      { id: "4", due_date: "2027-01-02" },
    ];
    const { byDay, unscheduled, inMonth } = taskCalendar(tasks, "2026-12-02");
    expect(byDay.get("2026-12-31")).toEqual(tasks.slice(0, 2));
    expect(unscheduled).toEqual([tasks[2]]);
    expect(inMonth).toBe(2);
  });
  it("시작일 이전 이동은 막고 당일 마감이나 마감 해제는 허용한다", () => {
    expect(dateChangeError("2026-12-31", "2026-12-30")).toContain("시작일");
    expect(dateChangeError("2026-12-31", "2026-12-31")).toBeNull();
    expect(dateChangeError("2026-12-31", null)).toBeNull();
    expect(dateChangeError(null, "2026-02-29")).toBeTruthy();
  });
  it("방향키와 월 이동에서 연도 경계를 넘고 주 시작일은 일요일이다", () => {
    expect(dayFromKey("2026-12-31", "ArrowRight")).toBe("2027-01-01");
    expect(dayFromKey("2026-12-31", "ArrowDown")).toBe("2027-01-07");
    expect(dayFromKey("2026-12-31", "PageDown")).toBe("2027-01-31");
    expect(dayFromKey("2026-12-31", "Home")).toBe("2026-12-27");
    expect(dayFromKey("2026-12-31", "End")).toBe("2027-01-02");
    expect(dayFromKey("2026-12-31", "Enter")).toBeNull();
  });
});
