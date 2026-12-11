import type { Milestone, Task, User } from "../types";

export const DAY_MS = 86_400_000;

export type TimelineZoom = "week" | "month" | "quarter";
export type TimelineGroupBy = "none" | "milestone" | "assignee";
export type BarDragMode = "move" | "resize-start" | "resize-end";

export const ZOOM_PX_PER_DAY: Record<TimelineZoom, number> = {
  week: 40,
  month: 22,
  quarter: 11,
};

export function parseYmd(s: string): number {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

export function fmtYmd(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function addDays(ymd: string, delta: number): string {
  return fmtYmd(parseYmd(ymd) + delta * DAY_MS);
}

/** 간트 막대 드래그/리사이즈 결과를 계산한다 (항상 start_date <= due_date 보장). */
export function applyBarDrag(
  startYmd: string,
  dueYmd: string,
  mode: BarDragMode,
  deltaDays: number,
): { start_date: string; due_date: string } {
  const sMs = parseYmd(startYmd);
  const eMs = parseYmd(dueYmd);
  if (mode === "move") {
    return {
      start_date: fmtYmd(sMs + deltaDays * DAY_MS),
      due_date: fmtYmd(eMs + deltaDays * DAY_MS),
    };
  }
  if (mode === "resize-start") {
    const nextStart = Math.min(eMs, sMs + deltaDays * DAY_MS);
    return { start_date: fmtYmd(nextStart), due_date: dueYmd };
  }
  const nextEnd = Math.max(sMs, eMs + deltaDays * DAY_MS);
  return { start_date: startYmd, due_date: fmtYmd(nextEnd) };
}

export type TimelineRow =
  | { kind: "group"; key: string; label: string; count: number; collapsed: boolean }
  | { kind: "task"; task: Task };

/** 마일스톤/담당자별 그룹 접기를 반영한 타임라인 행 목록 생성 */
export function buildTimelineRows(
  tasks: Task[],
  groupBy: TimelineGroupBy,
  milestones: Milestone[],
  usersById: Map<string, User>,
  collapsedGroups: Set<string>,
): TimelineRow[] {
  if (groupBy === "none") {
    return tasks.map((task) => ({ kind: "task", task }));
  }

  const buckets = new Map<string, { label: string; order: number; items: Task[] }>();
  const msOrder = new Map(milestones.map((m, i) => [m.id, { name: m.name, order: i }]));

  for (const t of tasks) {
    let key = "__none__";
    let label = groupBy === "milestone" ? "마일스톤 미지정" : "담당자 미지정";
    let order = 9999;
    if (groupBy === "milestone" && t.milestone_id) {
      const m = msOrder.get(t.milestone_id);
      if (m) {
        key = t.milestone_id;
        label = m.name;
        order = m.order;
      }
    } else if (groupBy === "assignee" && t.assignee_id) {
      const u = usersById.get(t.assignee_id);
      key = t.assignee_id;
      label = u?.name || u?.email || "알 수 없음";
      order = 100;
    }
    const existing = buckets.get(key);
    if (existing) existing.items.push(t);
    else buckets.set(key, { label, order, items: [t] });
  }

  const sorted = [...buckets.entries()].sort(
    (a, b) => a[1].order - b[1].order || a[1].label.localeCompare(b[1].label, "ko"),
  );

  const rows: TimelineRow[] = [];
  for (const [key, g] of sorted) {
    const collapsed = collapsedGroups.has(key);
    rows.push({ kind: "group", key, label: g.label, count: g.items.length, collapsed });
    if (!collapsed) {
      for (const task of g.items) {
        rows.push({ kind: "task", task });
      }
    }
  }
  return rows;
}

/** blocks 의존성 화살표 SVG 경로 (선행 막대 끝 → 후행 막대 시작) */
export function computeDependencyPath(x1: number, y1: number, x2: number, y2: number): string {
  const pad = 12;
  if (x2 >= x1 + pad * 2) {
    const midX = Math.round((x1 + x2) / 2);
    return `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
  }
  const midY = y1 === y2 ? y1 - 16 : Math.round((y1 + y2) / 2);
  return `M ${x1} ${y1} L ${x1 + pad} ${y1} L ${x1 + pad} ${midY} L ${x2 - pad} ${midY} L ${x2 - pad} ${y2} L ${x2} ${y2}`;
}
