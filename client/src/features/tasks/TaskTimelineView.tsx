import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { tasksApi } from "../../api";
import { ChevronIcon } from "../../components/icons";
import { todayYmd } from "../../lib/time";
import {
  addDays,
  applyBarDrag,
  buildTimelineRows,
  computeDependencyPath,
  DAY_MS,
  parseYmd,
  ZOOM_PX_PER_DAY,
  type BarDragMode,
  type TimelineGroupBy,
  type TimelineZoom,
} from "../../lib/timelineUtils";
import type { Milestone, ProjectTaskLink, Task, TaskUpdate, User } from "../../types";
import { STAGE_TONE } from "./tones";

const ROW_H = 40;
const GROUP_H = 32;

interface Props {
  projectId: string;
  projectKey: string;
  tasks: Task[];
  milestones?: Milestone[];
  usersById?: Map<string, User>;
  canEdit: boolean;
  onPatchTask: (taskId: string, body: TaskUpdate) => Promise<void>;
}

interface DragState {
  taskId: string;
  mode: BarDragMode;
  origStart: string;
  origDue: string;
  startClientX: number;
  deltaDays: number;
  movedPx: number;
}

/** MW-51: 타임라인(간트) 뷰 — 막대 드래그/리사이즈 · blocks 의존성 SVG 화살표 · 마일스톤 마커 · 그룹 접기 & 주/월/분기 줌 */
export function TaskTimelineView({
  projectId,
  projectKey,
  tasks,
  milestones = [],
  usersById = new Map(),
  canEdit,
  onPatchTask,
}: Props) {
  const navigate = useNavigate();
  const today = todayYmd();
  const todayMs = parseYmd(today);

  const [zoom, setZoom] = useState<TimelineZoom>("month");
  const [groupBy, setGroupBy] = useState<TimelineGroupBy>("none");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [projectLinks, setProjectLinks] = useState<ProjectTaskLink[]>([]);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  useEffect(() => {
    tasksApi.projectLinks(projectId).then(setProjectLinks, () => setProjectLinks([]));
  }, [projectId]);

  const pxPerDay = ZOOM_PX_PER_DAY[zoom];

  const scheduled = useMemo(() => tasks.filter((t) => t.start_date || t.due_date), [tasks]);
  const unscheduled = useMemo(() => tasks.filter((t) => !t.start_date && !t.due_date), [tasks]);

  const rows = useMemo(
    () => buildTimelineRows(scheduled, groupBy, milestones, usersById, collapsedGroups),
    [scheduled, groupBy, milestones, usersById, collapsedGroups],
  );

  const { rangeStart, totalDays, ticks } = useMemo(() => {
    let minMs = todayMs - 6 * DAY_MS;
    let maxMs = todayMs + 28 * DAY_MS;
    for (const t of scheduled) {
      const s = parseYmd(t.start_date ?? t.due_date!);
      const e = parseYmd(t.due_date ?? t.start_date!);
      if (s - 3 * DAY_MS < minMs) minMs = s - 3 * DAY_MS;
      if (e + 5 * DAY_MS > maxMs) maxMs = e + 5 * DAY_MS;
    }
    for (const m of milestones) {
      if (!m.target_date) continue;
      const ms = parseYmd(m.target_date);
      if (ms - 3 * DAY_MS < minMs) minMs = ms - 3 * DAY_MS;
      if (ms + 5 * DAY_MS > maxMs) maxMs = ms + 5 * DAY_MS;
    }
    const days = Math.max(21, Math.min(240, Math.round((maxMs - minMs) / DAY_MS) + 1));
    const step = zoom === "week" ? 1 : zoom === "month" ? 3 : 7;
    const list: { offset: number; label: string; isMonthStart: boolean }[] = [];
    for (let i = 0; i < days; i += step) {
      const d = new Date(minMs + i * DAY_MS);
      list.push({
        offset: i,
        label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`,
        isMonthStart: d.getUTCDate() === 1,
      });
    }
    return { rangeStart: minMs, totalDays: days, ticks: list };
  }, [scheduled, milestones, todayMs, zoom]);

  const trackWidthPx = totalDays * pxPerDay;
  const todayX = ((todayMs - rangeStart) / DAY_MS) * pxPerDay;

  const milestoneMarkers = useMemo(() => {
    return milestones
      .filter((m) => Boolean(m.target_date))
      .map((m) => {
        const ms = parseYmd(m.target_date!);
        const x = ((ms - rangeStart) / DAY_MS) * pxPerDay;
        return { milestone: m, x };
      })
      .filter((item) => item.x >= 0 && item.x <= trackWidthPx);
  }, [milestones, rangeStart, pxPerDay, trackWidthPx]);

  // 각 태스크의 시각적 위치 (드래그 프리뷰 반영) — SVG 화살표 좌표 계산에 사용
  const { taskCoords, totalBodyHeight } = useMemo(() => {
    const coords = new Map<string, { leftX: number; rightX: number; centerY: number; startYmd: string; dueYmd: string }>();
    let y = 0;
    for (const row of rows) {
      if (row.kind === "group") {
        y += GROUP_H;
        continue;
      }
      const t = row.task;
      let startYmd = t.start_date ?? t.due_date!;
      let dueYmd = t.due_date ?? t.start_date!;
      if (drag && drag.taskId === t.id && drag.deltaDays !== 0) {
        const preview = applyBarDrag(drag.origStart, drag.origDue, drag.mode, drag.deltaDays);
        startYmd = preview.start_date;
        dueYmd = preview.due_date;
      }
      const sIdx = (parseYmd(startYmd) - rangeStart) / DAY_MS;
      const span = Math.max(1, (parseYmd(dueYmd) - parseYmd(startYmd)) / DAY_MS + 1);
      const leftX = Math.max(0, sIdx * pxPerDay);
      const widthPx = Math.max(24, span * pxPerDay);
      coords.set(t.id, {
        leftX,
        rightX: leftX + widthPx,
        centerY: y + ROW_H / 2,
        startYmd,
        dueYmd,
      });
      y += ROW_H;
    }
    return { taskCoords: coords, totalBodyHeight: y };
  }, [rows, drag, rangeStart, pxPerDay]);

  const depArrows = useMemo(() => {
    const out: { id: string; path: string; label: string }[] = [];
    for (const link of projectLinks) {
      if (link.kind !== "blocks") continue;
      const src = taskCoords.get(link.source_id);
      const dst = taskCoords.get(link.target_id);
      if (!src || !dst) continue;
      out.push({
        id: link.id,
        path: computeDependencyPath(src.rightX, src.centerY, dst.leftX, dst.centerY),
        label: `${link.source_id} -> ${link.target_id}`,
      });
    }
    return out;
  }, [projectLinks, taskCoords]);

  // 포인터 드래그 전역 리스너
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const dx = e.clientX - cur.startClientX;
      const deltaDays = Math.round(dx / pxPerDay);
      setDrag({ ...cur, deltaDays, movedPx: Math.max(cur.movedPx, Math.abs(dx)) });
    };
    const onUp = () => {
      const cur = dragRef.current;
      setDrag(null);
      if (!cur) return;
      if (cur.deltaDays !== 0) {
        const next = applyBarDrag(cur.origStart, cur.origDue, cur.mode, cur.deltaDays);
        void onPatchTask(cur.taskId, next);
      } else if (cur.movedPx < 4 && cur.mode === "move") {
        navigate(`/projects/${projectId}/tasks/${cur.taskId}`);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [Boolean(drag), pxPerDay, onPatchTask, navigate, projectId]);

  const startBarDrag = (e: React.PointerEvent, t: Task, mode: BarDragMode) => {
    if (!canEdit) {
      if (mode === "move") navigate(`/projects/${projectId}/tasks/${t.id}`);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const origStart = t.start_date ?? t.due_date ?? today;
    const origDue = t.due_date ?? t.start_date ?? today;
    setDrag({
      taskId: t.id,
      mode,
      origStart,
      origDue,
      startClientX: e.clientX,
      deltaDays: 0,
      movedPx: 0,
    });
  };

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const shiftTask = (t: Task, deltaDays: number) => {
    const start = t.start_date ?? t.due_date ?? today;
    const due = t.due_date ?? t.start_date ?? today;
    void onPatchTask(t.id, { start_date: addDays(start, deltaDays), due_date: addDays(due, deltaDays) });
  };

  return (
    <div className="timeline-wrap">
      <div className="gantt-toolbar">
        <div className="segment" role="group" aria-label="타임라인 그룹 기준">
          <button type="button" aria-pressed={groupBy === "none"} onClick={() => setGroupBy("none")}>
            전체
          </button>
          <button type="button" aria-pressed={groupBy === "milestone"} onClick={() => setGroupBy("milestone")}>
            마일스톤별
          </button>
          <button type="button" aria-pressed={groupBy === "assignee"} onClick={() => setGroupBy("assignee")}>
            담당자별
          </button>
        </div>
        <div className="segment" role="group" aria-label="타임라인 줌 단위">
          <button type="button" aria-pressed={zoom === "week"} onClick={() => setZoom("week")}>
            주 단위
          </button>
          <button type="button" aria-pressed={zoom === "month"} onClick={() => setZoom("month")}>
            월 단위
          </button>
          <button type="button" aria-pressed={zoom === "quarter"} onClick={() => setZoom("quarter")}>
            분기
          </button>
        </div>
        <span className="muted" style={{ fontSize: 12 }}>
          의존성 {depArrows.length}건 · 마일스톤 {milestoneMarkers.length}개
          {canEdit && " · 막대 드래그(이동) / 양끝 핸들(기간 조절)"}
        </span>
      </div>

      <div className="card gantt-card gantt-scroll-card">
        <div className="gantt-inner" style={{ minWidth: 260 + trackWidthPx }}>
          <div className="gantt-head">
            <div className="gantt-label-col gantt-sticky-col">일감 ({scheduled.length})</div>
            <div className="gantt-track-col gantt-scale" style={{ width: trackWidthPx }}>
              {ticks.map((tk) => (
                <span
                  key={tk.offset}
                  className={tk.isMonthStart ? "is-month" : undefined}
                  style={{ left: tk.offset * pxPerDay }}
                >
                  {tk.label}
                </span>
              ))}
              {milestoneMarkers.map(({ milestone, x }) => (
                <span
                  key={milestone.id}
                  className="gantt-ms-diamond"
                  style={{ left: x }}
                  title={`마일스톤: ${milestone.name} (목표일 ${milestone.target_date})`}
                >
                  ◆ {milestone.name}
                </span>
              ))}
            </div>
          </div>

          {scheduled.length === 0 ? (
            <div className="empty">일정(시작일·종료일)이 설정된 일감이 없습니다. 아래 미배정 일감에서 '+일정'을 눌러보세요.</div>
          ) : (
            <div className="gantt-rows-wrap" style={{ position: "relative" }}>
              {/* blocks 의존성 화살표 SVG 오버레이 */}
              {depArrows.length > 0 && (
                <svg
                  className="gantt-dep-svg"
                  width={trackWidthPx}
                  height={totalBodyHeight}
                  style={{ left: 260 }}
                  aria-label="일감 blocks 의존성 화살표"
                >
                  <defs>
                    <marker id="gantt-dep-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                      <path d="M 0 1 L 7 4 L 0 7 z" className="gantt-dep-head" />
                    </marker>
                  </defs>
                  {depArrows.map((a) => (
                    <path key={a.id} d={a.path} className="gantt-dep-path" markerEnd="url(#gantt-dep-arrow)" />
                  ))}
                </svg>
              )}

              {rows.map((row) => {
                if (row.kind === "group") {
                  return (
                    <div key={`g-${row.key}`} className="gantt-group-row" style={{ height: GROUP_H }}>
                      <button
                        type="button"
                        className="gantt-group-btn gantt-sticky-col"
                        aria-expanded={!row.collapsed}
                        onClick={() => toggleGroup(row.key)}
                      >
                        <ChevronIcon size={11} className={!row.collapsed ? "is-open" : ""} />
                        <strong>{row.label}</strong>
                        <span className="pill">{row.count}</span>
                      </button>
                      <div className="gantt-track-col" style={{ width: trackWidthPx }}>
                        {todayX >= 0 && todayX <= trackWidthPx && <span className="gantt-today" style={{ left: todayX }} />}
                        {milestoneMarkers.map(({ milestone, x }) => (
                          <span key={milestone.id} className="gantt-ms-line" style={{ left: x }} />
                        ))}
                      </div>
                    </div>
                  );
                }

                const t = row.task;
                const coord = taskCoords.get(t.id);
                if (!coord) return null;
                const widthPx = coord.rightX - coord.leftX;
                const isDragging = drag?.taskId === t.id;

                return (
                  <div key={t.id} className="gantt-row" style={{ height: ROW_H }}>
                    <div className="gantt-label-col gantt-sticky-col">
                      <Link to={`/projects/${projectId}/tasks/${t.id}`} className="gantt-title">
                        <span className="mono muted">{projectKey}-{t.number}</span> {t.title}
                      </Link>
                      {canEdit && (
                        <span className="gantt-nudge">
                          <button type="button" className="btn btn-sm btn-ghost" title="하루 앞당기기" onClick={() => shiftTask(t, -1)}>
                            ‹
                          </button>
                          <button type="button" className="btn btn-sm btn-ghost" title="하루 미루기" onClick={() => shiftTask(t, 1)}>
                            ›
                          </button>
                        </span>
                      )}
                    </div>
                    <div className="gantt-track-col" style={{ width: trackWidthPx }}>
                      {todayX >= 0 && todayX <= trackWidthPx && <span className="gantt-today" style={{ left: todayX }} />}
                      {milestoneMarkers.map(({ milestone, x }) => (
                        <span key={milestone.id} className="gantt-ms-line" style={{ left: x }} />
                      ))}
                      <div
                        role="button"
                        tabIndex={0}
                        className={`gantt-bar ${STAGE_TONE[t.stage]} ${canEdit ? "is-draggable" : ""} ${isDragging ? "is-dragging" : ""}`}
                        style={{ left: coord.leftX, width: widthPx }}
                        title={`${projectKey}-${t.number} ${t.title} (${coord.startYmd} ~ ${coord.dueYmd})`}
                        onPointerDown={(e) => startBarDrag(e, t, "move")}
                        onKeyDown={(e) => e.key === "Enter" && navigate(`/projects/${projectId}/tasks/${t.id}`)}
                      >
                        {canEdit && (
                          <span
                            className="gantt-handle gantt-handle-start"
                            title="시작일 조절"
                            onPointerDown={(e) => startBarDrag(e, t, "resize-start")}
                          />
                        )}
                        <span className="gantt-bar-label">
                          {coord.startYmd.slice(5)}~{coord.dueYmd.slice(5)}
                        </span>
                        {canEdit && (
                          <span
                            className="gantt-handle gantt-handle-end"
                            title="종료일 조절"
                            onPointerDown={(e) => startBarDrag(e, t, "resize-end")}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {unscheduled.length > 0 && (
        <div className="card unscheduled-card">
          <div className="group-head">일정 미지정 일감 ({unscheduled.length})</div>
          <div className="conn-group">
            {unscheduled.map((t) => (
              <span key={t.id} className={`conn-chip task ${STAGE_TONE[t.stage]}`}>
                <Link to={`/projects/${projectId}/tasks/${t.id}`}>
                  {projectKey}-{t.number} {t.title}
                </Link>
                {canEdit && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: "0 4px", height: 18, fontSize: 11 }}
                    onClick={() => onPatchTask(t.id, { start_date: today, due_date: addDays(today, 3) })}
                  >
                    +일정
                  </button>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
