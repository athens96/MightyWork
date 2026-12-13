import { useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { Avatar } from "../../components/Avatar";
import { CalendarIcon, ChevronIcon, CloseIcon } from "../../components/icons";
import { calendarDay, calendarMonth, dateChangeError, dayFromKey, moveMonth, taskCalendar } from "../../lib/taskCalendar";
import { formatMonthLabel } from "../../lib/taskGrouping";
import { formatDate } from "../../lib/time";
import type { PipelineStageInfo, Task, User } from "../../types";
import { PRIORITY_LABEL, PRIORITY_TONE, STAGE_TONE } from "./tones";
import { useTaskPath } from "./useTaskPath";
import "./taskCalendar.css";

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const DRAG_TYPE = "application/x-mightywork-task";

interface CalendarProps {
  projectId: string;
  projectKey: string;
  tasks: Task[];
  stages: PipelineStageInfo[];
  usersById: Map<string, User>;
  canEdit: boolean;
  day: string;
  today: string;
  onSelect: (day: string) => void;
  onChangeDue: (taskId: string, due: string | null) => Promise<boolean>;
}

export function TaskCalendarView({
  projectId, projectKey, tasks, stages, usersById, canEdit, day, today, onSelect, onChangeDue,
}: CalendarProps) {
  const taskPath = useTaskPath(projectId);
  const [showUndated, setShowUndated] = useState(false);
  const [dragId, setDragId] = useState("");
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [dateText, setDateText] = useState("");
  const selectedButton = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(false);
  const month = day.slice(0, 7);
  const days = useMemo(() => calendarMonth(day), [day]);
  const { byDay, unscheduled, inMonth } = useMemo(() => taskCalendar(tasks, day), [tasks, day]);
  const selectedTasks = byDay.get(day) ?? [];
  const agenda = showUndated ? unscheduled : selectedTasks;
  const taskKey = (t: Task) => `${projectKey}-${t.number}`;
  const stageLabel = (t: Task) => stages.find((s) => s.key === t.stage)?.label ?? t.stage;

  useLayoutEffect(() => {
    if (focusDay.current) {
      selectedButton.current?.focus();
      focusDay.current = false;
    }
  }, [day]);

  function selectDay(next: string) {
    if (!calendarDay(next)) return;
    setError("");
    setEditing(null);
    setShowUndated(false);
    onSelect(next);
  }

  function moveFocus(e: KeyboardEvent<HTMLButtonElement>, from: string) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const next = dayFromKey(from, e.key);
    if (!next) return;
    e.preventDefault();
    focusDay.current = day !== next;
    selectDay(next);
  }

  async function reschedule(task: Task, due: string | null) {
    if (busy || !canEdit) return;
    const issue = dateChangeError(task.start_date, due);
    if (issue) {
      setError(`${taskKey(task)} · ${issue}`);
      return;
    }
    setError("");
    setEditing(null);
    if (task.due_date === due) return;
    setBusy(true);
    try {
      if (await onChangeDue(task.id, due)) {
        if (due) selectDay(due);
        else setShowUndated(true);
      }
    } finally {
      setBusy(false);
    }
  }

  function dragProps(task: Task) {
    return {
      draggable: canEdit && !busy,
      onDragStart: (event: DragEvent) => {
        if (!canEdit || busy) return event.preventDefault();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(DRAG_TYPE, task.id);
        setDragId(task.id);
      },
      onDragEnd: () => {
        setDragId("");
        setDropDay(null);
      },
    };
  }

  function dropProps(target: string) {
    return {
      onDragOver: (e: DragEvent) => {
        if (!canEdit || !dragId || busy || !calendarDay(target)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropDay(target);
      },
      onDragLeave: (e: DragEvent) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDropDay(null);
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const id = e.dataTransfer.getData(DRAG_TYPE);
        setDropDay(null);
        setDragId("");
        const task = id && id === dragId && tasks.find((t) => t.id === id);
        if (task) void reschedule(task, target);
      },
    };
  }

  return (
    <section className="task-calendar" aria-label="월간 마감 달력">
      <div className="calendar-main card">
        <header className="calendar-toolbar">
          <button className="icon-btn" onClick={() => selectDay(moveMonth(day, -1))} aria-label="이전 달">
            <ChevronIcon className="calendar-prev" size={16} />
          </button>
          <h2 aria-live="polite">{formatMonthLabel(month)}</h2>
          <button className="icon-btn" onClick={() => selectDay(moveMonth(day, 1))} aria-label="다음 달">
            <ChevronIcon size={16} />
          </button>
          <button className="btn btn-sm" onClick={() => selectDay(today)}>오늘</button>
          <span className="spacer" />
          <span className="muted calendar-month-count">{Number(month.slice(-2))}월 마감 <strong>{inMonth}</strong>건</span>
          <input
            type="date" aria-label="날짜로 이동" className="calendar-jump"
            min="1000-01-01" max="9999-12-31"
            value={day} onChange={(e) => selectDay(e.target.value)}
          />
        </header>
        <div className="calendar-grid">
          {WEEK.map((label) => <div key={label} className="calendar-weekday">{label}</div>)}
          {days.map((date) => {
            const items = byDay.get(date) ?? [];
            const selected = date === day;
            const isToday = date === today;
            const pastDue = date < today && items.some((t) => t.stage !== "done");
            return (
              <div
                key={date} data-date={date}
                className={`calendar-cell${date.startsWith(month) ? "" : " is-outside"}${selected ? " is-selected" : ""}${dropDay === date ? " is-drop" : ""}`}
                {...dropProps(date)}
              >
                <button
                  className="calendar-day"
                  ref={selected ? selectedButton : undefined}
                  tabIndex={selected ? 0 : -1}
                  aria-current={isToday ? "date" : undefined}
                  aria-pressed={selected}
                  disabled={!calendarDay(date)}
                  aria-label={`${date} 마감 ${items.length}건${pastDue ? " · 마감 지남" : ""}`}
                  onClick={() => selectDay(date)}
                  onKeyDown={(e) => moveFocus(e, date)}
                >
                  <span>{Number(date.slice(-2))}</span>
                  {items.length > 0 && <small className={pastDue ? "is-overdue" : ""}>{items.length}</small>}
                </button>
                {items.slice(0, 2).map((task) => (
                  <Link
                    key={task.id} to={taskPath(task.id)}
                    className={`calendar-entry ${STAGE_TONE[task.stage]} ${task.stage !== "done" && date < today ? "is-overdue" : ""}`}
                    title={`${taskKey(task)} · ${task.title} · ${stageLabel(task)}`}
                    {...dragProps(task)}
                  >
                    <span className="dot" /> <span>{task.title}</span>
                  </Link>
                ))}
                {items.length > 2 && (
                  <button className="calendar-more" onClick={() => selectDay(date)} aria-label={`${date} 마감 일감 모두 보기`}>
                    +{items.length - 2}건 더 보기
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <footer className="calendar-hint">
          {stages.map((s) => <span key={s.key} className={STAGE_TONE[s.key]}><i className="dot" />{s.label}</span>)}
          <span className="spacer" />
          {canEdit && <span className="calendar-drag-hint">일감을 끌어 마감일 변경</span>}
        </footer>
      </div>
      <aside className="calendar-agenda card" aria-label="일감 일정" aria-busy={busy}>
        <div className="segment" role="group" aria-label="일정 목록 선택">
          <button aria-pressed={!showUndated} onClick={() => selectDay(day)}>선택한 날 {selectedTasks.length}</button>
          <button aria-pressed={showUndated} onClick={() => { setShowUndated(true); setEditing(null); setError(""); }}>
            마감 미지정 {unscheduled.length}
          </button>
        </div>
        <h3 aria-live="polite">
          <CalendarIcon size={16} /> {showUndated ? "마감 미지정" : `${formatDate(day)} 마감`}
          <span className="muted">{agenda.length}건</span>
        </h3>
        {error && <div className="calendar-error" role="alert">{error}<button className="icon-btn" onClick={() => setError("")} aria-label="안내 닫기"><CloseIcon size={12} /></button></div>}
        {!agenda.length && <div className="calendar-empty muted">{showUndated ? "모든 일감에 마감일이 있습니다." : "이날 마감할 일감이 없습니다."}</div>}
        <div className="calendar-agenda-list">
          {agenda.map((task) => {
            const key = taskKey(task);
            const user = task.assignee_id ? usersById.get(task.assignee_id) : null;
            return (
              <article key={task.id} className="calendar-row">
                <Link className="calendar-title" to={taskPath(task.id)} {...dragProps(task)}>
                  <span className={`key-badge ${STAGE_TONE[task.stage]}`}>{key}</span>
                  {task.title}
                </Link>
                <div className="calendar-meta">
                  <span className={`pill ${STAGE_TONE[task.stage]}`}>{stageLabel(task)}</span>
                  <span className={`pill ${PRIORITY_TONE[task.priority]}`}>{PRIORITY_LABEL[task.priority]}</span>
                  <Avatar user={user} size={17} />
                  <span className="calendar-assignee">{user?.name || user?.email || "미지정"}</span>
                </div>
                {canEdit && (
                  <div className="calendar-actions">
                    {showUndated && <button className="btn btn-sm" disabled={busy} onClick={() => void reschedule(task, day)}>{formatDate(day)} 지정</button>}
                    <button
                      className="btn btn-ghost btn-sm" disabled={busy} aria-expanded={editing === task.id}
                      aria-label={`${key} 마감일 변경`}
                      onClick={() => {
                        setError("");
                        setEditing(editing === task.id ? null : task.id);
                        setDateText(task.due_date ?? day);
                      }}
                    >
                      <CalendarIcon size={12} /> 날짜 변경
                    </button>
                  </div>
                )}
                {canEdit && editing === task.id && (
                  <form
                    className="calendar-editor"
                    onSubmit={(e) => { e.preventDefault(); void reschedule(task, dateText); }}
                    onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); }}
                  >
                    <input
                      autoFocus required type="date" value={dateText} aria-label={`${key} 마감일`}
                      min={task.start_date ?? "1000-01-01"} max="9999-12-31" onChange={(e) => setDateText(e.target.value)}
                    />
                    <button className="btn btn-sm btn-primary" disabled={busy || dateText === task.due_date}>적용</button>
                    {task.due_date && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void reschedule(task, null)}>마감 해제</button>}
                    {task.start_date && <span className="muted">시작일 {task.start_date}</span>}
                  </form>
                )}
              </article>
            );
          })}
        </div>
      </aside>
    </section>
  );
}
