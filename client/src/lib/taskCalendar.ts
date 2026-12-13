import { addDays, DAY_MS, fmtYmd, parseYmd } from "./timelineUtils";

export function calendarDay(raw: string): string {
  return /^[1-9]\d{3}-\d\d-\d\d$/.test(raw) && fmtYmd(parseYmd(raw)) === raw ? raw : "";
}

/** 날짜 문자열은 사용자의 현지 일자다. 일수 계산만 UTC로 하여 서머타임을 피한다. */
export function calendarMonth(day: string): string[] {
  const [year, month] = day.split("-").map(Number);
  const first = Date.UTC(year, month - 1, 1);
  const start = first - new Date(first).getUTCDay() * DAY_MS;
  const last = Date.UTC(year, month, 0);
  const end = last + (6 - new Date(last).getUTCDay()) * DAY_MS;
  return Array.from({ length: (end - start) / DAY_MS + 1 }, (_, i) => fmtYmd(start + i * DAY_MS));
}

export function moveMonth(day: string, delta: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + delta, 0)).getUTCDate();
  return calendarDay(fmtYmd(Date.UTC(year, month + delta - 1, Math.min(date, last)))) || day;
}

export function dayFromKey(day: string, key: string): string | null {
  if (key === "PageUp" || key === "PageDown") return moveMonth(day, key === "PageUp" ? -1 : 1);
  const weekday = new Date(parseYmd(day)).getUTCDay();
  const offsets: Record<string, number> = {
    ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday,
  };
  return Object.hasOwn(offsets, key) ? calendarDay(addDays(day, offsets[key])) || day : null;
}

export function taskCalendar<T extends { due_date: string | null }>(tasks: T[], day: string) {
  const month = day.slice(0, 7);
  const byDay = new Map<string, T[]>();
  const unscheduled: T[] = [];
  let inMonth = 0;
  for (const task of tasks) {
    const due = task.due_date;
    if (!due) {
      unscheduled.push(task);
      continue;
    }
    if (due.startsWith(month)) inMonth++;
    const group = byDay.get(due);
    if (group) group.push(task);
    else byDay.set(due, [task]);
  }
  return { byDay, unscheduled, inMonth };
}

export function dateChangeError(start: string | null, due: string | null) {
  if (due === null) return null;
  if (!calendarDay(due)) return "올바른 마감일을 선택해 주세요.";
  if (start && due < start) return `시작일(${start})보다 이른 날짜로 마감을 옮길 수 없습니다.`;
  return null;
}
