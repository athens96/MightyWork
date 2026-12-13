import { Fragment, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { tasksApi } from "../../api";
import { Avatar } from "../../components/Avatar";
import { ChevronIcon, CloseIcon, LinkIcon, PlusIcon } from "../../components/icons";
import { buildTaskHierarchy, flattenTaskHierarchy, parentOptions } from "../../lib/taskHierarchy";
import { dueState, formatDate } from "../../lib/time";
import type { PipelineStage, Task, User } from "../../types";
import type { BoardContext } from "./boardContext";
import { PRIORITY_META, STAGE_TONE } from "./tones";
import { useTaskPath } from "./useTaskPath";
import "./taskHierarchy.css";

interface Props {
  board: BoardContext;
  visible: Task[];
  usersById: Map<string, User>;
  compact: boolean;
  focusedTaskId: string | null;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleAll: (checked: boolean, ids: string[]) => void;
  onMoveStage: (id: string, stage: PipelineStage) => void;
  onMoveParent: (id: string, parent: string | null) => Promise<boolean>;
  onHoverTask: (id: string | null) => void;
}

type RelationAction = "add" | "move";

function RelationEditor({ task, action, board, onClose, onMove, onCreated }: {
  task: Task;
  action: RelationAction;
  board: BoardContext;
  onClose: () => void;
  onMove: Props["onMoveParent"];
  onCreated: (child: Task) => void;
}) {
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const [parent, setParent] = useState(task.parent_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const adding = action === "add";
  const prefix = board.project.key;
  const candidates = useMemo(() => adding ? [] : parentOptions(board.tasks, task), [adding, board.tasks, task]);
  const query = text.trim().toLowerCase();
  const matches = candidates.filter((t) => `${prefix}-${t.number} ${t.title}`.toLowerCase().includes(query));
  const parentAllowed = parent === "" || matches.some((t) => t.id === parent);
  const valid = adding ? !!text.trim() : parentAllowed && parent !== (task.parent_id ?? "");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    try {
      if (adding) {
        const child = await tasksApi.create(board.project.id, { title: text.trim(), parent_id: task.id, due_date: due || null });
        onCreated(child);
      } else if (!await onMove(task.id, parent || null)) {
        setError("상위 일감을 변경할 수 없습니다. 연결 관계를 다시 확인하세요.");
        return;
      }
      onClose();
    } catch {
      setError("저장하지 못했습니다. 입력한 내용을 확인하고 다시 시도하세요.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="task-tree-form" onSubmit={submit} onKeyDown={(e) => {
      if (e.key === "Escape" && !busy && !e.nativeEvent.isComposing) { e.stopPropagation(); onClose(); }
    }}>
      <strong>{prefix}-{task.number} · {adding ? "하위 일감 추가" : "상위 변경"}</strong>
      <input autoFocus disabled={busy} required={adding} maxLength={200} value={text}
        aria-label={adding ? "하위 일감 제목" : "상위 일감 검색"} placeholder={adding ? "하위 일감 제목" : "키 또는 제목 검색"}
        onChange={(e) => {
          setText(e.target.value);
          if (!adding) setParent(task.parent_id ?? "");
        }} />
      {adding ? (
        <input type="date" aria-label="하위 일감 마감일" disabled={busy} value={due} onChange={(e) => setDue(e.target.value)} />
      ) : (
        <select aria-label="새 상위 일감" disabled={busy} value={parentAllowed ? parent : "pending"}
          onChange={(e) => setParent(e.target.value)}>
          {!parentAllowed && <option value="pending" disabled>상위 일감 선택</option>}
          <option value="">최상위로 이동</option>
          {matches.map((t) => <option key={t.id} value={t.id}>{prefix}-{t.number} · {t.title}</option>)}
        </select>
      )}
      <button className="btn btn-sm btn-primary" type="submit" disabled={busy || !valid}>{busy ? "저장 중…" : adding ? "추가" : "이동"}</button>
      <button className="btn btn-sm" type="button" disabled={busy} onClick={onClose}>취소</button>
      {error && <span role="alert">{error}</span>}
    </form>
  );
}

export function TaskHierarchyView({
  board, visible, usersById, compact, focusedTaskId, selectedIds, onToggleSelect, onToggleAll,
  onMoveStage, onMoveParent, onHoverTask,
}: Props) {
  const { project, tasks, stages, can } = board;
  const taskPath = useTaskPath(project.id);
  const canEdit = can("edit");
  const canCreate = can("create");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<{ id: string; action: RelationAction } | null>(null);
  const [created, setCreated] = useState<Task | null>(null);
  const tree = useMemo(() => buildTaskHierarchy(tasks, visible), [tasks, visible]);
  const rows = useMemo(() => flattenTaskHierarchy(tree, closed), [tree, closed]);
  const ids = useMemo(() => rows.filter((r) => r.matched).map((r) => r.task.id), [rows]);
  const allChecked = ids.length > 0 && ids.every((id) => selectedIds.has(id));
  const branches = useMemo(() => [...tree.nodes.values()].filter((r) => r.children.length).map((r) => r.task.id), [tree]);

  useEffect(() => {
    if (!selectedIds.size) return;
    const retained = ids.filter((id) => selectedIds.has(id));
    if (retained.length !== selectedIds.size) onToggleAll(true, retained);
  }, [ids, selectedIds, onToggleAll]);

  const toggle = (id: string, open: boolean) => {
    setClosed((prev) => {
      const next = new Set(prev);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const edit = (id: string, action: RelationAction) => {
    setEditor((prev) => prev?.id === id && prev.action === action ? null : { id, action });
  };
  if (!visible.length) return <div className="card empty">조건에 맞는 일감이 없습니다.</div>;
  return (
    <section className={`task-tree card${compact ? " is-compact" : ""}`} aria-label="상하위 일감">
      <header className="task-tree-head">
        {canEdit && <input type="checkbox" aria-label="펼쳐진 검색 결과 전체 선택" checked={allChecked} disabled={!ids.length}
          ref={(el) => { if (el) el.indeterminate = !allChecked && selectedIds.size > 0; }}
          onChange={(e) => onToggleAll(e.target.checked, ids)} />}
        <strong>상하위 구조</strong>
        <span className="muted">{ids.length}/{visible.length}건 표시{tree.contextCount > 0 && ` · 상위 경로 ${tree.contextCount}건`}</span>
        <div className="task-tree-controls">
          <button className="btn btn-sm" disabled={!branches.some((id) => closed.has(id))} onClick={() => setClosed(new Set())}>모두 펼치기</button>
          <button className="btn btn-sm" disabled={!branches.some((id) => !closed.has(id))} onClick={() => setClosed(new Set(branches))}>모두 접기</button>
        </div>
      </header>
      {created && <div className="task-tree-notice" role="status">
        <Link to={taskPath(created.id)}>{project.key}-{created.number} · {created.title}</Link>
        {tree.nodes.get(created.id)?.matched ? "하위 일감을 추가했습니다." : "추가했습니다. 현재 필터에 포함되지 않습니다."}
        <button className="icon-btn" aria-label="추가 알림 닫기" onClick={() => setCreated(null)}><CloseIcon size={14} /></button>
      </div>}
      <ul className="task-tree-list">
        {rows.map(({ task, children, depth, matched, done, total, matchedBelow }) => {
          const id = task.id;
          const key = `${project.key}-${task.number}`;
          const expanded = !closed.has(id);
          const priority = PRIORITY_META[task.priority];
          const stage = stages.find((s) => s.key === task.stage);
          const active = editor?.id === id;
          const canModify = matched && canEdit;
          const checked = selectedIds.has(id);
          const overdue = task.stage !== "done" && task.due_date && dueState(task.due_date, false) === "overdue";
          return (
            <Fragment key={id}>
              <li data-task-id={matched ? id : undefined} className={`task-tree-row ${STAGE_TONE[task.stage]}${!matched ? " is-ancestor" : ""}${checked ? " is-checked" : ""}${focusedTaskId === id ? " is-focused" : ""}`}
                style={{ "--depth": Math.min(depth, 7) } as CSSProperties}
                onMouseEnter={() => onHoverTask(matched ? id : null)} onMouseLeave={() => onHoverTask(null)}>
                {canEdit && (canModify
                  ? <input type="checkbox" aria-label={`${key} 선택`} checked={checked} onChange={() => onToggleSelect(id)} />
                  : <span className="task-tree-spacer" />)}
                <div className="task-tree-main">
                  {children.length ? (
                    <button className="icon-btn task-tree-toggle" type="button" aria-expanded={expanded}
                      aria-label={`${key} 하위 ${matchedBelow}건 ${expanded ? "접기" : "펼치기"}`} onClick={() => toggle(id, !expanded)}>
                      <ChevronIcon size={13} />
                    </button>
                  ) : <span className="task-tree-leaf" />}
                  <Link to={taskPath(id)} className="task-tree-name">
                    <span className="mono">{key}</span>
                    <span className={task.stage === "done" ? "is-done" : ""}>{task.title}</span>
                  </Link>
                  {!matched && <span className="task-tree-context">상위 경로</span>}
                  {!!task.blocked_by_count && task.stage !== "done" && <span className="pill tone-err">차단</span>}
                  {priority && <span className={`pill ${priority.tone}`}>{priority.label}</span>}
                </div>
                <span className="task-tree-progress">
                  {total > 0 && <span title={`전체 하위 일감 ${total}건 중 ${done}건 완료`}>
                    <progress aria-label={`${key} 전체 하위 일감 완료`} value={done} max={total} />
                    {done}/{total}
                  </span>}
                </span>
                <time className={overdue ? "is-overdue" : ""} dateTime={task.due_date ?? undefined}>
                  {task.due_date && `${overdue ? "지연 · " : ""}${formatDate(task.due_date)}`}
                </time>
                {canModify ? (
                  <select className="task-tree-stage" aria-label={`${key} 단계`} value={task.stage}
                    onChange={(e) => onMoveStage(id, e.target.value as PipelineStage)}>
                    {!stage && <option value={task.stage}>{task.stage}</option>}
                    {stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                ) : <span className="pill">{stage?.label ?? task.stage}</span>}
                <Avatar user={task.assignee_id ? usersById.get(task.assignee_id) : undefined} size={22} />
                {(canCreate || canEdit) && <div className="task-tree-actions">
                  {matched && canCreate && <button className="icon-btn" type="button" aria-label={`${key} 하위 일감 추가`}
                    title="하위 일감 추가" aria-expanded={active && editor.action === "add"} onClick={() => edit(id, "add")}><PlusIcon size={15} /></button>}
                  {canModify && <button className="icon-btn" type="button" aria-label={`${key} 상위 일감 변경`}
                    title="상위 일감 변경" aria-expanded={active && editor.action === "move"} onClick={() => edit(id, "move")}><LinkIcon size={15} /></button>}
                </div>}
              </li>
              {matched && active && <li>
                <RelationEditor key={editor.action} task={task} board={board} action={editor.action}
                  onClose={() => setEditor(null)} onMove={onMoveParent} onCreated={(child) => {
                    board.onCreated(child);
                    setCreated(child);
                    toggle(id, true);
                  }} />
              </li>}
            </Fragment>
          );
        })}
      </ul>
    </section>
  );
}
