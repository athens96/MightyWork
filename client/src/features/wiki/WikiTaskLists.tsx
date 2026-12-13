import { useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { BoardIcon, ChevronIcon, LinkIcon } from "../../components/icons";
import { Avatar } from "../../components/Avatar";
import { readTaskView, selectTaskView } from "../../lib/taskView";
import { formatDate } from "../../lib/time";
import {
  DEFAULT_TASK_ROWS, linkedTaskRefs, parseTaskBlock, resolveTaskBlock, TASK_PRESETS, taskBlockMarkdown,
  type TaskBlockSpec, type TaskPreset,
} from "../../lib/wikiTaskBlock";
import type { PageLinks, TaskRef } from "../../types";
import { STAGE_TONE } from "../tasks/tones";
import type { WikiTasks } from "./useWikiTasks";
import "./wikiTasks.css";

interface ListProps {
  data: WikiTasks;
  items: TaskRef[];
  limit: number;
  source?: (id: string) => string;
  query?: string;
  preview?: boolean;
}

function TaskRows({ data, items, limit, source, query = "", preview }: ListProps) {
  const [expanded, setExpanded] = useState(false);
  const location = useLocation();
  const returnTo = location.pathname + location.search + location.hash;
  const shown = expanded ? items : items.slice(0, limit);
  if (!items.length) return <div className="wiki-tasks-empty">조건에 맞는 일감이 없습니다.</div>;
  return (
    <>
      <div className="wiki-task-rows">
        {shown.map((ref) => {
          const task = data.byId.get(ref.id);
          const user = task?.assignee_id ? data.users.get(task.assignee_id) : null;
          const stage = task?.stage ?? ref.stage;
          const overdue = stage !== "done" && task?.due_date && task.due_date < data.today;
          return (
            <Link
              key={ref.id}
              className={`wiki-task-row ${STAGE_TONE[stage]}${stage === "done" ? " is-complete" : ""}`}
              to={`/projects/${data.project.id}/tasks/${ref.id}${query}`}
              state={preview ? undefined : { returnToWiki: returnTo }}
              target={preview ? "_blank" : undefined} rel={preview ? "noopener noreferrer" : undefined}
            >
              <span className="wiki-task-number mono">{data.project.key}-{ref.number}</span>
              <span className="wiki-task-title">{task?.title ?? ref.title}</span>
              {source && <span className="wiki-task-source">{source(ref.id)}</span>}
              <span className="pill">{data.stages.find((s) => s.key === stage)?.label ?? stage}</span>
              {stage !== "done" && !!task?.blocked_by_count && <span className="pill tone-err">차단</span>}
              {task?.due_date && (
                <time className={overdue ? "is-overdue" : ""} dateTime={task.due_date}>
                  {overdue ? "지연 · " : ""}{formatDate(task.due_date)}
                </time>
              )}
              <Avatar user={user} size={19} />
            </Link>
          );
        })}
      </div>
      {items.length > limit && (
        <button className="wiki-tasks-expand" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "접기" : `나머지 ${items.length - limit}건 더 보기`} <ChevronIcon size={11} />
        </button>
      )}
    </>
  );
}

export function WikiTaskBlock({ raw, data, preview }: { raw: string; data: WikiTasks; preview?: boolean }) {
  const spec = useMemo(() => parseTaskBlock(raw), [raw]);
  const result = useMemo(() => {
    if (!spec) return null;
    const resolved = resolveTaskBlock(spec, data.project.id, data.views);
    if (!resolved) return null;
    const view = readTaskView(resolved.params, data.project.custom_fields);
    const { visible } = selectTaskView(data.tasks, view, data.project.key, data.meId, data.today);
    return { ...resolved, visible };
  }, [spec, data]);

  if (!spec) return <div className="wiki-tasks-empty" role="alert">일감 목록 설정이 올바르지 않습니다. 편집기에서 다시 삽입해 주세요.</div>;
  const needsViews = "view" in spec;
  if (data.status === "loading" || (needsViews && data.viewsStatus === "loading")) {
    return <div className="wiki-tasks-empty">일감을 불러오는 중…</div>;
  }
  if (data.status === "error" || (needsViews && data.viewsStatus === "error")) {
    return (
      <div className="wiki-tasks-empty" role="alert">
        일감 목록을 불러오지 못했습니다.{" "}
        <button type="button" className="btn btn-sm" onClick={() => { void data.reloadTasks(); void data.reloadTaskMetadata(); }}>다시 시도</button>
      </div>
    );
  }
  if (!result) return <div className="wiki-tasks-empty">이 프로젝트에서 저장된 뷰를 찾을 수 없습니다.</div>;
  const query = `?${result.params.toString()}`;
  return (
    <section className="wiki-tasks" aria-label={result.label}>
      <header className="wiki-tasks-head">
        <BoardIcon size={15} />
        <strong>{result.label}</strong>
        <span className="wiki-task-count">{result.visible.length}건</span>
        <Link
          className="wiki-tasks-open"
          to={`/projects/${data.project.id}/tasks${query}`}
          target={preview ? "_blank" : undefined} rel={preview ? "noopener noreferrer" : undefined}
        >
          일감에서 보기 <ChevronIcon size={11} />
        </Link>
      </header>
      <TaskRows data={data} items={result.visible} limit={spec.limit} query={query} preview={preview} />
    </section>
  );
}

export function LinkedTasks({ links, data }: { links: PageLinks; data: WikiTasks }) {
  const [openOnly, setOpenOnly] = useState(false);
  const { refs, source } = useMemo(() => linkedTaskRefs(links), [links]);
  const open = refs.filter((t) => (data.byId.get(t.id) ?? t).stage !== "done");
  const done = refs.length - open.length;
  const percent = refs.length ? Math.round((done / refs.length) * 100) : 0;
  if (!refs.length && !links.missing_tasks.length) return null;
  return (
    <section className="wiki-tasks wiki-linked-tasks" aria-label="연결된 일감">
      <header className="wiki-tasks-head">
        <LinkIcon size={15} />
        <strong>연결된 일감</strong>
        <span className="wiki-task-count">{refs.length}건</span>
        {refs.length > 0 && (
          <button type="button" className="btn btn-sm" aria-pressed={openOnly} onClick={() => setOpenOnly(!openOnly)}>
            미완료만 보기 · {open.length}
          </button>
        )}
      </header>
      {refs.length > 0 && (
        <>
          <div className="wiki-tasks-progress">
            <progress value={done} max={refs.length} aria-label="연결 일감 완료율" />
            <span>{done}/{refs.length} 완료 · {percent}%</span>
          </div>
          {openOnly && !open.length ? <div className="wiki-tasks-empty">모든 일감을 완료했습니다.</div> : (
            <TaskRows data={data} items={openOnly ? open : refs} limit={5} source={source} />
          )}
        </>
      )}
      {!!links.missing_tasks.length && (
        <div className="wiki-missing-tasks">찾을 수 없는 일감 · {links.missing_tasks.map((n) => `${data.project.key}-${n}`).join(", ")}</div>
      )}
    </section>
  );
}

export function TaskBlockPicker({ data, onInsert }: { data: WikiTasks; onInsert: (markdown: string) => boolean }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("open");
  const [limit, setLimit] = useState(DEFAULT_TASK_ROWS);
  const [error, setError] = useState("");
  const spec: TaskBlockSpec = selected.startsWith("view:")
    ? { view: selected.slice(5), limit }
    : { preset: selected as TaskPreset, limit };
  const resolved = open && resolveTaskBlock(spec, data.project.id, data.views);
  const preview = resolved && selectTaskView(data.tasks, readTaskView(resolved.params, data.project.custom_fields),
    data.project.key, data.meId, data.today);
  return (
    <>
      <button
        className="md-tool-btn wiki-task-insert" type="button" aria-expanded={open}
        onClick={() => { setOpen(!open); setError(""); }}
      >
        <BoardIcon size={13} /> 일감 목록
      </button>
      {open && (
        <div className="wiki-task-picker" role="group" aria-label="실시간 일감 목록 삽입">
          <select aria-label="일감 목록 조건" value={selected} onChange={(e) => setSelected(e.target.value)}>
            <optgroup label="빠른 필터">
              {Object.entries(TASK_PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.label}</option>)}
            </optgroup>
            {!!data.views.length && (
              <optgroup label="저장된 뷰">
                {data.views.map((v) => <option key={v.id} value={`view:${v.id}`}>{v.name}</option>)}
              </optgroup>
            )}
          </select>
          <select aria-label="기본 표시 건수" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {[3, 5, 10, 20, 30].map((n) => <option key={n} value={n}>{n}건씩 표시</option>)}
          </select>
          {preview && data.status === "ready" && <span className="muted">현재 {preview.visible.length}건</span>}
          <button
            type="button" className="btn btn-sm btn-primary" disabled={!resolved}
            onClick={() => {
              if (onInsert(taskBlockMarkdown(spec))) setOpen(false);
              else setError("편집기를 준비 중입니다. 잠시 후 다시 시도해 주세요.");
            }}
          >
            목록 삽입
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>취소</button>
          <span className="wiki-task-picker-help">프로젝트 멤버가 열 때마다 갱신됩니다. 내 일감과 구독은 읽는 사람을 기준으로 합니다.</span>
          {data.viewsStatus === "error" && <button className="link-btn" type="button" onClick={data.reloadTaskMetadata}>저장된 뷰 다시 불러오기</button>}
          {error && <span className="error" role="alert">{error}</span>}
        </div>
      )}
    </>
  );
}
